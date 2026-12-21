import { RenderPipeline, UnsignedByteType } from "three/webgpu";
import { luminance, pass, uv, vec4 } from "three/tsl";

export function bright(rgb, threshold) {
  const y = luminance(rgb);
  return rgb.mul(y.sub(threshold).max(0).div(y.max(.0001)));
}

// With a borrowed pass, expose just a composable node. Otherwise own exactly
// one scene capture and one full-screen draw. All arithmetic stays scene-linear.
export function optical(options, params, build, track) {
  const { scene, camera, renderer, scenePass } = options;
  if (!scenePass && !(scene && camera && renderer?.isWebGPURenderer)) {
    throw TypeError("Supply a TSL renderer, scene and camera, or a scenePass");
  }
  const gl = renderer?.backend?.isWebGLBackend && renderer.getContext();
  const ldr = gl && !gl.getExtension("EXT_color_buffer_float");
  const capture = scenePass ?? pass(scene, camera, ldr ? { samples: 0, type: UnsignedByteType } : { samples: 0 });
  const input = capture.getTextureNode();
  const light = build(input, capture);
  const base = options.base ?? input.sample(uv());
  const combined = options.blend === "screen"
    ? base.rgb.add(base.rgb.clamp().oneMinus().mul(light.clamp()))
    : base.rgb.add(light);
  const outputNode = vec4(combined, base.a);
  const pipeline = scenePass ? null : new RenderPipeline(renderer, outputNode);
  let disposed = false;
  function update(dt) {
    if (disposed || !Number.isFinite(dt) || dt < 0) return;
    params.time.value += dt;
    track?.(camera ?? capture.camera);
  }
  update(0);
  return {
    ...params, outputNode, light, pipeline, update,
    render: pipeline ? () => { if (!disposed) pipeline.render(); } : undefined,
    dispose() {
      if (disposed) return;
      disposed = true;
      pipeline?.dispose();
      if (!scenePass) capture.dispose();
    }
  };
}
