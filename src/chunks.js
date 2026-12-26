import { Group } from "three";
import { nextPaint } from "./readiness.js";
import { createScenePool } from "./scene-pool.js";

// Radii are measured in cells around the current XZ cell. Each load returns
// { object, dispose } with chunk-local coordinates and ownership of its leases.
export function createChunkStream({ root, size, loadRadius, unloadRadius, load,
  onError = console.warn, yieldFrame = nextPaint }) {
  if (!(Number.isFinite(size) && size > 0 && Number.isSafeInteger(loadRadius) &&
    loadRadius >= 0 && Number.isSafeInteger(unloadRadius) && unloadRadius > loadRadius))
    throw new RangeError("Invalid chunk size or radii");
  const pool = createScenePool({ create: () => new Group(), dispose: group => group.clear(), maxIdlePerType: 8 });
  const active = new Map();
  let closed = false, lastX, lastZ;
  function drop(chunk) {
    active.delete(chunk.key);
    chunk.controller.abort();
    if (chunk.group) {
      chunk.group.clear();
      pool.release(chunk.group);
      chunk.content.dispose();
    }
  }
  async function request(chunk) {
    const { x, z, key, controller: { signal } } = chunk;
    let content;
    try {
      content = await load(x, z, signal);
      signal.throwIfAborted();
      await yieldFrame(signal);
      signal.throwIfAborted();
      const group = pool.acquire("chunk");
      group.position.set(x * size, 0, z * size);
      group.add(content.object);
      chunk.group = group;
      chunk.content = content;
      root.add(group);
    } catch (error) {
      if (active.get(key) === chunk) active.delete(key);
      content?.dispose();
      if (!signal.aborted) {
        lastX = undefined;
        onError(error, x, z);
      }
    }
  }
  function update(x, z) {
    const cx = Math.floor(x / size), cz = Math.floor(z / size);
    if (closed || !Number.isSafeInteger(cx) || !Number.isSafeInteger(cz) ||
        (cx === lastX && cz === lastZ)) return;
    lastX = cx;
    lastZ = cz;
    for (const chunk of active.values()) {
      if ((chunk.x-cx)**2 + (chunk.z-cz)**2 > unloadRadius**2) drop(chunk);
    }
    for (let dx = -loadRadius; dx <= loadRadius; dx++) {
      for (let dz = -loadRadius; dz <= loadRadius; dz++) {
        if (dx*dx + dz*dz > loadRadius**2) continue;
        const x = cx + dx, z = cz + dz, key = x + "," + z;
        if (active.has(key)) continue;
        const chunk = { x, z, key, controller: new AbortController() };
        active.set(key, chunk);
        void request(chunk);
      }
    }
  }
  function dispose() {
    closed = true;
    for (const chunk of active.values()) drop(chunk);
    pool.clear();
  }
  return { update, dispose };
}

// Insertion order is the last tie breaker. A near deadline can promote
// background work to priority 1 but never ahead of essential priority 0.
function setRank(job, { priority = 2, deadline = Infinity }) {
  if (!Number.isInteger(priority) || priority < 0 || priority > 4 ||
      !(Number.isFinite(deadline) || deadline === Infinity)) throw RangeError("Invalid range priority or deadline");
  if (deadline !== job.deadline) job.late = false;
  job.priority = priority;
  job.deadline = deadline;
}

function pick(jobs, phase, now, lead, slow = false, remaining = Infinity) {
  let next, best = Infinity;
  for (const job of jobs.values()) {
    if (job.phase !== phase || job.bytes > remaining || job.signal?.aborted) continue;
    const rank = job.deadline <= now + lead ? Math.min(1, job.priority) : job.priority;
    if (slow && rank > 1) continue;
    if (rank < best || (rank === best && job.deadline < next.deadline)) {
      next = job;
      best = rank;
    }
  }
  return next;
}

function checkLate(jobs, now, onLate) {
  let count = 0;
  for (const job of jobs.values()) {
    if (!job.late && job.phase !== "ready" && now > job.deadline) {
      job.late = true;
      count++;
      onLate?.(job.id, now - job.deadline);
    }
  }
  return count;
}

// Coordinates and hysteresis are supplied by the caller. Each request object
// is its own generation token, including re-entry of the same logical id.
export function createRangeStream({ load, decode, needsDecode, mount, downloads = 3, decodes = 1,
  now = () => performance.now(), lead = 100, onLate, onError = console.warn }) {
  if (![downloads, decodes].every(n => Number.isSafeInteger(n) && n > 0))
    throw RangeError("Invalid stream concurrency");
  const jobs = new Map();
  let fetching = 0, decoding = 0, closed = false, paused = false;
  function release(content, id) {
    try {
      if (content?.dispose) content.dispose();
      else content?.release?.();
    } catch (error) { onError(error, id); }
  }
  function drop(job) {
    jobs.delete(job.id);
    job.controller.abort();
    release(job.content, job.id);
    job.content = undefined;
  }
  function publish(job) {
    job.phase = "ready";
    try { mount?.(job.content, job.id, job.controller.signal); }
    catch (error) {
      if (jobs.get(job.id) === job) drop(job);
      onError(error, job.id);
    }
  }
  async function start(job, unpack) {
    const { id, controller: { signal }, content: raw } = job;
    job.content = undefined;
    job.phase = "running";
    if (unpack) decoding++;
    else fetching++;
    let result, reused = false;
    try {
      result = await (unpack ? decode(raw, id, signal) : load(id, signal));
      reused = result === raw;
      if (jobs.get(id) !== job) return;
      checkLate(jobs, now(), onLate);
      if (jobs.get(id) !== job) return;
      job.content = result;
      result = undefined;
      if (!unpack && decode && (!needsDecode || needsDecode(id))) job.phase = "decode";
      else if (paused) job.phase = "publish";
      else publish(job);
    } catch (error) {
      if (jobs.get(id) === job) {
        drop(job);
        onError(error, id);
      }
    } finally {
      if (unpack && !reused) release(raw, id);
      release(result, id);
      if (unpack) decoding--;
      else fetching--;
      pump();
    }
  }
  function pump() {
    if (closed || paused) return;
    const time = now();
    let next;
    while (!paused && fetching < downloads && (next = pick(jobs, "load", time, lead))) void start(next, false);
    while (!paused && decoding < decodes && (next = pick(jobs, "decode", time, lead))) void start(next, true);
  }
  function resume() {
    if (closed || !paused) return;
    paused = false;
    let next;
    const time = now();
    while (!paused && (next = pick(jobs, "publish", time, lead))) publish(next);
    pump();
  }
  function update(requests, retain = []) {
    if (closed) return;
    const keep = new Set();
    for (const id of retain) if (jobs.get(id)?.phase === "ready") keep.add(id);
    for (const request of requests) {
      const { id } = request;
      keep.add(id);
      const job = jobs.get(id) ?? { id, phase: "load", controller: new AbortController() };
      setRank(job, request);
      jobs.set(id, job);
    }
    for (const job of jobs.values()) if (!keep.has(job.id)) drop(job);
    checkLate(jobs, now(), onLate);
    pump();
  }
  return { update, pause() { paused = true; }, resume,
    dispose() { closed = true; for (const job of jobs.values()) drop(job); } };
}

// Synchronous cooperative slices. run() === false yields until the next
// presentation. Reserve bytes for the whole slice before issuing GPU writes.
export function createFrameQueue({ cpuMs = 1, gpuBytes = 1048576, lead = 100,
  now = () => performance.now(), onLate, onSample } = {}) {
  if (!(Number.isFinite(cpuMs) && cpuMs > 0 && Number.isSafeInteger(gpuBytes) && gpuBytes >= 0))
    throw RangeError("Invalid frame budget");
  const jobs = new Map();
  let paused = false, closed = false;
  function cancel(id) {
    const job = jobs.get(id);
    job?.signal?.removeEventListener("abort", job.cancel);
    jobs.delete(id);
  }
  function enqueue({ id, priority, deadline, bytes = 0, run, signal, costMs = 0 }) {
    if (closed || signal?.aborted) return;
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > gpuBytes ||
        !(costMs >= 0 && costMs <= cpuMs)) throw RangeError("Split oversized frame job");
    const prior = jobs.get(id);
    const job = { id, run, bytes, signal, costMs, deadline: prior?.deadline, late: prior?.late };
    setRank(job, { priority, deadline });
    prior?.signal?.removeEventListener("abort", prior.cancel);
    if (signal) {
      job.cancel = () => cancel(id);
      signal.addEventListener("abort", job.cancel, { once: true });
    }
    jobs.set(id, job);
  }
  function tick({ slow = false } = {}) {
    if (closed || paused || !jobs.size) return;
    const start = now();
    const late = checkLate(jobs, start, onLate);
    let bytes = 0, job, first = true;
    while (!paused && !closed && (job = pick(jobs, undefined, now(), lead, slow, gpuBytes - bytes))) {
      const elapsed = now() - start;
      // The first slice can reserve the entire budget. Charging the clock
      // reads against its estimate would defer that slice forever.
      if (elapsed >= cpuMs || (!first && elapsed + job.costMs > cpuMs)) break;
      first = false;
      bytes += job.bytes;
      // Leave a yielding job in place unless run() cancelled or replaced it.
      let done = true;
      try { done = job.run() !== false; }
      finally { if (done && jobs.get(job.id) === job) cancel(job.id); }
      if (!done) break;
    }
    if (onSample) {
      const elapsedMs = now() - start;
      onSample({ elapsedMs, bytes, overrun: elapsedMs > cpuMs, pending: jobs.size, late });
    }
  }
  return { enqueue, tick, cancel, get pending() { return jobs.size; },
    pause() { paused = true; }, resume() { paused = false; },
    dispose() { closed = true; for (const id of jobs.keys()) cancel(id); } };
}
