// UI/UX spot check of youbetchacannabis.com: screenshots plus automated accessibility and
// layout checks at desktop (1280x800) and mobile (390x844).
//
//   npm run uiux                 writes crawls/uiux-YYYY-MM-DD.json and screenshots to shots/
//   SHOTS=img npm run uiux       write the screenshots the page shows (img/) instead
//   OLD=1 npm run uiux           the old site (youbetchastg) instead: same checks on its equivalent
//                                pages; writes crawls/uiux-old-YYYY-MM-DD.json and old-* screenshots
//
// Read-only: GET requests only; the age gate is answered "yes" in the browser (cookie only),
// the cart is never touched. Analytics/ads requests are blocked.

import { chromium } from "playwright";
import { writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OLD = !!process.env.OLD;
const BASE = OLD ? "https://youbetchastg.wpenginepowered.com" : "https://youbetchacannabis.com";
const PREFIX = OLD ? "old-" : "";
const SHOTS = path.join(ROOT, process.env.SHOTS || "shots");
const BLOCK_HOSTS =
  /(googletagmanager|google-analytics|analytics\.google|doubleclick|googleadservices|facebook\.net|connect\.facebook|clarity\.ms|hotjar|klaviyo|hs-analytics|hs-scripts)/i;
// The old site's equivalent of each page type (it has no FAQ or About page).
const OLD_PAGES = [
  ["home", "/"],
  ["shop", "/products/"],
  ["drinks", "/product-category/beverages/"],
  ["product-drink", "/product/day-time-beverage-2/"],
  ["product-gummy", "/product/day-time/"],
  ["post", "/the-abcs-of-cbd-and-thc/"],
  ["contact", "/contact/"],
  ["cart", "/cart/"],
  ["404", "/this-page-does-not-exist/"],
];
const LIVE_PAGES = [
  ["home", "/"],
  ["shop", "/all-products/"],
  ["drinks", "/all-products/thc-drinks/"],
  ["product-drink", "/product/blood-orange-lime/"],
  ["product-gummy", "/product/day-time-gummies-strawberry-watermelon/"],
  ["post", "/how-long-do-thc-drinks-take-to-kick-in/"],
  ["faq", "/faq/"],
  ["about", "/about-us/"],
  ["contact", "/contact-us/"],
  ["cart", "/cart/"],
  ["404", "/this-page-does-not-exist/"],
];
const PAGES = OLD ? OLD_PAGES : LIVE_PAGES;
const VIEWPORTS = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } };
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());

function checks() {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
  };
  const name = (el) =>
    (el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText || el.querySelector("img[alt]")?.alt || "").trim() ||
    (el.getAttribute("aria-labelledby") ? document.getElementById(el.getAttribute("aria-labelledby"))?.innerText?.trim() : "");
  const h1s = [...document.querySelectorAll("h1")];
  const fields = [...document.querySelectorAll("input,select,textarea")].filter(
    (f) => !["hidden", "submit", "button", "image", "reset"].includes(f.type) && vis(f),
  );
  const unlabeled = fields.filter(
    (f) =>
      !(f.labels && f.labels.length) && !f.getAttribute("aria-label") && !f.getAttribute("aria-labelledby") && !f.getAttribute("title"),
  );
  const targets = [...document.querySelectorAll("a[href],button,[role=button],input[type=checkbox],input[type=radio],select")].filter(vis);
  const small = targets.filter((t) => {
    const r = t.getBoundingClientRect();
    return r.width < 24 || r.height < 24;
  });
  const nameless = targets.filter((t) => !name(t));
  const levels = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].filter(vis).map((h) => Number(h.tagName[1]));
  let skips = 0;
  for (let i = 1; i < levels.length; i++) if (levels[i] - levels[i - 1] > 1) skips++;
  const imgs = [...document.querySelectorAll("img")];
  const nav = performance.getEntriesByType("navigation")[0];
  const res = performance.getEntriesByType("resource");
  const firstH = [...document.querySelectorAll("h1,h2")].find(vis);
  const lcp = window.__lcp ?? null;
  return {
    h1Count: h1s.length,
    h1Visible: h1s.some((h) => vis(h) && h.getBoundingClientRect().top < innerHeight),
    firstHeading: firstH ? `${firstH.tagName}: ${firstH.innerText.trim().slice(0, 80)}` : null,
    fields: fields.length,
    unlabeledFields: unlabeled.length,
    targets: targets.length,
    smallTargets: small.length,
    namelessTargets: nameless.length,
    headingSkips: skips,
    skipLink: !![...document.querySelectorAll("a[href^='#']")].slice(0, 5).find((a) => /skip/i.test(a.textContent)),
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    images: imgs.length,
    imagesNoAlt: imgs.filter((i) => !i.hasAttribute("alt")).length,
    imagesEmptyAlt: imgs.filter((i) => i.hasAttribute("alt") && !i.getAttribute("alt").trim()).length,
    requests: res.length + 1,
    transferKB: Math.round((res.reduce((a, r) => a + (r.transferSize || 0), 0) + (nav?.transferSize || 0)) / 1024),
    domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
    loadMs: nav ? Math.round(nav.loadEventEnd) : null,
    lcpMs: lcp,
    pageHeight: document.documentElement.scrollHeight,
    banner: [...document.querySelectorAll("body *")].find((e) => /temporarily paused|checkout is/i.test(e.innerText || "") && e.children.length < 3 && vis(e))?.innerText?.trim().slice(0, 140) ?? null,
  };
}

const browser = await chromium.launch();
await mkdir(SHOTS, { recursive: true });
const out = { date: day, base: BASE, viewports: VIEWPORTS, ageGate: {}, pages: {} };

for (const [vp, size] of Object.entries(VIEWPORTS)) {
  const ctx = await browser.newContext({
    viewport: size,
    deviceScaleFactor: 1,
    isMobile: vp === "mobile",
    hasTouch: vp === "mobile",
    userAgent:
      vp === "mobile"
        ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
        : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  });
  await ctx.addInitScript(() => {
    new PerformanceObserver((l) => {
      const e = l.getEntries().at(-1);
      if (e) window.__lcp = Math.round(e.startTime);
    }).observe({ type: "largest-contentful-paint", buffered: true });
  });
  await ctx.route("**/*", (r) => (BLOCK_HOSTS.test(r.request().url()) ? r.abort() : r.continue()));
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));

  // First visit: the age gate.
  await page.goto(BASE + "/", { waitUntil: "load", timeout: 60000 });
  await page.waitForTimeout(2500);
  const gate = await page.evaluate(() => {
    const p = document.querySelector("#pum-90");
    const shown = !!p && getComputedStyle(p).display !== "none";
    const exit = document.querySelector(".pum-age-form")?.dataset.exiturl ?? null;
    return {
      shown,
      ariaModal: p?.getAttribute("aria-modal") ?? null,
      closeButton: !!p?.querySelector(".pum-close"),
      exitUrl: exit,
      crestAlt: p?.querySelector("img")?.hasAttribute("alt") ?? null,
      enterLabel: p?.querySelector(".pum-age-enter")?.textContent.trim() ?? null,
      exitLabel: p?.querySelector(".pum-age-exit")?.textContent.trim() ?? null,
    };
  });
  await page.screenshot({ path: path.join(SHOTS, `${PREFIX}${vp}-age-gate.jpg`), type: "jpeg", quality: 70 });
  // Where does "No, Not Yet" send people? Resolve the exit URL the way the browser would.
  gate.exitResolves = gate.exitUrl ? new URL(gate.exitUrl, BASE + "/").href : null;
  if (gate.exitResolves) {
    const r = await fetch(gate.exitResolves, { redirect: "manual" }).catch(() => null);
    gate.exitStatus = r?.status ?? null;
  }
  // Can a keyboard user reach the buttons, and does Escape close the gate (bypassing it)?
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
  gate.escapeCloses = await page.evaluate(() => getComputedStyle(document.querySelector("#pum-90")).display === "none");
  out.ageGate[vp] = gate;
  await ctx.clearCookies();
  await page.goto(BASE + "/", { waitUntil: "load" });
  await page.waitForTimeout(2000);
  await page.click(".pum-age-enter").catch(() => {});
  await page.waitForTimeout(800);

  for (const [key, p] of PAGES) {
    errors.length = 0;
    const res = await page.goto(BASE + p, { waitUntil: "load", timeout: 60000 }).catch((e) => e);
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const c = await page.evaluate(checks);
    c.status = res instanceof Error ? null : res.status();
    c.pageErrors = [...errors];
    await page.screenshot({ path: path.join(SHOTS, `${PREFIX}${vp}-${key}.jpg`), type: "jpeg", quality: 70 });
    if (vp === "desktop" && ["home", "product-drink", "faq"].includes(key))
      await page.screenshot({ path: path.join(SHOTS, `${PREFIX}${vp}-${key}-full.jpg`), type: "jpeg", quality: 55, fullPage: true });
    (out.pages[key] ||= { path: p })[vp] = c;
    console.log(`${vp.padEnd(7)} ${key.padEnd(14)} ${c.status} h1:${c.h1Count}${c.h1Visible ? "" : "(not visible)"} fields:${c.unlabeledFields}/${c.fields} small:${c.smallTargets}/${c.targets} nameless:${c.namelessTargets} skips:${c.headingSkips} overflow:${c.overflowX} img:${c.imagesNoAlt}/${c.images} ${c.transferKB}KB ${c.requests}req lcp:${c.lcpMs}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  // Mobile menu: open it and screenshot.
  if (vp === "mobile") {
    await page.goto(BASE + "/", { waitUntil: "load" });
    await page.waitForTimeout(1200);
    const opened = await page
      .locator(".yb-mnav-burger:visible, .wp-block-navigation__responsive-container-open:visible, .mobile-menu-toggle:visible, .wpex-mobile-menu-toggle:visible").first().click({ timeout: 4000 })
      .then(() => true)
      .catch(() => false);
    await page.waitForTimeout(800);
    out.mobileMenu = { opened };
    if (opened) await page.screenshot({ path: path.join(SHOTS, `${PREFIX}mobile-menu.jpg`), type: "jpeg", quality: 70 });
  }
  await ctx.close();
}
await browser.close();
await mkdir(path.join(ROOT, "crawls"), { recursive: true });
await writeFile(path.join(ROOT, "crawls", `uiux-${PREFIX}${day}.json`), JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out.ageGate, null, 1));
console.log(`Wrote crawls/uiux-${PREFIX}${day}.json`);
