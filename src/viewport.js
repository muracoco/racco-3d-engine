import { selectRenderer } from "./renderer.js";
import { waitForSubmission } from "./readiness.js";

// A single pending frame, including during asynchronous first presentation.
// The consumer owns scene resources, camera, motion policy and recovery UI.
export async function createViewport(THREE, { webGL, onLost, maxDelta = .1, ...selection }) {
  const canvas = document.createElement("canvas");
  const renderer = await selectRenderer(canvas, {
    ...selection,
    createWebGL: target => new THREE.WebGLRenderer({ ...webGL, canvas: target })
  });
  const element = renderer.domElement;
  let frame, previous, draw, waiting = false, dirty = false, closed = false;
  function fail(error) {
    if (closed) return;
    console.warn("3D viewport unavailable", error);
    onLost();
  }
  function lost(event) {
    event.preventDefault();
    fail(event.type);
  }
  function tick(now) {
    frame = undefined;
    if (closed || document.hidden || waiting) return;
    dirty = false;
    const elapsed = previous == null ? 0 : Math.min(maxDelta, Math.max(0, now - previous) / 1000);
    previous = now;
    try { draw(elapsed); } catch (error) { fail(error); }
  }
  function request() {
    if (closed) return;
    dirty = true;
    if (draw && !waiting && frame == null && !document.hidden) frame = requestAnimationFrame(tick);
  }
  let resume;
  function visibility() {
    if (!document.hidden) resume?.();
    cancelAnimationFrame(frame);
    previous = frame = undefined;
    request();
  }
  element.addEventListener("webglcontextlost", lost);
  document.addEventListener("visibilitychange", visibility);
  return {
    renderer, request,
    start(callback) { draw = callback; request(); },
    async present(ready) {
      waiting = true;
      try {
        try {
          await waitForSubmission(renderer);
        } catch (error) {
          // A background tab can suspend fence polling. Retry once on return.
          if (closed || !document.hidden || error.message !== "GPU completion timeout") throw error;
          await new Promise(resolve => { resume = resolve; });
          resume = undefined;
          if (closed) return;
          await waitForSubmission(renderer);
        }
        if (closed) return;
        previous = undefined;
        waiting = false;
        ready();
        if (dirty) request();
      } catch (error) { fail(error); }
    },
    dispose() {
      if (closed) return;
      closed = true;
      resume?.();
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", visibility);
      element.removeEventListener("webglcontextlost", lost);
      renderer.dispose();
      renderer.forceContextLoss?.();
      element.remove();
    }
  };
}
