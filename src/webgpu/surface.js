// Experimental fragment nodes. No retained renderer, textures or passes.
// Normals are unit vectors in the same tangent frame, positive Z hemisphere.
export function reorientDetail(N, base, detail) {
  const t = base.add(N.vec3(0, 0, 1));
  const u = detail.mul(N.vec3(-1, -1, 1));
  return t.mul(t.dot(u)).sub(u.mul(t.z)).normalize();
}

// Only differentiate the tangent perturbation, not the geometric normal
// already handled by getRoughness(). Evaluate in uniform fragment flow.
// Add unresolved variance to squared GGX alpha, not perceptual roughness.
export function detailFilter(N, tangentNormal, limit = .025) {
  const dx = N.dFdx(tangentNormal), dy = N.dFdy(tangentNormal);
  const variance = dx.dot(dx).add(dy.dot(dy)).mul(.25).min(limit);
  return roughness => roughness.pow2().pow2().add(variance).sqrt().sqrt().min(1);
}

// For separateLighting's keyResponse. Keep the ordinary physical response for
// the substrate. Distribute some of its diffuse energy over a wider cosine,
// and only evaluate a second GGX distribution where its coverage is nonzero.
// Inputs are linear, broad is the material's uncorrected roughness node.
// Call on non-metallic physical surfaces without clearcoat or sheen.
export function layeredDielectric(N, { broad, smooth, coverage, scatter, glint }) {
  return ({ lightColor, lightDirection, reflectedLight }, substrate) => {
    const directDiffuse = N.vec3(0).toVar(), directSpecular = N.vec3(0).toVar();
    substrate({ directDiffuse, directSpecular });
    const nl = N.normalView.dot(lightDirection);
    // Integral of max(n.l + w, 0) over the sphere = pi * (1 + w)^2.
    const wrap = .32;
    const spread = nl.add(wrap).max(0).div(Math.PI * (1 + wrap) ** 2);
    const through = N.diffuseContribution.mul(N.specularColor.oneMinus()).mul(lightColor).mul(spread);
    reflectedLight.directDiffuse.addAssign(N.mix(directDiffuse, through, scatter));
    // r188 has already added its geometric normal correction. Reuse exactly
    // that increment on the polished layer without differentiating in an If.
    const polished = smooth.add(N.roughness.sub(broad).max(0)).min(1).toVar();
    N.If(coverage.greaterThan(0), () => {
      const sharp = N.BRDF_GGX({
        lightDirection, f0: N.specularColorBlended, f90: N.specularF90, roughness: polished
      });
      directSpecular.assign(N.mix(directSpecular, sharp.mul(lightColor).mul(nl.clamp()), coverage));
    });
    if (glint) directSpecular.addAssign(glint(lightDirection).mul(lightColor).mul(nl.clamp()));
    reflectedLight.directSpecular.addAssign(directSpecular);
  };
}

// A thin dielectric film. Mean length is the length of a filtered,
// unnormalised mean normal. Convert lost variance into squared GGX alpha.
export function wetFilm(N, { viewCosine, roughness, wet, meanLength, ior = 1.333 }) {
  const f0 = ((ior - 1) / (ior + 1)) ** 2;
  const variance = meanLength.clamp().oneMinus().min(.12);
  const gloss = roughness.mul(.51).max(.16).pow(4).add(variance).sqrt().sqrt().min(1);
  const fresnel = viewCosine.abs().clamp().oneMinus().pow(5).mul(1-f0).add(f0);
  return { reflectance:fresnel.mul(wet), roughness:N.mix(roughness,gloss,wet) };
}
