import test from "node:test";
import assert from "node:assert/strict";
import { DataTexture, Group } from "three";
import { createAssetCache } from "racco-3d-engine/assets";
import { createChunkStream } from "racco-3d-engine/chunks";

test("budget evicts idle textures before shared leases and reports pinned bytes", () => {
  const disposed = [], pressure = [];
  const cache = createAssetCache({ budget: 8, onPressure: event => pressure.push(event.bytes) });
  function acquire(key) {
    return cache.acquire(key, () => {
      const texture = new DataTexture(new Uint8Array(4), 1, 1);
      texture.addEventListener("dispose", () => disposed.push(key));
      return texture;
    });
  }
  const a = acquire("a"), shared = acquire("a");
  a.release();
  acquire("b").release();
  const c = acquire("c"), d = acquire("d");
  assert.deepEqual(disposed, ["b"]);
  assert.deepEqual(pressure, [12]);
  shared.release();
  cache.dispose();
  c.release();
  d.release();
  assert.equal(cache.bytes, 0);
});

test("a late chunk cannot replace its successor after returning to the same cell", async () => {
  const root = new Group(), pending = [], released = [];
  const stream = createChunkStream({
    root, size: 10, loadRadius: 0, unloadRadius: 1, yieldFrame: () => {},
    load(x, z, signal) {
      return new Promise(resolve => pending.push({ signal, resolve }));
    }
  });
  stream.update(0, 0);
  stream.update(25, 0);
  stream.update(0, 0);
  assert.ok(pending[0].signal.aborted);
  for (const [id, item] of pending.entries())
    item.resolve({ object: new Group(), dispose: () => released.push(id) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(released, [0, 1]);
  assert.equal(root.children.length, 1);
  stream.dispose();
  assert.deepEqual(released, [0, 1, 2]);
  assert.equal(root.children.length, 0);
});
