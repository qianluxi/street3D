// Run while the P1 viewer is live:
//   node wensan3d/tests/frontend-smoke.mjs http://127.0.0.1:5425/
import { chromium } from "playwright";

const url = process.argv[2] ?? "http://127.0.0.1:5425/";
const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL ?? "chrome",
  args: ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=d3d11"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const issues = [];
page.on("pageerror", (error) => issues.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") issues.push(message.text());
});
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForFunction(() => window.__wensan3d?.buildingCount > 0, undefined, { timeout: 20000 });
await page.waitForTimeout(500);
const stats = await page.locator("#stats .stat").allTextContents();
const baiduDisabled = await page.locator("#baidu-mode").isDisabled();
await page.locator('input[data-layer="roads"]').click();
await page.locator('button[data-view="street"]').click();
await page.waitForTimeout(200);
await page.locator('button[data-view="bird"]').click();
await page.waitForTimeout(400);
const rect = await page.locator("#view").boundingBox();
const points = await page.evaluate(() => window.__wensan3d.buildingScreenPoints());
let propertyPanel = "";
for (const point of points.slice(0, 40)) {
  await page.mouse.click(rect.x + point.x, rect.y + point.y);
  await page.waitForTimeout(35);
  propertyPanel = (await page.locator("#properties").textContent()) ?? "";
  if (propertyPanel.includes("Building ID")) break;
}
await page.screenshot({ path: new URL("../reports/viewer_screenshot.png", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1") });
let baiduState = "disabled-no-ak";
if (!baiduDisabled) {
  let alertText = "";
  page.once("dialog", async (dialog) => {
    alertText = dialog.message();
    await dialog.dismiss();
  });
  await page.locator("#baidu-mode").click();
  await page.waitForFunction(
    () => typeof window.BMapGL !== "undefined" && document.querySelectorAll("#baidu-map canvas").length > 0,
    undefined,
    { timeout: 20000 },
  );
  const visible = await page.locator("#baidu-map").evaluate((element) => element.classList.contains("visible"));
  baiduState = visible && !alertText ? "loaded" : `failed:${alertText}`;
  await page.locator("#offline-mode").click();
}
await browser.close();
const ok =
  stats.length >= 8 &&
  propertyPanel.includes("Building ID") &&
  (baiduDisabled || baiduState === "loaded") &&
  issues.length === 0;
console.log(JSON.stringify({ ok, stats, baiduDisabled, baiduState, propertyPanel: propertyPanel.slice(0, 280), issues }, null, 2));
if (!ok) process.exit(1);
