// A fixed horizontal aperture projects into BOTH the volume and materials.
// Connections to the light, shadow and wave textures are borrowed. Positive Y
// is up. The solar direction points towards the light, in world coordinates.
export const waterGrids = Object.freeze({
  high: Object.freeze({ width: 64, height: 36, depth: 20, near: .45, far: 84 }),
  ultra: Object.freeze({ width: 96, height: 54, depth: 24, near: .45, far: 84 })
});

export function createWaterLight(T, N, {
  plate, size, sun, height = 8, meanLevel = 0, meanFocus = .36, spectrumSize = 256,
  wetLayer, fallbackTexture = plate
}) {
  if (!plate?.isTexture || !(size > 0 && Number.isFinite(size)) || !sun) {
    throw new TypeError("Expected a light map, world width and direction node");
  }
  // GPU-generated mip levels have no CPU images in Texture.mipmaps.
  // The surface pass supplies the red channel in the same units as the
  // static aperture. Both are sampled in world XZ, independent of the eye.
  const maxLod = plate.isRenderTargetTexture && plate.generateMipmaps
    ? Math.floor(Math.log2(Math.max(1, plate.image.width, plate.image.height)))
    : Math.max(0, plate.mipmaps.length - 1);
  const texelsPerMetre = Math.max(1, plate.image?.width ?? 1, plate.image?.height ?? 1) / size;
  const aperture = N.texture(plate);
  function apertureAt(xz, lod = 0) {
    return aperture.sample(xz.div(size).add(.5)).level(lod).r;
  }
  const waveLevel = N.uniform(meanLevel);
  const large = N.texture(fallbackTexture), normal = N.texture(fallbackTexture);
  const wave = N.uniform(new T.Vector4(1, 1, 0, 0));
  const emptyDepth = new T.DepthTexture(1, 1);
  const lightDepth = N.texture(emptyDepth);
  const lightMatrix = N.uniform(new T.Matrix4());
  const shadowSize = N.uniform(new T.Vector2());

  function setSpectrum(displacement, normals, span, scroll = 0) {
    if (!displacement || !normals || !(span?.x > 0 && span.y > 0)) {
      large.value = normal.value = fallbackTexture;
      wave.value.w = 0;
      return;
    }
    large.value = displacement;
    normal.value = normals;
    wave.value.set(1 / span.x, 1 / span.y, scroll, 1);
  }

  function setShadow(shadow) {
    const depth = shadow?.map?.depthTexture;
    lightDepth.value = depth ?? emptyDepth;
    if (depth) {
      lightMatrix.value.copy(shadow.matrix);
      shadowSize.value.set(depth.image.width, depth.image.height);
    } else shadowSize.value.set(0, 0);
    return !!depth;
  }

  // Include these inputs in a paused view's optical revision. Texture content
  // changes without a version bump require the producer's own revision too.
  function observeInputs(observe) {
    observe(large.value.id); observe(normal.value.id);
    observe(lightDepth.value.id); observe(lightDepth.value.version);
    observe(shadowSize.value.x); observe(shadowSize.value.y);
    for (const coefficient of lightMatrix.value.elements) observe(coefficient);
    observe(wave.value.x); observe(wave.value.y); observe(wave.value.z); observe(wave.value.w);
    observe(plate.version);
  }
  function crestAt(coord, mip) {
    // The large cascade displaces the coordinates
    // of the following band. Its alpha stores one minus compression.
    const rest = coord.add(N.vec2(0, wave.z));
    const advected = rest.add(large.sample(rest.mul(wave.x).add(.5)).level(0).yz);
    const local = normal.sample(advected.mul(wave.y).add(.5)).level(mip).toVar();
    const slope = local.xz.mul(2).sub(1);
    const facing = slope.dot(N.vec2(.54,.84));
    const focus = facing.mul(6).add(local.a.oneMinus().mul(3.2)).smoothstep(-.45, .92);
    return N.mix(meanFocus, focus, wave.w);
  }
  function shoreline(roughness, light) {
    const point = N.positionWorld;
    const footprint = N.fwidth(point.xz).length().max(.001).toVar();
    // A scanned mortar line should never expose a polished specular lobe
    // across the entire barrel. Keep the change in finish local to the tide.
    const porosity = roughness.clamp().toVar();
    const normal = N.normalWorldGeometry;
    const meanLength = wetLayer ? N.fwidth(normal).length().mul(-.05).add(1).toVar() : null;
    // Pale mineral ridges stay matte while the water darkens the porous
    // joints. Use the existing scanned microstructure, no noise overlay.
    const joint = porosity.smoothstep(.58,.91).toVar();
    roughness.assign(roughness.mul(.74).add(.22).max(.48));
    N.diffuseColor.rgb.mulAssign(N.mix(N.vec3(1.04,1.03,1.01), N.vec3(.88,.9,.91), joint));
    const tide = waveLevel;
    N.If(point.y.lessThan(tide.add(.5)).and(wave.w.greaterThan(0)), () => {
      const rest = point.xz.add(N.vec2(0, wave.z));
      const height = large.sample(rest.mul(wave.x).add(.5)).level(0).x;
      // Wick water higher through coarse pores. The slow mineral line is
      // anchored to the mean level, not painted onto every moving crest.
      const up = N.normalWorldGeometry.y.max(0);
      const datum = point.y.sub(tide).sub(porosity.mul(.11)).sub(joint.mul(.054)).add(up.mul(.07)).toVar();
      const wet = datum.sub(height).smoothstep(-.072,.115).oneMinus().toVar();
      const damp = datum.smoothstep(-.015,.25).oneMinus().toVar();
      const rim = datum.sub(.13).abs().smoothstep(.008,.118).oneMinus().mul(porosity).mul(wet.oneMinus());
      N.diffuseColor.rgb.mulAssign(N.mix(N.vec3(1), N.vec3(.52,.69,.76), wet.max(damp.mul(.68))));
      N.diffuseColor.rgb.addAssign(N.vec3(.031,.032,.022).mul(rim));
      if (wetLayer) {
        const film = wetLayer(N, { viewCosine:normal.dot(N.cameraPosition.sub(point).normalize()),
          meanLength, wet, roughness });
        roughness.assign(film.roughness);
        N.diffuseColor.rgb.mulAssign(film.reflectance.oneMinus());
      } else roughness.assign(N.mix(roughness, roughness.mul(.51).max(.27), wet));
    });
    // Only affect the direct term. The shadow map still terminates the
    // caustic, even when the surface is lit by an indirect source.
    const projected = point.xz.add(sun.xz.mul(N.float(height).sub(point.y).div(sun.y.max(.2)))).toVar();
    const direct = apertureAt(projected).mul(255 / 32).clamp().toVar();
    light.sunThroughRoof = N.mix(N.vec3(.34,.48,.59),N.vec3(1.06,1.08,1.04),direct).toVar();
    N.If(point.y.lessThan(height).and(footprint.lessThan(.5)).and(wave.w.greaterThan(0)), () => {
      const focus = crestAt(projected, footprint.mul(9.52).max(1).log2());
      const narrow = focus.smoothstep(.68,.98).mul(footprint.smoothstep(.05,.32).oneMinus());
      const gain = focus.mul(.75).add(narrow.mul(.62)).mul(footprint.smoothstep(.19,.5).oneMinus());
      light.sunThroughRoof.addAssign(N.vec3(.51,.87,.93).mul(gain).mul(direct));
    });
  }
  function sunAccess(p, ray, step, baked) {
    const access = N.vec3(baked).toVar();
    N.If(shadowSize.x.greaterThan(0), () => {
      // Orthographic sun. Three's shadow matrix already maps XY into [0,1].
      // WebGPU depth is [0,1] and the texture origin is at the top left.
      const centre = lightMatrix.mul(N.vec4(p, 1)).xyz.toVar();
      const border = centre.min(centre.oneMinus());
      const weight = border.x.min(border.y).min(border.z).smoothstep(0, .065);
      N.If(weight.greaterThan(0), () => {
        // Integrate coverage across the segment. A single binary comparison
        // makes the shadow of an arch jump between logarithmic depth slices.
        const offset = lightMatrix.mul(N.vec4(ray, 0)).xyz.mul(step.div(3)).toVar();
        const visible = (q) => {
          const uv = N.vec2(q.x, q.y.oneMinus());
          const texel = uv.mul(shadowSize).clamp(N.vec2(0), shadowSize.sub(1));
          const depth = lightDepth.load(N.ivec2(texel)).r;
          return depth.sub(q.z).smoothstep(-.001, .001);
        };
        const coverage = N.vec3(visible(centre.sub(offset)), visible(centre), visible(centre.add(offset)));
        access.assign(N.mix(N.vec3(baked), coverage, weight));
      });
    });
    return access;
  }
  // A single baked footprint replaces the three per-voxel procedural
  // aperture constructions. Sample at the same positions as the shadow map.
  function shaftLight(p, ray, step, access) {
    const slope = sun.xz.div(sun.y.max(.2));
    const patch = p.xz.add(slope.mul(N.float(height).sub(p.y))).toVar();
    const offset = ray.xz.sub(slope.mul(ray.y)).mul(step.div(3)).toVar();
    // The interval projected onto the roof grows to several metres across
    // far rays. Filter the aperture over that interval so the three taps
    // cannot resolve into detached dots. Keep the near shaft centre sharp.
    const lod = offset.length().mul(texelsPerMetre * .65).max(1).log2().min(maxLod).toVar();
    const light = N.vec3(apertureAt(patch.sub(offset), lod), apertureAt(patch, lod), apertureAt(patch.add(offset), lod)).toVar();
    return {
      beam: light.sub(32 / 255).max(0).dot(access).mul(3.7 * 255 / (223 * 3)),
      clear: light.mul(255 / 32).clamp().dot(access).div(3)
    };
  }
  // Filter over a depth interval, independent of the direction the camera
  // faces. Unresolved caustics contribute their mean, never a moving stripe.
  function sampleLight(p, ray, step, baked, allowShafts,
    path = sun.mul(N.float(height).sub(p.y).max(0).div(sun.y.max(.2)))) {
    const slope = sun.xz.div(sun.y.max(.2));
    const span = ray.xz.sub(slope.mul(ray.y)).length().max(.25).mul(step);
    const footprint = span.mul(wave.y).mul(spectrumSize).max(1);
    const mip = footprint.log2().clamp(2, Math.log2(spectrumSize));
    const contrast = footprint.smoothstep(spectrumSize*.12, spectrumSize*.5).oneMinus().mul(.5);
    const veins = N.mix(meanFocus, crestAt(p.add(path).xz, mip), contrast).toVar();
    const access = sunAccess(p, ray, step, baked);
    const focus = veins.mul(.69).add(.31).mul(allowShafts).toVar();
    const shaft = shaftLight(p, ray, step, access);
    return { veins, focus, shaft, visibility: shaft.clear.mul(focus).toVar() };
  }

  let disposed = false;
  return {
    waveLevel, apertureAt, shoreline, sampleLight, setShadow, setSpectrum, observeInputs,
    get spectral() { return wave.value.w === 1; },
    dispose() {
      if (disposed) return;
      disposed = true;
      setSpectrum();
      setShadow(null);
      emptyDepth.dispose();
    }
  };
}
