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

// In r181 the light's shared shadow material keeps a dispose listener for
// every RenderObject. Disposing a geometry only clears its attribute cache,
// so a retired caster can keep its entire former scene alive. Release just
// that draw, leaving other casters and the light's pipelines in use.
export function bindShadowDrawLifetime(objects) {
  const create = objects?.createRenderObject;
  if (typeof create !== "function") return;
  const live = new Set();
  objects.createRenderObject = function (...args) {
    const draw = create.apply(this, args);
    if (!draw.material.isShadowPassMaterial) return draw;
    // Multiple instanced meshes can use one geometry and retire separately.
    const owner = draw.object.isInstancedMesh ? draw.object : draw.geometry;
    const release = () => draw.dispose();
    const dispose = draw.onDispose;
    live.add(draw);
    draw.onDispose = function () {
      if (!live.delete(draw)) return;
      owner.removeEventListener("dispose", release);
      dispose.call(this);
    };
    owner.addEventListener("dispose", release);
    return draw;
  };
  // A replacement renderer can keep using the same meshes. Release their
  // old draws while Three still has the node state needed by onDispose.
  return () => {
    objects.createRenderObject = create;
    for (const draw of live) draw.dispose();
  };
}

// Three r181 device ownership and readback. No scene, material or quality
// policy lives here. The host provides its Three namespace and its hooks.
export async function createWebGPURenderer(three, canvas, adapter, {
  descriptor = {}, install, onFailure, isFatal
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
  let releaseShadowDraws;
  function releaseResources() {
    try { releaseShadowDraws?.(); } finally { state.dispose?.(); }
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
    releaseShadowDraws = bindShadowDrawLifetime(renderer._objects);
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
