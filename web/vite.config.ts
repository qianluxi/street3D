import { defineConfig } from "vite";
import path from "node:path";
import { createReviewMiddleware, ReviewStore } from "./reviewServer.mjs";
import { createAlignmentMiddleware, LocalAlignmentStore } from "./alignmentServer.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const defaultReviewFile = path.join(projectRoot, "data", "review", "cmab_review_decisions.json");
const defaultRegistryFile = path.join(projectRoot, "web", "public", "data", "viewer_scene.json");
const reviewFile = process.env.WENSAN_REVIEW_FILE ? path.resolve(process.env.WENSAN_REVIEW_FILE) : defaultReviewFile;
const alignmentFile = process.env.WENSAN_LOCAL_ALIGNMENT_FILE
  ? path.resolve(process.env.WENSAN_LOCAL_ALIGNMENT_FILE)
  : path.join(projectRoot, "data", "facade_evidence", "local_alignments.json");
const registryFile = process.env.WENSAN_REVIEW_REGISTRY_FILE
  ? path.resolve(process.env.WENSAN_REVIEW_REGISTRY_FILE)
  : defaultRegistryFile;

function reviewApi() {
  const store = new ReviewStore({ reviewFile, registryFile });
  const middleware = createReviewMiddleware({ store });
  return {
    name: "wensan-review-api",
    configureServer(server: any) { server.middlewares.use(middleware); },
    configurePreviewServer(server: any) { server.middlewares.use(middleware); },
  };
}

function alignmentApi() {
  const store = new LocalAlignmentStore({ file: alignmentFile });
  const middleware = createAlignmentMiddleware({ store });
  return {
    name: "wensan-local-alignment-api",
    configureServer(server: any) { server.middlewares.use(middleware); },
    configurePreviewServer(server: any) { server.middlewares.use(middleware); },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  envDir: path.resolve(import.meta.dirname, ".."),
  publicDir: "public",
  server: { host: "127.0.0.1", port: 5425, strictPort: true },
  build: { outDir: "dist", emptyOutDir: true },
  plugins: [reviewApi(), alignmentApi()],
});
