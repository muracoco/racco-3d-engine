import { createResourceScope } from "./resources.js";
import { createFixedStepClock } from "./timing.js";

// One owner per mounted application. Renderer replacements and optional
// features can have shorter lifetimes than the simulation.
export function createRuntime({ timing } = {}) {
  const resources = createResourceScope();
  const controller = new AbortController();
  const { signal } = controller;
  const close = resources.dispose;
  const clock = timing ? createFixedStepClock(timing) : null;

  function scope() {
    signal.throwIfAborted();
    const child = resources.own(createResourceScope());
    child.defer(() => resources.forget(child));
    return child;
  }

  // A factory can import its module here. An import or device request that
  // finishes after teardown must never hand a dead resource to the caller.
  async function enable(initialize, owner = resources) {
    signal.throwIfAborted();
    if (owner.closed) throw new Error("Resource scope closed");
    const feature = await initialize(signal);
    if (typeof feature?.dispose === "function") owner.own(feature);
    signal.throwIfAborted();
    if (owner.closed) throw new Error("Resource scope closed");
    return feature;
  }

  function dispose() {
    if (signal.aborted) return;
    controller.abort();
    clock?.reset();
    close();
  }
  return Object.assign(resources, { clock, signal, scope, enable, dispose });
}
