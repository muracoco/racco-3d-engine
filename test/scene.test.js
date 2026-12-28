import test from "node:test";
import assert from "node:assert/strict";
import { DataTexture, Group, RenderTarget, Vector3, Vector4 } from "three";
import { NodeMaterial, QuadMesh } from "three/webgpu";
import { uniform } from "three/tsl";
import { createWaterFlight } from "racco-3d-engine/fx/fluid";
import { createAssetCache } from "racco-3d-engine/assets";
import { createChunkWorker } from "racco-3d-engine/worker";
import { createChunkStream, createRangeStream, createFrameQueue } from "racco-3d-engine/chunks";
import { compileTargets, prepareVariants, submitProbe } from "racco-3d-engine/precompile";

test("a prepared water flight owns only its requested empty batch and reuses it for live shots", () => {
  const root = new Group(), clock = uniform(2);
  const water = createWaterFlight(root, 4, clock);
  water.prepare("bubble");
  const prepared = root.children.slice();
  assert.equal(prepared.filter(mesh => mesh.name.startsWith("water-flight-")).length, 1);
  assert.ok(prepared.every(mesh => mesh.geometry.instanceCount === 0));
  assert.equal(clock.value, 2);
  water.reset();
  water.begin(0, false);
  const shot = { element: "bubble", position: new Vector3(), velocity: new Vector3(0, 0, -3) };
  water.add(shot, { seed: 1 }, .2, 0, 1, false);
  water.prepare("bubble");
  water.flush();
  assert.deepEqual(root.children, prepared);
  assert.equal(root.getObjectByName("water-flight-bubble").geometry.instanceCount, 6);
  water.dispose();
  assert.equal(root.children.length, 0);
});

test("cold screen compilation keeps the real quad shader bound until cancellation drains", async () => {
  const barrier = Promise.withResolvers(), controller = new AbortController();
  const quad = new QuadMesh(new NodeMaterial()), initial = quad.material.vertexNode;
  let expected, released = false;
  quad.render({ render() { expected = quad.material.vertexNode; } });
  assert.notEqual(expected, initial);
  let target = "cube", face = 2, mip = 1, mrt = "old";
  const renderer = {
    getRenderTarget: () => target, getActiveCubeFace: () => face, getActiveMipmapLevel: () => mip,
    setRenderTarget(t, f = 0, m = 0) { target = t; face = f; mip = m; },
    getMRT: () => mrt, setMRT(value) { mrt = value; },
    async compileAsync(scene, camera) {
      await barrier.promise;
      assert.equal(camera, quad.camera);
      assert.equal(scene.material.vertexNode, expected);
      assert.deepEqual([target, face, mip, mrt], [null, 0, 0, null]);
    },
    render: () => assert.fail("first frame submitted twice")
  };
  const pending = compileTargets(renderer, [{
    scene: quad, target: null, bind(defer) { defer(() => { released = true; }); }
  }, { bind: () => assert.fail("stale pass") }], { signal: controller.signal });
  controller.abort();
  assert.equal(released, false);
  barrier.resolve();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(released, true);
  assert.equal(quad.material.vertexNode, initial);
  assert.deepEqual([target, face, mip, mrt], ["cube", 2, 1, "old"]);
});

test("variants restore all bindings for submission and clean up if the hook fails", async () => {
  const events = [];
  const renderer = {
    getRenderTarget: () => null, setRenderTarget() {}, getMRT: () => null, setMRT() {},
    async compileAsync() { await Promise.resolve(); events.push("compiled"); },
    render() { events.push("draw"); }
  };
  const pass = {
    scene: {}, target: new RenderTarget(4, 4),
    bind(defer) { defer(() => events.push("restored")); },
    beforeSubmit() { events.push("all"); }
  };
  await prepareVariants(renderer, [pass]);
  pass.beforeSubmit = () => { throw Error("invalid bindings"); };
  await assert.rejects(prepareVariants(renderer, [pass]), /invalid bindings/);
  assert.deepEqual(events, ["compiled", "all", "draw", "restored", "compiled", "restored"]);
});

test("screen probes detach MRT and restore the screen and cube face even on failure", async () => {
  const rect = new Vector4(12, 14, 200, 240);
  let target = "cube", mrt = "buffers", face = 3, mip = 2, enabled = false;
  const renderer = {
    autoClear: true,
    getRenderTarget: () => target, getActiveCubeFace: () => face, getActiveMipmapLevel: () => mip,
    setRenderTarget(t, f = 0, m = 0) { target = t; face = f; mip = m; },
    getMRT: () => mrt, setMRT(value) { mrt = value; },
    getScissor: out => out.copy(rect),
    setScissor(x, y, w, h) { x.isVector4 ? rect.copy(x) : rect.set(x, y, w, h); },
    getScissorTest: () => enabled, setScissorTest(value) { enabled = value; },
    async compileAsync() {},
    render() {
      assert.deepEqual([target, mrt, enabled, renderer.autoClear], [null, null, true, false]);
      assert.deepEqual(rect.toArray(), [0, 0, 1, 1]);
    }
  };
  assert.throws(() => submitProbe(renderer, null, () => {
    renderer.render();
    throw Error("draw failed");
  }), /draw failed/);
  const [result] = await prepareVariants(renderer, [{ scene: {}, target: null }]);
  assert.equal(result.screen, true);
  assert.deepEqual([target, face, mip, mrt, enabled, renderer.autoClear], ["cube", 3, 2, "buffers", false, true]);
  assert.deepEqual(rect.toArray(), [12, 14, 200, 240]);
});

test("a failed one-pixel warm draw leaves the caller's attachments intact", () => {
  const buffer = new RenderTarget(32, 32);
  buffer.scissor.set(2, 3, 16, 18);
  const renderer = {
    autoClear: true, target: null, mrt: null,
    getRenderTarget() { return this.target; }, setRenderTarget(t) { this.target = t; },
    getMRT() { return this.mrt; }, setMRT(value) { this.mrt = value; }
  };
  assert.throws(() => submitProbe(renderer, buffer, () => {
    assert.equal(renderer.target, buffer);
    assert.equal(renderer.autoClear, false);
    assert.deepEqual(buffer.scissor.toArray(), [0, 0, 1, 1]);
    assert.ok(buffer.scissorTest);
    renderer.setMRT("temporary");
    throw Error("draw failed");
  }), /draw failed/);
  assert.deepEqual([renderer.target, renderer.mrt, renderer.autoClear], [null, null, true]);
  assert.deepEqual(buffer.scissor.toArray(), [2, 3, 16, 18]);
  assert.equal(buffer.scissorTest, false);
});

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

test("raw transfers share download slots but never wait for the active decoder", async () => {
  const blocked = Promise.withResolvers(), mounted = [];
  const stream = createRangeStream({
    downloads: 1, decodes: 1, load: id => id,
    needsDecode: id => id !== "bytes",
    decode: async id => { await blocked.promise; return id.toUpperCase(); },
    mount: value => mounted.push(value)
  });
  stream.update([{ id: "mesh" }, { id: "bytes" }]);
  await settle();
  assert.deepEqual(mounted, ["bytes"]);
  blocked.resolve();
  await settle();
  assert.deepEqual(mounted, ["bytes", "MESH"]);
  stream.dispose();
});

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

test("load and decode observe changed priorities and paused ranges keep their leases until release", async () => {
  const cache = createAssetCache({ budget: 8 }), gate = Promise.withResolvers();
  const loads = [], decodes = [], mounted = [];
  const stream = createRangeStream({
    downloads: 1, decodes: 1,
    load(id, signal) {
      loads.push(id);
      return cache.acquireAsync(id, () => new Uint8Array(1), { signal });
    },
    async decode(lease, id) {
      decodes.push(id);
      if (id === "a") await gate.promise;
      return lease;
    },
    mount: (_, id) => mounted.push(id)
  });
  const a = { id: "a", priority: 0 }, b = { id: "b", priority: 3 }, c = { id: "c", priority: 4 };
  stream.update([a, b, c]);
  stream.update([a, b, { ...c, priority: 1 }]);
  await settle();
  assert.deepEqual(loads, ["a", "c", "b"]);
  assert.deepEqual(decodes, ["a"]);
  stream.pause();
  gate.resolve();
  await settle();
  assert.deepEqual(mounted, []);
  stream.update([a, { ...b, priority: 0 }, c]);
  stream.resume();
  await settle();
  assert.deepEqual(decodes, ["a", "b", "c"]);
  assert.deepEqual(mounted, decodes);
  cache.dispose();
  stream.dispose();
  assert.equal(cache.bytes, 0);
});

test("frame queue enforces byte and clock limits across pause and slow presentations", () => {
  let time = 0;
  const order = [], samples = [];
  const queue = createFrameQueue({ now: () => (time += .01), gpuBytes: 4, onSample: s => samples.push(s) });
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
  queue.enqueue({ id: "now", priority: 0, costMs: 1, run() { time += 1.2; } });
  queue.tick();
  assert.ok(samples.at(-1).overrun);
  assert.equal(queue.pending, 1);
  queue.tick();
  assert.deepEqual(order, ["next", "near", "far"]);
  assert.ok(samples.every(s => s.bytes <= 4));
  queue.enqueue({ id: "slice", run() { queue.cancel("slice"); return false; } });
  queue.tick();
  assert.equal(queue.pending, 0);
  const abort = new AbortController();
  queue.enqueue({ id: "queued", signal: abort.signal, run: assert.fail });
  queue.pause();
  abort.abort();
  assert.equal(queue.pending, 0);
  queue.dispose();
});

test("chunk worker fallback never reuses a borrowed view and drains after cancellation", async () => {
  let starts = 0;
  const pending = Promise.withResolvers();
  const owner = createChunkWorker({ bytes: 8, create() { starts++; throw Error("unsupported"); },
    fallback(input, buffer) {
      if (!input) return pending.promise;
      new Int32Array(buffer)[0] = input;
    } });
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
  owner.resume();
  const last = owner.run("d", 0);
  owner.dispose();
  let drained = false;
  const idle = owner.drain().then(() => { drained = true; });
  await assert.rejects(last, { name: "AbortError" });
  assert.equal(drained, false);
  pending.resolve();
  await idle;
});

test("asset reservations share one request and discard a late result after final cancellation", async () => {
  const cache = createAssetCache({ budget: 8 });
  const pending = [], released = [];
  const create = signal => new Promise(resolve => pending.push({ signal, resolve }));
  const first = new AbortController();
  const b = cache.acquireAsync("a", create, { reserve: 1 });
  const a = cache.acquireAsync("a", create, { signal: first.signal, reserve: 8 });
  assert.equal(cache.usage().pendingBytes, 8);
  await assert.rejects(cache.acquireAsync("b", create, { priority: 4, reserve: 7 }), { name: "QuotaExceededError" });
  first.abort();
  await assert.rejects(a, { name: "AbortError" });
  assert.equal(cache.usage().pendingBytes, 1);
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

test("underestimated optional assets and cancellations inside a pressure callback leave no pinned lease", async () => {
  const controller = new AbortController();
  const cache = createAssetCache({ budget: 4, onPressure: () => controller.abort() });
  let disposed = 0;
  const create = () => ({ dispose() { disposed++; } });
  const opts = { estimate: () => 8, reserve: 2 };
  await assert.rejects(cache.acquireAsync("a", create, { ...opts, priority: 4 }), { name: "QuotaExceededError" });
  await assert.rejects(cache.acquireAsync("a", create, { ...opts, signal: controller.signal }), { name: "AbortError" });
  assert.equal(disposed, 2);
  assert.equal(cache.bytes, 0);
  cache.dispose();
});

test("water jets upload births only, keeping both sides of a wrapped stream", () => {
  const root = new Group(), clock = uniform(10);
  const water = createWaterFlight(root, 48, clock);
  const shot = { element: "bubble", position: new Vector3(), velocity: new Vector3(0, 0, -3) };
  const jets = root.getObjectByName("water-shear").geometry;
  const births = jets.attributes.jetOrigin;
  // Five 120 Hz ticks, four jets per tick. Begin just before wrap.
  const emit = () => water.add(shot, { seed: 1, waterTime: 9.95, nextMist: 11 }, .2, 10, 3, false);
  for (let i = 0; i < 38; ++i) emit();
  water.flush();
  assert.equal(jets.instanceCount, 760);
  assert.deepEqual(births.updateRanges, [{ start: 0, count: 760 * 4 }]);
  births.clearUpdateRanges();
  const version = births.version;
  water.flush();
  assert.equal(births.version, version);
  emit();
  water.flush();
  assert.deepEqual(births.updateRanges, [{ start: 760 * 4, count: 8 * 4 }, { start: 0, count: 12 * 4 }]);
  water.dispose();
});
