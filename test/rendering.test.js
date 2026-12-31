import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three/webgpu";
import * as N from "three/tsl";
import { createParticular } from "racco-3d-engine/fx/particular";
import { createExposure } from "racco-3d-engine/webgpu/exposure";
import { createPresentation, presentScene } from "racco-3d-engine/webgpu/presentation";
import { selectRenderer } from "racco-3d-engine/renderer";
import { waitForSubmission } from "racco-3d-engine/readiness";
import { createWebGPURenderer } from "racco-3d-engine/webgpu/device";
import { watchDevice } from "racco-3d-engine/webgpu/trace";

test("particle ranges survive culled frames, swap-removal, a full drain and queued reuse", () => {
  const fx = createParticular({ rate: 0, life: 1, capacity: 20, quality: "ultra" });
  const geometry = fx.object.geometry;
  const streams = ["fxOrigin", "fxMotion", "fxBirth"].map(name => geometry.getAttribute(name));
  const expect = (start, count) => {
    for (const stream of streams) assert.deepEqual(stream.updateRanges, [{ start, count }]);
  };
  const draw = () => streams.forEach(stream => stream.clearUpdateRanges());
  fx.emit(2);
  draw();
  fx.update(.5);
  fx.emit(2);
  fx.emit(3);
  expect(8, 20);
  fx.update(.6);
  assert.equal(geometry.instanceCount, 5);
  expect(0, 20);
  draw();
  fx.update(.1);
  assert.ok(streams.every(stream => stream.updateRanges.length === 0));
  fx.emit(2);
  expect(20, 8);
  fx.update(2);
  assert.equal(geometry.instanceCount, 0);
  assert.equal(fx.launch(new T.Vector3(7, 8, 9), new T.Vector3()), true);
  fx.update(0);
  expect(0, 4);
  assert.equal(streams[0].getX(0), 7);
  fx.dispose();
});

test("histogram dispatch follows the current input on both axes without rebuilding the kernel", () => {
  const source = new T.Texture({ width: 80, height: 50 });
  const meter = createExposure(T, N, source);
  const calls = [];
  const renderer = { compute(kernel, count) { calls.push([kernel, count]); } };
  for (const [width, height] of [[80, 50], [1000, 7], [9, 420], [641, 335], [0, 0]]) {
    Object.assign(source.image, { width, height });
    meter.collect(renderer);
    meter.adapt(renderer, .02);
  }
  assert.deepEqual(calls.map(entry => entry[1]), [4000, undefined, 3360, undefined, 2430, undefined, 129600, undefined]);
  assert.equal(new Set(calls.map(([kernel]) => kernel)).size, 2);
  meter.adapt(renderer, 0, true);
  assert.equal(calls.at(-1)[0], calls[1][0]);
  meter.dispose();
  source.dispose();
});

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
  const probe = current.racco.diagnostics;
  probe.gpu(7);
  current.dispose();
  assert.equal(device.createBuffer, createBuffer);
  // A fallback can keep the existing selection record. Even a late
  // timestamp from the retired device must not describe the new canvas.
  probe.selected("webgl2", "completion timeout");
  probe.gpu(20);
  const fallback = read();
  assert.equal(fallback.backend, "webgl2");
  assert.equal(fallback.failure.stage, "submission");
  assert.equal(fallback.gpu.lastMs, null);
  assert.equal(fallback.submissions.count, 0);
  assert.equal(fallback.resources, null);
  assert.equal(fallback.device, null);
  assert.equal(fallback.previousDevice.gpu.lastMs, 7);
  assert.equal(fallback.previousDevice.submissions.count, 2); // Completed and timed-out waits.
  assert.equal(fallback.previousDevice.resources.phases.outsideFrames.requestedBufferBytes, 272);
  const next = await open(gpu, record);
  assert.equal(read().previousDevice, null);
  assert.equal(read().failure, null);
  assert.equal(read().submissions.count, 0);
  assert.equal(read().firstSubmissionMs, null);
  assert.deepEqual(read().resources.phases, {});
  next.dispose();
});
