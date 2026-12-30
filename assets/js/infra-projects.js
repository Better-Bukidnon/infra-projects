// Infrastructure Projects page: Leaflet map, paginated table and stats over
// data/projects.json, with search, municipality, year, category and status
// filters. Text goes through window.IPI18N (infra-projects-i18n.js), and the
// page re-renders when the language changes.
(function () {
  'use strict';

  const DATA_URL = 'data/projects.json';
  const PAGE_SIZE = 25;
  const VIEWS = ['map', 'table', 'stats'];
  const TOP_CONTRACTORS = 15; // rows shown before "Show all"
  const BUKIDNON_CENTER = [8.05, 125.0];

  const STATUS_ORDER = ['Completed', 'On-Going', 'For Procurement', 'Not Yet Started', 'Terminated'];
  const STATUS_COLOR = {
    Completed: 'var(--ip-completed)',
    'On-Going': 'var(--ip-ongoing)',
    'For Procurement': 'var(--ip-procurement)',
    Terminated: 'var(--ip-terminated)',
  };
  const CATEGORY_ORDER = [
    'Roads',
    'Bridges',
    'Buildings and Facilities',
    'Water Provision and Storage',
    'Flood Control and Drainage',
    'Other',
  ];
  const CATEGORY_COLOR = {
    Roads: 'var(--ip-cat-roads)',
    Bridges: 'var(--ip-cat-bridges)',
    'Buildings and Facilities': 'var(--ip-cat-buildings)',
    'Water Provision and Storage': 'var(--ip-cat-water)',
    'Flood Control and Drainage': 'var(--ip-cat-flood)',
  };
  // 16×16 stroke paths. The icon always shows the category, so color is never the only cue.
  const CATEGORY_ICON = {
    Roads: 'M5.5 2 2.5 14M10.5 2l3 12M8 2.5v2M8 7v2M8 11.5v2',
    Bridges: 'M1 10h14M3.5 10v4M12.5 10v4M1.5 10C4 4 12 4 14.5 10M8 5.5V10',
    'Buildings and Facilities': 'M3.5 14V2.5h9V14M1.5 14h13M6.5 6h.01M9.5 6h.01M6.5 9h.01M9.5 9h.01M8 14v-2',
    'Water Provision and Storage': 'M8 1.8c2.6 3.3 4.2 5.4 4.2 7.8a4.2 4.2 0 0 1-8.4 0C3.8 7.2 5.4 5.1 8 1.8Z',
    'Flood Control and Drainage': 'M1.5 6c1.6-2 3.2-2 4.8 0s3.2 2 4.8 0 2.4-1.5 3.4-1M1.5 11c1.6-2 3.2-2 4.8 0s3.2 2 4.8 0 2.4-1.5 3.4-1',
    Other: 'M8 5v6M5 8h6',
  };
  // "Worth checking" codes set by scripts/sync.mjs, in its order. An unknown code is ignored.
  const FLAGS = ['revoked', 'terminated', 'slow', 'procurement'];
  const FLAG_LABEL = {
    revoked: 'License marked revoked',
    terminated: 'Terminated',
    slow: 'Running long with low progress',
    procurement: 'Stuck in procurement',
  };

  // Pin diameter by budget. Roughly half the projects fall in the first step, a tenth in the last.
  const SIZE_MID = 5e6;
  const SIZE_BIG = 50e6;
  const pinSize = (budget) => (budget >= SIZE_BIG ? 34 : budget >= SIZE_MID ? 26 : 20);

  const $ = (id) => document.getElementById(id);
  const state = { all: [], filtered: [], view: 'map', page: 1, map: null, cluster: null, syncedAt: null, colorBy: 'status', base: 'streets', contractor: '', sort: 'count', allContractors: false };
  // contractor: exact partner name picked in the stats. sort: 'count' or 'budget'.
  // dirty: markers need rebuilding. wantFit: re-frame the map around them. atFit: the user hasn't moved it since.
  const mapState = { dirty: true, wantFit: true, atFit: false, tiles: null };

  // ---------- i18n ----------

  const LOCALES = { en: 'en-PH', fil: 'fil-PH', ceb: 'en-PH' };
  const i18n = () => window.IPI18N;
  const lang = () => (i18n() && i18n().lang()) || 'en';
  const locale = () => LOCALES[lang()] || 'en-PH';

  // Falls back to `fallback` (English) when the key or the engine is missing.
  function t(key, fallback, params) {
    if (i18n()) return i18n().t(key, fallback, params);
    let s = fallback || key;
    if (params) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m));
    return s;
  }
  const statusLabel = (s) => t('ip-status-' + s, s);
  const categoryLabel = (c) => t('ip-cat-' + c, c);
  const peso = (n) =>
    new Intl.NumberFormat(locale(), { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 }).format(n);
  const num = (n) => new Intl.NumberFormat(locale()).format(n);
  const pesoShort = (n) =>
    new Intl.NumberFormat(locale(), {
      style: 'currency',
      currency: 'PHP',
      notation: 'compact',
      maximumFractionDigits: 2,
    }).format(n);

  function esc(s) {
    return String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  }

  const statusColor = (s) => STATUS_COLOR[s] || 'var(--ip-other)';
  const badge = (s) => `<span class="ip-badge" style="--c:${statusColor(s)}">${esc(statusLabel(s))}</span>`;
  const categoryColor = (c) => CATEGORY_COLOR[c] || 'var(--ip-other)';
  const glyph = (c) =>
    `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${CATEGORY_ICON[c] || CATEGORY_ICON.Other}"/></svg>`;
  const partnersOf = (p) => p.contractors || [];
  const placeOf = (p) => [p.lgu, p.office].filter(Boolean).join(' · ') || '—';

  // ---------- worth checking ----------

  const flagsOf = (p) => (p.flags || []).filter((c) => FLAGS.includes(c));
  const FLAG_MARK = '<i class="ip-flag" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M4.5 14V2.5h8L10 6l2.5 3.5h-8"/></svg></i>';

  // The specific fact behind a flag. Plain text: escape it before use.
  function flagReason(p, code) {
    if (code === 'revoked') {
      return partnersOf(p).length > 1
        ? t('ip-flag-revoked-jv', 'License marked revoked in the source data: {names}.', { names: p.revokedContractors.join(', ') })
        : t('ip-flag-revoked-why', 'License marked revoked in the source data.');
    }
    if (code === 'terminated') return t('ip-flag-terminated-why', 'Status is Terminated in the source data.');
    if (code === 'slow') {
      // A date without a time is parsed as UTC, so format it as UTC to keep the day.
      const date = new Date(p.startDate).toLocaleDateString(locale(), { dateStyle: 'long', timeZone: 'UTC' });
      return t('ip-flag-slow-why', 'Started {date}. {n}% complete.', { date, n: num(p.progress) });
    }
    return t('ip-flag-procurement-why', 'Still For Procurement. Infrastructure year {year}.', { year: p.year });
  }

  function flagsHtml(p) {
    const flags = flagsOf(p);
    if (!flags.length) return '';
    return `<div class="ip-flags"><strong>${FLAG_MARK}${esc(t('ip-flag', 'Worth checking'))}</strong>
      <ul>${flags.map((c) => `<li>${esc(flagReason(p, c))}</li>`).join('')}</ul></div>`;
  }

  // ---------- filters ----------

  // Option values stay in English (they match the data); only labels translate.
  function fillSelect(el, values, label) {
    el.querySelectorAll('option:not([value=""])').forEach((o) => o.remove());
    for (const v of values) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label ? label(v) : v;
      el.appendChild(o);
    }
  }

  function buildFilters() {
    const uniq = (key) => [...new Set(state.all.map((p) => p[key]).filter((v) => v != null))];
    const keep = (el, fn) => {
      const v = el.value;
      fn();
      el.value = v;
    };
    keep($('f-lgu'), () => fillSelect($('f-lgu'), uniq('lgu').sort()));
    keep($('f-year'), () => fillSelect($('f-year'), uniq('year').sort((a, b) => b - a)));
    keep($('f-category'), () =>
      fillSelect(
        $('f-category'),
        uniq('category').sort((a, b) => (a === 'Other') - (b === 'Other') || a.localeCompare(b)),
        categoryLabel,
      ),
    );

    keep($('f-flag'), () => fillSelect($('f-flag'), ['any', ...FLAGS]));

    const checked = new Set([...$('f-status').querySelectorAll('input:checked')].map((i) => i.value));
    const first = !$('f-status').children.length;
    const statuses = uniq('status').sort(
      (a, b) => (STATUS_ORDER.indexOf(a) + 1 || 99) - (STATUS_ORDER.indexOf(b) + 1 || 99),
    );
    $('f-status').innerHTML = statuses
      .map(
        (s) => `<label class="ip-status-opt">
          <input type="checkbox" value="${esc(s)}" ${first || checked.has(s) ? 'checked' : ''} />
          <span class="ip-status-dot" style="--c:${statusColor(s)}"></span>
          <span>${esc(statusLabel(s))}</span><span class="ip-count" data-status="${esc(s)}"></span>
        </label>`,
      )
      .join('');
  }

  function readFilters() {
    return {
      q: $('f-search').value.trim().toLowerCase(),
      lgu: $('f-lgu').value,
      year: $('f-year').value,
      category: $('f-category').value,
      flag: $('f-flag').value,
      contractor: state.contractor,
      statuses: new Set([...$('f-status').querySelectorAll('input:checked')].map((i) => i.value)),
    };
  }

  const hasFlag = (p, v) => (v === 'any' ? flagsOf(p).length > 0 : flagsOf(p).includes(v));

  function matches(p, f, ignoreStatus) {
    if (f.lgu && p.lgu !== f.lgu) return false;
    if (f.year && String(p.year) !== f.year) return false;
    if (f.category && p.category !== f.category) return false;
    if (f.flag && !hasFlag(p, f.flag)) return false;
    if (f.contractor && !partnersOf(p).includes(f.contractor)) return false;
    if (!ignoreStatus && !f.statuses.has(p.status)) return false;
    if (f.q) {
      const hay = `${p.title} ${p.contractor ?? ''} ${p.id} ${p.lgu ?? ''}`.toLowerCase();
      if (!hay.includes(f.q)) return false;
    }
    return true;
  }

  // fit: 'always' re-frames the map; otherwise it only moves when nothing would be left in view.
  function apply({ keepPage = false, fit = '' } = {}) {
    const f = readFilters();
    mapState.dirty = true;
    if (fit === 'always') mapState.wantFit = true;

    // Status counts reflect every other filter, so they show what checking a box would add.
    const counts = {};
    for (const p of state.all) if (matches(p, f, true)) counts[p.status] = (counts[p.status] || 0) + 1;
    for (const el of $('f-status').querySelectorAll('.ip-count')) el.textContent = num(counts[el.dataset.status] || 0);

    // The same goes for the counts beside each "Worth checking" option.
    const flaggable = state.all.filter((p) => flagsOf(p).length && matches(p, { ...f, flag: '' }, false));
    for (const o of $('f-flag').querySelectorAll('option:not([value=""])')) {
      const label = o.value === 'any' ? t('ip-flag-any', 'Any reason') : t('ip-flag-' + o.value, FLAG_LABEL[o.value]);
      o.textContent = `${label} (${num(flaggable.filter((p) => hasFlag(p, o.value)).length)})`;
    }

    $('flag-only').setAttribute('aria-pressed', String(!!f.flag));
    $('flag-only-label').textContent = t('ip-flag-only', 'Show only flagged ({n})', { n: num(flaggable.length) });

    state.filtered = state.all.filter((p) => matches(p, f, false));
    if (!keepPage) state.page = 1;
    render();
  }

  // ---------- rendering ----------

  function render() {
    if (!state.all.length) return;
    const list = state.filtered;
    const mapped = list.filter((p) => p.lat != null).length;
    const budget = list.reduce((sum, p) => sum + (p.budget || 0), 0);

    $('stat-count').textContent = num(list.length);
    $('stat-mapped').textContent = num(mapped);
    // The KPI is rounded to fit (₱63.05B); the exact sum is in its tooltip.
    $('stat-budget').textContent = pesoShort(budget);
    $('stat-budget').title = peso(budget);
    $('stat-completed').textContent = num(list.filter((p) => p.status === 'Completed').length);

    if (state.syncedAt) {
      const when = state.syncedAt.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
      $('synced').textContent = t('ip-synced', 'Last synced {when}.', { when });
      $('synced-foot').textContent = ' · ' + $('synced').textContent;
    }

    const isMap = state.view === 'map';
    $('unmapped').textContent =
      isMap && list.length > mapped
        ? t('ip-unmapped', '{n} matching projects have no usable location and appear only in the table.', { n: num(list.length - mapped) })
        : '';
    for (const el of document.querySelectorAll('[data-map-only]')) el.hidden = !isMap;
    renderFiltersToggle();

    // The map stays up with no results: removing it would break full screen.
    $('empty').hidden = isMap || list.length > 0;
    $('map-empty').hidden = mapped > 0;
    $('map-empty').textContent = list.length
      ? t('ip-map-none', 'None of these projects has a usable location. See them in the table.')
      : t('ip-empty', 'No projects match these filters.');
    $('view-map').hidden = !isMap;
    $('view-stats').hidden = state.view !== 'stats' || list.length === 0;
    $('picked').hidden = !state.contractor;
    $('picked-name').textContent = state.contractor;
    $('view-table').hidden = state.view !== 'table' || list.length === 0;
    $('flag-note').hidden = !$('f-flag').value;

    if (isMap) renderMap();
    else if (state.view === 'stats') renderStats();
    else renderTable();
  }

  function popupHtml(p) {
    const rows = [
      [t('ip-f-status', 'Status'), badge(p.status) + (p.status === 'On-Going' && p.progress != null ? ` ${p.progress}%` : '')],
      [t('ip-f-budget', 'Budget'), p.budget != null ? peso(p.budget) : '—'],
      [t('ip-f-location', 'Location'), esc(placeOf(p))],
      [t('ip-f-contractor', 'Contractor'), esc(p.contractor || '—')],
      [t('ip-f-year', 'Year'), esc(p.year || '—')],
      [t('ip-f-contract', 'Contract ID'), esc(p.id)],
    ];
    return `<div class="ip-popup"><h3>${esc(p.title)}</h3>
      <span class="ip-sub">${esc(categoryLabel(p.category))}</span>
      ${p.status === 'On-Going' && p.progress != null ? `<div class="ip-progress"><span style="width:${Math.min(100, Math.max(0, Number(p.progress) || 0))}%"></span></div>` : ''}
      ${flagsHtml(p)}
      <dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
      ${
        flagsOf(p).length
          ? `<p class="ip-popup-note">${esc(t('ip-flag-note', 'A flag is not proof of wrongdoing.'))}
        <a href="https://bisto.ph/project/${encodeURIComponent(p.id)}" target="_blank" rel="noopener noreferrer">${esc(t('ip-report', 'Report or monitor a project on Bisto.ph'))} <span aria-hidden="true">↗</span></a></p>`
          : ''
      }</div>`;
  }

  const keyOf = (p) => (state.colorBy === 'category' ? p.category : p.status);
  const colorOf = (key) => (state.colorBy === 'category' ? categoryColor(key) : statusColor(key));
  const labelOf = (key) => (state.colorBy === 'category' ? categoryLabel(key) : statusLabel(key));

  // Projects per status (or category) in a cluster, in legend order, plus their total budget.
  function clusterMix(cluster) {
    const counts = {};
    let budget = 0;
    const children = cluster.getAllChildMarkers();
    for (const m of children) {
      const k = keyOf(m.project);
      counts[k] = (counts[k] || 0) + 1;
      budget += m.project.budget || 0;
    }
    const order = state.colorBy === 'category' ? CATEGORY_ORDER : STATUS_ORDER;
    const mix = Object.entries(counts).sort(
      ([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99),
    );
    return { mix, budget, total: children.length };
  }

  function clusterIcon(cluster) {
    const { mix, total } = clusterMix(cluster);
    let at = 0;
    const stops = mix.map(([k, n]) => {
      const from = at;
      at += (n / total) * 100;
      return `${colorOf(k)} ${from.toFixed(2)}% ${at.toFixed(2)}%`;
    });
    const size = total < 10 ? 36 : total < 100 ? 44 : total < 500 ? 54 : 64;
    return L.divIcon({
      className: 'ip-marker',
      html: `<div class="ip-cluster" style="--ring:conic-gradient(${stops.join(',')})"><span>${num(total)}</span></div>`,
      iconSize: [size, size],
    });
  }

  function clusterTip(cluster) {
    const { mix, budget, total } = clusterMix(cluster);
    return `<div class="ip-tip"><strong>${num(total)} · ${pesoShort(budget)}</strong>${mix
      .map(([k, n]) => `<span><i class="ip-status-dot" style="--c:${colorOf(k)}"></i>${esc(labelOf(k))}<b>${num(n)}</b></span>`)
      .join('')}</div>`;
  }

  const pinHtml = (p) =>
    `<div class="ip-pin${p.status === 'Terminated' ? ' ip-pin-square' : ''}" style="--c:${colorOf(keyOf(p))};--s:${pinSize(p.budget)}px">${glyph(p.category)}${flagsOf(p).length ? FLAG_MARK : ''}</div>`;

  function initMap() {
    const map = L.map('ip-map', { scrollWheelZoom: false, zoomSnap: 0.25, zoomControl: false, maxZoom: 18 }).setView(
      BUKIDNON_CENTER,
      9,
    );
    state.map = map;
    state.zoomControl = L.control.zoom({ position: 'topright' }).addTo(map);

    const home = L.control({ position: 'topright' });
    home.onAdd = () => {
      const box = L.DomUtil.create('div', 'leaflet-bar');
      box.innerHTML =
        '<a href="#" role="button" id="map-home"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/></svg></a>';
      L.DomEvent.disableClickPropagation(box);
      box.firstChild.addEventListener('click', (e) => {
        e.preventDefault();
        fitMap();
      });
      return box;
    };
    home.addTo(map);

    state.cluster = L.markerClusterGroup({
      chunkedLoading: false,
      showCoverageOnHover: false,
      maxClusterRadius: (z) => (z < 11 ? 64 : z < 13 ? 50 : 34),
      iconCreateFunction: clusterIcon,
    });
    state.cluster.on('clustermouseover', (e) => {
      e.layer.bindTooltip(clusterTip(e.layer), { direction: 'top', offset: [0, -18], className: 'ip-tooltip' }).openTooltip();
    });
    state.cluster.on('clustermouseout clusterclick', (e) => e.layer.unbindTooltip());
    map.addLayer(state.cluster);

    const markSelected = (on) => (e) => {
      const el = e.popup._source && e.popup._source.getElement && e.popup._source.getElement();
      if (el) el.classList.toggle('ip-marker-on', on);
    };
    map.on('popupopen', markSelected(true));
    map.on('popupclose', markSelected(false));
    map.on('moveend', renderInView);
    map.on('dragstart zoomstart', () => (mapState.atFit = false));

    // On phones, tapping the map puts away whatever is open over it.
    map.on('preclick', () => {
      if (!isPhone()) return;
      $('legend').open = false;
      if (isFull()) {
        $('explorer').classList.add('is-nofilters');
        renderFiltersToggle();
      }
    });

    wireWheel(map);

    // Covers full screen, the filter panel opening and closing, and window resizes.
    new ResizeObserver(() => {
      if (state.view !== 'map') return;
      map.invalidateSize({ animate: false });
      if (mapState.atFit) fitMap();
      L.Popup.mergeOptions({ autoPanPaddingTopLeft: [5, 5 + coveredTop()] });
    }).observe($('ip-map'));

    setBase(state.base);
  }

  // The map nearly fills the screen, so the wheel scrolls the page until the
  // map is clicked or is in full screen. Otherwise nobody could scroll past it.
  function wireWheel(map) {
    const el = map.getContainer();
    let timer;
    const hideHint = () => ($('map-hint').hidden = true);
    el.addEventListener('pointerdown', () => {
      map.scrollWheelZoom.enable();
      hideHint();
    });
    el.addEventListener('mouseleave', () => {
      if (!isFull()) map.scrollWheelZoom.disable();
    });
    el.addEventListener(
      'wheel',
      () => {
        if (map.scrollWheelZoom.enabled()) return;
        $('map-hint').hidden = false;
        clearTimeout(timer);
        timer = setTimeout(hideHint, 1400);
      },
      { passive: true },
    );
  }

  function setBase(base) {
    state.base = base;
    if (mapState.tiles) mapState.tiles.remove();
    mapState.tiles =
      base === 'satellite'
        ? L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
            maxZoom: 18,
            maxNativeZoom: 17,
            attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics',
          })
        : L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 18,
            // Muted so the pins are the strongest thing on the map.
            className: 'ip-tiles-muted',
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
          });
    mapState.tiles.addTo(state.map);
  }

  function fitMap() {
    const bounds = state.cluster.getBounds();
    if (!bounds.isValid()) return;
    // Keep the pins clear of the open legend when the map is wide enough to spare the room.
    const legend = $('legend');
    const left = legend.open && state.map.getSize().x > 800 ? legend.offsetWidth + 24 : 24;
    state.map.fitBounds(bounds, {
      paddingTopLeft: [left, 28 + coveredTop()],
      paddingBottomRight: [24, 16],
      maxZoom: 14,
      animate: false,
    });
    mapState.atFit = true;
  }

  function renderMap() {
    if (!state.map) initMap();
    // The container may have been hidden when Leaflet measured it.
    state.map.invalidateSize({ animate: false });
    if (!$('legend-body').children.length) renderLegend(); // fitMap measures it

    if (mapState.dirty) {
      state.cluster.clearLayers();
      const markers = [];
      for (const p of state.filtered) {
        if (p.lat == null) continue;
        const box = Math.max(24, pinSize(p.budget)); // never a click target under 24px
        const icon = L.divIcon({ className: 'ip-marker', html: pinHtml(p), iconSize: [box, box] });
        const m = L.marker([p.lat, p.lng], {
          icon,
          title: p.title + (flagsOf(p).length ? ` (${t('ip-flag', 'Worth checking')})` : ''),
          riseOnHover: true,
        });
        m.project = p;
        markers.push(m.bindPopup(() => popupHtml(p), { maxWidth: 340, maxHeight: 360 }));
      }
      state.cluster.addLayers(markers);
      mapState.dirty = false;

      const view = state.map.getBounds();
      if (markers.length && (mapState.wantFit || !markers.some((m) => view.contains(m.getLatLng())))) {
        fitMap();
        mapState.wantFit = false;
      }
    }
    renderMapText();
  }

  // Everything on the map that has words in it, so a language switch can redo it alone.
  function renderMapText() {
    const label = (el, s) => {
      el.title = s;
      el.setAttribute('aria-label', s);
    };
    label(state.zoomControl._zoomInButton, t('ip-zoom-in', 'Zoom in'));
    label(state.zoomControl._zoomOutButton, t('ip-zoom-out', 'Zoom out'));
    label($('map-home'), t('ip-zoom-all', 'Show all matching projects'));
    renderLegend();
    renderInView();
  }

  function renderInView() {
    const view = state.map.getBounds();
    let n = 0;
    let budget = 0;
    for (const p of state.filtered) {
      if (p.lat == null || !view.contains([p.lat, p.lng])) continue;
      n++;
      budget += p.budget || 0;
    }
    $('in-view').textContent = t('ip-in-view', '{n} projects in view · {budget}', { n: num(n), budget: pesoShort(budget) });
  }

  function renderLegend() {
    const present = (key, order) => {
      const has = new Set(state.all.map((p) => p[key]));
      return order.filter((v) => has.has(v));
    };
    const pin = (color, inner, size, square) =>
      `<i class="ip-pin${square ? ' ip-pin-square' : ''}" style="--c:${color};--s:${size}px">${inner}</i>`;
    const row = (mark, text) => `<li>${mark}<span>${esc(text)}</span></li>`;
    const group = (title, rows, cls = '') =>
      `<p class="ip-label">${esc(title)}</p><ul class="${cls}">${rows.join('')}</ul>`;

    const categories = present('category', CATEGORY_ORDER);
    const byCategory = state.colorBy === 'category';
    const short = pesoShort;
    let html = '';
    if (!byCategory) {
      html += group(
        t('ip-legend-color-status', 'Color: status'),
        present('status', STATUS_ORDER).map((s) => row(pin(statusColor(s), '', 14, s === 'Terminated'), statusLabel(s))),
      );
    }
    html += group(
      byCategory ? t('ip-legend-color-category', 'Color and icon: category') : t('ip-legend-icon', 'Icon: category'),
      categories.map((c) => row(pin(byCategory ? categoryColor(c) : 'var(--ink-3)', glyph(c), 20), categoryLabel(c))),
    );
    html += group(t('ip-legend-size', 'Size: budget'), [
      row(pin('var(--ink-3)', '', pinSize(0)), t('ip-legend-under', 'Under {n}', { n: short(SIZE_MID) })),
      row(pin('var(--ink-3)', '', pinSize(SIZE_MID)), `${short(SIZE_MID)} – ${short(SIZE_BIG)}`),
      row(pin('var(--ink-3)', '', pinSize(SIZE_BIG)), t('ip-legend-over', '{n} and up', { n: short(SIZE_BIG) })),
    ], 'ip-legend-sizes');
    html += group(t('ip-flag', 'Worth checking'), [
      row(pin('var(--ink-3)', FLAG_MARK, 20), t('ip-legend-flag', 'Small flag: open the pin for the reason')),
    ]);
    html += `<p class="ip-legend-note">${esc(t('ip-legend-ring', 'A numbered circle is a group of projects. Its ring shows their mix.'))}</p>`;
    $('legend-body').innerHTML = html;
  }

  // ---------- filter panel and full screen ----------

  function renderFiltersToggle() {
    const open = !$('explorer').classList.contains('is-nofilters');
    const f = readFilters();
    const boxes = $('f-status').querySelectorAll('input').length;
    const more = [f.lgu, f.year, f.category, f.flag, f.statuses.size !== boxes].filter(Boolean).length;
    const active = more + (f.q ? 1 : 0) + (f.contractor ? 1 : 0);
    const count = (n) => (n ? ` (${t('ip-filters-active', '{n} active', { n })})` : '');
    $('filters-toggle').setAttribute('aria-expanded', String(open));
    $('filters-toggle-label').textContent =
      (open ? t('ip-filters-hide', 'Hide filters') : t('ip-filters-show', 'Show filters')) + count(active);
    // The phone button counts only what it hides: the search box and the picked contractor stay on screen.
    $('filters-more').setAttribute('aria-expanded', String(open));
    $('filters-more').textContent =
      (open ? t('ip-filters-fewer', 'Show fewer filters') : t('ip-filters-more', 'Show more filters')) + count(more);
  }

  const fullElement = () => document.fullscreenElement || document.webkitFullscreenElement;
  const isFull = () => $('explorer').classList.contains('is-full');
  const isPhone = () => window.matchMedia('(max-width: 768px)').matches;

  // In full screen on phones the search and filter buttons float over the top of the map.
  const coveredTop = () =>
    isFull() && isPhone()
      ? $('filters-more').getBoundingClientRect().bottom - $('ip-map').getBoundingClientRect().top
      : 0;

  // Reflects the state on the page. With no Fullscreen API (iPhone), the
  // is-full class alone pins the block over the whole window.
  function markFull(on) {
    $('explorer').classList.toggle('is-full', on);
    document.documentElement.classList.toggle('ip-noscroll', on);
    const b = $('fullscreen-label');
    b.dataset.i18n = on ? 'ip-full-exit' : 'ip-full-open';
    b.textContent = on ? t('ip-full-exit', 'Exit full screen') : t('ip-full-open', 'Open full screen');
    if (state.map) state.map.scrollWheelZoom[on ? 'enable' : 'disable']();
  }

  async function toggleFull() {
    if (isFull()) {
      if (fullElement()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      markFull(false);
      return;
    }
    const el = $('explorer');
    const request = el.requestFullscreen || el.webkitRequestFullscreen;
    markFull(true);
    try {
      if (request) await request.call(el);
    } catch (e) {
      /* refused (an iframe, say): the pinned layout still works */
    }
  }

  function renderTable() {
    const total = state.filtered.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    state.page = Math.min(state.page, pages);
    const start = (state.page - 1) * PAGE_SIZE;

    const shown = state.filtered.slice(start, start + PAGE_SIZE);
    $('flag-note').hidden = !$('f-flag').value && !shown.some((p) => flagsOf(p).length);
    $('rows').innerHTML = shown
      .map(
        (p) => `<tr>
          <td class="ip-title">${esc(p.title)}<span class="ip-sub">${esc(categoryLabel(p.category))} · ${esc(p.year || '—')} · ${esc(p.id)}</span>${flagsHtml(p)}</td>
          <td>${esc(placeOf(p))}</td>
          <td>${esc(p.contractor || '—')}</td>
          <td class="ip-num">${p.budget != null ? peso(p.budget) : '—'}</td>
          <td>${badge(p.status)}</td>
        </tr>`,
      )
      .join('');

    renderPager(pages);
  }

  function renderPager(pages) {
    const cur = state.page;
    const btn = (label, page, opts = {}) =>
      `<button type="button" data-page="${page}" ${opts.disabled ? 'disabled' : ''} ` +
      `${opts.current ? 'aria-current="page"' : ''} aria-label="${esc(opts.aria || String(page))}">${label}</button>`;

    const sorted = [...new Set([1, pages, cur - 1, cur, cur + 1].filter((n) => n >= 1 && n <= pages))].sort(
      (a, b) => a - b,
    );
    let html = btn('‹', cur - 1, { disabled: cur === 1, aria: t('ip-prev', 'Previous page') });
    sorted.forEach((n, i) => {
      if (i > 0 && n - sorted[i - 1] > 1) html += '<span>…</span>';
      html += btn(n, n, { current: n === cur });
    });
    html += btn('›', cur + 1, { disabled: cur === pages, aria: t('ip-next', 'Next page') });
    $('pager').innerHTML = html;
  }

  // ---------- stats ----------

  // Totals per key. A project counts in full under each of its keys, so a
  // joint venture counts for every partner.
  function tally(list, keysOf) {
    const groups = new Map();
    for (const p of list) {
      for (const key of keysOf(p)) {
        if (!groups.has(key)) groups.set(key, { key, count: 0, budget: 0, ongoing: 0, joint: 0 });
        const g = groups.get(key);
        g.count++;
        g.budget += p.budget || 0;
        if (p.status === 'On-Going') g.ongoing++;
        if (partnersOf(p).length > 1) g.joint++;
      }
    }
    return [...groups.values()];
  }

  const moneyCell = (n) => `<td class="ip-num" title="${esc(peso(n))}">${pesoShort(n)}</td>`;

  function renderStats() {
    renderContractors();
    const byBudget = (a, b) => b.budget - a.budget || b.count - a.count;
    renderBreakdown('by-lgu', 'lgu', byBudget, t('ip-lgu-none', 'No match in the description'));
    renderBreakdown('by-year', 'year', (a, b) => b.key - a.key);
    renderBreakdown('by-category', 'category', byBudget, '', categoryLabel);
    renderBreakdown('by-office', 'office', byBudget);
  }

  function renderContractors() {
    const list = state.filtered;
    const other = state.sort === 'count' ? 'budget' : 'count';
    const rows = tally(list, partnersOf).sort(
      (a, b) => b[state.sort] - a[state.sort] || b[other] - a[other] || a.key.localeCompare(b.key),
    );
    const shown = state.allContractors ? rows : rows.slice(0, TOP_CONTRACTORS);

    $('contractors-h').textContent =
      state.sort === 'count' ? t('ip-stats-most', 'Most projects') : t('ip-stats-largest', 'Largest total budget');
    for (const b of $('view-stats').querySelectorAll('[data-sort]')) {
      if (b.dataset.sort === state.sort) b.parentElement.setAttribute('aria-sort', 'descending');
      else b.parentElement.removeAttribute('aria-sort');
    }

    // The last two columns don't fit on a phone, where the line under the name replaces them.
    const ongoing = t('ip-status-On-Going', 'On-Going');
    const joint = t('ip-col-jv', 'Joint ventures');
    $('contractors').innerHTML =
      shown
        .map(
          (g) => `<tr>
          <td><button type="button" class="ip-pick" data-contractor="${esc(g.key)}">${esc(g.key)}</button>
            <span class="ip-sub ip-phone-only">${esc(ongoing)}: ${num(g.ongoing)} · ${esc(joint)}: ${num(g.joint)}</span></td>
          <td class="ip-num">${num(g.count)}</td>
          ${moneyCell(g.budget)}
          <td class="ip-num">${num(g.ongoing)}</td>
          <td class="ip-num">${num(g.joint)}</td>
        </tr>`,
        )
        .join('') || `<tr><td colspan="5">${esc(t('ip-stats-nocontractor', 'None of these projects lists a contractor.'))}</td></tr>`;

    $('contractors-more').hidden = rows.length <= TOP_CONTRACTORS;
    $('contractors-more').setAttribute('aria-expanded', String(state.allContractors));
    $('contractors-more').textContent = state.allContractors
      ? t('ip-stats-less', 'Show only the top {n}', { n: num(TOP_CONTRACTORS) })
      : t('ip-stats-more', 'Show all {n} contractors', { n: num(rows.length) });

    $('note-jv').textContent = t(
      'ip-stats-jv',
      'A joint venture counts in full for each partner, so contractor totals overlap. Joint ventures here: {n}.',
      { n: num(list.filter((p) => partnersOf(p).length > 1).length) },
    );
    $('note-missing').textContent = t(
      'ip-stats-missing',
      'Projects here with no contractor listed: {c}. With no matched city or municipality: {l}.',
      { c: num(list.filter((p) => !partnersOf(p).length).length), l: num(list.filter((p) => !p.lgu).length) },
    );
  }

  // Projects without a value go last, so each table adds up to the full total.
  function renderBreakdown(id, field, order, none = '—', label = String) {
    const rows = tally(state.filtered, (p) => [p[field]]).sort(
      (a, b) => (a.key == null) - (b.key == null) || order(a, b),
    );
    $(id).innerHTML = rows
      .map(
        (g) => `<tr><td>${g.key == null ? `<span class="ip-muted">${esc(none)}</span>` : esc(label(g.key))}</td>
          <td class="ip-num">${num(g.count)}</td>${moneyCell(g.budget)}</tr>`,
      )
      .join('');
  }

  function wireStats() {
    $('view-stats').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.sort) {
        state.sort = b.dataset.sort;
        renderContractors();
      } else if (b.id === 'contractors-more') {
        state.allContractors = !state.allContractors;
        renderContractors();
        if (!state.allContractors) b.scrollIntoView({ block: 'nearest' });
      } else if (b.dataset.contractor) {
        // The table lists every project; the map leaves out those with no location.
        state.contractor = b.dataset.contractor;
        apply({ fit: 'always' });
        setView('table');
        $('picked').focus({ preventScroll: true });
        $('explorer').scrollIntoView({ block: 'start' });
      }
    });
    $('picked-clear').addEventListener('click', () => {
      state.contractor = '';
      apply({ fit: 'always' });
      $('results').focus({ preventScroll: true }); // the button just disappeared
    });
  }

  // ---------- wiring ----------

  function setView(view) {
    state.view = view;
    markView();
    if (window.location.hash.slice(1) !== view) history.replaceState(null, '', '#' + view);
    render();
  }

  // The subnav's Map, Table and Stats links act as tabs for the results panel.
  function markView() {
    for (const a of document.querySelectorAll('.ip-subnav a[data-view]')) {
      if (a.dataset.view === state.view) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    }
  }

  function showToday() {
    $('today').textContent = new Date().toLocaleDateString(locale(), {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'Asia/Manila',
    });
  }

  function debounce(fn, ms) {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }

  function wire() {
    $('f-search').addEventListener('input', debounce(() => apply({ fit: 'always' }), 200));
    $('f-lgu').addEventListener('change', () => apply({ fit: 'always' }));
    for (const id of ['f-year', 'f-category', 'f-flag', 'f-status']) $(id).addEventListener('change', () => apply());
    // On for any reason picked in the filter, so pressing it again always brings back every project.
    $('flag-only').addEventListener('click', () => {
      $('f-flag').value = $('f-flag').value ? '' : 'any';
      apply();
    });
    $('f-reset').addEventListener('click', () => {
      $('f-search').value = '';
      $('f-lgu').value = $('f-year').value = $('f-category').value = $('f-flag').value = '';
      for (const i of $('f-status').querySelectorAll('input')) i.checked = true;
      state.contractor = '';
      apply({ fit: 'always' });
    });

    for (const id of ['filters-toggle', 'filters-more']) {
      $(id).addEventListener('click', () => {
        $('explorer').classList.toggle('is-nofilters');
        renderFiltersToggle();
      });
    }
    const segment = (id, key, fn) =>
      $(id).addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b || !state.map) return;
        for (const other of $(id).children) other.setAttribute('aria-pressed', String(other === b));
        fn(b.dataset[key]);
      });
    segment('color-by', 'color', (v) => {
      state.colorBy = v;
      mapState.dirty = true;
      renderMap();
    });
    segment('basemap', 'base', setBase);
    $('fullscreen').addEventListener('click', toggleFull);
    for (const type of ['fullscreenchange', 'webkitfullscreenchange']) {
      document.addEventListener(type, () => markFull(!!fullElement()));
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isFull() && !fullElement()) markFull(false);
    });
    for (const a of document.querySelectorAll('.ip-subnav a[data-view]')) {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        setView(a.dataset.view);
        const results = $('explorer');
        if (results.getBoundingClientRect().top < 0) results.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });
    }
    window.addEventListener('hashchange', () => {
      const view = window.location.hash.slice(1);
      if (VIEWS.includes(view) && view !== state.view) setView(view);
    });
    wireStats();
    $('pager').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-page]');
      if (!b || b.disabled) return;
      state.page = Number(b.dataset.page);
      renderTable();
      $('view-table').scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    if (i18n()) {
      i18n().onChange(() => {
        showToday();
        if (!state.all.length) return;
        if (state.map) state.map.closePopup();
        buildFilters();
        apply({ keepPage: true });
      });
    }
  }

  function showNoData(err) {
    for (const id of ['stat-count', 'stat-mapped', 'stat-budget', 'stat-completed']) $(id).textContent = '—';
    $('empty').setAttribute('data-i18n', 'ip-empty-nodata');
    $('empty').textContent = t(
      'ip-empty-nodata',
      'No infrastructure projects synced yet. Data will appear here once the Bisto.ph sync runs.',
    );
    $('empty').hidden = false;
    $('view-map').hidden = $('toolbar').hidden = true;
    if (err) console.error('Failed to load projects:', err);
  }

  async function main() {
    showToday();
    const hash = window.location.hash.slice(1);
    state.view = VIEWS.includes(hash) ? hash : 'map';
    markView();
    wire();
    // On a phone the filters would push the map off the first screen, and the legend would cover it.
    const small = isPhone();
    $('explorer').classList.toggle('is-nofilters', small);
    $('legend').open = !small;
    renderFiltersToggle();
    try {
      const res = await fetch(DATA_URL, { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      state.all = data.projects || [];
      state.syncedAt = data.lastSyncedAt ? new Date(data.lastSyncedAt) : null;
    } catch (err) {
      return showNoData(err);
    }
    if (!state.all.length) return showNoData();

    buildFilters();
    apply();
  }

  main();
})();
