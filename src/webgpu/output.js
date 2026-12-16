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
