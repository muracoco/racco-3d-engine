// r181 otherwise includes a process-wide NodeBuffer id in the WGSL. Two
// identical instance layouts then compile separate pipelines. Give only the
// built-in matrix array a local name. Buffers and bindings stay per object.
export function nameInstanceMatrices(backend) {
  const create = backend.createNodeBuilder;
  if (typeof create !== "function") return;
  backend.createNodeBuilder = function (object, ...rest) {
    const builder = create.call(this, object, ...rest);
    if (!object?.isInstancedMesh || !builder.getUniformFromNode) return builder;
    const get = builder.getUniformFromNode;
    let matrices;
    builder.getUniformFromNode = function (node, type, stage, name) {
      if (!name && type === "buffer" && stage === "vertex" && node.bufferType === "mat4" &&
          node.value === object.instanceMatrix.array && (!matrices || matrices === node)) {
        matrices = node;
        name = "raccoInstanceMatrices";
      }
      return get.call(this, node, type, stage, name);
    };
    return builder;
  };
}

// Three r188 issues a queue.writeBuffer for each disconnected dirty
// range. NodeUniformsGroup keeps the complete, current CPU image, so a
// small gap (e.g. vec3 padding or a constant matrix) is safe to include.
// Never widen writes to a storage buffer or across submissions.
function coalesceUniformWrites(backend) {
  const update = backend.updateBinding;
  if (typeof update !== "function") return;
  backend.updateBinding = function (binding) {
    const ranges = binding.updateRanges;
    if (binding.isNodeUniformsGroup && ranges?.length > 1) {
      const first = ranges[0], last = ranges[ranges.length - 1];
      // r188 supplies sorted disjoint float ranges and clears them after
      // this call. Limit any extra traffic to one KiB per group.
      const count = last.start + last.count - first.start;
      if (count <= 256) {
        first.count = count;
        ranges.length = 1;
      }
    }
    return update.call(this, binding);
  };
}

// Keep compiled WebGPU state only until the incoming scene's first draw.
// Three r188 drops linked stages with the last RenderObject, even when its
// geometry is retired separately from its material. Take one cache reference
// per live render pipeline, never to the old object, texture or bind group.
// Use the normal Pipelines.delete path to balance its three reference counts.
export function retainRenderPipelines(renderer) {
  const cache = renderer._pipelines;
  if (!renderer.backend?.isWebGPUBackend || !(cache?.caches instanceof Map) ||
      typeof cache.get !== "function" || typeof cache.delete !== "function") return null;
  const leases = [];
  for (const pipeline of cache.caches.values()) {
    const { vertexProgram: vertex, fragmentProgram: fragment } = pipeline;
    if (pipeline.isComputePipeline || !(pipeline.usedTimes > 0) ||
        !(vertex?.usedTimes > 0 && fragment?.usedTimes > 0)) continue;
    const key = {};
    cache.get(key).pipeline = pipeline;
    pipeline.usedTimes++;
    vertex.usedTimes++;
    fragment.usedTimes++;
    leases.push(key);
  }
  return {
    count: leases.length,
    dispose() {
      for (const key of leases) cache.delete(key);
      leases.length = 0;
    }
  };
}

// In r181 the light's shared shadow material keeps a dispose listener for
// every RenderObject. Disposing a geometry only clears its attribute cache,
// so a retired caster can keep its entire former scene alive. Release just
// that draw, leaving other casters and the light's pipelines in use.
// A host can also supply an owner for short-lived objects that borrow
// both geometry and material. Their colour and auxiliary draws end together.
export function bindShadowDrawLifetime(objects, drawOwner) {
  const create = objects?.createRenderObject;
  if (typeof create !== "function") return;
  const live = new Set();
  // r181 RenderObject.setGeometry resets the attributes but leaves the
  // listener on the original geometry. dispose() only detaches it from
  // the current one. Move it on swaps, including multi-camera draws.
  let setGeometry;
  function changeGeometry(geometry) {
    const old = this.geometry;
    setGeometry.call(this, geometry);
    if (old === this.geometry) return;
    old.removeEventListener("dispose", this.onGeometryDispose);
    this.geometry.addEventListener("dispose", this.onGeometryDispose);
  }
  objects.createRenderObject = function (...args) {
    const draw = create.apply(this, args);
    if (draw.onGeometryDispose && draw.setGeometry) {
      setGeometry ??= draw.setGeometry;
      draw.setGeometry = changeGeometry;
    }
    let owner = drawOwner?.(draw.object);
    if (!owner) {
      if (!draw.material.isShadowPassMaterial) return draw;
      // Multiple instanced meshes can use one geometry and retire separately.
      if (draw.object.isInstancedMesh) owner = draw.object;
    }
    const release = () => draw.dispose();
    if (!owner && draw.onGeometryDispose) {
      // A shadow-only geometry retirement replaces the invalidation callback.
      // It must follow the current geometry as well.
      draw.geometry.removeEventListener("dispose", draw.onGeometryDispose);
      draw.onGeometryDispose = release;
    }
    const dispose = draw.onDispose;
    live.add(draw);
    draw.onDispose = function () {
      if (!live.delete(draw)) return;
      (owner ?? draw.geometry).removeEventListener("dispose", release);
      dispose.call(this);
    };
    (owner ?? draw.geometry).addEventListener("dispose", release);
    return draw;
  };
  // A replacement renderer can keep using the same meshes. Release their
  // old draws while Three still has the node state needed by onDispose.
  return () => {
    objects.createRenderObject = create;
    for (const draw of live) draw.dispose();
  };
}


// In r181 a sampler subscribes to its texture, but deleting a render binding
// only evicts the bind group. Its texture setter detaches that listener.
// Per-draw clones and the shader's template have different lifetimes.
function bindDrawBindings(bindings) {
  const remove = bindings?.deleteForRender;
  if (typeof remove !== "function") return;
  function detach(groups) {
    for (const group of groups) {
      // Shared groups (e.g. per-frame state) are borrowed by other shaders.
      if (group.bindings[0]?.groupNode?.shared) continue;
      for (const binding of group.bindings) if (binding.isSampler) binding.texture = null;
    }
  }
  bindings.deleteForRender = function (draw) {
    const result = remove.call(this, draw);
    detach(draw.getBindings());
    // RenderObjects calls Nodes.delete immediately after this hook. It
    // drops the template when this last reference count reaches zero.
    const state = draw.getNodeBuilderState();
    if (state.usedTimes === 1) detach(state.bindings);
    // The global MaterialReferenceNode cache remembers the last surface.
    // Its shader may point back to the environment's PMREM generator.
    for (const node of state.updateNodes) {
      if (node.isMaterialReferenceNode && node.reference === draw.material) node.reference = null;
    }
    return result;
  };
}

// Three r181's physical lighting node owns a module-wide DFG DataTexture.
// Its upload holds a dispose listener for *each* renderer. Track data uploads
// at allocation time, then retire just this device's binding. Other views can
// still use the same table. Ordinary image and target ownership is unchanged.
function bindDataTextureLifetime({ backend, _textures: textures }) {
  const { createTexture, destroyTexture } = backend;
  if (!textures || !createTexture || !destroyTexture) return;
  const uploaded = new Set();
  backend.createTexture = function (texture, ...args) {
    const result = createTexture.call(this, texture, ...args);
    if (texture.isDataTexture) uploaded.add(texture);
    return result;
  };
  backend.destroyTexture = function (texture, ...args) {
    uploaded.delete(texture);
    return destroyTexture.call(this, texture, ...args);
  };
  return () => {
    backend.createTexture = createTexture;
    backend.destroyTexture = destroyTexture;
    for (const texture of uploaded) {
      if (textures.has(texture)) textures.get(texture).onDispose?.();
    }
    uploaded.clear();
  };
}

// Three r181 device ownership and readback. No scene, material or quality
// policy lives here. The host provides its Three namespace and its hooks.
export async function createWebGPURenderer(three, canvas, adapter, {
  descriptor = {}, install, onFailure, isFatal, drawOwner
} = {}) {
  const { WebGPURenderer, PMREMGenerator, getConsoleFunction, setConsoleFunction } = three;
  const device = await adapter.requestDevice(descriptor);
  let renderer;
  try {
    renderer = new WebGPURenderer({ canvas, device, alpha: false, antialias: false });
  } catch (error) {
    device.destroy();
    throw error;
  }
  let disposed = false;
  const state = renderer.racco = { PMREMGenerator, lost: false, frame: null };
  let releaseDraws, releaseDataTextures, handoff;
  state.beginHandoff = () => {
    handoff?.dispose();
    handoff = retainRenderPipelines(renderer);
    return handoff;
  };
  function releaseResources() {
    handoff?.dispose();
    handoff = null;
    // Shared TSL nodes remember the last draw. Never detach another view.
    const exposure = three.TSL?.toneMappingExposure;
    if (exposure?.reference === renderer) exposure.reference = null;
    try {
      try { releaseDraws?.(); } finally { state.dispose?.(); }
    } finally { releaseDataTextures?.(); }
  }
  const fail = reason => {
    if (state.lost) return;
    state.lost = true;
    console.warn("Racco WebGPU failure", reason);
    queueMicrotask(() => { if (!disposed) onFailure?.(renderer, reason); });
  };
  try {
    await renderer.init();
    if (!renderer.backend.isWebGPUBackend || renderer.backend.device !== device) throw new Error("not native WebGPU");
    nameInstanceMatrices(renderer.backend);
    coalesceUniformWrites(renderer.backend);
    bindDrawBindings(renderer._bindings);
    releaseDataTextures = bindDataTextureLifetime(renderer);
    releaseDraws = bindShadowDrawLifetime(renderer._objects, drawOwner);
    renderer.capabilities = { getMaxAnisotropy: () => 16, maxTextureSize: device.limits.maxTextureDimension2D };
    // Offscreen shots, paused redraws and the test harness can render
    // multiple distinct scene frames within one animation callback.
    // r181 otherwise reuses the previous scene's shadow and frame uniforms.
    let lastFrame = -1;
    state.beginFrame = () => {
      const frame = renderer._nodes.nodeFrame;
      if (frame.frameId === lastFrame) frame.update();
      lastFrame = frame.frameId;
    };
    // A camera can outlive its last pass. For example, an empty view
    // stops updating shadows while the light remains available for reuse.
    state.clearRenderList = (scene, camera) => {
      renderer._renderLists.get(scene, camera, renderer.lighting).begin().finish();
    };
    // A light is reused across renderers. r181 caches its ShadowNode by
    // light alone. Disposing just shadow.map leaves the next WebGPU device
    // rendering into that cached target without attaching it to the light.
    state.shadowOwner = light => {
      const node = three.TSL.lights([light]).getLightNodes({ renderer })[0]?.shadowNode;
      if (node?.shadowMap !== light.shadow.map) return light.shadow.map;
      return { dispose() {
        node.dispose();
        // r181 normally drops the graph (and its old depth texture) on
        // the next setup. The light may now stay on WebGL indefinitely.
        node._node = null;
      } };
    };
    // Resize BEFORE a render pass starts. r181 resizes a shadow lazily in
    // updateBefore(), after the first receiving object may have cached the
    // old view. Retire both attachments before building any new bind groups.
    state.resizeShadow = shadow => {
      const target = shadow.map, { width, height } = shadow.mapSize;
      shadow.needsUpdate = true;
      if (!target || (target.width === width && target.height === height)) return;
      const previous = renderer.getRenderTarget();
      try {
        target.setSize(width, height);
        renderer.setRenderTarget(target);
        renderer.clear();
      } finally { renderer.setRenderTarget(previous); }
    };
    // Photos and explicit diagnostic probes only. Present GL-compatible
    // bottom-up rows, dropping the 256-byte WebGPU copy padding. Release
    // staging memory immediately, including on loss during an exposure.
    state.readPixels = async (target, x, y, width, height, output) => {
      const texture = renderer.backend.get(target.texture).texture;
      const row = width * 4, size = output.BYTES_PER_ELEMENT;
      const bytesPerRow = Math.ceil(row * size / 256) * 256;
      const stage = device.createBuffer({ size: bytesPerRow * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      try {
        const commands = device.createCommandEncoder();
        commands.copyTextureToBuffer({ texture, origin: [x, target.height - y - height, 0] },
          { buffer: stage, bytesPerRow }, [width, height, 1]);
        device.queue.submit([commands.finish()]);
        await stage.mapAsync(GPUMapMode.READ);
        const data = new output.constructor(stage.getMappedRange());
        for (let line = 0; line < height; line++) {
          const base = (height - 1 - line) * bytesPerRow / size;
          output.set(data.subarray(base, base + row), line * row);
        }
      } finally { stage.destroy(); }
    };
    install?.(renderer);
    renderer.onDeviceLost = info => fail(info.message || "device lost");
    // Three r188 filters reason="destroyed". The externally supplied device
    // can be released independently of its live renderer, including while
    // no frames are submitted. Normal owner disposal sets disposed first.
    device.lost.then(info => {
      if (!disposed && info.reason === "destroyed") fail(info.message || "device destroyed");
    });
    state.fail = fail;
    device.addEventListener("uncapturederror", event => fail(event.error.message));
    await renderer.setAnimationLoop(() => {
      const frame = state.frame;
      state.frame = null;
      if (!state.lost) frame?.();
    });
    // Three catches node build and validation errors internally. Do not
    // treat its emergency unlit material as a successful native frame.
    const previous = isFatal && getConsoleFunction();
    function report(level, message, ...details) {
      if (previous) previous(level, message, ...details);
      else console[level](message, ...details);
      if (level === "error" && isFatal(message)) fail(message);
    }
    if (isFatal) setConsoleFunction(report);
    const dispose = renderer.dispose.bind(renderer);
    renderer.dispose = () => {
      if (disposed) return;
      disposed = true;
      state.lost = true;
      state.frame = null;
      if (isFatal && getConsoleFunction() === report) setConsoleFunction(previous);
      try { releaseResources(); } finally {
        try { dispose(); } finally { device.destroy(); }
      }
    };
    return renderer;
  } catch (error) {
    disposed = state.lost = true;
    try { releaseResources(); } finally {
      try { renderer.dispose(); } finally { device.destroy(); }
    }
    throw error;
  }
}
