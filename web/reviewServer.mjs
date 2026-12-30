import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const REVIEW_SCHEMA_VERSION = 2;
export const REVIEW_DECISIONS = new Set(["accepted", "rejected", "pending"]);

export class ReviewStoreError extends Error {
  constructor(code, message, status = 500) {
    super(message);
    this.name = "ReviewStoreError";
    this.code = code;
    this.status = status;
  }
}

export function compositeDecisionKey(aoiVersionId, osmFeatureId, cmabId) {
  return `${aoiVersionId}::${osmFeatureId}::${cmabId}`;
}

export function emptyReviewDocument() {
  return { schema_version: REVIEW_SCHEMA_VERSION, updated_at: null, decisions: {} };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredIdentifier(value, field) {
  if (typeof value !== "string" || !value.trim() || value.length > 300) {
    throw new ReviewStoreError("INVALID_REVIEW_DOCUMENT", `Invalid ${field}`, 500);
  }
  return value;
}

function finiteOrNull(value) {
  return value === null || value === undefined
    ? null
    : typeof value === "number" && Number.isFinite(value)
      ? value
      : null;
}

export function validateReviewDocument(document) {
  if (!isPlainObject(document)) {
    throw new ReviewStoreError("INVALID_REVIEW_SCHEMA", "Review document must be an object", 500);
  }
  if (document.schema_version === 1 && isPlainObject(document.decisions) && Object.keys(document.decisions).length === 0) {
    return emptyReviewDocument();
  }
  if (document.schema_version !== REVIEW_SCHEMA_VERSION) {
    throw new ReviewStoreError("INVALID_REVIEW_SCHEMA", `Unsupported schema_version: ${String(document.schema_version)}`, 500);
  }
  if (document.updated_at !== null && typeof document.updated_at !== "string") {
    throw new ReviewStoreError("INVALID_REVIEW_SCHEMA", "updated_at must be null or a string", 500);
  }
  if (!isPlainObject(document.decisions)) {
    throw new ReviewStoreError("INVALID_REVIEW_SCHEMA", "decisions must be an object", 500);
  }
  for (const [key, entry] of Object.entries(document.decisions)) {
    if (!isPlainObject(entry)) {
      throw new ReviewStoreError("INVALID_REVIEW_SCHEMA", `Decision ${key} must be an object`, 500);
    }
    const aoi = requiredIdentifier(entry.aoi_version_id, "aoi_version_id");
    const osm = requiredIdentifier(entry.osm_feature_id, "osm_feature_id");
    const cmab = requiredIdentifier(entry.cmab_id, "cmab_id");
    if (key !== compositeDecisionKey(aoi, osm, cmab)) {
      throw new ReviewStoreError("INVALID_REVIEW_SCHEMA", `Decision key mismatch for ${key}`, 500);
    }
    if (!REVIEW_DECISIONS.has(entry.decision)) {
      throw new ReviewStoreError("INVALID_REVIEW_SCHEMA", `Invalid decision in ${key}`, 500);
    }
    requiredIdentifier(entry.decided_at, "decided_at");
    if (entry.note !== undefined && (typeof entry.note !== "string" || entry.note.length > 500)) {
      throw new ReviewStoreError("INVALID_REVIEW_SCHEMA", `Invalid note in ${key}`, 500);
    }
  }
  return document;
}

export async function loadCandidateRegistry(registryFile) {
  let scene;
  try {
    scene = JSON.parse(await readFile(registryFile, "utf-8"));
  } catch (error) {
    throw new ReviewStoreError("CANDIDATE_REGISTRY_UNAVAILABLE", `Cannot read current review candidates: ${String(error)}`, 503);
  }
  const aoiVersionId = String(scene.aoi_version_id ?? scene.report?.route?.aoi_version_id ?? "");
  if (!aoiVersionId) {
    throw new ReviewStoreError("CANDIDATE_REGISTRY_UNAVAILABLE", "viewer_scene.json has no current aoi_version_id", 503);
  }
  const registry = new Map();
  for (const feature of scene.layers?.review_candidates ?? []) {
    const props = feature.properties ?? {};
    const osmFeatureId = String(props.osm_feature_id ?? "");
    const cmabId = String(props.cmab_id ?? "");
    if (!osmFeatureId || !cmabId) continue;
    const key = compositeDecisionKey(aoiVersionId, osmFeatureId, cmabId);
    registry.set(key, {
      aoi_version_id: aoiVersionId,
      osm_feature_id: osmFeatureId,
      cmab_id: cmabId,
      candidate_height_m: finiteOrNull(props.candidate_height_m),
      osm_height_m: finiteOrNull(props.osm_height_m),
      iou: finiteOrNull(props.iou),
      centre_distance_m: finiteOrNull(props.centre_distance_m),
    });
  }
  return { aoiVersionId, registry };
}

export class ReviewStore {
  constructor({ reviewFile, registryFile }) {
    this.reviewFile = reviewFile;
    this.registryFile = registryFile;
    this.writeQueue = Promise.resolve();
  }

  async read() {
    let text;
    try {
      text = await readFile(this.reviewFile, "utf-8");
    } catch (error) {
      if (error?.code === "ENOENT") return emptyReviewDocument();
      throw new ReviewStoreError("REVIEW_FILE_READ_FAILED", `Cannot read review file: ${String(error)}`, 500);
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new ReviewStoreError("CORRUPT_REVIEW_JSON", `Review file is not valid JSON: ${String(error)}`, 500);
    }
    return validateReviewDocument(parsed);
  }

  async currentCandidate(input) {
    const { aoiVersionId, registry } = await loadCandidateRegistry(this.registryFile);
    const aoi = String(input?.aoi_version_id ?? "");
    const osm = String(input?.osm_feature_id ?? "");
    const cmab = String(input?.cmab_id ?? "");
    if (!aoi || !osm || !cmab) {
      throw new ReviewStoreError("INVALID_REVIEW_PAYLOAD", "aoi_version_id, osm_feature_id and cmab_id are required", 400);
    }
    if (aoi !== aoiVersionId) {
      throw new ReviewStoreError("AOI_VERSION_MISMATCH", "Review decision targets a different AOI version", 409);
    }
    const key = compositeDecisionKey(aoi, osm, cmab);
    const candidate = registry.get(key);
    if (!candidate) {
      throw new ReviewStoreError("CANDIDATE_NOT_CURRENT", "The OSM feature and CMAB ID pair is not a current review candidate", 422);
    }
    return { key, candidate };
  }

  async writeAtomic(document) {
    validateReviewDocument(document);
    await mkdir(path.dirname(this.reviewFile), { recursive: true });
    const temporary = path.join(
      path.dirname(this.reviewFile),
      `.${path.basename(this.reviewFile)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`,
    );
    await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf-8", flag: "wx" });
    try {
      await rename(temporary, this.reviewFile);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }

  async applyDecision(input) {
    const task = this.writeQueue.then(async () => {
      const { key, candidate } = await this.currentCandidate(input);
      const decision = String(input?.decision ?? "");
      if (!REVIEW_DECISIONS.has(decision)) {
        throw new ReviewStoreError("INVALID_REVIEW_DECISION", "decision must be accepted, rejected or pending", 400);
      }
      const note = input?.note === undefined ? "" : String(input.note);
      if (note.length > 500) {
        throw new ReviewStoreError("INVALID_REVIEW_PAYLOAD", "note must be at most 500 characters", 400);
      }
      const document = await this.read();
      const decidedAt = new Date().toISOString();
      document.schema_version = REVIEW_SCHEMA_VERSION;
      document.updated_at = decidedAt;
      document.decisions[key] = {
        ...candidate,
        decision,
        decided_at: decidedAt,
        note,
      };
      await this.writeAtomic(document);
      return { document, decision: document.decisions[key] };
    });
    this.writeQueue = task.then(() => undefined, () => undefined);
    return task;
  }
}

function sendJson(response, status, payload) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(payload));
}

export function createReviewMiddleware({ store }) {
  return (request, response, next = () => undefined) => {
    const pathname = String(request.url ?? "").split("?")[0];
    if (pathname !== "/__wensan_review") return next();
    if (request.method === "GET") {
      void store.read()
        .then((document) => sendJson(response, 200, { ok: true, document }))
        .catch((error) => sendJson(response, error.status ?? 500, { ok: false, error: { code: error.code ?? "REVIEW_READ_FAILED", message: error.message } }));
      return;
    }
    if (request.method !== "POST") {
      sendJson(response, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "Only GET and POST are supported" } });
      return;
    }
    const chunks = [];
    let bytes = 0;
    request.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes <= 1024 * 1024) chunks.push(chunk);
    });
    request.on("end", () => {
      void (async () => {
        if (bytes > 1024 * 1024) {
          throw new ReviewStoreError("PAYLOAD_TOO_LARGE", "Review payload exceeds 1 MiB", 413);
        }
        let input;
        try {
          input = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
        } catch (error) {
          throw new ReviewStoreError("INVALID_JSON", `Request body is not valid JSON: ${String(error)}`, 400);
        }
        const result = await store.applyDecision(input);
        sendJson(response, 200, { ok: true, ...result });
      })().catch((error) => {
        sendJson(response, error.status ?? 500, { ok: false, error: { code: error.code ?? "REVIEW_WRITE_FAILED", message: error.message } });
      });
    });
  };
}
