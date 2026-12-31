// Smoke test for the tracker page: every tab renders from data.json with no console errors.
// Usage: npm run check-page [-- <url>]   (default: the GitHub Pages URL)
//        SHOTS_DIR=shots npm run check-page -- http://localhost:8000/   (also screenshots each tab)
import { chromium } from "playwright";

const url = process.argv[2] || "https://delta9-digital.github.io/hub.youbetcha-seo-tracker/";
const shots = process.env.SHOTS_DIR;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
page.on("requestfailed", (r) => errors.push(`request failed: ${r.url()}`));

await page.goto(url, { waitUntil: "networkidle" });
const tabs = await page.$$eval("nav.tabs button", (bs) => bs.map((b) => [b.dataset.tab, b.textContent.trim()]));
let ok = tabs.length === 10;
for (const [id, label] of tabs) {
  await page.click(`nav.tabs button[data-tab="${id}"]`);
  await page.waitForTimeout(300);
  const len = await page.$eval(`section#${id}`, (s) => (s.hidden ? -1 : s.innerText.trim().length));
  if (len < 50) ok = false;
  console.log(`${label.padEnd(26)} ${len < 0 ? "HIDDEN" : len + " chars"}`);
  if (shots) await page.screenshot({ path: `${shots}/tab-${id}.png`, fullPage: true });
}
const broken = await page.$$eval("img", (is) => is.filter((i) => i.complete && !i.naturalWidth).map((i) => i.src));
if (broken.length) { ok = false; console.log("Broken images:", broken); }
const missingTasks = await page.$$eval("a.chip", (as) => as.filter((a) => a.title === "Not in the plan").map((a) => a.textContent));
if (missingTasks.length) { ok = false; console.log("Chips pointing at missing tasks:", [...new Set(missingTasks)]); }
await page.click("nav.tabs button >> nth=0");
const kpi = await page.$$eval(".kpi .l", (ls) => ls.map((l) => l.textContent.trim()));
console.log("KPIs:", kpi.join(" | "));
console.log("Console errors:", errors.length ? errors : "none");
await browser.close();
process.exit(ok && !errors.length ? 0 : 1);
