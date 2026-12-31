# You Betcha! SEO Tracker

The SEO / GEO / AEO audit, the UI/UX audit and the improvement plan for youbetchacannabis.com, served with GitHub Pages: https://delta9-digital.github.io/hub.youbetcha-seo-tracker/

Prepared by D9D (Delta 9 Digital) for North Star Hemp.

## Tabs

| Tab | Link | What it shows |
| --- | --- | --- |
| Overview | `#overview` | Scores (old site, live now, target), progress, top priorities, open issues |
| Old vs new site | `#compare` | Old site (Nov 23), new site (Nov 23) and new site now; the 13 redirects; pages that should not be public |
| SEO audit | `#seo-audit` | The Nov 23 SEO / GEO / AEO audit, re-checked Dec 28, with an "after the plan" column |
| UI/UX audit | `#uiux-audit` | The Dec 28 UI/UX audit: scorecard, screenshots, page by page, age gate, accessibility checks |
| Catch-up plan | `#catchup` | The Dec 30 plan for the four areas where the new site trails the old one (speed, shopping path, mobile, accessibility): causes, targets and fixes in order. Data: `catchup` in data.json, measurements in `crawls/catchup-2026-12-30.json` |
| Keywords & competitors | `#keywords` | Keyword opportunities and the Minny Grown / BRĒZ comparison |
| Pages | `#pages` | Every sitemap URL except tag/category archives, with status, words, H1 count and missing alt |
| Plan | `#plan` | Phase 0 quick wins to Phase 3 authority, plus client inputs and KPIs |
| Content | `#content` | Content gaps, each linked to a plan task |
| Changelog | `#log` | What shipped when |

Link to a task with `#task-<id>` (for example `#task-q-1`); it opens the Plan tab at that task.

## Updating

Everything on the page comes from `data.json`. Edit it on GitHub (pencil icon) and commit; Pages redeploys in about a minute.

- **Plan task:** find it by `id` under `plan` and set `status` to `todo`, `doing`, `done`, `client` (waiting on North Star Hemp) or `blocked`. Add or update the `note`.
- Audit cells, UI/UX scores, keyword rows and content gaps point at plan tasks by id, and the page shows each task's current status. A cell reads "Reached" once all its linked tasks are `done`. So update statuses in `plan`, not in the audits.
- **Comparison row:** `status` is `good` (better on the new site), `fixed` (fixed since Nov 23), `warn` or `bad`.
- **Redirect:** `confirmed301` is set by the crawl; you can also flip it by hand after `curl -I` shows a 301 to the target.
- **Scores:** `scores[]` take `dim`, `old`, `now`, `target` and a `note`. The SEO audit's per-site scores are in `audits[0].sites`; the UI/UX scores are in `audits[1].scores` and `overall`.
- Bump `meta.lastUpdated` and add a line to `changelog` when something ships.

Keys: `old` is the old site (youbetchastg.wpenginepowered.com). It returns a Cloudflare 403 since December 2026, so its values are the Nov 23 snapshot and are never crawled. `nov` is the new site on Nov 23. `now`/`live` is the live site at the last crawl.

Search engines are blocked (`robots.txt` and a noindex meta tag).

## Crawl

Node 20+ and Playwright Chromium (`npm ci && npx playwright install chromium` once).

`npm run crawl` re-crawls the live site (`meta.live`) and rewrites only the crawl-derived parts of `data.json`:

- `meta.lastCrawl`, `pages` (existing `type` and `note` kept), `sitemapCounts`
- `checks` (status of the test/utility pages and the empty-cart link)
- `redirects[].now` and `redirects[].confirmed301` (a 301 straight to `to`)
- the `now` text of the crawl-derived comparison rows (URLs in sitemap, Broken URLs in sitemap, H1 on key pages, Header Shop link, Image alt text, Long titles, Missing meta descriptions, FAQ / HowTo schema, Organization sameAs, Product schema, llms.txt, robots.txt Crawl-delay). Statuses are never changed; the script prints every changed row so you can update the status by hand.

Pages, posts, products and blog/author archives are crawled in full. Tag and category archives are sampled (they share one template), and their counts come from the sitemaps. The full per-page records go to `crawls/YYYY-MM-DD.json`. `node scripts/crawl.mjs --from crawls/YYYY-MM-DD.json` rebuilds `data.json` from a saved crawl without hitting the site, and `--limit 3` is a quick test that writes nothing.

`npm run uiux` re-runs the UI/UX checks: screenshots of 11 page types at 1280×800 and 390×844, plus headings, alt text, link names, tap targets, form labels, skip links, overflow, page weight, largest paint and the age-gate behavior. It writes `crawls/uiux-YYYY-MM-DD.json`. Use `SHOTS=img npm run uiux` to replace the screenshots the page shows. The UI/UX scores themselves are judgment calls; update them in `data.json` by hand.

`npm run check-page` opens the published page headless and checks that every tab renders, every image loads, every task chip points at a real task and there are no console errors. Pass a URL to test locally: `npm run check-page -- http://localhost:8000/`.

Both scripts are read-only: GET requests one at a time, analytics/ads blocked, nothing submitted, the cart never touched. The age gate is answered in the browser only.

A GitHub Action (`.github/workflows/crawl.yml`) can run the crawl from the Actions tab and commit any change as `chore: crawl YYYY-MM-DD`. It has no schedule; run it monthly (plan task p3-6) or run `npm run crawl` locally and push.
