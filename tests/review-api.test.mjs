import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import {
  compositeDecisionKey,
  createReviewMiddleware,
  ReviewStore,
  ReviewStoreError,
  validateReviewDocument,
} from "../web/reviewServer.mjs";

function candidate(osmFeatureId, cmabId, height = 10.5) {
  return {
    type: "Feature",
    properties: {
      osm_feature_id: osmFeatureId,
      cmab_id: cmabId,
      candidate_height_m: height,
      osm_height_m: null,
      iou: 0.52,
      centre_distance_m: 3.2,
    },
    geometry: { type: "Polygon", coordinates: [] },
  };
}

function sceneDocument(aoiVersionId, candidates) {
  return {
    aoi_version_id: aoiVersionId,
    layers: { review_candidates: candidates },
    report: { route: { aoi_version_id: aoiVersionId } },
  };
}

async function startServer(store) {
  const middleware = createReviewMiddleware({ store });
  const server = http.createServer((request, response) => middleware(request, response));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

async function api(baseUrl, method, body) {
  const response = await fetch(`${baseUrl}/__wensan_review`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, payload: await response.json() };
}

function decisionBody(aoiVersionId, osmFeatureId, cmabId, decision, note = "") {
  return {
    aoi_version_id: aoiVersionId,
    osm_feature_id: osmFeatureId,
    cmab_id: cmabId,
    decision,
    note,
    candidate_height_m: 999,
  };
}

test("review API persists, validates, serializes and isolates historical decisions", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wensan-review-test-"));
  const registryFile = path.join(root, "viewer_scene.json");
  const reviewDir = path.join(root, "review");
  const reviewFile = path.join(reviewDir, "decisions.json");
  const currentAoi = "aoi-current";
  const candidates = Array.from({ length: 23 }, (_, index) => candidate(`osm-${index}`, `cmab-${index}`, 10 + index));
  await writeFile(registryFile, JSON.stringify(sceneDocument(currentAoi, candidates)), "utf-8");
  const store = new ReviewStore({ reviewFile, registryFile });
  const server = await startServer(store);
  try {
    await t.test("ENOENT returns an empty v2 document", async () => {
      const { status, payload } = await api(server.baseUrl, "GET");
      assert.equal(status, 200);
      assert.deepEqual(payload.document, { schema_version: 2, updated_at: null, decisions: {} });
    });

    await t.test("accept, reject and pending decisions persist with composite keys", async () => {
      for (const [index, decision] of ["accepted", "rejected", "pending"].entries()) {
        const result = await api(
          server.baseUrl,
          "POST",
          decisionBody(currentAoi, `osm-${index}`, `cmab-${index}`, decision, `note-${index}`),
        );
        assert.equal(result.status, 200);
        const key = compositeDecisionKey(currentAoi, `osm-${index}`, `cmab-${index}`);
        assert.equal(result.payload.document.decisions[key].decision, decision);
        assert.equal(result.payload.document.decisions[key].candidate_height_m, 10 + index);
      }
      const onDisk = JSON.parse(await readFile(reviewFile, "utf-8"));
      assert.equal(onDisk.schema_version, 2);
      assert.equal(Object.keys(onDisk.decisions).length, 3);
    });

    await t.test("invalid CMAB ID, AOI version, decision and oversized note are rejected", async () => {
      const invalidCmab = await api(server.baseUrl, "POST", decisionBody(currentAoi, "osm-0", "cmab-wrong", "accepted"));
      assert.equal(invalidCmab.status, 422);
      assert.equal(invalidCmab.payload.error.code, "CANDIDATE_NOT_CURRENT");
      const wrongAoi = await api(server.baseUrl, "POST", decisionBody("aoi-other", "osm-0", "cmab-0", "accepted"));
      assert.equal(wrongAoi.status, 409);
      assert.equal(wrongAoi.payload.error.code, "AOI_VERSION_MISMATCH");
      const invalidDecision = await api(server.baseUrl, "POST", decisionBody(currentAoi, "osm-0", "cmab-0", "maybe"));
      assert.equal(invalidDecision.status, 400);
      assert.equal(invalidDecision.payload.error.code, "INVALID_REVIEW_DECISION");
      const longNote = await api(server.baseUrl, "POST", decisionBody(currentAoi, "osm-0", "cmab-0", "pending", "x".repeat(501)));
      assert.equal(longNote.status, 400);
      const unchanged = await api(server.baseUrl, "GET");
      assert.equal(Object.keys(unchanged.payload.document.decisions).length, 3);
    });

    await t.test("duplicate write updates the same composite identity", async () => {
      const key = compositeDecisionKey(currentAoi, "osm-0", "cmab-0");
      const result = await api(server.baseUrl, "POST", decisionBody(currentAoi, "osm-0", "cmab-0", "rejected", "updated"));
      assert.equal(result.status, 200);
      assert.equal(Object.keys(result.payload.document.decisions).length, 3);
      assert.equal(result.payload.document.decisions[key].decision, "rejected");
      assert.equal(result.payload.document.decisions[key].note, "updated");
    });

    await t.test("concurrent writes are serialized with unique temporary files", async () => {
      const writes = Array.from({ length: 20 }, (_, offset) => {
        const index = offset + 3;
        return api(server.baseUrl, "POST", decisionBody(currentAoi, `osm-${index}`, `cmab-${index}`, "pending", `parallel-${index}`));
      });
      const results = await Promise.all(writes);
      assert.ok(results.every((result) => result.status === 200));
      const final = await api(server.baseUrl, "GET");
      assert.equal(Object.keys(final.payload.document.decisions).length, 23);
      for (let index = 3; index < 23; index += 1) {
        const key = compositeDecisionKey(currentAoi, `osm-${index}`, `cmab-${index}`);
        assert.equal(final.payload.document.decisions[key].note, `parallel-${index}`);
      }
      const leftovers = (await readdir(reviewDir)).filter((name) => name.endsWith(".tmp"));
      assert.deepEqual(leftovers, []);
    });

    await t.test("history decision does not attach to same OSM with a new CMAB ID", async () => {
      const oldKey = compositeDecisionKey(currentAoi, "osm-0", "cmab-0");
      const newAoi = "aoi-next";
      await writeFile(
        registryFile,
        JSON.stringify(sceneDocument(newAoi, [candidate("osm-0", "cmab-new", 20.25), candidate("osm-1", "cmab-1", 11)])),
        "utf-8",
      );
      const before = await api(server.baseUrl, "GET");
      assert.equal(before.payload.document.decisions[oldKey].decision, "rejected");
      assert.equal(before.payload.document.decisions[compositeDecisionKey(newAoi, "osm-0", "cmab-new")], undefined);
      const oldTupleRejected = await api(server.baseUrl, "POST", decisionBody(newAoi, "osm-0", "cmab-0", "accepted"));
      assert.equal(oldTupleRejected.status, 422);
      const newDecision = await api(server.baseUrl, "POST", decisionBody(newAoi, "osm-0", "cmab-new", "pending"));
      assert.equal(newDecision.status, 200);
      assert.equal(newDecision.payload.decision.cmab_id, "cmab-new");
      assert.equal(newDecision.payload.document.decisions[oldKey].decision, "rejected");
    });
  } finally {
    await server.close();
  }

  await t.test("corrupt JSON and invalid schema fail explicitly without overwriting the file", async () => {
    const corruptDir = path.join(root, "corrupt");
    const corruptFile = path.join(corruptDir, "decisions.json");
    const corruptRegistry = path.join(root, "corrupt-registry.json");
    await mkdir(corruptDir, { recursive: true });
    await writeFile(corruptRegistry, JSON.stringify(sceneDocument("aoi-c", [candidate("osm-c", "cmab-c")])), "utf-8");
    await writeFile(corruptFile, "{ definitely not json", { encoding: "utf-8", flag: "wx" });
    const corruptStore = new ReviewStore({ reviewFile: corruptFile, registryFile: corruptRegistry });
    await assert.rejects(() => corruptStore.read(), (error) => error instanceof ReviewStoreError && error.code === "CORRUPT_REVIEW_JSON");
    await assert.rejects(
      () => corruptStore.applyDecision(decisionBody("aoi-c", "osm-c", "cmab-c", "accepted")),
      (error) => error instanceof ReviewStoreError && error.code === "CORRUPT_REVIEW_JSON",
    );
    assert.equal(await readFile(corruptFile, "utf-8"), "{ definitely not json");

    const invalidSchemaFile = path.join(corruptDir, "invalid-schema.json");
    await writeFile(invalidSchemaFile, JSON.stringify({ schema_version: 99, updated_at: null, decisions: {} }), "utf-8");
    const invalidStore = new ReviewStore({ reviewFile: invalidSchemaFile, registryFile: corruptRegistry });
    await assert.rejects(() => invalidStore.read(), (error) => error instanceof ReviewStoreError && error.code === "INVALID_REVIEW_SCHEMA");
  });

  await t.test("document schema validation rejects mismatched keys", () => {
    assert.throws(
      () => validateReviewDocument({
        schema_version: 2,
        updated_at: "2026-01-01T00:00:00Z",
        decisions: {
          "wrong-key": {
            aoi_version_id: "aoi-a",
            osm_feature_id: "osm-a",
            cmab_id: "cmab-a",
            decision: "accepted",
            decided_at: "2026-01-01T00:00:00Z",
            note: "",
          },
        },
      }),
      (error) => error instanceof ReviewStoreError && error.code === "INVALID_REVIEW_SCHEMA",
    );
  });

  await rm(root, { recursive: true, force: true });
});
