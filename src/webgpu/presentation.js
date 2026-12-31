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

// Build once per renderer scope. No extra pass, history, scene copy or
// readback. The grade is artistic, in linear RGB. Finish runs in writer
// space, before optional one-code-value interleaved gradient noise.
export function createPresentation(T, N, renderer, frame) {
  const { color, depth, depthSpace, grade, finish, dither, transfer = "renderer", label = "Presentation" } = frame;
  if (!color || (depth && !depthSpace)) throw TypeError("Expected linear colour and labelled depth");
  const linear = grade ? grade(color) : color;
  let rgb;
  switch (transfer) {
    case "renderer": rgb = linear; break;
    case "srgb": rgb = N.sRGBTransferOETF(linear); break;
    case "auto": rgb = encodeSrgb(N, linear, renderer.outputColorSpace === T.SRGBColorSpace); break;
    default: throw RangeError("Unknown display transfer " + transfer);
  }
  if (finish) rgb = finish(rgb);
  if (dither) {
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
    if (quad) return quad.render(renderer);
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
