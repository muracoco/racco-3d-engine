import { visibleTimeout } from "./lifecycle.js";

// Attach a new canvas only after the requested backend AND the caller's
// optional resources have been verified. The original may still acquire GL.
export async function selectRenderer(canvas, {
  createWebGL, createWebGPU, prepare, disabledReason = "default",
  gpu, adapterOptions, timeoutMs = 15000, allowSoftware = false,
  initialBackend = createWebGPU ? "webgpu" : "webgl2",
  diagnostics = new URLSearchParams(globalThis.location?.search).get("raccoProfile") === "1"
}) {
  let probe;
  if (diagnostics) {
    try {
      const { createRendererDiagnostics } = await import("./webgpu/diagnostics.js");
      probe = createRendererDiagnostics(initialBackend,
        typeof diagnostics === "function" ? diagnostics : undefined);
    } catch (error) { console.warn("Renderer diagnostics unavailable", error); }
  }
  async function fallback(reason) {
    try {
      const result = await createWebGL(canvas, reason);
      probe?.selected("webgl2", reason);
      return result;
    } catch (error) {
      probe?.failure("webgl2", error);
      throw error;
    }
  }
  if (!createWebGPU) return fallback(disabledReason);
  let candidate, next, stop, expired = false;
  async function initialize() {
    const provider = gpu === undefined ? globalThis.navigator?.gpu : gpu;
    if (!provider) throw Error("unavailable");
    const adapter = await provider.requestAdapter(adapterOptions);
    if (expired) return;
    if (!adapter) throw Error("no adapter");
    probe?.adapter(adapter);
    if (!allowSoftware && (adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter ||
        /swiftshader|llvmpipe/i.test(adapter.info?.architecture ?? ""))) throw Error("software adapter");
    next = canvas.cloneNode(false);
    probe?.stage("device");
    candidate = await createWebGPU(next, adapter, probe);
    if (expired) { candidate.dispose(); return; }
    if (!candidate.backend?.isWebGPUBackend) throw Error("not native WebGPU");
    probe?.stage("prepare");
    await prepare?.(candidate);
    if (expired) return;
    if (candidate.racco?.lost) throw Error("device lost during setup");
    return candidate;
  }
  try {
    const ready = await Promise.race([initialize(), new Promise((_, reject) => {
      stop = visibleTimeout(() => {
        expired = true;
        reject(Error("WebGPU initialization timeout"));
      }, timeoutMs);
    })]);
    canvas.replaceWith(next);
    probe?.selected("webgpu");
    return ready;
  } catch (error) {
    if (probe && probe.stageName !== "failed") probe.failure(probe.stageName, error);
    try { candidate?.dispose(); } catch (reason) { console.warn("WebGPU cleanup", reason); }
    probe?.dispose();
    return fallback(error?.message ?? String(error));
  } finally { stop?.(); }
}

export function contextLost(renderer) {
  return renderer.backend?.isWebGPUBackend ? !!renderer.racco?.lost : renderer.getContext().isContextLost();
}

// Aligned hemisphere lights have the same normal-dependent blend. Combine
// their two linear RGB endpoints so a new fill doesn't change shader variants.
// The caller owns both lights and keeps the fill out of the scene.
export function combineHemisphereLights(base, fill) {
  const sky = base.color.clone(), ground = base.groundColor.clone();
  let intensity = base.intensity;
  function setBaseIntensity(value) {
    intensity = value;
    base.intensity = value + fill.intensity;
    const weight = base.intensity ? fill.intensity / base.intensity : 0;
    base.color.copy(sky).lerp(fill.color, weight);
    base.groundColor.copy(ground).lerp(fill.groundColor, weight);
  }
  setBaseIntensity(intensity);
  return {
    setBaseIntensity,
    dispose() {
      base.color.copy(sky);
      base.groundColor.copy(ground);
      base.intensity = intensity;
    }
  };
}

// Derive a smaller reflection source without resizing the visible sky.
// A cloned texture shares its Source, so never assign clone.image here.
export function createLightingTexture(THREE, texture, width, canvasFactory) {
  const image = texture.image;
  if (!Number.isInteger(width) || width < 2 || width % 2 || !image?.width ||
      image.width <= width || image.width !== 2 * image.height ||
      texture.type !== THREE.UnsignedByteType || texture.colorSpace !== THREE.SRGBColorSpace ||
      texture.isCompressedTexture || texture.isDataTexture) return texture.clone();
  try {
    const canvas = canvasFactory();
    if (!canvas) return texture.clone();
    canvas.width = width;
    canvas.height = width / 2;
    // The texture upload reads this temporary image back immediately. Avoid
    // queuing that read behind the scene on a GPU-backed canvas.
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return texture.clone();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const result = new THREE.Texture(canvas);
    result.colorSpace = texture.colorSpace;
    result.flipY = texture.flipY;
    result.wrapS = texture.wrapS;
    result.wrapT = texture.wrapT;
    result.anisotropy = texture.anisotropy;
    return result;
  } catch {
    return texture.clone();
  }
}
