// Run while the P1 viewer is live:
//   node wensan3d/tests/frontend-smoke.mjs http://127.0.0.1:5425/
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

const url = process.argv[2] ?? "http://127.0.0.1:5425/";
const launchOptions = {
  headless: true,
  args: ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=d3d11"],
};
if (process.env.CHROME_CHANNEL) launchOptions.channel = process.env.CHROME_CHANNEL;
else if (!process.env.CI) launchOptions.channel = "chrome";
const browser = await chromium.launch(launchOptions);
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
const report = await page.evaluate(() => fetch("/data/data_quality_report.json").then((response) => response.json()));
const sourceCounts = await page.evaluate(() => window.__wensan3d.buildingSourceCounts);
const buildingCounts = await page.evaluate(() => ({
  features: window.__wensan3d.buildingCount,
  meshes: window.__wensan3d.buildingMeshCount,
}));
const cmabProperty = await page.evaluate(() => window.__wensan3d.cmabPropertyText());
const supplementalProperty = await page.evaluate(() => window.__wensan3d.cmabPropertyText("cmab_supplement_29115"));
const compositeProperty = await page.evaluate(() => window.__wensan3d.cmabPropertyText("cmab_supplement_29111_29114"));
const reviewCount = await page.evaluate(() => window.__wensan3d.reviewCandidateCount);
await page.locator("#review-mode").click();
await page.waitForTimeout(100);
const reviewText = (await page.locator("#review-details").textContent()) ?? "";
const reviewProgress = (await page.locator("#review-progress").textContent()) ?? "";
const reviewState = await page.evaluate(() => window.__wensan3d.reviewState());
await page.locator("#review-locate").click();
await page.waitForTimeout(100);
await page.locator("#review-mode").click();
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
await page.screenshot({ path: fileURLToPath(new URL("../reports/viewer_screenshot.png", import.meta.url)) });
let baiduState = "disabled-no-ak";
let baiduInitial = null;
let baiduCmabOnly = null;
let baiduOpacity = null;
let baiduOutlineOnly = null;
let baiduRoadsOff = null;
let baiduSummary = "";
if (!baiduDisabled) {
  let alertText = "";
  page.once("dialog", async (dialog) => {
    alertText = dialog.message();
    await dialog.dismiss();
  });
  await page.locator("#baidu-mode").click();
  await page.waitForFunction(
    () => typeof window.BMapGL !== "undefined" &&
      document.querySelectorAll("#baidu-map canvas").length > 0 &&
      window.__wensan3dBaidu?.getState().buildingOverlays > 0,
    undefined,
    { timeout: 20000 },
  );
  const visible = await page.locator("#baidu-map").evaluate((element) => element.classList.contains("visible"));
  baiduInitial = await page.evaluate(() => window.__wensan3dBaidu.getState());
  baiduSummary = (await page.locator("#baidu-summary").textContent()) ?? "";
  await page.locator("#baidu-overlay-opacity").evaluate((element) => {
    element.value = "0.65";
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForTimeout(100);
  baiduOpacity = await page.evaluate(() => window.__wensan3dBaidu.getState());
  await page.locator("#baidu-cmab-only").click();
  await page.waitForTimeout(100);
  baiduCmabOnly = await page.evaluate(() => window.__wensan3dBaidu.getState());
  await page.locator("#baidu-color-height").click();
  await page.waitForTimeout(100);
  baiduOutlineOnly = await page.evaluate(() => window.__wensan3dBaidu.getState());
  await page.locator("#baidu-roads-visible").click();
  await page.waitForTimeout(100);
  baiduRoadsOff = await page.evaluate(() => window.__wensan3dBaidu.getState());
  const interactiveOk =
    baiduInitial.buildingFeatures === report.counts.buildings &&
    baiduInitial.cmabBuildings === report.height.cmab_ml_estimated &&
    baiduInitial.buildingOverlays === baiduInitial.buildingPolygons &&
    baiduInitial.roadOverlays >= baiduInitial.roadFeatures &&
    baiduInitial.routeOverlays === 1 &&
    Math.abs(baiduInitial.viewCenterWgs84[0] - 120.105) < 0.01 &&
    Math.abs(baiduInitial.viewCenterWgs84[1] - 30.278) < 0.015 &&
    baiduInitial.initialZoom >= 14 &&
    baiduInitial.initialZoom <= 18 &&
    baiduOpacity.overlayOpacity === 0.65 &&
    baiduCmabOnly.buildingOverlays === baiduInitial.cmabPolygons &&
    baiduCmabOnly.buildingOverlays >= report.height.cmab_ml_estimated &&
    baiduOutlineOnly.colorByHeight === false &&
    baiduRoadsOff.roadOverlays === 0;
  baiduState = visible && !alertText && interactiveOk ? "loaded" : `failed:${alertText || "interactive-controls"}`;
  await page.locator("#offline-mode").click();
}
await browser.close();
const ok =
  stats.length >= 8 &&
  buildingCounts.features === report.counts.buildings &&
  report.height.cmab_ml_estimated > 0 &&
  sourceCounts.CMAB === report.height.cmab_ml_estimated &&
  stats.some((item) => item.includes("CMAB估算")) &&
  cmabProperty.includes("高度可信度: B 级") &&
  cmabProperty.includes("高度许可: CC-BY-4.0") &&
  supplementalProperty.includes("名称: 金都新城25幢") &&
  supplementalProperty.includes("补充轮廓: OSM 缺失") &&
  supplementalProperty.includes("未导出百度几何或高度") &&
  compositeProperty.includes("名称: 金都新城23幢") &&
  compositeProperty.includes("凸包近似合成") &&
  compositeProperty.includes("面积加权平均（C级") &&
  reviewCount === report.height.cmab_manual_review &&
  reviewState.open === true &&
  reviewState.count === reviewCount &&
  reviewText.includes("CMAB 候选") &&
  reviewText.includes("匹配指标: IoU") &&
  reviewProgress.startsWith(`1 / ${reviewCount}`) &&
  propertyPanel.includes("Building ID") &&
  (baiduDisabled || baiduState === "loaded") &&
  issues.length === 0;
console.log(JSON.stringify({
  ok,
  stats,
  buildingCounts,
  sourceCounts,
  cmabFromReport: report.height.cmab_ml_estimated,
  supplementalFromReport: report.height.cmab_supplemental_osm_missing,
  reviewCount,
  reviewProgress,
  reviewState: { open: reviewState.open, count: reviewState.count, decisionCount: reviewState.decisionCount },
  reviewText: reviewText.slice(0, 420),
  baiduDisabled,
  baiduState,
  baiduInitial,
  baiduSummary,
  baiduCmabOnly,
  baiduOpacity,
  baiduOutlineOnly,
  baiduRoadsOff,
  propertyPanel: propertyPanel.slice(0, 280),
  cmabProperty: cmabProperty.slice(0, 520),
  supplementalProperty: supplementalProperty.slice(0, 620),
  compositeProperty: compositeProperty.slice(0, 760),
  issues,
}, null, 2));
if (!ok) process.exit(1);
