// Starts an isolated production preview with a throw-away review file, runs the browser
// smoke test, and shuts the server down. No tracked audit data is modified.
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDir = await mkdtemp(path.join(os.tmpdir(), "wensan-browser-smoke-"));
const reviewFile = path.join(tempDir, "cmab_review_decisions.json");

const port = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const address = probe.address();
    const selected = typeof address === "object" && address ? address.port : 0;
    probe.close((error) => (error ? reject(error) : resolve(selected)));
  });
});

const viteBin = path.join(root, "node_modules", "vite", "bin", "vite.js");
const server = spawn(
  process.execPath,
  [viteBin, "preview", "--config", path.join(root, "web", "vite.config.ts"), "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
  {
    cwd: root,
    env: { ...process.env, WENSAN_REVIEW_FILE: reviewFile },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let serverLog = "";
server.stdout.on("data", (chunk) => { serverLog += chunk.toString(); });
server.stderr.on("data", (chunk) => { serverLog += chunk.toString(); });

const url = `http://127.0.0.1:${port}/`;
let ready = false;
for (let attempt = 0; attempt < 60; attempt += 1) {
  if (server.exitCode !== null) break;
  try {
    const response = await fetch(url);
    if (response.ok) { ready = true; break; }
  } catch {
    // Preview server is still starting.
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

let exitCode = 1;
try {
  if (!ready) throw new Error(`Preview server did not start.\n${serverLog}`);
  exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, "tests", "frontend-smoke.mjs"), url], {
      cwd: root,
      env: { ...process.env, WENSAN_REVIEW_FILE: reviewFile },
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
} finally {
  if (server.exitCode === null) {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      server.kill("SIGTERM");
    }
  }
  await rm(tempDir, { recursive: true, force: true });
}
process.exitCode = exitCode;
