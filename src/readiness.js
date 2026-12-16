// Only for loading screens and explicit transitions. Never fence normal frames.
export const nextPaint = () => new Promise(resolve => requestAnimationFrame(resolve));

// Cache the encoded file. Consumers get fresh buffers for APIs such as
// decodeAudioData that take ownership of their input. A failed fetch is
// retryable and the timeout covers the body as well as the headers.
export function createFilePreload(url, { request = fetch, timeout = 18000 } = {}) {
  let pending, file, reload = false;
  async function download() {
    const controller = new AbortController();
    const abort = () => controller.abort(new DOMException("Asset download timed out", "TimeoutError"));
    const deadline = performance.now() + timeout;
    let timer = setTimeout(() => {
      // After a long frame, the overdue timer can run before a response
      // already queued by the browser. Give it one bounded chance to arrive.
      if (performance.now() > deadline + 250) timer = setTimeout(abort, Math.min(timeout, 1000));
      else abort();
    }, timeout);
    try {
      const response = await request(url, { cache: reload ? "reload" : "force-cache", signal: controller.signal });
      if (!response.ok) throw Error(`${url} HTTP ${response.status}`);
      const blob = await response.blob();
      if (!blob.size) throw Error(`Empty file: ${url}`);
      file = blob;
      return blob;
    } finally {
      clearTimeout(timer);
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

export async function waitForSubmission(renderer, timeout = 20000) {
  let timer, fence, gl, frame;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("GPU completion timeout")), timeout);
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
        const state = gl.clientWaitSync(fence, 0, 0);
        if (state === gl.TIMEOUT_EXPIRED) frame = requestAnimationFrame(poll);
        else if (state === gl.WAIT_FAILED) reject(Error("WebGL fence failed"));
        else resolve();
      }
      poll();
    }), deadline]);
  } finally {
    clearTimeout(timer);
    if (frame != null) cancelAnimationFrame(frame);
    if (fence) gl.deleteSync(fence);
  }
}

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
  let start = performance.now(), count = 0;
  for (const item of items) {
    if (count && (count >= maxItems || performance.now() - start >= budgetMs)) {
      await yieldTask();
      count = 0;
      start = performance.now();
    }
    signal?.throwIfAborted();
    result.push(build(item));
    ++count;
  }
  return result;
}
