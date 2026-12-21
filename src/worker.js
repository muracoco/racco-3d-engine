import { createFixedStepClock } from "./timing.js";

// Main thread. At most one outstanding tick and one coalesced input.
// An async consumer may hold a buffer until its returned promise settles.
export async function createWorkerSimulation(worker, {
  bytes, initial, onFrame, onError = console.error, step = 1/120, maxCatchUp = .05
}) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || typeof onFrame !== "function") {
    worker.terminate();
    throw TypeError("Expected a positive buffer size and frame consumer");
  }
  let busy = false, paused = false, closed = false, generation = 0;
  let pending = 0, latest, started, failed;
  const ready = new Promise((resolve, reject) => { started = resolve; failed = reject; });
  function dispose() {
    if (closed) return;
    closed = true;
    worker.terminate();
    latest = undefined;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
  }
  function fail(error) {
    if (closed) return;
    dispose();
    if (failed) failed(error);
    else onError(error);
  }
  function flush() {
    if (busy || closed || paused || !pending) return;
    busy = true;
    worker.postMessage({ type: "tick", elapsed: pending, input: latest, generation });
    pending = 0;
    latest = undefined;
  }
  worker.onerror = event => fail(Error(event.message));
  worker.onmessageerror = () => fail(Error("Unreadable worker message"));
  worker.onmessage = async ({ data }) => {
    if (closed) return;
    if (data.type === "error") return fail(Error(data.message));
    if (data.type === "ready") {
      failed = null;
      started();
      return;
    }
    const { buffer, count } = data;
    busy = false;
    flush();
    if (!buffer) return;
    try {
      if (!paused && generation === data.generation) await onFrame(buffer, count);
      if (!closed) worker.postMessage({ type: "return", buffer }, [buffer]);
    } catch (error) { fail(error); }
  };
  try {
    worker.postMessage({ type: "init", bytes, initial, step, maxCatchUp });
    await ready;
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    advance(elapsed, input) {
      if (closed || paused || !Number.isFinite(elapsed) || elapsed <= 0) return;
      pending = Math.min(maxCatchUp, pending + elapsed);
      latest = input;
      flush();
    },
    pause() { paused = true; ++generation; pending = 0; latest = undefined; },
    resume() { paused = false; },
    dispose
  };
}

// Worker entry. Only the two dedicated output buffers cross the boundary.
// Physics and Wasm stay in this worker's heap for its entire lifetime.
export function runSimulationWorker(create) {
  const free = [];
  let world, clock, generation = 0;
  globalThis.onmessage = async ({ data }) => {
    try {
      if (data.type === "init") {
        clock = createFixedStepClock(data);
        world = await create(data.initial);
        free.push(new ArrayBuffer(data.bytes), new ArrayBuffer(data.bytes));
        postMessage({ type: "ready" });
      } else if (data.type === "return") {
        free.push(data.buffer);
      } else if (data.type === "tick") {
        if (generation !== data.generation) clock.reset();
        generation = data.generation;
        const alpha = clock.advance(data.elapsed, dt => world.step(dt, data.input));
        const buffer = free.pop();
        if (!buffer) return postMessage({ type: "skip" });
        const count = world.write(buffer, alpha);
        postMessage({ type: "frame", buffer, count, generation }, [buffer]);
      }
    } catch (error) {
      postMessage({ type: "error", message: String(error) });
    }
  };
}
