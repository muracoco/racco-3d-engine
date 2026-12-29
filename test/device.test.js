import test from "node:test";
import assert from "node:assert/strict";
import { DirectionalLight } from "three";
import NodeUniformsGroup from "three/src/renderers/common/nodes/NodeUniformsGroup.js";
import Pipelines from "three/src/renderers/common/Pipelines.js";
import { createWebGPURenderer, retainRenderPipelines } from "../src/webgpu/device.js";

// Three r188 suppresses onDeviceLost when a host destroys the device.
// A loss can arrive with no frame scheduled (title, freeze or pause).
test("external device destruction recovers once, owner disposal stays silent", async () => {
  const failures = [];
  class WebGPURenderer {
    constructor({ device }) { this.backend = { isWebGPUBackend: true, device }; }
    init() {}
    setAnimationLoop() {}
    dispose() {}
  }
  async function create() {
    let finish;
    const device = {
      limits: { maxTextureDimension2D: 8192 },
      lost: new Promise(resolve => { finish = resolve; }),
      destroy() { finish({ reason: "destroyed" }); },
      addEventListener() {}
    };
    const renderer = await createWebGPURenderer({ WebGPURenderer }, {}, {
      requestDevice: async () => device
    }, { onFailure: (owner, reason) => failures.push([owner, reason]) });
    return { renderer, device };
  }
  const current = await create();
  current.device.destroy();
  await current.device.lost;
  current.renderer.onDeviceLost({ reason: "destroyed", message: "duplicate" });
  await Promise.resolve();
  assert.equal(failures.length, 1);
  assert.equal(failures[0][0], current.renderer);
  assert.equal(failures[0][1], "device destroyed");
  const sun = new DirectionalLight();
  let released = 0;
  sun.addEventListener("dispose", () => released++);
  current.renderer.racco.shadowOwner(sun).dispose();
  assert.equal(released, 1);
  current.renderer.dispose();

  const next = await create();
  next.renderer.dispose();
  await next.device.lost;
  await Promise.resolve();
  assert.equal(failures.length, 1);
});

test("r188 keeps immutable stages across a handoff without retaining the outgoing draw", () => {
  const retired = [];
  const backend = { isWebGPUBackend: true, destroyPipeline(p) { retired.push(p.cacheKey); }, destroyProgram() {} };
  const cache = new Pipelines(backend, null, { destroyProgram(s) { retired.push(s.code); } });
  const renderer = { backend, _pipelines: cache };
  const vertex = { stage:"vertex", code:"v", usedTimes:2 };
  cache.programs.vertex.set(vertex.code, vertex);
  function draw(key) {
    const fragment = { stage:"fragment", code:key + "-f", usedTimes:1 };
    cache.programs.fragment.set(fragment.code, fragment);
    const pipeline = { cacheKey:key, usedTimes:1, vertexProgram:vertex, fragmentProgram:fragment };
    cache.caches.set(key, pipeline);
    const object = {};
    cache.get(object).pipeline = pipeline;
    return object;
  }
  const one = draw("wet"), two = draw("dry");
  cache.caches.set("unrelated", { usedTimes:1, isComputePipeline:true });
  const held = retainRenderPipelines(renderer);
  assert.equal(held.count, 2);
  cache.delete(one);
  cache.delete(two);
  assert.ok(!cache.has(one) && !cache.has(two));
  assert.deepEqual(retired, []);
  const next = {}, shared = cache.caches.get("wet");
  cache.get(next).pipeline = shared;
  shared.usedTimes++;
  shared.vertexProgram.usedTimes++;
  shared.fragmentProgram.usedTimes++;
  held.dispose();
  held.dispose();
  assert.deepEqual(retired, ["dry","dry-f"]);
  assert.equal(vertex.usedTimes, 1);
  cache.delete(next);
  assert.deepEqual(retired, ["dry","dry-f","wet","v","wet-f"]);
  assert.deepEqual([...cache.caches.keys()], ["unrelated"]);
  assert.equal(retainRenderPipelines({}), null);
});

// Simulate r188's end-of-draw clear and reuse of per-uniform range objects.
test("small node uniform gaps use one upload without changing the next draw", async () => {
  const writes = [];
  class WebGPURenderer {
    constructor({ device }) {
      this.backend = { isWebGPUBackend: true, device,
        updateBinding(group) { writes.push(structuredClone(group.updateRanges)); } };
    }
    init() {}
    setAnimationLoop() {}
    dispose() {}
  }
  const device = { limits: {}, lost: new Promise(() => {}), addEventListener() {}, destroy() {} };
  const renderer = await createWebGPURenderer({ WebGPURenderer }, {}, { requestDevice: async () => device });
  const group = new NodeUniformsGroup("object");
  const draw = offsets => {
    offsets.forEach((offset, index) => group.addUniformUpdateRange({ index, offset, itemSize: 3 }));
    renderer.backend.updateBinding(group);
    group.clearUpdateRanges();
  };
  draw([4, 8, 20]);
  draw([4]);
  draw([4, 512]);
  renderer.backend.updateBinding({ updateRanges: [{ start: 4, count: 3 }, { start: 8, count: 3 }] });
  renderer.dispose();
  assert.deepEqual(writes, [
    [{ start: 4, count: 19 }], [{ start: 4, count: 3 }],
    [{ start: 4, count: 3 }, { start: 512, count: 3 }],
    [{ start: 4, count: 3 }, { start: 8, count: 3 }]
  ]);
});
