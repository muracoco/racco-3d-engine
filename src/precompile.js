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
