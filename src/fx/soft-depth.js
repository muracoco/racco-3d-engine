// A missing depth prepass must not erase particles on a lower tier or while
// a renderer is being replaced. Shaders sample only when softResolution.x > 1.
// Both attachments and all materials are borrowed for this call.
export function bindSoftDepth(materials, camera, width, height, depth, color, distort = false) {
  for (const material of materials) {
    const u = material?.uniforms;
    if (!material?.userData?.softParticle || !u) continue;
    if (u.sceneDepth) u.sceneDepth.value = depth ?? null;
    if (u.softResolution) u.softResolution.value.set(depth ? width : 1, depth ? height : 1);
    if (u.cameraNear) u.cameraNear.value = camera.near;
    if (u.cameraFar) u.cameraFar.value = camera.far;
    if (u.sceneColor) u.sceneColor.value = depth ? color ?? null : null;
    if (u.distortionEnabled) u.distortionEnabled.value = depth && color && distort ? 1 : 0;
  }
}
