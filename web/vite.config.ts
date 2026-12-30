import { defineConfig } from "vite";
import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

const projectRoot = path.resolve(import.meta.dirname, "..");
const reviewFile = path.join(projectRoot, "data", "review", "cmab_review_decisions.json");

type ReviewDocument = {
  schema_version: number;
  updated_at: string | null;
  decisions: Record<string, Record<string, unknown>>;
};

async function readReviewDocument(): Promise<ReviewDocument> {
  try {
    return JSON.parse(await readFile(reviewFile, "utf-8")) as ReviewDocument;
  } catch {
    return { schema_version: 1, updated_at: null, decisions: {} };
  }
}

async function writeReviewDocument(document: ReviewDocument): Promise<void> {
  await mkdir(path.dirname(reviewFile), { recursive: true });
  const temporary = `${reviewFile}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf-8");
  await rename(temporary, reviewFile);
}

function reviewApi() {
  const middleware = (request: any, response: any, next: () => void): void => {
    const pathname = String(request.url ?? "").split("?")[0];
    if (pathname !== "/__wensan_review") return next();
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    if (request.method === "GET") {
      void readReviewDocument().then((document) => response.end(JSON.stringify(document))).catch((error) => {
        response.statusCode = 500;
        response.end(JSON.stringify({ error: String(error) }));
      });
      return;
    }
    if (request.method !== "POST") {
      response.statusCode = 405;
      response.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    request.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= 1024 * 1024) chunks.push(chunk);
    });
    request.on("end", () => {
      void (async () => {
        if (bytes > 1024 * 1024) throw new Error("payload_too_large");
        const incoming = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
        const allowed = new Set(["accepted", "rejected", "pending"]);
        const osmFeatureId = String(incoming.osm_feature_id ?? "");
        const cmabId = String(incoming.cmab_id ?? "");
        const decision = String(incoming.decision ?? "");
        if (!osmFeatureId || !cmabId || !allowed.has(decision)) throw new Error("invalid_review_decision");
        const document = await readReviewDocument();
        document.schema_version = 1;
        document.updated_at = new Date().toISOString();
        document.decisions[osmFeatureId] = {
          osm_feature_id: osmFeatureId,
          cmab_id: cmabId,
          decision,
          decided_at: document.updated_at,
          candidate_height_m: incoming.candidate_height_m ?? null,
          osm_height_m: incoming.osm_height_m ?? null,
          iou: incoming.iou ?? null,
          centre_distance_m: incoming.centre_distance_m ?? null,
          note: typeof incoming.note === "string" ? incoming.note.slice(0, 500) : "",
        };
        await writeReviewDocument(document);
        response.end(JSON.stringify({ ok: true, document }));
      })().catch((error) => {
        response.statusCode = 400;
        response.end(JSON.stringify({ error: String(error) }));
      });
    });
  };
  return {
    name: "wensan-review-api",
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
  plugins: [reviewApi()],
});
