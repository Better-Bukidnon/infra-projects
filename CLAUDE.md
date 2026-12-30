# CLAUDE.md

A static map and table of DPWH infrastructure projects in Bukidnon, sourced from Bisto.ph through the BetterGov DPWH API. It's a standalone Better Bukidnon site with its own identity, in the same family as the budget portal (budget.betterbukidnon.org, `../bukidnon-transparency-portal`). Its planned home is **infra.betterbukidnon.org**, and https://betterbukidnon.org/services/infrastructure should link to it.

## Layout

- `scripts/sync.mjs`: API → `data/projects.json`. All data cleanup happens here: LGU extraction, category mapping, the geotag bounding box, the "Worth checking" flags, and contractor names (`contractor` as published, `contractors` the cleaned joint venture partners, `revokedContractors` those marked revoked). It has no dependencies.
- `scripts/build.mjs`: copies `index.html`, `assets/` and `data/` into `dist/` and writes `_headers`.
- `index.html`: the whole site. It has its own masthead, a subnav (Map, Table, Stats, About the data), a KPI row, the map, table and stats, and a footer. Plain HTML, CSS and JS, with no build step. Leaflet 1.9.4 and markercluster 1.5.3 load from unpkg. Fonts (Figtree, Inter, JetBrains Mono) load from Google Fonts.
- `assets/css/infra-projects.css`: the tokens and every style.
- `assets/js/infra-projects.js`: the map, table, stats and filters.
- `assets/js/infra-projects-i18n.js`: the `ip-*` strings in en, fil and ceb, plus the language switcher (`window.IPI18N`).
- `assets/images/favicon.svg`
- `wrangler.jsonc`: Cloudflare Workers static-assets deploy of `dist/`.
- `.github/workflows/sync.yml`: daily sync. It ignores the `lastSyncedAt` line when deciding whether to commit.

## Rules

- Never hand-edit `data/projects.json`. Change the rules in `scripts/sync.mjs` and re-sync.
- Keep the one-project-per-line output format. The sync workflow's diff check depends on it.
- The page must not call the API directly. Requests take 7–9s each.
- Keep Bisto.ph attribution and the "Last synced" line visible.
- Keep the site's own identity: the budget portal's type roles and layout family, with this site's accent. It credits "Better Bukidnon" and links to betterbukidnon.org and the budget portal. Don't bring back the main site's header, nav or footer. Prefix classes with `ip-`. Every visible string needs an `ip-*` key in en, fil and ceb. See the `design-system` skill.
- "Worth checking" flags name real contractors. State only the specific fact in the source data, never call a project questionable or suggest wrongdoing, and keep the "not proof of wrongdoing" note. If a rule changes in `scripts/sync.mjs`, change its text under "About the data" too.
- `assets/js/infra-projects.js` has a helper called `placeOf()`. Don't name a top-level helper `location`, because it shadows `window.location`.
- The repo is public at github.com/Better-Bukidnon/infra-projects (`origin`). Push only when asked. Commits and PRs carry no Claude attribution lines.

## Branches

| Branch | Role |
| --- | --- |
| `develop` | **Default branch.** All work lands here first. |
| `main` | **Production.** Cloudflare Workers Builds deploys it to infra.betterbukidnon.org. It only gets release merges from `develop`. |
| `feature/*`, `fix/*`, `docs/*` | Short-lived. Branch from `develop` and merge back by pull request. |

Never commit directly to `main`. The one exception is the daily sync workflow, which commits `data/projects.json` to `main` and then merges `main` into `develop`. With Preview builds on, every other branch gets a Cloudflare preview URL.

## Skills

- `sync-projects`: refresh and sanity-check the data.
- `audit-data`: find bad geotags, unmatched LGUs and "Other" categories, and fix the rules.
- `deploy`: build, run wrangler locally, and deploy. Confirm with the user before deploying.
- `design-system`: the identity, tokens, components, i18n and naming rules. Read it before any UI or text change.
