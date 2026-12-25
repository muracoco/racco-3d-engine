// Direct output writes to the canvas once. r181's default final quad tone maps even
// unlit sky and HUD materials. Match WebGL's per-material tone mapping,
// transfer function and fog order without allocating an HDR frame buffer.
export function installDirectOutput(THREE, renderer) {
  const background = new THREE.Color();
  renderer.racco.renderDirect = (scene, camera) => {
    const { toneMapping, outputColorSpace } = renderer;
    const original = scene.background;
    try {
      renderer.racco.direct = toneMapping;
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;
      if (original?.isColor) scene.background = background.copyLinearToSRGB(original);
      renderer.render(scene, camera);
    } finally {
      scene.background = original;
      renderer.toneMapping = toneMapping;
      renderer.outputColorSpace = outputColorSpace;
      renderer.racco.direct = null;
    }
  };
}

export function directOutput(THREE, T, material, source, toneMapping) {
  const tone = source.toneMapped && (!source.isShaderMaterial || source.fragmentShader.includes("<tonemapping_fragment>"));
  const srgb = !source.isShaderMaterial || source.fragmentShader.includes("<colorspace_fragment>");
  const fog = source.fog && (!source.isShaderMaterial || source.fragmentShader.includes("<fog_fragment>"));
  material.setupOutput = function (builder, rgba) {
    if (tone) rgba = T.toneMapping(toneMapping, T.toneMappingExposure, rgba);
    if (srgb) rgba = T.renderOutput(rgba, THREE.NoToneMapping, THREE.SRGBColorSpace);
    if (fog && builder.scene.fog) {
      const volume = builder.scene.fog;
      const color = T.reference("color", "color", volume).workingToColorSpace(THREE.SRGBColorSpace).rgb;
      const strength = T.densityFogFactor(T.reference("density", "float", volume));
      rgba = T.vec4(T.mix(rgba.rgb, color, strength), rgba.a);
    }
    return this.premultipliedAlpha ? this.setupPremultipliedAlpha(builder, rgba) : rgba;
  };
}

// IEC 61966-2-1 transfer only. Tone mapping, gamut and alpha are independent.
// Use these nodes for raw byte maps or a linear UNORM writer. An sRGB
// texture view / renderer output shader already performs the conversion.
export const srgbToLinear = x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
export const linearToSrgb = x => x <= .0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - .055;

export function decodeSrgb(T, rgb) {
  const c = rgb.max(0);
  return T.mix(c.add(.055).div(1.055).pow(2.4), c.div(12.92), T.step(c, T.vec3(.04045)));
}

export function encodeSrgb(T, rgb, writerEncodes = false) {
  if (writerEncodes) return rgb;
  const c = rgb.max(0);
  return T.mix(c.pow(1 / 2.4).mul(1.055).sub(.055), c.mul(12.92), T.step(c, T.vec3(.0031308)));
}
