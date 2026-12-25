// Adapt the per-material lighting model, not the renderer or its shared
// LightNodes. Three still owns the BRDF, shadow filtering and local lights.
// Irradiance is incident diffuse flux (before AO and the Lambert 1/pi).
export function separateLighting(material, { key, transmission, visibility, irradiance, backscatter, keyResponse, replacedLights }) {
  const setup = material.setupLightingModel;
  material.setupLightingModel = function (builder) {
    const model = setup.call(this, builder);
    const direct = model.direct;
    const projected = key.castShadow && builder.object.receiveShadow && builder.renderer.shadowMap.enabled;
    model.direct = function (data, context) {
      // A clustered receiver may already have evaluated these analytic
      // emitters. Leave them enabled for other materials in the same scene.
      if (replacedLights?.includes(data.lightNode.light)) return;
      if (data.lightNode.light === key) {
        // Shadow receivers already merged their horizon into the PCF result.
        const factor = projected ? transmission : transmission.mul(visibility);
        data.lightColor = data.lightColor.mul(factor);
        // Let a material redistribute *only* this light's contribution.
        // Give the callback an isolated destination for Three's usual BRDF.
        // The incident colour already includes the shadow and transmission.
        if (keyResponse) {
          return keyResponse(data, reflectedLight => direct.call(this, { ...data, reflectedLight }, context));
        }
        // Optional thin-sheet BRDF, in view space. Reuse shadowed key
        // radiance; the term must disappear with the sun, not glow in shade.
        if (backscatter) {
          data.reflectedLight.directDiffuse.addAssign(data.lightColor.mul(backscatter(data.lightDirection)));
        }
      }
      return direct.call(this, data, context);
    };
    if (irradiance) {
      const indirect = model.indirect;
      model.indirect = function (context) {
        // Replace the diffuse environment. Radiance (including clear coat),
        // analytic local lights and emissive are deliberately independent.
        context.context.irradiance.assign(irradiance);
        return indirect.call(this, context);
      };
    }
    return model;
  };
}
