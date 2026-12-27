import { Vector4 } from "three";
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

// Compile the visible passes before the first real frame. Keep the renderer's
// bounded parallelism *within* each pass and serialize changes of attachments.
// No warm draw here: the next frame will submit these pipelines itself.
export function compileTargets(renderer, targets, options) {
  return prepare(renderer, targets, false, options);
}

// Dormant variants must also be submitted to their actual attachments.
export function prepareVariants(renderer, variants, options) {
  return prepare(renderer, variants, true, options);
}

// Coalesce dormant variants into an existing synchronous scene pass. One
// manifest per renderer. A generation is the object owning the geometry, and
// a layout identifies its current attachments. Neither retired scene objects
// nor old targets should be held alive by the preparation code.
export function createVariantManifest(renderer) {
  let device, generations;
  return function variantsFor(generation, layout) {
    const current = renderer.backend?.device ?? renderer;
    if (current !== device) {
      device = current;
      generations = new WeakMap();
    }
    let entry = generations.get(generation);
    if (!entry || entry.layout !== layout) {
      const ready = new Set();
      entry = { layout, ready };
      generations.set(generation, entry);
    }
    // Record the key only after successful submission. A late completion
    // can only write to its old set, never the next generation's set.
    return entry.ready;
  };
}

// Prime the screen (null) or a real offscreen layout without paying for a full-screen pass.
// The callback must submit synchronously and must not explicitly clear.
export function submitProbe(renderer, target, draw) {
  const screen = target === null;
  const old = renderer.getRenderTarget(), oldMRT = renderer.getMRT?.();
  const face = renderer.getActiveCubeFace?.(), mip = renderer.getActiveMipmapLevel?.();
  const scissor = screen ? renderer.getScissor(new Vector4()) : target.scissor.clone();
  const test = screen ? renderer.getScissorTest() : target.scissorTest;
  const clear = renderer.autoClear;
  try {
    renderer.autoClear = false;
    if (screen) {
      renderer.setMRT?.(null);
      renderer.setScissor(0, 0, 1, 1);
      renderer.setScissorTest(true);
    } else {
      target.scissor.set(0, 0, 1, 1);
      target.scissorTest = true;
    }
    renderer.setRenderTarget(target);
    return draw();
  } finally {
    renderer.autoClear = clear;
    if (screen) {
      renderer.setScissor(scissor);
      renderer.setScissorTest(test);
    } else {
      target.scissor.copy(scissor);
      target.scissorTest = test;
    }
    renderer.setRenderTarget(old, face, mip);
    renderer.setMRT?.(oldMRT);
  }
}

// r188 QuadMesh temporarily selects a vertex-index shader in render(). The
// material has its ordinary vertexNode again before compileAsync can finish.
// Capture that exact node without drawing and keep it through the last item.
function bindQuad(quad, release) {
  const material = quad.material, previous = material.vertexNode;
  let vertex;
  quad.render({ render() { vertex = material.vertexNode; } });
  material.vertexNode = vertex;
  release.push(() => { material.vertexNode = previous; });
}

async function prepare(renderer, variants, submit, { signal, current = () => true } = {}) {
  function check() {
    signal?.throwIfAborted();
    if (!current()) throw new DOMException("Stale preparation", "AbortError");
  }
  const report = [];
  for (const entry of variants) {
    check();
    const start = performance.now();
    if (submit && entry.compute) {
      await entry.compute();
      check();
      report.push({ name: entry.name, compute: true, elapsedMs: performance.now() - start });
      continue;
    }
    const { scene, camera = scene.camera, target, mrt = null, name } = entry;
    const old = renderer.getRenderTarget(), oldMRT = renderer.getMRT();
    const face = renderer.getActiveCubeFace?.(), mip = renderer.getActiveMipmapLevel?.();
    const clear = renderer.autoClear;
    const release = [];
    try {
      const prepared = entry.bind?.(fn => release.push(fn));
      check();
      if (scene.isQuadMesh) bindQuad(scene, release);
      renderer.setRenderTarget(target);
      renderer.setMRT(mrt);
      // Never race an abort against the native compiler. It still borrows
      // the materials, the active render context and this device's bindings.
      await renderer.compileAsync(scene, camera);
      check();
      if (submit) {
        entry.beforeSubmit?.();
        check();
        submitProbe(renderer, target, () => renderer.render(scene, camera));
        report.push(target === null ? { name, prepared, screen: true, elapsedMs: performance.now() - start }
          : { name, prepared, colors: target.textures.length, depth: !!target.depthBuffer,
          samples: target.samples, size: [target.width, target.height], elapsedMs: performance.now() - start });
      } else {
        report.push({ name, prepared, elapsedMs: performance.now() - start });
      }
    } finally {
      renderer.autoClear = clear;
      renderer.setRenderTarget(old, face, mip);
      renderer.setMRT(oldMRT);
      for (let i = release.length - 1; i >= 0; i--) release[i]();
    }
    check();
  }
  return report;
}
