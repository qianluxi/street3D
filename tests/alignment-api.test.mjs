import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { LocalAlignmentStore, createAlignmentMiddleware } from "../web/alignmentServer.mjs";

async function withStore(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wensan-alignment-"));
  try {
    const file = path.join(dir, "local_alignments.json");
    return await fn(new LocalAlignmentStore({ file }), file, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("ENOENT returns an empty local alignment document", async () => {
  await withStore(async (store) => {
    const doc = await store.read();
    assert.deepEqual(doc, { schema_version: 1, updated_at: null, alignments: {} });
  });
});

test("alignment update persists, clamps ranges and keeps trim ordering", async () => {
  await withStore(async (store, file) => {
    const record = await store.update("local_test_binding_06", {
      item_index: 6,
      building_id: "osm_building_way_29174768",
      facade_key: "front",
      part_index: 0,
      alignment: {
        flip_u: true,
        photo_rotation_deg: 999,
        photo_scale_u: 99,
        photo_offset_u: -99,
        wall_trim_u0: 0.98,
        wall_trim_u1: 0.1,
        wall_trim_v0: 0.4,
        wall_trim_v1: 0.2,
        outward_offset_m: 9,
        unknown_key: 123,
      },
    });
    assert.equal(record.binding_id, "local_test_binding_06");
    assert.equal(record.alignment.flip_u, true);
    assert.equal(record.alignment.photo_rotation_deg, 180);
    assert.equal(record.alignment.photo_scale_u, 4);
    assert.equal(record.alignment.photo_offset_u, -2);
    assert.equal(record.alignment.outward_offset_m, 1.5);
    assert.ok(record.alignment.wall_trim_u1 >= record.alignment.wall_trim_u0 + 0.01 - 1e-9);
    assert.ok(record.alignment.wall_trim_v1 >= record.alignment.wall_trim_v0 + 0.01 - 1e-9);
    assert.equal("unknown_key" in record.alignment, false);
    const persisted = JSON.parse(await readFile(file, "utf-8"));
    assert.equal(persisted.alignments.local_test_binding_06.building_id, "osm_building_way_29174768");
  });
});

test("concurrent alignment writes are serialized without losing records", async () => {
  await withStore(async (store) => {
    await Promise.all(
      Array.from({ length: 12 }, (_, index) => store.update(`binding_${index}`, {
        building_id: `building_${index}`,
        facade_key: index % 2 ? "rear" : "front",
        alignment: { photo_offset_u: index / 20 },
      })),
    );
    const doc = await store.read();
    assert.equal(Object.keys(doc.alignments).length, 12);
    for (let index = 0; index < 12; index++) {
      assert.equal(doc.alignments[`binding_${index}`].building_id, `building_${index}`);
    }
  });
});

test("corrupt alignment JSON fails explicitly and is not overwritten", async () => {
  await withStore(async (store, file) => {
    await writeFile(file, "{broken json", "utf-8");
    await assert.rejects(() => store.read(), /JSON|Unexpected|property/i);
    await assert.rejects(
      () => store.update("x", { building_id: "b", facade_key: "front", alignment: {} }),
      /JSON|Unexpected|property/i,
    );
    assert.equal(await readFile(file, "utf-8"), "{broken json");
  });
});

test("HTTP middleware serves GET and validates POST alignment requests", async () => {
  await withStore(async (store, _file, dir) => {
    const server = http.createServer(createAlignmentMiddleware({ store }));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      const base = `http://127.0.0.1:${address.port}`;
      const empty = await fetch(`${base}/__wensan_local_alignments`).then((r) => r.json());
      assert.deepEqual(empty.alignments, {});
      const invalid = await fetch(`${base}/__wensan_local_alignment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ binding_id: "", building_id: "", facade_key: "" }),
      });
      assert.equal(invalid.status, 400);
      const valid = await fetch(`${base}/__wensan_local_alignment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          binding_id: "binding_http",
          building_id: "osm_building_way_29174235",
          facade_key: "front",
          alignment: { flip_u: true, photo_offset_u: 0.25, outward_offset_m: 0.18 },
        }),
      });
      assert.equal(valid.status, 200);
      const payload = await valid.json();
      assert.equal(payload.ok, true);
      assert.equal(payload.record.alignment.flip_u, true);
      const after = await fetch(`${base}/__wensan_local_alignments`).then((r) => r.json());
      assert.equal(after.alignments.binding_http.building_id, "osm_building_way_29174235");
      assert.ok(await readFile(path.join(dir, "local_alignments.json"), "utf-8"));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
