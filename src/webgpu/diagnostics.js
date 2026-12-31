// Dynamically loaded by selectRenderer only when explicitly requested. One
// record per selection, including a fallback. No adapter IDs or network I/O.
import { attachPassTrace, createFrameTrace, watchDevice } from './trace.js';

const limits = [
  'maxTextureDimension2D', 'maxTextureDimension3D', 'maxBufferSize',
  'maxStorageBufferBindingSize', 'maxStorageTexturesPerShaderStage',
  'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage',
  'maxComputeWorkgroupSizeX', 'maxComputeInvocationsPerWorkgroup'
];

function capabilities(value) {
  return {
    features: Array.from(value.features ?? []).sort(),
    limits: Object.fromEntries(limits.filter(key => value.limits?.[key] != null)
      .map(key => [key, value.limits[key]]))
  };
}

function timings() {
  return { count: 0, totalMs: 0, lastMs: null, maxMs: null };
}

function add(row, ms) {
  row.count++;
  row.totalMs += ms;
  row.lastMs = ms;
  row.maxMs = Math.max(row.maxMs ?? 0, ms);
}

function deviceMetrics() {
  return {
    device: null, deviceMs: null, resources: null, activeResources: null,
    firstSubmissionMs: null, submissions: timings(), cpu: timings(), gpu: timings(),
    presentation: null, canvasFrames: 0, maxPresentationsPerFrame: 0, lastFrame: null
  };
}

export function createRendererDiagnostics(initial, notify) {
  const start = performance.now();
  const data = { initial, backend: null, reason: null, stage: 'adapter', failure: null,
    initMs: null, adapter: null, requested: null, previousDevice: null, ...deviceMetrics() };
  const phase = { phase: 'frame' };
  let info, before;
  function work() {
    return { draws: info.render.drawCalls, triangles: info.render.triangles,
      renders: info.render.calls, computes: info.compute.calls };
  }
  let requests, trace, passes, frameStart, canvasDraws = 0, disposed = false;
  function snapshot() {
    return structuredClone({ ...data, resources: requests?.snapshot() ?? data.resources });
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    passes?.dispose();
    data.resources = requests?.snapshot() ?? null;
    requests?.dispose();
    requests = null;
    passes = trace = info = before = null;
  }
  function publish() {
    // An observer must never affect device selection.
    try {
      notify?.(snapshot);
      if (globalThis.dispatchEvent && globalThis.CustomEvent)
        globalThis.dispatchEvent(new CustomEvent('racco-renderer', { detail: { snapshot } }));
    } catch (error) { console.warn('Renderer diagnostics', error); }
  }
  return {
    snapshot,
    stage(name) { if (!disposed) data.stage = name; },
    get stageName() { return data.stage; },
    adapter(adapter) { data.adapter = capabilities(adapter); },
    async request(adapter, descriptor) {
      const before = performance.now();
      const features = Array.from(descriptor.requiredFeatures ?? []);
      if (adapter.features?.has('timestamp-query') && !features.includes('timestamp-query'))
        features.push('timestamp-query');
      if (!disposed) data.requested = { features, limits: { ...descriptor.requiredLimits } };
      const device = await adapter.requestDevice({ ...descriptor, requiredFeatures: features });
      if (disposed) return device;
      data.deviceMs = performance.now() - before;
      data.device = capabilities(device);
      requests = watchDevice(device, { get current() { return frameStart == null ? null : phase; } });
      data.stage = 'renderer';
      return device;
    },
    selected(backend, reason = null) {
      // Games can switch to GL without starting a new selection. Preserve
      // the failed attempt separately and ignore any pending GPU timings.
      if (backend === 'webgl2' && data.device) {
        dispose();
        const fresh = deviceMetrics();
        data.previousDevice = Object.fromEntries(Object.keys(fresh).map(key => [key, data[key]]));
        Object.assign(data, fresh);
      }
      data.backend = backend;
      data.reason = reason;
      data.initMs ??= performance.now() - start;
      data.stage = 'ready';
      publish();
    },
    failure(stage, error) {
      if (disposed && data.backend) return;
      const reason = error?.message ?? String(error);
      data.failure = { stage, reason, elapsedMs: performance.now() - start };
      data.reason = reason;
      data.stage = 'failed';
      publish();
    },
    submitted(ms) {
      if (disposed) return;
      data.firstSubmissionMs ??= performance.now() - start;
      add(data.submissions, ms);
    },
    gpu(ms) { if (!disposed) add(data.gpu, ms); },
    presented(details) {
      if (disposed) return;
      if (details.target === "canvas" && frameStart != null) canvasDraws++;
      data.presentation = { ...details, count: (data.presentation?.count ?? 0) + 1 };
    },
    begin(renderer, externalTrace = false) {
      if (disposed) return;
      frameStart = performance.now();
      canvasDraws = 0;
      info = renderer.info;
      if (info?.render && info.compute) before = work();
      // Keep the first submission identical to a normal start, including
      // its deadline. Its queue time comes from the existing readiness
      // fence. Only time passes in subsequent frames, or reuse host timers.
      if (externalTrace || !data.cpu.count || !data.device?.features.includes('timestamp-query')) return;
      trace ??= createFrameTrace();
      passes ??= attachPassTrace(renderer.backend, trace);
      trace.begin('frame');
      passes.begin();
    },
    end() {
      if (disposed || frameStart == null) return;
      if (trace?.current) { passes.end(); trace.end(); }
      if (before) {
        const after = work();
        for (const key of Object.keys(after)) {
          // Respect applications that reset Three's per-frame counts inside draw().
          if (after[key] >= before[key]) after[key] -= before[key];
        }
        data.lastFrame = after;
        data.activeResources = { ...info.memory };
        info = before = null;
      }
      if (canvasDraws) data.canvasFrames++;
      data.maxPresentationsPerFrame = Math.max(data.maxPresentationsPerFrame, canvasDraws);
      add(data.cpu, performance.now() - frameStart);
      frameStart = undefined;
    },
    dispose
  };
}
