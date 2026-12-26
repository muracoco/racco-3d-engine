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

// Job inputs are cloned. Only two dedicated scratch buffers can cross the
// worker boundary. Consumers return their lease after copying out live views.
export function createChunkWorker({ create, bytes, fallback }) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw RangeError("Invalid chunk buffer size");
  const waiting = new Set(), running = new Map(), free = [], drains = new Set();
  let worker, failure, paused = false, closed = false, serial = 0, allocated = 0, borrowed = 0;
  function notify() {
    if (running.size || waiting.size || borrowed) return;
    for (const resolve of drains) resolve();
    drains.clear();
  }
  function finish(token, buffer, meta, error) {
    const job = running.get(token);
    if (!job) return;
    running.delete(token);
    job.signal?.removeEventListener("abort", job.cancel);
    borrowed++;
    let released = false;
    function release() {
      if (released) return;
      released = true;
      borrowed--;
      if (!closed) free.push(buffer);
      pump();
      notify();
    }
    if (error || job.controller.signal.aborted) {
      job.reject(error ?? job.controller.signal.reason);
      release();
    } else job.resolve({ buffer, meta, release });
  }
  async function local(job, buffer, reason) {
    try {
      job.controller.signal.throwIfAborted();
      if (!fallback) throw reason;
      const meta = await fallback(job.input, buffer, job.id, job.controller.signal);
      finish(job.token, buffer, meta);
    } catch (error) { finish(job.token, buffer, null, error); }
  }
  function fail(error) {
    failure = error;
    worker?.terminate();
    worker = null;
    for (const job of [...running.values()]) {
      if (job.remote) {
        job.remote = false;
        void local(job, new ArrayBuffer(bytes), failure);
      }
    }
  }
  function init() {
    worker = create();
    worker.onmessage = ({ data: { token, buffer, meta, error } }) => {
      if (!running.get(token)?.remote) return;
      finish(token, buffer, meta, error ? Error(error) : null);
    };
    worker.onerror = event => { event.preventDefault?.(); fail(Error(event.message)); };
    worker.onmessageerror = () => fail(Error("Unreadable chunk worker message"));
  }
  function pump() {
    while (!paused && !closed && waiting.size && (free.length || allocated < 2)) {
      const job = waiting.values().next().value;
      waiting.delete(job);
      running.set(job.token, job);
      if (!free.length) {
        free.push(new ArrayBuffer(bytes));
        allocated++;
      }
      const buffer = free.pop();
      try {
        if (!worker && !failure) init();
        if (!worker) void local(job, buffer, failure);
        else {
          job.remote = true;
          const { id, token, input } = job;
          worker.postMessage({ type: "job", id, token, input, buffer }, [buffer]);
        }
      } catch (error) {
        job.remote = false;
        fail(error);
        void local(job, buffer, error);
      }
    }
  }
  function run(id, input, { signal } = {}) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      if (closed || paused) throw new DOMException("Worker inactive", "AbortError");
      const job = { id, token: ++serial, input, signal, resolve, reject, controller: new AbortController() };
      job.cancel = () => {
        if (job.controller.signal.aborted) return;
        job.controller.abort(signal?.reason);
        signal?.removeEventListener("abort", job.cancel);
        waiting.delete(job);
        reject(job.controller.signal.reason);
        if (job.remote && !closed) worker.postMessage({ type: "cancel", token: job.token });
        notify();
      };
      signal?.addEventListener("abort", job.cancel, { once: true });
      waiting.add(job);
      pump();
    });
  }
  function pause() {
    paused = true;
    for (const job of waiting) job.cancel();
    for (const job of running.values()) job.cancel();
  }
  function dispose() {
    closed = true;
    pause();
    worker?.terminate();
    worker = null;
    // terminate() ends remote jobs. Local fallback promises still own their
    // inputs and scratch views until they acknowledge cancellation.
    for (const [token, job] of running) if (job.remote) running.delete(token);
    free.length = 0;
    notify();
  }
  function drain() {
    return new Promise(resolve => { drains.add(resolve); notify(); });
  }
  return { run, pause, drain, resume() { paused = false; }, dispose };
}

export function runChunkWorker(write) {
  const running = new Map();
  globalThis.onmessage = async ({ data: { type, token, id, input, buffer } }) => {
    if (type === "cancel") return running.get(token)?.abort();
    const controller = new AbortController();
    running.set(token, controller);
    try {
      const meta = await write(input, buffer, id, controller.signal);
      postMessage({ token, buffer, meta }, [buffer]);
    } catch (error) {
      postMessage({ token, buffer, error: String(error) }, [buffer]);
    } finally { running.delete(token); }
  };
}
