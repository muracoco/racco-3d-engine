// Opt-in presentation trace. No device is required for the CPU path. The
// rolling window, interesting frames and full-run histogram have distinct
// lifetimes. All three use the ID of the *submitted* frame.
const passLimit = 48;
function row() {
  return { id: 0, names: Array(passLimit), times: new Float64Array(passLimit),
    draws: new Uint32Array(passLimit),
    materials: new Int32Array(8), events: Array(8) };
}
function copy(dst, src) {
  const { names, times, draws, materials, events } = dst;
  Object.assign(dst, src, { names, times, draws, materials, events });
  draws.set(src.draws);
  times.set(src.times);
  materials.set(src.materials);
  for (let i = 0; i < src.count; i++) names[i] = src.names[i];
  for (let i = 0; i < src.eventCount; i++) events[i] = src.events[i];
}
function snapshot(r) {
  const { names, times, draws, materials, events, count, eventCount, ...values } = r;
  return { ...values, events: events.slice(0, eventCount),
    materials: Array.from(materials.subarray(0, r.materialCount)),
    passes: names.slice(0, count).map((name, i) => ({ name, draws: draws[i], ms: Number.isFinite(times[i]) ? times[i] : null })) };
}
// Keep createFrameTrace for existing consumers of /webgpu/trace.
export { createFrameTrace as createPresentationTrace };

export function createFrameTrace() {
  const frames = Array.from({ length: 600 }, row);
  const stalls = Array.from({ length: 64 }, row);
  const notable = Array.from({ length: 128 }, row);
  const bins = new Uint32Array(1001); // 1 ms buckets, final bucket >= 1000 ms
  let current, recording = false, serial = 0, first = 1, slow = 0, saved = 0, samples = 0, event = null;
  let pipelines = 0, loaded = 0, playing = 0, dropped = 0;
  function flush(r) {
    if (!r) return;
    if (r.intervalMs >= 50) copy(stalls[slow++ % stalls.length], r);
    if (r.eventCount || r.pipelines || r.materialCount) copy(notable[saved++ % notable.length], r);
  }
  function values(rows) {
    return rows.filter(r => r.id >= first).sort((a, b) => a.id - b.id).map(snapshot);
  }
  return {
    reset() {
      first = serial + 1;
      samples = slow = saved = pipelines = loaded = playing = dropped = 0;
      recording = false; current = event = null;
      bins.fill(0);
    },
    get current() { return recording ? current : null; },
    end() { recording = false; },
    get pipelines() { return pipelines; },
    pipeline() {
      pipelines++;
      if (recording) { current.pipelines++; if (current.phase === 'playing') playing++; }
      else loaded++;
    },
    drop() { dropped++; },
    begin(phase, distance) {
      flush(current);
      recording = true;
      current = frames[serial++ % frames.length];
      current.id = serial;
      current.phase = phase;
      current.distance = distance;
      current.intervalMs = current.totalMs = current.simulationMs = current.drawMs = current.updateMs =
        current.hudMs = current.queueMs = current.pending = null;
      current.count = current.materialCount = current.pipelines = current.eventCount = 0;
      current.lastEvent = event;
      current.times.fill(NaN);
      current.draws.fill(0);
      return current;
    },
    interval(ms) {
      if (!current || !(ms > 0)) return;
      current.intervalMs = ms;
      bins[Math.min(1000, Math.floor(ms))]++;
      samples++;
    },
    event(name) {
      if (!recording) return;
      current.lastEvent = event = name;
      if (current.eventCount < current.events.length) current.events[current.eventCount++] = name;
    },
    material(id) {
      if (recording && current.materialCount < current.materials.length) current.materials[current.materialCount++] = id;
    },
    // Late GPU samples may arrive after a stall was archived or after a retry.
    gpu(id, stamps, n, queue) {
      if (id < first) return;
      const r = frames[(id - 1) % frames.length];
      if (r.id !== id) return;
      r.queueMs = queue;
      for (let i = 0; i < n; i++) {
        const duration = Number(stamps[2*i+1] - stamps[2*i]) / 1e6;
        if (duration >= 0) r.times[i] = duration;
      }
      if (r !== current) {
        for (const s of stalls) if (s.id === id) copy(s, r);
        for (const s of notable) if (s.id === id) copy(s, r);
      }
    },
    snapshot() {
      return { frames: values(frames), stalls: values(stalls), notable: values(notable),
        histogram: { samples, bucketMs: 1, overflowMs: 1000, counts: Array.from(bins) },
        pipelines: { total: pipelines, outsideFrames: loaded, playing }, dropped };
    }
  };
}

// r188 exposes one hook per native render/compute pass. Respect existing
// renderer timers and restore the per-backend hooks on teardown. Never poll,
// block the frame, or change a device prototype.
export function attachPassTrace(backend, trace, reportQueue) {
  const device = backend.device;
  const supported = device.features.has('timestamp-query') && typeof backend.initTimestampQuery === 'function';
  const undo = [], slots = [];
  // A light can record its shadow pass after the eye pass has begun.
  // Three resumes the parent without issuing a second timestamp callback.
  const contextPasses = new Map();
  let active, label, slot, drawPass = -1, frame = 0, closed = false;
  function hook(key, wrap) {
    const original = backend[key];
    if (typeof original !== 'function') return;
    const own = Object.hasOwn(backend, key);
    const installed = backend[key] = wrap(original);
    undo.push(() => {
      if (backend[key] !== installed) return;
      if (own) backend[key] = original;
      else delete backend[key];
    });
  }
  const bytes = passLimit * 16;
  if (supported) for (let i = 0; i < 4; i++) {
    const querySet = device.createQuerySet({ type: 'timestamp', count: passLimit * 2 });
    slots.push({ querySet, busy: false, ready: false,
      writes: Array.from({ length: passLimit }, (_, j) => ({
        querySet, beginningOfPassWriteIndex: j*2, endOfPassWriteIndex: j*2+1
      })),
      buffer: device.createBuffer({ size: bytes, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
      read: device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }) });
  }
  function stamp(name) {
    drawPass = -1;
    if (!active) return;
    if (active.count >= passLimit) { trace.drop(); return; }
    const i = active.count++;
    active.names[i] = name;
    if (!slot) return;
    const pair = slot.writes[i];
    pair.beginningOfPassWriteIndex = i*2;
    return pair;
  }
  hook('initTimestampQuery', original => function (context, descriptor) {
    original.call(this, context, descriptor);
    if (!active) return;
    // An external query already owns this pass. Do not replace its
    // timestamp writes or attribute subsequent draws to the previous pass.
    if (descriptor.timestampWrites) { drawPass = -1; contextPasses.delete(context); return; }
    const count = active.count;
    const writes = stamp(context.camera?.isOrthographicCamera && label === 'scene' ? 'shadow' : label);
    if (writes) descriptor.timestampWrites = writes;
    if (active.count > count) drawPass = count;
    contextPasses.set(context, drawPass);
  });
  const seen = new WeakSet();
  hook('draw', original => function (object, info) {
    // GPU duration is null on devices without timestamp-query. Keep the
    // actual draw count, including the zero-call case of culled objects.
    const pass = object.context ? contextPasses.get(object.context) : drawPass;
    const before = info?.render?.drawCalls;
    const material = object.material;
    if (material && !seen.has(material)) {
      seen.add(material);
      trace.material(material.id);
    }
    const result = original.apply(this, arguments);
    if (active && pass >= 0 && Number.isFinite(before)) {
      active.draws[pass] += Math.max(0, info.render.drawCalls - before);
    }
    return result;
  });
  for (const key of ['createRenderPipeline', 'createComputePipeline']) {
    hook(key, original => function (...args) {
      trace.pipeline();
      return original.apply(this, args);
    });
  }
  function readback(s) {
    s.ready = false;
    s.read.mapAsync(GPUMapMode.READ).then(() => {
      if (closed) return;
      try {
        const stamps = new BigUint64Array(s.read.getMappedRange());
        const span = Number(stamps[s.n*2-1] - stamps[0]) / 1e6;
        trace.gpu(s.id, stamps, s.n, span >= 0 ? span : null);
        if (span >= 0) {
          backend.renderer?.racco?.diagnostics?.gpu(span);
          reportQueue?.(span);
        }
      } finally { s.read.unmap(); }
    }, () => { if (!closed) trace.drop(); }).finally(() => { s.busy = false; });
  }
  return {
    supported, stamp,
    pass(name) { label = name; },
    begin() {
      frame++;
      for (const s of slots) if (s.ready && frame - s.frame >= 2) readback(s);
      drawPass = -1;
      label = 'scene';
      active = trace.current;
      slot = slots.find(s => !s.busy);
      if (active && supported && !slot) trace.drop();
    },
    end() {
      const s = slot, r = active;
      slot = active = null;
      contextPasses.clear();
      if (!s || !r?.count) return;
      const encoder = device.createCommandEncoder();
      encoder.resolveQuerySet(s.querySet, 0, r.count*2, s.buffer, 0);
      encoder.copyBufferToBuffer(s.buffer, 0, s.read, 0, r.count*16);
      device.queue.submit([encoder.finish()]);
      s.id = r.id; s.n = r.count; s.frame = frame;
      s.ready = s.busy = true;
    },
    dispose() {
      closed = true;
      contextPasses.clear();
      for (const restore of undo.reverse()) restore();
      for (const s of slots) { s.querySet.destroy(); s.buffer.destroy(); s.read.destroy(); }
    }
  };
}

// Count actual device calls, including native ocean kernels which bypass
// Three's render backend. Buffer sizes are requested bytes, not resident
// memory. Texture allocation counts are kept separate from graph estimates.
const watchers = new WeakMap();
export function watchDevice(device, trace) {
  const buckets = new Map();
  function count(kind, descriptor) {
    const phase = trace.current?.phase ?? "outsideFrames";
    let row = buckets.get(phase);
    if (!row) {
      row = { render: 0, compute: 0, textures: 0, buffers: 0, requestedBufferBytes: 0, largestBuffer: 0 };
      buckets.set(phase, row);
    }
    row[kind]++;
    if (kind === "buffers") {
      row.requestedBufferBytes += descriptor.size;
      row.largestBuffer = Math.max(row.largestBuffer, descriptor.size);
    }
  }
  // A game trace may reset independently of the device lifetime counters.
  let watcher = watchers.get(device);
  if (!watcher) {
    watcher = observeRequests(device);
    watchers.set(device, watcher);
  }
  watcher.listeners.add(count);
  return {
    snapshot: () => ({
      tracked: watcher.tracked,
      phases: Object.fromEntries([...buckets].map(([k, v]) => [k, { ...v }]))
    }),
    reset: () => buckets.clear(),
    dispose() {
      if (watcher.listeners.delete(count) && !watcher.listeners.size) {
        watcher.dispose();
        watchers.delete(device);
      }
    }
  };
}

function observeRequests(device) {
  const undo = [], listeners = new Set();
  const methods = {
    createRenderPipeline: "render",
    createRenderPipelineAsync: "render",
    createComputePipeline: "compute",
    createComputePipelineAsync: "compute",
    createBuffer: "buffers",
    createTexture: "textures"
  };
  for (const [name, kind] of Object.entries(methods)) {
    const original = device[name];
    if (typeof original !== "function") continue;
    const own = Object.hasOwn(device, name);
    function observe(descriptor) {
      const result = original.call(this, descriptor);
      for (const count of listeners) count(kind, descriptor);
      return result;
    }
    try {
      device[name] = observe;
    } catch {
      continue;
    }
    undo.push(() => {
      if (device[name] !== observe) return;
      if (own) device[name] = original;
      else delete device[name];
    });
  }
  return {
    listeners, tracked: undo.length,
    dispose() {
      for (const restore of undo) restore();
    }
  };
}
