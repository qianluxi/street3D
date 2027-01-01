// Local desktop-GPU benchmark. Run with: pnpm run benchmark:gpu
import { chromium } from "playwright";
import { execSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const url = process.argv[2] ?? "http://127.0.0.1:5425/";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reportPath = path.join(root, "reports", "performance_benchmark.json");
const launchOptions = {
  headless: true,
  args: ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=d3d11"],
};
if (process.env.CHROME_CHANNEL) launchOptions.channel = process.env.CHROME_CHANNEL;
else if (!process.env.CI) launchOptions.channel = "chrome";

const browser = await chromium.launch(launchOptions);
const browserVersion = browser.version();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const issues = [];
page.on("pageerror", (error) => issues.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") issues.push(message.text());
});
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForFunction(() => window.__wensan3d?.buildingCount > 0, undefined, { timeout: 30000 });
await page.locator('[data-render-profile="street"]').click();
await page.waitForTimeout(800);

const gpu = await page.evaluate(() => {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
  if (!gl) return { webgl: false, renderer: "unavailable", vendor: "unavailable" };
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  return {
    webgl: true,
    renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    version: gl.getParameter(gl.VERSION),
  };
});

const percentiles = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (ratio) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
  return { median: at(0.5), p95: at(0.95), p99: at(0.99) };
};

async function sample(label, durationMs = 6000, warmupMs = 1500) {
  await page.waitForTimeout(warmupMs);
  const raw = await page.evaluate((duration) => new Promise((resolve) => {
    const deltas = [];
    let first = 0;
    let previous = 0;
    const start = performance.now();
    const tick = (now) => {
      if (!first) first = now;
      if (previous) deltas.push(now - previous);
      previous = now;
      if (now - start < duration) requestAnimationFrame(tick);
      else {
        const state = window.__wensan3d.getRenderState();
        resolve({
          deltas,
          elapsedMs: previous - first,
          drawCalls: state.drawCalls,
          triangles: state.triangles,
          postFxActive: state.postFxActive,
          postFxMode: state.postFxMode,
          lodLevel: state.lodLevel,
        });
      }
    };
    requestAnimationFrame(tick);
  }), durationMs);
  const stats = percentiles(raw.deltas);
  const fps = raw.deltas.length / (raw.elapsedMs / 1000);
  const result = {
    label,
    frames: raw.deltas.length,
    elapsedMs: Math.round(raw.elapsedMs),
    medianFps: Math.round(fps * 10) / 10,
    medianFrameMs: Math.round(stats.median * 100) / 100,
    p95FrameMs: Math.round(stats.p95 * 100) / 100,
    p99FrameMs: Math.round(stats.p99 * 100) / 100,
    drawCalls: raw.drawCalls,
    triangles: raw.triangles,
    postFxActive: raw.postFxActive,
    postFxMode: raw.postFxMode,
    lodLevel: raw.lodLevel,
  };
  console.log(`${label}: ${result.medianFps} FPS, P95 ${result.p95FrameMs} ms, calls ${result.drawCalls}`);
  return result;
}

const results = {};
for (const view of ["street", "facade"]) {
  await page.locator(`button[data-view="${view}"]`).click();
  await page.waitForTimeout(900);
  await page.locator("#street-postfx").check();
  await page.waitForTimeout(500);
  results[`${view}_postfx_on`] = await sample(`${view} / postfx on`);
  await page.locator("#street-postfx").uncheck();
  await page.waitForTimeout(500);
  results[`${view}_postfx_off`] = await sample(`${view} / postfx off`);
  await page.locator("#street-postfx").check();
  await page.waitForTimeout(500);
}

await browser.close();
let revision = "unknown";
let workingTreeDirty = false;
try {
  revision = execSync("git rev-parse --short HEAD", { cwd: root, encoding: "utf8" }).trim();
  workingTreeDirty = execSync("git status --porcelain", { cwd: root, encoding: "utf8" }).trim().length > 0;
} catch {
  // Keep unknown outside a git checkout.
}
const report = {
  schema_version: 1,
  generated_at: new Date().toISOString(),
  revision,
  working_tree_dirty: workingTreeDirty,
  environment: {
    runner: "tests/performance-benchmark-runner.mjs",
    browser_channel: launchOptions.channel ?? "bundled-chromium",
    browser_version: browserVersion,
    headless: true,
    viewport: { width: 1920, height: 1080 },
    device_scale_factor: 1,
    launch_args: launchOptions.args,
    gpu,
    note: "Local machine benchmark only; not executed in GitHub Actions software rendering.",
  },
  sampling: {
    warmup_ms: 1500,
    duration_ms: 6000,
    metric: "requestAnimationFrame interval distribution during live Three.js rendering",
  },
  results,
  issues,
};
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify(report, null, 2));
process.exitCode = issues.length ? 1 : 0;
