import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import * as N from "three/tsl";
import { createPresentation, presentScene } from "racco-3d-engine/webgpu/presentation";
import { selectRenderer } from "racco-3d-engine/renderer";
import { waitForSubmission } from "racco-3d-engine/readiness";
import { createWebGPURenderer } from "racco-3d-engine/webgpu/device";
import { watchDevice } from "racco-3d-engine/webgpu/trace";

test("one presentation per frame restores a borrowed target even on an aborted draw", () => {
  const prior = {}, photo = { width: 4000, height: 3000 };
  let bound = prior;
  const draws = [], logged = [];
  const renderer = {
    domElement: { width: 800, height: 600 },
    getRenderTarget: () => bound, setRenderTarget(target) { bound = target; },
    render() { draws.push(bound); }, racco: { diagnostics: { presented: row => logged.push(row) } }
  };
  const output = createPresentation(T, N, renderer, {
    color: N.vec3(.18), depth: {}, depthSpace: "webgpu", transfer: "auto", dither: true
  });
  output.present(photo, true);
  assert.equal(bound, prior);
  presentScene(renderer, {}, {});
  assert.deepEqual(draws, [photo, null]);
  assert.deepEqual(logged.map(row => [row.width, row.height, row.cut]), [[4000,3000,true], [800,600,false]]);
  renderer.render = () => { throw Error("lost"); };
  assert.throws(() => output.present(), /lost/);
  assert.equal(bound, prior);
  assert.equal(logged.length, 2);
  output.dispose();
});

test("renderer probes share counters, report failed stages and never wait for an additional fence", async () => {
  let waits = 0, read;
  const canvas = { cloneNode: () => ({}), replaceWith() {} };
  class WebGPURenderer {
    constructor({device}) { this.backend = { device, isWebGPUBackend: true }; }
    init() {}
    setAnimationLoop() {}
    dispose() {}
  }
  const createBuffer = () => ({});
  function open(gpu, diagnostics) {
    return selectRenderer(canvas, { gpu, diagnostics, createWebGL: () => null,
      createWebGPU: (next, adapter, probe) => createWebGPURenderer({ WebGPURenderer }, next, adapter,
        { diagnostics: probe }) });
  }
  const device = {
    features: new Set(), limits: { maxTextureDimension2D: 4096 }, createBuffer,
    lost: new Promise(() => {}), addEventListener() {}, destroy() {},
    queue: { onSubmittedWorkDone() { waits++; return Promise.resolve(); } }
  };
  const gpu = { requestAdapter: async () => ({ ...device, requestDevice: () => device }) };
  const silent = await open(gpu, false);
  assert.equal(device.createBuffer, createBuffer);
  silent.dispose();
  const record = snapshot => { read = snapshot; };
  await open(null, record);
  assert.deepEqual([read().initial, read().backend, read().failure.stage], ["webgpu", "webgl2", "adapter"]);
  const current = await open(gpu, record);
  const hook = device.createBuffer;
  const profiler = watchDevice(device, {});
  assert.equal(device.createBuffer, hook);
  device.createBuffer({size: 256});
  profiler.reset();
  device.createBuffer({size: 16});
  assert.equal(profiler.snapshot().phases.outsideFrames.buffers, 1);
  profiler.dispose();
  assert.equal(read().resources.phases.outsideFrames.requestedBufferBytes, 272);
  await waitForSubmission(current);
  assert.equal(waits, 1);
  assert.equal(read().submissions.count, 1);
  assert.ok(read().firstSubmissionMs >= read().submissions.lastMs);
  assert.equal(read().gpu.lastMs, null);
  device.queue.onSubmittedWorkDone = () => new Promise(() => {});
  await assert.rejects(waitForSubmission(current, 5), /completion timeout/);
  assert.equal(read().failure.stage, "submission");
  current.dispose();
  assert.equal(device.createBuffer, createBuffer);
  const next = await open(gpu, record);
  assert.equal(read().failure, null);
  assert.equal(read().submissions.count, 0);
  assert.equal(read().firstSubmissionMs, null);
  assert.deepEqual(read().resources.phases, {});
  next.dispose();
});
