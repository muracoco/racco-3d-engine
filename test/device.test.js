import test from "node:test";
import assert from "node:assert/strict";
import { createWebGPURenderer } from "../src/webgpu/device.js";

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
  current.renderer.dispose();

  const next = await create();
  next.renderer.dispose();
  await next.device.lost;
  await Promise.resolve();
  assert.equal(failures.length, 1);
});
