// NAGI 16c552b (MIT). This WGSL layout has three 256² bands. The
// caller owns the spectrum, scale and display policy, including foam.
import frequencyKernel from "./frequency-kernel.js";
import { horizontal, vertical, interpolate, downsample } from "./ocean-kernels.js";
import { createSpectralFrames, spectralPairs } from "./spectral-frames.js";

const N = 256, bands = 3, rows = N * bands, count = N * rows;
const cache = new WeakMap();

function pipelineDescriptors(device) {
  return [frequencyKernel, horizontal, vertical, interpolate, downsample].map((code, i) => {
    const label = "NAGI " + ["dispersion", "rows", "columns", "surface", "mips"][i];
    const shader = device.createShaderModule({ label, code });
    return { label, layout: "auto", compute: { module: shader, entryPoint: "main" } };
  });
}

export async function prepareKernels(device) {
  if (cache.has(device) || !device.createComputePipelineAsync) return;
  const pipelines = await Promise.all(pipelineDescriptors(device).map(d => device.createComputePipelineAsync(d)));
  cache.set(device, pipelines);
}

function kernels(device) {
  if (!cache.has(device)) cache.set(device, pipelineDescriptors(device).map(d => device.createComputePipeline(d)));
  return cache.get(device);
}

export function checkOceanLimits(device) {
  const limits = device.limits;
  if (limits.maxStorageBufferBindingSize < count * 16 ||
      limits.maxComputeWorkgroupStorageSize < N * 16 || limits.maxComputeInvocationsPerWorkgroup < 64 ||
      limits.maxComputeWorkgroupSizeX < 64 || limits.maxStorageTexturesPerShaderStage < 2 ||
      limits.maxComputeWorkgroupsPerDimension < count / 64) throw Error("Unsupported FFT limits");
}

export function createSpectralOcean(THREE, renderer, {
  domains, spectrum, spatialScale, heightLimits, stats = {}, stamp
}) {
  if (domains.length !== bands || heightLimits.length !== bands ||
      !Number.isFinite(spatialScale) || spatialScale <= 0) throw Error("Invalid spectral bands");
  const { backend } = renderer, { device } = backend;
  checkOceanLimits(device);
  const start = performance.now();
  const buffers = [], textures = [];
  const [expand, evolve, transform, blend, reduce] = kernels(device);
  let bytes = 0;
  function allocate(label, size, usage, initial) {
    const buffer = device.createBuffer({ label: "NAGI " + label, size, usage });
    buffers.push(buffer);
    bytes += size;
    if (initial) device.queue.writeBuffer(buffer, 0, initial);
    return buffer;
  }
  function field() {
    const texture = new THREE.StorageTexture(N, N);
    textures.push(texture);
    texture.type = THREE.HalfFloatType;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.mipmapsAutoUpdate = false;
    texture.name = "NAGI field " + textures.length;
    renderer.initTexture(texture);
    bytes += 8 * (4 * N * N - 1) / 3;
    return texture;
  }
  function group(pipeline, resources) {
    return device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: resources.map((item, binding) => ({ binding, resource: item.isTexture
        ? backend.get(item).texture.createView({ baseMipLevel: 0, mipLevelCount: 1 }) : { buffer: item } })) });
  }
  function dispatch(pass, pipeline, bindings, x, y = 1) {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindings);
    pass.dispatchWorkgroups(x, y);
  }
  function dispose() {
    for (const texture of textures) texture.dispose();
    for (const buffer of buffers) buffer.destroy();
    buffers.length = textures.length = 0;
    stats.bytes = 0;
    stats.status = "released";
    stats.backend = "cpu";
  }

  try {
    const { STORAGE, COPY_SRC, COPY_DST, UNIFORM } = GPUBufferUsage;
    const { origin, table } = spectrum(N, domains);
    if (!(origin instanceof Float32Array && origin.length === count * 4 &&
          table instanceof Float32Array && table.length === bands * 8385)) {
      throw Error("Invalid spectrum or octant table");
    }
    const initial = allocate("initial", origin.byteLength, STORAGE | COPY_DST, origin);
    const octants = allocate("octants", table.byteLength, STORAGE | COPY_DST, table);
    const frequencies = allocate("frequencies", count * 4, STORAGE | COPY_SRC);
    const init = device.createCommandEncoder();
    const preparation = init.beginComputePass();
    dispatch(preparation, expand, group(expand, [frequencies, octants]), count / 64);
    preparation.end();
    device.queue.submit([init.finish()]);
    // Only the immutable seed and compact octant table cross the API once.
    octants.destroy();
    bytes -= table.byteLength;
    const scratch = allocate("rows", count * 8, STORAGE);
    const snapshots = [0, 1, 2, 3].map(i => allocate("snapshot " + i, count * 8, STORAGE));
    // At most two transforms are issued per pass, always to opposite parities.
    const clocks = [0, 1].map(() => allocate("clock", 8, UNIFORM | COPY_DST));
    const x = clocks.map(clock => group(evolve, [initial, frequencies, scratch, clock]));
    const y = snapshots.map(snapshot => group(transform, [scratch, snapshot]));
    const cascades = Array.from(domains, (domain, i) => {
      const output = { textures: [field(), field()], width: N, height: N };
      const constants = new Float32Array(5);
      constants[2] = domain * spatialScale;
      constants[3] = heightLimits[i];
      new Uint32Array(constants.buffer)[4] = i * N * N;
      const params = allocate("band " + i, constants.byteLength, UNIFORM | COPY_DST);
      const pairs = spectralPairs.map(([a, b]) => group(blend, [snapshots[a], snapshots[b], ...output.textures, params]));
      return { domain, output, pairs, params, constants };
    });
    // Keep just two writable textures per dispatch, as in the blend kernel.
    // A dispatch is a WebGPU usage scope: each pair reads the previous level
    // and writes a disjoint one without ending the pass or submitting again.
    const sampler = device.createSampler({ minFilter: "linear", magFilter: "linear" });
    const layout = reduce.getBindGroupLayout(0);
    const mips = [];
    const views = level => textures.map(texture =>
      backend.get(texture).texture.createView({ baseMipLevel: level, mipLevelCount: 1 }));
    let source = views(0);
    for (let level = 1, size = N / 2; size >= 1; ++level, size /= 2) {
      const target = views(level);
      for (let i = 0; i < textures.length; i += 2) {
        const entries = [sampler, source[i], source[i + 1], target[i], target[i + 1]]
          .map((resource, binding) => ({ binding, resource }));
        mips.push({ group: device.createBindGroup({ layout, entries }), groups: Math.ceil(size / 8) });
      }
      source = target;
    }
    Object.assign(stats, { backend: "webgpu", status: "ready", bytes, preparationMs: performance.now() - start,
      transforms: 0, updates: 0, used: 0, uploads: 2, readbacks: 0 });
    const clockValues = new Float32Array(2);
    const frames = createSpectralFrames();
    function fft(time, slot, pass) {
      const base = Math.floor(time / 120) * 120;
      clockValues[0] = time - base;
      clockValues[1] = base;
      device.queue.writeBuffer(clocks[slot % 2], 0, clockValues);
      dispatch(pass, evolve, x[slot % 2], rows);
      dispatch(pass, transform, y[slot], N, bands);
      ++stats.transforms;
      stats.phaseBase = base;
    }
    function update(time, rate, amplitude) {
      const encoder = device.createCommandEncoder({ label: "NAGI ocean" });
      // Raw kernels bypass Three's render/compute hooks. Attach the same
      // optional frame query, without creating a timer or synchronizing.
      const timestampWrites = stamp?.("spectrum");
      const pass = encoder.beginComputePass(timestampWrites ? { timestampWrites } : undefined);
      frames.update(time, rate, fft, pass);
      for (const band of cascades) {
        band.constants[0] = frames.alpha;
        band.constants[1] = amplitude;
        device.queue.writeBuffer(band.params, 0, band.constants);
        dispatch(pass, blend, band.pairs[frames.pair], N / 8, N / 8);
      }
      pass.setPipeline(reduce);
      for (const mip of mips) {
        pass.setBindGroup(0, mip.group);
        pass.dispatchWorkgroups(mip.groups, mip.groups);
      }
      pass.end();
      device.queue.submit([encoder.finish()]);
      ++stats.updates;
      ++stats.used;
    }
    return { size: N, stats, cascades, targets: cascades.map(c => c.output), bytes, update, dispose,
      reset: frames.reset,
      // Only the offline parity test copies this buffer to a staging resource.
      frequencies };
  } catch (error) {
    dispose();
    throw error;
  }
}
