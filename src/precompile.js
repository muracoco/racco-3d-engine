import { prepareResources } from "./readiness.js";

// Classic WebGLRenderer.compileAsync owns an uncancellable setTimeout loop.
// Use the abortable KHR poll there. Node renderers settle their own native
// compilation before the owner may free the pass, bindings or renderer.
export async function precompileScene(renderer, scene, camera, { signal, scenePass } = {}) {
  signal?.throwIfAborted();
  if (renderer.isWebGLRenderer && renderer.compile) {
    await prepareResources(renderer, { compile: [() => renderer.compile(scene, camera)], signal });
  } else if (renderer.compileAsync) {
    if (scenePass) {
      const target = renderer.getRenderTarget(), mrt = renderer.getMRT();
      const context = renderer.contextNode;
      try {
        await scenePass.compileAsync(renderer);
      } finally {
        renderer.setRenderTarget(target);
        renderer.setMRT(mrt);
        renderer.contextNode = context;
      }
    } else {
      await renderer.compileAsync(scene, camera);
    }
  } else {
    renderer.compile?.(scene, camera);
  }
  signal?.throwIfAborted();
}

// Share one renderer and its own bounded asynchronous pipeline compiler.
// A manifest describes the actual targets (including depth/MRT) and optional
// compute work. Do not race or abandon a live compiler while it holds leases.
export async function prepareVariants(renderer, variants, { signal, current = () => true } = {}) {
  function check() {
    signal?.throwIfAborted();
    if (!current()) throw new DOMException("Stale preparation", "AbortError");
  }
  const report = [];
  for (const entry of variants) {
    check();
    if (entry.compute) {
      await entry.compute();
      check();
      report.push({ name: entry.name, compute: true });
      continue;
    }
    const { scene, camera, target, mrt = null, name } = entry;
    const old = renderer.getRenderTarget(), oldMRT = renderer.getMRT();
    const scissor = target.scissor.clone(), test = target.scissorTest, clear = renderer.autoClear;
    const release = [];
    try {
      const prepared = entry.bind?.(fn => release.push(fn));
      check();
      renderer.setRenderTarget(target);
      renderer.setMRT(mrt);
      await renderer.compileAsync(scene, camera);
      check();
      // Submit real work on the original attachments. No extra full-size
      // target, presentation, animation update, FX emission or history swap.
      target.scissor.set(0, 0, 1, 1);
      target.scissorTest = true;
      renderer.autoClear = false;
      renderer.render(scene, camera);
      report.push({ name, prepared, colors: target.textures.length, depth: !!target.depthBuffer,
        samples: target.samples, size: [target.width, target.height] });
    } finally {
      renderer.autoClear = clear;
      target.scissor.copy(scissor);
      target.scissorTest = test;
      renderer.setRenderTarget(old);
      renderer.setMRT(oldMRT);
      for (let i = release.length - 1; i >= 0; i--) release[i]();
    }
    check();
  }
  return report;
}
