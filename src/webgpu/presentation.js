// All intermediates are borrowed, scene-linear inputs. A direct scene needs
// no extra colour attachment. The actual output size is the destination,
// which may differ from the scene texture (DPR, dynamic scale, photo).
export function presentFrame(renderer, frame, target, draw, cut = false) {
  const prior = renderer.getRenderTarget();
  const face = prior && renderer.getActiveCubeFace?.();
  const mip = prior && renderer.getActiveMipmapLevel?.();
  try {
    if (prior !== target) renderer.setRenderTarget(target);
    draw();
    renderer.racco?.diagnostics?.presented({
      transfer: frame.transfer, depthSpace: frame.depth ? frame.depthSpace : null,
      motion: !!frame.motion, reactive: !!frame.reactive, cut,
      width: target?.width ?? renderer.domElement.width,
      height: target?.height ?? renderer.domElement.height,
      target: target ? "texture" : "canvas"
    });
  } finally {
    if (prior !== target) renderer.setRenderTarget(prior, face ?? 0, mip ?? 0);
  }
}

const sceneOutput = { transfer: "renderer" };
const materialOutput = { transfer: "material" };

export function presentScene(renderer, scene, camera, perMaterial = false) {
  presentFrame(renderer, perMaterial ? materialOutput : sceneOutput, null,
    () => renderer.render(scene, camera));
}

// Linear UNORM writers need an explicit transfer. A renderer or hardware
// sRGB writer supplies its own transfer and must not receive a second one.
export function encodeSrgb(T, rgb, writerEncodes = false) {
  if (writerEncodes) return rgb;
  const c = rgb.max(0);
  return T.mix(c.pow(1 / 2.4).mul(1.055).sub(.055), c.mul(12.92), T.step(c, T.vec3(.0031308)));
}

// Limit peak RGB as a unit, after the film grade and before the OETF.
// Midtones and black pass through exactly. The renderer-owned HDR route
// uses the renderer's existing shoulder instead.
export function highlightShoulder(rgb) {
  const c = rgb.max(0);
  const peak = c.r.max(c.g).max(c.b);
  const excess = peak.sub(.94).max(0);
  return c.mul(peak.min(.94).add(excess.div(excess.div(.06).add(1))).div(peak.max(1e-7)));
}

// One bounded scene-linear detail correction in the final pass. Games
// with existing taps provide their low-pass and native strength directly.
export function restoreDetail(N, center, low, amount) {
  const room = center.max(0).mul(.27).min(.055);
  const detail = center.sub(low).mul(amount).clamp(room.negate(), room);
  return center.add(detail.mul(N.luminance(center).smoothstep(.35, 1.14).oneMinus()));
}

export function upscaleStrength(N, renderer, sourceWidth, disabled) {
  return N.uniform(0).onRenderUpdate(() => {
    if (disabled?.() || renderer.getRenderTarget()) return 0;
    const scale = sourceWidth() / Math.max(1, renderer.domElement.width);
    return Math.min(1, Math.max(0, (1 - scale) * 2));
  });
}

// Build once per renderer scope. No extra pass, history, scene copy or
// readback. The grade is artistic, in linear RGB. Finish runs in writer
// space, before optional one-code-value interleaved gradient noise.
export function createPresentation(T, N, renderer, frame) {
  const { color, depth, depthSpace, grade, finish, dither, transfer = "renderer", label = "Presentation" } = frame;
  if (!color || (depth && !depthSpace)) throw TypeError("Expected linear colour and labelled depth");
  const base = grade ? grade(color) : color;
  const lut = frame.lut;
  const graded = lut ? gradeLut(N, base, lut.first, lut.second, lut.fade, lut.strength) : base;
  const linear = transfer === "renderer" || frame.shoulder === false ? graded : highlightShoulder(graded);
  const writerDither = transfer === "renderer" || (transfer === "auto" && renderer.outputColorSpace === T.SRGBColorSpace);
  let rgb;
  switch (transfer) {
    case "renderer": rgb = linear; break;
    case "srgb": rgb = N.sRGBTransferOETF(linear); break;
    case "auto": rgb = encodeSrgb(N, linear, renderer.outputColorSpace === T.SRGBColorSpace); break;
    default: throw RangeError("Unknown display transfer " + transfer);
  }
  if (finish) rgb = finish(rgb);
  if (dither && !writerDither) {
    const noise = N.screenCoordinate.xy.dot(N.vec2(.06711056, .00583715)).fract()
      .mul(52.9829189).fract().sub(.5).div(255);
    rgb = rgb.add(noise);
  }
  const output = N.vec4(rgb, 1);
  const options = { ...frame, transfer };
  let material, pipeline, quad;
  if (transfer === "srgb") {
    // RenderPipeline writes the already encoded values directly to the
    // destination. Its output transform must also stay off for PNG targets.
    pipeline = new T.RenderPipeline(renderer, output);
    pipeline.outputColorTransform = false;
    material = pipeline._quadMesh.material;
  } else {
    material = new T.NodeMaterial();
    material.depthTest = material.depthWrite = material.toneMapped = material.fog = false;
    material.fragmentNode = output;
    quad = new T.QuadMesh(material);
  }
  material.name = label;
  function draw() {
    if (quad) {
      if (!dither || !writerDither) return quad.render(renderer);
      const prior = renderer.dithering;
      try {
        renderer.dithering = true;
        return quad.render(renderer);
      } finally { renderer.dithering = prior; }
    }
    const { autoClear, toneMapping, outputColorSpace, dithering } = renderer;
    const xr = renderer.xr.enabled;
    try {
      renderer.autoClear = true;
      renderer.toneMapping = T.NoToneMapping;
      pipeline.render();
    } finally {
      renderer.xr.enabled = xr;
      renderer.dithering = dithering;
      renderer.outputColorSpace = outputColorSpace;
      renderer.toneMapping = toneMapping;
      renderer.autoClear = autoClear;
    }
  }
  return {
    material,
    present(target = null, cut = false) { presentFrame(renderer, options, target, draw, cut); },
    dispose() {
      if (pipeline) pipeline.dispose();
      else material.dispose();
      material.fragmentNode = null;
    }
  };
}

// Linear RGB, R advances fastest. The LUT is a borrowed 3D texture with
// linear filtering. Retain highlights outside the unit cube.
export function gradeLut(N, rgb, first, second, fade = 0, strength = 1) {
  function read(map) {
    const { width, height, depth } = map.image;
    if (!(map.isData3DTexture && width === height && width === depth && width > 1))
      throw TypeError('Expected a cubic 3D LUT');
    const point = rgb.clamp().mul(width-1).add(.5).div(width);
    return N.texture3D(map, point).level(0).rgb;
  }
  const a = read(first);
  const result = second ? N.mix(a, read(second), N.float(fade).clamp()) : a;
  return rgb.add(result.sub(rgb.clamp()).mul(N.float(strength).clamp())).max(0);
}
