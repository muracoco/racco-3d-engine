import { createWebGLRenderer } from "./webgl.js";
import { contextLost, selectRenderer } from "./renderer.js";
import { observeActivity, observeContext, pageActive } from "./lifecycle.js";
import { waitForPresentation } from "./readiness.js";

// A WebGL-only host can acquire its actual drawing surface before importing
// Three or downloading models. Never create a throwaway capability probe.
export function reserveWebGL2(attributes, signal, onLost, canvas = document.createElement("canvas")) {
  signal.throwIfAborted();
  const context = canvas.getContext("webgl2", attributes);
  if (!context || context.isContextLost()) throw Error("WebGL2 unavailable");
  let pending = true;
  function finish(owner) {
    if (!pending) return;
    pending = false;
    signal.removeEventListener("abort", discard);
    canvas.removeEventListener("webglcontextlost", onLost);
    if (owner !== canvas && !context.isContextLost()) {
      context.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
  const discard = () => finish();
  signal.addEventListener("abort", discard, { once: true });
  canvas.addEventListener("webglcontextlost", onLost);
  return { canvas, options: { ...attributes, context }, finish };
}

// A single pending frame, including during asynchronous first presentation.
// The consumer owns scene resources, camera, motion policy and recovery UI.
// A native-first host may defer both the GL import and context acquisition
// until selection actually needs its fallback. A reservation takes priority.
export async function createViewport(THREE, { webGL, reserved, createWebGL, onLost, maxDelta = .1, ...selection }) {
  const canvas = reserved?.canvas ?? document.createElement("canvas");
  let renderer;
  try {
    renderer = await selectRenderer(canvas, {
      ...selection,
      createWebGL: !reserved && createWebGL ? createWebGL :
        target => createWebGLRenderer(THREE, target, reserved?.options ?? webGL)
    });
  } finally {
    reserved?.finish(renderer?.domElement);
  }
  const element = renderer.domElement;
  let frame, previous, draw, waiting = false, dirty = false, closed = false;
  function fail(error) {
    if (closed || lifetime.signal.aborted) return;
    const diagnostics = renderer.racco?.diagnostics;
    if (diagnostics && diagnostics.stageName !== "failed") diagnostics.failure("presentation", error);
    lifetime.abort();
    console.warn("3D viewport unavailable", error);
    onLost();
  }
  function tick(now) {
    frame = undefined;
    if (closed || !pageActive() || waiting || lifetime.signal.aborted) return;
    dirty = false;
    const elapsed = previous == null ? 0 : Math.min(maxDelta, Math.max(0, now - previous) / 1000);
    previous = now;
    const probe = renderer.racco?.diagnostics;
    probe?.begin(renderer);
    try { draw(elapsed); } catch (error) { fail(error); }
    finally { probe?.end(); }
  }
  function request() {
    if (closed) return;
    dirty = true;
    if (draw && !waiting && frame == null && pageActive() && !lifetime.signal.aborted) frame = requestAnimationFrame(tick);
  }
  const lifetime = new AbortController();
  function visibility() {
    cancelAnimationFrame(frame);
    previous = frame = undefined;
    request();
  }
  const stopContext = observeContext(element, { lost: event => fail(event.type) });
  const stopActivity = observeActivity(visibility);
  return {
    renderer, request, fail,
    start(callback) { draw = callback; request(); },
    async present(ready) {
      waiting = true;
      try {
        const { signal } = lifetime;
        await waitForPresentation(renderer, { signal });
        if (closed || signal.aborted) return;
        previous = undefined;
        waiting = false;
        ready();
        if (dirty) request();
      } catch (error) { fail(error); }
    },
    dispose() {
      if (closed) return;
      closed = true;
      lifetime.abort();
      cancelAnimationFrame(frame);
      stopActivity();
      stopContext();
      const releaseContext = renderer.forceContextLoss && !contextLost(renderer);
      try { renderer.dispose(); }
      finally {
        element.remove();
        if (releaseContext) renderer.forceContextLoss();
      }
    }
  };
}
