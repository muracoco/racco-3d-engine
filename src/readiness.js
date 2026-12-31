import { contextLost } from "./renderer.js";
import { observeActivity, pageActive, visibleTimeout } from "./lifecycle.js";
export { visibleTimeout };

// Cancelling a loading view must not have to wait for a background rAF.
export function nextPaint(signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    function cancel() {
      cancelAnimationFrame(frame);
      reject(signal.reason);
    }
    const frame = requestAnimationFrame(now => {
      signal?.removeEventListener("abort", cancel);
      resolve(now);
    });
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

function startDeadline(onTimeout, ms, foregroundOnly) {
  if (foregroundOnly && globalThis.document) return visibleTimeout(onTimeout, ms);
  const timer = setTimeout(onTimeout, ms);
  return () => clearTimeout(timer);
}

export function waitForVisible(signal) {
  signal?.throwIfAborted();
  if (pageActive()) return;
  return new Promise((resolve, reject) => {
    function check() {
      if (!pageActive() && !signal?.aborted) return;
      unsubscribe();
      signal?.removeEventListener("abort", check);
      if (signal?.aborted) reject(signal.reason);
      else resolve();
    }
    const unsubscribe = observeActivity(check);
    signal?.addEventListener("abort", check);
  });
}

// Cache the encoded file. Consumers get fresh buffers for APIs such as
// decodeAudioData that take ownership of their input. A failed fetch is
// retryable and the timeout covers the body as well as the headers.
export function createFilePreload(url, { request = fetch, timeout = 18000, signal, foregroundOnly = false } = {}) {
  let pending, file, reload = false;
  async function download() {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const abort = () => controller.abort(new DOMException("Asset download timed out", "TimeoutError"));
    const deadline = performance.now() + timeout;
    let stop = startDeadline(() => {
      // After a long frame, the overdue timer can run before a response
      // already queued by the browser. Give it one bounded chance to arrive.
      if (performance.now() > deadline + 250) stop = startDeadline(abort, Math.min(timeout, 1000), foregroundOnly);
      else abort();
    }, timeout, foregroundOnly);
    try {
      const response = await request(url, { cache: reload ? "reload" : "force-cache", signal: controller.signal });
      if (!response.ok) throw Error(`${url} HTTP ${response.status}`);
      const blob = await response.blob();
      signal?.throwIfAborted();
      if (!blob.size) throw Error(`Empty file: ${url}`);
      file = blob;
      return blob;
    } finally {
      stop();
      signal?.removeEventListener("abort", cancel);
    }
  }
  function preload() {
    return pending ??= download().catch(error => {
      // A cached 404 or an empty 200 must not poison the next attempt.
      reload = true;
      pending = null;
      throw error;
    });
  }
  // A late decoder failure must not invalidate a newer download.
  function invalidate(blob) {
    if (!file || file !== blob) return;
    file = pending = null;
    reload = true;
  }
  return {
    preload,
    invalidate,
    get ready() { return Boolean(file); },
    async decode(read) {
      const blob = await preload();
      try {
        return await read(await blob.arrayBuffer());
      } catch (error) {
        invalidate(blob);
        throw error;
      }
    }
  };
}

// One in-flight resource per queue. A new plan replaces only work that has
// not started yet. The loader owns the cache and may also serve live requests.
export function createPreloadQueue({ load, ready, yieldFrame = nextPaint, onError = console.warn }) {
  let pending = [], active = null, running = false, total = 0;

  async function drain() {
    running = true;
    try {
      while (pending.length) {
        const key = pending.shift();
        if (ready(key)) continue;
        active = key;
        try {
          await load(key);
        } catch (error) {
          onError(error);
        } finally {
          active = null;
        }
        if (pending.length) await yieldFrame();
      }
    } finally {
      running = false;
    }
  }

  return {
    schedule(keys) {
      const requested = new Set(keys);
      pending = [...requested].filter(key => key !== active && !ready(key));
      total = pending.length + Number(active !== null && requested.has(active));
      if (!running && pending.length) void drain();
    },
    get total() { return total; },
    get completed() { return Math.max(0, total - pending.length - Number(active !== null)); }
  };
}

export async function waitForSubmission(renderer, timeout = 20000, { signal, foregroundOnly = false } = {}) {
  signal?.throwIfAborted();
  const probe = renderer.racco?.diagnostics;
  const start = probe && performance.now();
  let stop, cancel, fence, gl, frame;
  try {
    const deadline = new Promise((_, reject) => {
      stop = startDeadline(() => reject(Error("GPU completion timeout")), timeout, foregroundOnly);
      cancel = () => reject(signal.reason);
      signal?.addEventListener("abort", cancel, { once: true });
    });
    const device = renderer.backend?.device;
    if (device) {
      await Promise.race([device.queue.onSubmittedWorkDone(), deadline]);
      return;
    }
    gl = renderer.getContext();
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) throw Error("WebGL fence unavailable");
    gl.flush();
    await Promise.race([new Promise((resolve, reject) => {
      function poll() {
        try {
          if (foregroundOnly && !pageActive()) {
            frame = requestAnimationFrame(poll);
            return;
          }
          const state = gl.clientWaitSync(fence, 0, 0);
          if (state === gl.TIMEOUT_EXPIRED) frame = requestAnimationFrame(poll);
          else if (state === gl.WAIT_FAILED) reject(Error("WebGL fence failed"));
          else resolve();
        } catch (error) { reject(error); }
      }
      poll();
    }), deadline]);
  } catch (error) {
    if (!signal?.aborted) probe?.failure("submission", error);
    throw error;
  } finally {
    probe?.submitted(performance.now() - start);
    stop();
    signal?.removeEventListener("abort", cancel);
    if (frame != null) cancelAnimationFrame(frame);
    if (fence) gl.deleteSync(fence);
  }
}

// Keep createFrameTrace for existing consumers of the root entry.
export { createFrameTrace as createStallTrace };

// Bound diagnostic storage even for long sessions. The caller controls opt-in.
export function createFrameTrace(limit = 80) {
  const events = [];
  let last;
  function record(kind, data = {}) {
    if (events.length >= limit) events.shift();
    events.push({ at: Math.round(performance.now()), kind, ...data });
  }
  return {
    record,
    frame(start, submit, details) {
      const end = performance.now();
      const gap = start - (last ?? start);
      last = start;
      if (gap >= 100 || end - start >= 100) record("stall", {
        ...details(), interval: Math.round(gap), update: Math.round(submit-start), render: Math.round(end-submit)
      });
    },
    snapshot: () => events.map(event => ({ ...event }))
  };
}

// Yield between complete objects. Unlike rAF this doesn't impose a whole
// display interval between short CPU tasks during the first page load.
export async function mapInSlices(items, build, {
  signal, budgetMs = 1.5, maxItems = 12,
  yieldTask = () => globalThis.scheduler?.yield?.() ?? new Promise(resolve => setTimeout(resolve, 0))
} = {}) {
  const result = [];
  let start, count = 0;
  for (const item of items) {
    if (count && (count >= maxItems || performance.now() - start >= budgetMs)) {
      await yieldTask();
      count = 0;
    }
    if (!count) {
      if (!pageActive()) await waitForVisible(signal);
      start = performance.now();
    }
    signal?.throwIfAborted();
    result.push(build(item));
    ++count;
  }
  return result;
}

// r181 compileAsync can continue polling a disposed renderer. Own the poll,
// including cancellation while rAF is suspended. Each compile step is
// synchronous: restore any temporary target, layers or camera before return.
export async function prepareResources(renderer, {
  compile = [], textures = [], signal, timeout = 20000, onProgramsReady
} = {}) {
  const work = new AbortController();
  const cancel = () => work.abort(signal.reason);
  signal?.throwIfAborted();
  signal?.addEventListener("abort", cancel, { once: true });
  const stop = visibleTimeout(() => work.abort(new Error("GPU preparation timeout")), timeout);
  const options = { signal: work.signal };
  try {
    await mapInSlices(compile, run => { run(); }, options);
    work.signal.throwIfAborted();
    // Native compute and pipeline creation belong to the backend. Never
    // ask a GPUCanvasContext for GL extensions or upload render targets.
    if (renderer.backend?.isWebGPUBackend) return;
    if (compile.length && renderer.info?.programs?.length) {
      const programs = renderer.info.programs.slice();
      const gl = renderer.getContext();
      const parallel = gl.getExtension("KHR_parallel_shader_compile");
      if (parallel) {
        for (const { program } of programs) {
          while (!gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
            if (gl.isContextLost()) throw Error("WebGL context lost during preparation");
            await nextPaint(work.signal);
            await waitForVisible(work.signal);
          }
        }
      }
      // Distinguish the driver wait from potentially expensive CPU-side
      // reflection, without wrapping or editing Three's program instances.
      work.signal.throwIfAborted();
      onProgramsReady?.({ count: programs.length, parallel: !!parallel });
      // Resolve lazy uniform/attribute queries before a busy first draw.
      await mapInSlices(programs, program => {
        program.getUniforms();
        program.getAttributes();
      }, options);
    }
    await mapInSlices(new Set(textures), texture => {
      if (texture?.image && !texture.isRenderTargetTexture) renderer.initTexture(texture);
    }, options);
    work.signal.throwIfAborted();
  } finally {
    stop();
    signal?.removeEventListener("abort", cancel);
  }
}

// Only for an explicitly submitted first frame or a covered transition.
// A queue completing in a background tab must not enable controls there.
export async function waitForPresentation(renderer, { signal, paint = false, timeout } = {}) {
  await waitForSubmission(renderer, timeout, { signal, foregroundOnly: true });
  if (paint) await nextPaint(signal);
  if (!pageActive()) await waitForVisible(signal);
  signal?.throwIfAborted();
  if (contextLost(renderer)) {
    const error = Error("device lost before presentation");
    renderer.racco?.diagnostics?.failure("presentation", error);
    throw error;
  }
}
