// Re-crawl youbetchacannabis.com and refresh the crawl-derived parts of data.json.
//
//   npm run crawl                          writes data.json + crawls/YYYY-MM-DD.json
//   node scripts/crawl.mjs --limit 3       quick test: first 3 URLs per sitemap, writes nothing
//   node scripts/crawl.mjs --from crawls/2026-12-28.json   re-derive data.json from a saved crawl
//
// Only these keys of data.json are written: meta.lastCrawl, pages, sitemapCounts, checks,
// redirects[].confirmed301 / redirects[].now, and the `now` text of the comparison rows in
// COMPARISON_ROWS. Everything else (scores, audits, plan, content, statuses, notes) is left alone.
//
// The old site (youbetchastg.wpenginepowered.com) answered 403 in early Dec 2026 but was reachable
// again on Dec 28; `node scripts/crawl.mjs --old` crawls it into crawls/old-YYYY-MM-DD.json.
//
// Read-only: GET requests only, one at a time. Analytics/ads requests are blocked in the
// browser so the crawl doesn't show up as traffic in the client's analytics.

import { chromium } from "playwright";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data.json");
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAUSE_MS = 500;
// Archive sitemaps share one template each; crawl a sample, count the rest.
const SAMPLE_SITEMAPS = { product_cat: 4, product_tag: 3, post_tag: 3, commission_cat: 2 };
const SAMPLE_PATHS = ["/product-category/ingredients/hops/relaxing-hops/"];
const EXTRA_STATUS_CHECKS = ["/llms.txt", "/1447-2/", "/products-old/", "/style-guide/", "/color-palette/", "/icons/", "/single-product/", "/sorry/", "/agent-details-dashboard/", "/wholesale-registration/thanks/", "/where-to-buy/", "/store-locator/"];
const BLOCK_HOSTS =
  /(googletagmanager|google-analytics|analytics\.google|doubleclick|googleadservices|facebook\.net|connect\.facebook|clarity\.ms|hotjar|klaviyo|static\.klaviyo|hs-analytics|hs-scripts|linkedin\.com\/px|snap\.licdn)/i;

const args = process.argv.slice(2);
const LIMIT = args.includes("--limit") ? Number(args[args.indexOf("--limit") + 1]) : 0;
const DRY = LIMIT > 0 || args.includes("--dry-run");
const FROM = args.includes("--from") ? args[args.indexOf("--from") + 1] : null;
// --old: crawl the old site (meta.old) instead, save crawls/old-YYYY-MM-DD.json, print it beside
// the latest live crawl, and leave data.json alone.
const OLD = args.includes("--old");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let crawlDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const log = (...a) => console.log(...a);

async function get(url, opts = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, { ...opts, headers: { "User-Agent": UA } });
    if (res.status !== 429 || attempt) return res;
    const wait = Math.min(Number(res.headers.get("retry-after")) || 30, 120) * 1000;
    log(`  429 on ${url}, waiting ${wait / 1000}s`);
    await sleep(wait);
  }
}

const challenge = (html) => /Attention Required|One moment, please|request is being verified|Just a moment\.\.\./i.test(html);
const locs = (xml) =>
  [...xml.matchAll(/<(?:url|sitemap)>\s*<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, "&"));

async function readSitemaps(base) {
  const res = await get(`${base}/sitemap_index.xml`);
  if (!res.ok) throw new Error(`sitemap_index.xml returned ${res.status}`);
  const xml = await res.text();
  if (!/<sitemapindex/i.test(xml)) throw new Error(`sitemap_index.xml is not a sitemap (${challenge(xml) ? "bot challenge page" : xml.slice(0, 60)})`);
  const children = locs(xml);
  const urls = [];
  const counts = {};
  for (const child of children) {
    await sleep(PAUSE_MS);
    const r = await get(child);
    if (!r.ok) throw new Error(`${child} returned ${r.status}`);
    const kind = path.basename(new URL(child).pathname).replace(/-sitemap\d*\.xml$/, "");
    const body = await r.text();
    if (!/<urlset/i.test(body)) throw new Error(`${child} is not a sitemap${challenge(body) ? " (bot challenge page)" : ""}`);
    const list = locs(body);
    counts[kind] = (counts[kind] || 0) + list.length;
    for (const u of list) urls.push({ url: u, sitemap: kind });
  }
  if (!urls.length) throw new Error("sitemaps list no URLs");
  return { children, urls, counts };
}

// ---------- Per-page extraction (runs in the page) ----------
function extract() {
  const meta = (sel) => document.querySelector(sel)?.getAttribute("content") ?? null;
  const main = document.querySelector("main") || document.body;
  const text = main.innerText || "";
  const types = new Set();
  const sameAs = new Set();
  const persons = new Set();
  const products = [];
  let parentOrg = false;
  let ldErrors = 0;
  let published = meta('meta[property="article:published_time"]');
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object") return;
    const t = n["@type"];
    const ts = Array.isArray(t) ? t : t ? [t] : [];
    ts.forEach((x) => types.add(x));
    if (ts.includes("Organization")) {
      (Array.isArray(n.sameAs) ? n.sameAs : n.sameAs ? [n.sameAs] : []).forEach((s) => sameAs.add(s));
      if (n.parentOrganization) parentOrg = true;
    }
    if (ts.includes("Person") && n.name) persons.add(n.name);
    if (ts.includes("Product"))
      products.push({
        name: n.name ?? null,
        brand: !!n.brand,
        rating: !!(n.aggregateRating || n.review),
        availability: [].concat(n.offers || []).flatMap((o) => [].concat(o?.offers || o)).map((o) => o?.availability).filter(Boolean)[0] ?? null,
      });
    if (!published && n.datePublished) published = n.datePublished;
    Object.values(n).forEach(walk);
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      walk(JSON.parse(s.textContent));
    } catch {
      ldErrors++;
    }
  }
  const imgs = [...document.querySelectorAll("img")];
  const title = document.title || "";
  const shop = [...document.querySelectorAll("header a, nav a")].find((a) => /^\s*shop\s*$/i.test(a.textContent));
  return {
    title,
    titleLength: title.length,
    descriptionLength: (meta('meta[name="description"]') || "").length,
    canonical: document.querySelector('link[rel="canonical"]')?.href ?? null,
    robots: meta('meta[name="robots"]'),
    ogImage: !!meta('meta[property="og:image"]'),
    h1: [...document.querySelectorAll("h1")].map((h) => h.innerText.trim().slice(0, 120)),
    words: text.split(/\s+/).filter(Boolean).length,
    images: imgs.length,
    imagesMissingAlt: imgs.filter((i) => !i.hasAttribute("alt")).length,
    // alt="" marks an image decorative; on logos, award badges and product photos it hides them from screen readers and search.
    imagesEmptyAlt: imgs.filter((i) => i.hasAttribute("alt") && !i.getAttribute("alt").trim()).length,
    jsonLdTypes: [...types].sort(),
    sameAs: [...sameAs].sort(),
    parentOrganization: parentOrg,
    personNames: [...persons].sort(),
    products,
    jsonLdParseErrors: ldErrors,
    published,
    shopHref: shop?.href ?? null,
    questionHeadings: [...main.querySelectorAll("h2,h3,h4")].filter((h) => /\?\s*$/.test(h.innerText)).length,
  };
}

async function crawlPage(page, url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await page.goto(url, { waitUntil: "load", timeout: 60000 }).catch((e) => e);
    if (res instanceof Error) return { url, status: null, error: res.message.split("\n")[0] };
    if (res.status() === 429 && !attempt) {
      log("  429, waiting 30s and retrying once");
      await sleep(30000);
      continue;
    }
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    return { url, status: res.status(), finalUrl: page.url(), ...(await page.evaluate(extract)) };
  }
}

async function crawlSite(browser, base) {
  log(`\n== Live site: ${base}`);
  const robotsRes = await get(`${base}/robots.txt`);
  const robotsTxt = robotsRes.ok ? await robotsRes.text() : null;
  const { children, urls, counts } = await readSitemaps(base);
  log(`  ${children.length} sitemaps, ${urls.length} URLs: ${JSON.stringify(counts)}`);
  // Full crawl of pages/posts/products/blog archives; a sample of each archive sitemap.
  const seen = {};
  let todo = urls.filter(({ sitemap }) => {
    const cap = SAMPLE_SITEMAPS[sitemap];
    seen[sitemap] = (seen[sitemap] || 0) + 1;
    return cap == null || seen[sitemap] <= cap;
  });
  for (const p of SAMPLE_PATHS) if (!todo.some((u) => new URL(u.url).pathname === p)) todo.push({ url: base + p, sitemap: "sample" });
  if (LIMIT) {
    const per = {};
    todo = todo.filter(({ sitemap }) => (per[sitemap] = (per[sitemap] || 0) + 1) <= LIMIT);
  }
  const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1366, height: 900 } });
  await ctx.route("**/*", (r) => (BLOCK_HOSTS.test(r.request().url()) ? r.abort() : r.continue()));
  const page = await ctx.newPage();
  const pages = [];
  for (const [i, { url, sitemap }] of todo.entries()) {
    const rec = await crawlPage(page, url);
    rec.path = new URL(url).pathname;
    rec.sitemap = sitemap;
    pages.push(rec);
    log(`  [${i + 1}/${todo.length}] ${rec.status} ${rec.path} ${rec.words ?? ""}w h1:${rec.h1?.length ?? "-"}${rec.error ? " ERROR " + rec.error : ""}`);
    await sleep(PAUSE_MS);
  }
  // Empty-cart "Start shopping" button (fresh context = empty cart).
  let emptyCartHref = null;
  try {
    await page.goto(base + "/cart/", { waitUntil: "load", timeout: 60000 });
    await page.waitForTimeout(2500);
    emptyCartHref = await page.evaluate(() => [...document.querySelectorAll("a")].find((a) => /start shopping|return to shop|browse/i.test(a.textContent))?.href ?? null);
  } catch {}
  await ctx.close();
  const bad = pages.filter((p) => p.status == null || challenge(p.title || "")).length;
  if (bad > Math.max(2, pages.length * 0.2)) throw new Error(`${bad} of ${pages.length} pages failed or were bot challenges`);
  return { base, robotsTxt, sitemaps: children, sitemapCounts: counts, urlCount: urls.length, entries: urls.map((u) => ({ path: new URL(u.url).pathname, sitemap: u.sitemap })), pages, emptyCartHref };
}

async function checkStatus(base, paths) {
  const out = [];
  for (const p of paths) {
    const res = await get(base + p, { redirect: "manual" }).catch((e) => ({ status: null, error: e.message }));
    const location = res.headers?.get("location") ?? null;
    out.push({ from: p, status: res.status, location, to: location ? new URL(location, base).pathname : null });
    log(`  ${res.status} ${p} -> ${location ?? "-"}`);
    await sleep(PAUSE_MS);
  }
  return out;
}

// ---------- Summaries ----------
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const normPath = (p) => (p || "").replace(/\/+$/, "") || "/";
const ok = (s) => s.pages.filter((p) => p.status === 200);

function summarize(site, statusChecks) {
  const pages = ok(site).filter((p) => !SAMPLE_SITEMAPS[p.sitemap] && p.sitemap !== "sample");
  const n = pages.length;
  const tally = (f) => pages.filter(f).length;
  const c = site.sitemapCounts;
  const archives = (c.post_tag || 0) + (c.product_cat || 0) + (c.product_tag || 0) + (c.commission_cat || 0);
  const noH1 = pages.filter((p) => !p.h1.length);
  const multiH1 = pages.filter((p) => p.h1.length > 1);
  const imgs = pages.reduce((a, p) => a + p.images, 0);
  const missing = pages.reduce((a, p) => a + p.imagesMissingAlt, 0);
  const empty = pages.reduce((a, p) => a + (p.imagesEmptyAlt || 0), 0);
  const long = pages.filter((p) => p.titleLength > 60);
  const noDesc = pages.filter((p) => !p.descriptionLength && !/noindex/.test(p.robots || ""));
  const notOk = site.pages.filter((p) => p.status !== 200 && !SAMPLE_SITEMAPS[p.sitemap]);
  const products = pages.filter((p) => p.sitemap === "product");
  const prodNoH1 = products.filter((p) => !p.h1.length).length;
  const faq = tally((p) => p.jsonLdTypes.includes("FAQPage"));
  const howto = tally((p) => p.jsonLdTypes.includes("HowTo"));
  const home = pages.find((p) => p.path === "/");
  const st = (p) => statusChecks?.find((x) => x.from === p);
  const crawlDelay = /crawl-delay:\s*(\d+)/i.exec(site.robotsTxt || "")?.[1];
  const brandless = products.filter((p) => p.products.length && !p.products.some((x) => x.brand)).length;
  const encoded = products.filter((p) => p.products.some((x) => /&amp;/.test(x.name || ""))).length;
  return {
    "URLs in sitemap": `${site.urlCount} (${c.page || 0} pages, ${c.post || 0} posts, ${c.product || 0} products, ${archives} tag/category archives)`,
    "Broken URLs in sitemap": notOk.length ? notOk.map((p) => `${p.status ?? "timeout"} ${p.path}`).join(", ") : "None",
    "H1 on key pages": `${plural(noH1.length, "page")} with no H1${noH1.length ? ` (incl. ${noH1.filter((p) => ["/", "/about-us/", "/faq/", "/all-products/"].includes(p.path)).map((p) => p.path).join(", ") || "none of home/About/FAQ/shop"}; ${prodNoH1} of ${products.length} products)` : ""}; ${multiH1.length} with 2+`,
    "Header Shop link": home?.shopHref ? new URL(home.shopHref).pathname + (st("/products/")?.to ? ` (${st("/products/").status} to ${st("/products/").to})` : "") : "Not found",
    "Image alt text": `${(empty + missing).toLocaleString("en-US")} of ${imgs.toLocaleString("en-US")} images have empty or no alt across ${plural(n, "page")} (${missing} with no alt attribute)`,
    "Long titles (60+ chars)": long.length ? `${long.length} (longest ${Math.max(...long.map((p) => p.titleLength))})` : "0",
    "Missing meta descriptions": noDesc.length ? `${noDesc.length}: ${noDesc.slice(0, 6).map((p) => p.path).join(", ")}${noDesc.length > 6 ? " ..." : ""}` : "None",
    "FAQ / HowTo schema": `FAQPage on ${faq}, HowTo on ${howto} of ${n} pages`,
    "Organization sameAs": home ? (home.sameAs.length ? home.sameAs.join(", ") : "None") + (home.parentOrganization ? "; parentOrganization set" : "; no parentOrganization") : "Not read",
    "Product schema": products.length ? `${products.length} products; ${brandless} without brand; ${encoded} with "&amp;amp;" in the name` : "No products crawled",
    "llms.txt": st("/llms.txt") ? (st("/llms.txt").status === 200 ? "Present" : `${st("/llms.txt").status}`) : "Not checked",
    "robots.txt Crawl-delay": crawlDelay ? `${crawlDelay} seconds` : "None",
  };
}

function guessType(p, sitemap) {
  if (p === "/") return "Homepage";
  if (sitemap === "product") return "Product";
  if (sitemap === "post") return "Blog post";
  if (sitemap === "product_cat" || sitemap === "sample") return "Product category";
  if (sitemap === "product_tag") return "Product tag";
  if (sitemap === "post_tag") return "Blog tag";
  if (sitemap === "category") return "Blog category";
  if (sitemap === "author") return "Author";
  return "Page";
}

// ---------- Main ----------
const raw = await readFile(DATA, "utf8");
const data = JSON.parse(raw);
if (OLD) {
  const base = data.meta.old.replace(/\/+$/, "");
  const browser = await chromium.launch();
  let oldSite;
  try {
    oldSite = await crawlSite(browser, base);
  } catch (e) {
    console.error(`Old-site crawl failed: ${e.message}. Nothing written.`);
    await browser.close();
    process.exit(1);
  }
  await browser.close();
  const toCheck = [...new Set([...data.redirects.map((r) => r.from), ...EXTRA_STATUS_CHECKS, "/products/", "/about-us/", "/faq/", "/all-products/"])];
  log(`\n== Old-site status checks (${toCheck.length})`);
  const oldChecks = await checkStatus(base, toCheck);
  const oldSum = summarize(oldSite, oldChecks);
  let liveSum = {};
  const liveFile = path.join(ROOT, "crawls", `${data.meta.lastCrawl}.json`);
  try {
    const saved = JSON.parse(await readFile(liveFile, "utf8"));
    liveSum = summarize(saved.site, saved.statusChecks);
  } catch {}
  log(`\n== Old (${crawlDate}) vs live (${data.meta.lastCrawl})`);
  for (const k of Object.keys(oldSum)) log(`  ${k}\n    old:  ${oldSum[k]}\n    live: ${liveSum[k] ?? "-"}`);
  if (!DRY) {
    await mkdir(path.join(ROOT, "crawls"), { recursive: true });
    const out = path.join(ROOT, "crawls", `old-${crawlDate}.json`);
    await writeFile(out, JSON.stringify({ date: crawlDate, site: oldSite, statusChecks: oldChecks, summary: oldSum }, null, 2) + "\n");
    log(`\nWrote ${path.relative(ROOT, out)} (data.json untouched)`);
  }
  process.exit(0);
}
let site = null;
let statusChecks = null;
if (FROM) {
  const saved = JSON.parse(await readFile(path.resolve(FROM), "utf8"));
  ({ site, statusChecks } = saved);
  crawlDate = saved.date;
  log(`Using saved crawl ${FROM} (${crawlDate})`);
} else {
  const browser = await chromium.launch();
  try {
    site = await crawlSite(browser, data.meta.live.replace(/\/+$/, ""));
  } catch (e) {
    console.error(`Live crawl failed: ${e.message}. Nothing written.`);
    await browser.close();
    process.exit(1);
  }
  await browser.close();
  const toCheck = [...new Set([...data.redirects.map((r) => r.from), ...EXTRA_STATUS_CHECKS])];
  log(`\n== Status and redirect checks (${toCheck.length})`);
  statusChecks = await checkStatus(site.base, toCheck);
}

// pages: every URL in the sitemap except the sampled archives (those are counted in sitemapCounts)
const oldRows = new Map(data.pages.map((r) => [r.path, r]));
const crawled = new Map(site.pages.map((p) => [p.path, p]));
const listed = [...new Set(site.entries.filter((e) => !SAMPLE_SITEMAPS[e.sitemap]).map((e) => e.path))];
const sitemapOf = new Map(site.pages.map((p) => [p.path, p.sitemap]));
data.pages = listed.map((p) => {
  const old = oldRows.get(p);
  const c = crawled.get(p);
  return {
    path: p,
    type: old?.type ?? guessType(p, sitemapOf.get(p)),
    status: c?.status ?? null,
    words: c?.status === 200 ? c.words : null,
    h1: c?.h1 ? c.h1.length : null,
    missingAlt: c ? (c.imagesMissingAlt ?? 0) + (c.imagesEmptyAlt ?? 0) : null,
    note: old?.note ?? null,
  };
});
data.sitemapCounts = site.sitemapCounts;

// comparison: refresh the `now` text of crawl-derived rows
const fresh = summarize(site, statusChecks);
const changes = [];
for (const row of data.comparison) {
  if (!(row.signal in fresh)) continue;
  if (fresh[row.signal] !== row.now) changes.push(`  ${row.signal}: "${row.now}" -> "${fresh[row.signal]}"  (status: ${row.status})`);
  row.now = fresh[row.signal];
}
const missingRows = Object.keys(fresh).filter((k) => !data.comparison.some((r) => r.signal === k));

// redirects
const redirectChanges = [];
for (const r of data.redirects) {
  const c = statusChecks?.find((x) => x.from === r.from);
  if (!c) continue;
  const now = c.status === 301 || c.status === 302 ? `${c.status} to ${c.to}` : String(c.status);
  const confirmed = c.status === 301 && normPath(c.to) === normPath(r.to);
  if (confirmed !== r.confirmed301 || now !== r.now) redirectChanges.push(`  ${r.from}: ${r.now} -> ${now}${confirmed !== r.confirmed301 ? ` (confirmed301 ${confirmed})` : ""}`);
  r.confirmed301 = confirmed;
  r.now = now;
}

data.checks = {
  status: Object.fromEntries((statusChecks || []).filter((c) => !data.redirects.some((r) => r.from === c.from)).map((c) => [c.from, c.status === 301 || c.status === 302 ? `${c.status} to ${c.to}` : c.status])),
  emptyCartHref: site.emptyCartHref ? new URL(site.emptyCartHref).pathname : null,
};
data.meta.lastCrawl = crawlDate;

log(`\n== Summary (${crawlDate})`);
log(`  ${site.urlCount} URLs in sitemap, ${site.pages.length} crawled`);
Object.entries(fresh).forEach(([k, v]) => log(`  ${k}: ${v}`));
log(redirectChanges.length ? "  Redirect changes:\n" + redirectChanges.join("\n") : "  Redirects: no change");
log(changes.length ? "  Comparison text changed (update status/note by hand if needed):\n" + changes.join("\n") : "  Comparison: no text changes");
if (missingRows.length) log(`  Crawl rows not in data.json comparison: ${missingRows.join(", ")}`);

if (DRY) {
  log("\nDry run (--limit/--dry-run): nothing written.");
} else {
  await writeFile(DATA, JSON.stringify(data, null, 2) + "\n");
  if (FROM) {
    log("\nWrote data.json");
  } else {
    await mkdir(path.join(ROOT, "crawls"), { recursive: true });
    let out = path.join(ROOT, "crawls", `${crawlDate}.json`);
    for (let i = 2; await access(out).then(() => true, () => false); i++) out = path.join(ROOT, "crawls", `${crawlDate}-${i}.json`);
    await writeFile(out, JSON.stringify({ date: crawlDate, site, statusChecks }, null, 2) + "\n");
    log(`\nWrote data.json and ${path.relative(ROOT, out)}`);
  }
}
