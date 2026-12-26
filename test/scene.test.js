import test from "node:test";
import assert from "node:assert/strict";
import { DataTexture, Group } from "three";
import { createAssetCache } from "racco-3d-engine/assets";
import { createChunkWorker } from "racco-3d-engine/worker";
import { createChunkStream, createRangeStream, createFrameQueue } from "racco-3d-engine/chunks";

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

const settle = () => new Promise(resolve => setImmediate(resolve));

test("named ranges reprioritize under independent load and decode limits, and discard obsolete generations", async () => {
  const loads = [], decodes = [], mounted = [], freed = [], late = [];
  let time = 0;
  const stream = createRangeStream({
    downloads: 2, decodes: 1, now: () => time, onLate: id => late.push(id),
    load: (id, signal) => new Promise(resolve => loads.push({ id, signal, resolve })),
    decode: raw => new Promise(resolve => decodes.push(() => resolve(raw))),
    mount: raw => mounted.push(raw.name)
  });
  const a = { id: "a" }, b = { id: "b" }, c = { id: "c", priority: 3 }, d = { id: "d", priority: 4 };
  const raw = name => ({ name, dispose() { freed.push(name); } });
  stream.update([a, b, c, d, a]);
  assert.deepEqual(loads.map(job => job.id), ["a", "b"]);
  stream.update([b, c, d], ["unseen"]);
  assert.ok(loads[0].signal.aborted);
  stream.update([{ ...a, priority: 0, deadline: 2 }, b, c, d]);
  loads[1].resolve(raw("b"));
  await settle();
  assert.equal(loads[2].id, "a");
  time = 3;
  loads[2].resolve(raw("new"));
  loads[0].resolve(raw("old"));
  await settle();
  assert.deepEqual(late, ["a"]);
  assert.deepEqual(freed, ["old"]);
  assert.equal(decodes.length, 1);
  decodes[0]();
  await settle();
  decodes[1]();
  await settle();
  assert.deepEqual(mounted, ["b", "new"]);
  stream.update([], ["a"]);
  stream.dispose();
  assert.deepEqual(freed, ["old", "b", "new"]);
});

test("frame queue enforces byte and clock limits across pause and slow presentations", () => {
  let time = 0;
  const order = [], samples = [];
  const queue = createFrameQueue({ now: () => time, gpuBytes: 4, onSample: s => samples.push(s) });
  for (const [id, priority, deadline] of [["far", 4], ["near", 1, 140], ["next", 1, 120]])
    queue.enqueue({ id, priority, deadline, bytes: 4, run() { order.push(id); } });
  queue.pause();
  queue.tick();
  assert.deepEqual(order, []);
  queue.resume();
  queue.tick();
  queue.tick({ slow: true });
  queue.tick({ slow: true });
  assert.deepEqual(order, ["next", "near"]);
  queue.enqueue({ id: "now", priority: 0, run() { time += 1.2; } });
  queue.tick();
  assert.ok(samples.at(-1).overrun);
  assert.equal(queue.pending, 1);
  queue.tick();
  assert.deepEqual(order, ["next", "near", "far"]);
  assert.ok(samples.every(s => s.bytes <= 4));
  queue.dispose();
});

test("chunk worker fallback never reuses a borrowed view and drains after cancellation", async () => {
  let starts = 0;
  const owner = createChunkWorker({ bytes: 8, create() { starts++; throw Error("unsupported"); },
    fallback(input, buffer) { new Int32Array(buffer)[0] = input; } });
  assert.equal(starts, 0);
  const [a, b] = await Promise.all([owner.run("a", 21), owner.run("b", 42)]);
  const later = owner.run("c", 84);
  assert.equal(starts, 1);
  owner.pause();
  await assert.rejects(later, { name: "AbortError" });
  assert.equal(new Int32Array(a.buffer)[0], 21);
  assert.equal(new Int32Array(b.buffer)[0], 42);
  a.release();
  a.release();
  b.release();
  await owner.drain();
  owner.dispose();
});

test("asset reservations share one request and discard a late result after final cancellation", async () => {
  const cache = createAssetCache({ budget: 8 });
  const pending = [], released = [];
  const create = signal => new Promise(resolve => pending.push({ signal, resolve }));
  const first = new AbortController();
  const a = cache.acquireAsync("a", create, { signal: first.signal, reserve: 8 });
  const b = cache.acquireAsync("a", create);
  assert.equal(cache.usage().pendingBytes, 8);
  first.abort();
  await assert.rejects(a, { name: "AbortError" });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].signal.aborted, false);
  pending[0].resolve(new Uint8Array(8));
  const lease = await b;
  assert.equal(cache.usage().activeBytes, 8);
  await assert.rejects(cache.acquireAsync("c", create, { priority: 4, reserve: 1 }), { name: "QuotaExceededError" });
  lease.release();
  lease.release();
  const c = cache.acquireAsync("c", create);
  cache.dispose();
  await assert.rejects(c, { name: "AbortError" });
  assert.ok(pending[1].signal.aborted);
  pending[1].resolve({ dispose() { released.push("c"); } });
  await settle();
  assert.deepEqual(released, ["c"]);
  assert.deepEqual(cache.usage(), { activeBytes: 0, idleBytes: 0, pendingBytes: 0, pending: 0 });
});
