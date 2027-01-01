// Local-only persistence for the facade evidence alignment tool. Records are keyed by
// evidence binding_id and never modify the authoritative facade_evidence manifest or photos.
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

const ALLOWED_ALIGNMENT_KEYS = new Set([
  "flip_u",
  "flip_v",
  "photo_rotation_deg",
  "photo_scale_u",
  "photo_scale_v",
  "photo_offset_u",
  "photo_offset_v",
  "wall_trim_u0",
  "wall_trim_u1",
  "wall_trim_v0",
  "wall_trim_v1",
  "outward_offset_m",
]);

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function sanitizeAlignment(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("alignment must be an object");
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!ALLOWED_ALIGNMENT_KEYS.has(key)) continue;
    if (key === "flip_u" || key === "flip_v") out[key] = Boolean(value);
    else {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) throw new Error(`alignment.${key} must be finite`);
      const range = key === "photo_rotation_deg" ? [-180, 180]
        : key === "outward_offset_m" ? [-0.2, 1.5]
          : key.startsWith("photo_scale") ? [0.1, 4]
            : key.startsWith("photo_offset") ? [-2, 2]
              : [0, 1];
      out[key] = clamp(numeric, range[0], range[1]);
    }
  }
  const u0 = clamp(Number(out.wall_trim_u0 ?? 0), 0, 0.95);
  const u1 = clamp(Number(out.wall_trim_u1 ?? 1), u0 + 0.01, 1);
  const v0 = clamp(Number(out.wall_trim_v0 ?? 0), 0, 0.95);
  const v1 = clamp(Number(out.wall_trim_v1 ?? 1), v0 + 0.01, 1);
  out.wall_trim_u0 = u0;
  out.wall_trim_u1 = u1;
  out.wall_trim_v0 = v0;
  out.wall_trim_v1 = v1;
  return out;
}

export class LocalAlignmentStore {
  constructor({ file }) {
    this.file = path.resolve(file);
    this._tail = Promise.resolve();
  }

  async read() {
    try {
      const raw = await readFile(this.file, "utf-8");
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || parsed.schema_version !== 1 || typeof parsed.alignments !== "object") {
        throw new Error("invalid local alignment document schema");
      }
      return parsed;
    } catch (error) {
      if (error && error.code === "ENOENT") {
        return { schema_version: 1, updated_at: null, alignments: {} };
      }
      throw error;
    }
  }

  update(bindingId, payload) {
    this._tail = this._tail.catch(() => {}).then(() => this._update(bindingId, payload));
    return this._tail;
  }

  async _update(bindingId, payload) {
    if (!bindingId || typeof bindingId !== "string" || bindingId.length > 200) {
      throw new Error("binding_id is required");
    }
    const buildingId = String(payload?.building_id ?? "").trim();
    const facadeKey = String(payload?.facade_key ?? "").trim();
    if (!buildingId || buildingId.length > 200) throw new Error("building_id is required");
    if (!facadeKey || facadeKey.length > 80) throw new Error("facade_key is required");
    const partIndex = Number.isInteger(payload?.part_index) ? Math.max(0, payload.part_index) : 0;
    const alignment = sanitizeAlignment(payload?.alignment ?? {});
    const document = await this.read();
    const record = {
      binding_id: bindingId,
      item_index: Number.isInteger(payload?.item_index) ? payload.item_index : null,
      building_id: buildingId,
      facade_key: facadeKey,
      part_index: partIndex,
      alignment,
      updated_at: new Date().toISOString(),
    };
    document.schema_version = 1;
    document.updated_at = record.updated_at;
    document.alignments = { ...document.alignments, [bindingId]: record };
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf-8");
    try {
      await rename(temporary, this.file);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
    return record;
  }
}

function readJsonBody(request, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}"));
      } catch {
        reject(new Error("request body must be valid JSON"));
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, status, payload) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(payload));
}

export function createAlignmentMiddleware({ store }) {
  return async function alignmentMiddleware(request, response, next) {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/__wensan_local_alignments" && request.method === "GET") {
      try {
        sendJson(response, 200, await store.read());
      } catch (error) {
        sendJson(response, 500, { ok: false, error: String(error?.message ?? error) });
      }
      return;
    }
    if (pathname === "/__wensan_local_alignment" && request.method === "POST") {
      try {
        const body = await readJsonBody(request);
        const record = await store.update(body.binding_id, body);
        sendJson(response, 200, { ok: true, record, document: await store.read() });
      } catch (error) {
        sendJson(response, 400, { ok: false, error: String(error?.message ?? error) });
      }
      return;
    }
    next();
  };
}
