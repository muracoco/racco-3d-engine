// Authoring entry. The runtime byte loader never imports the generator.
export async function generateNavigation(meshes, { radius = .25, height = 1, tileSize } = {}) {
  const { threeToSoloNavMesh, threeToTiledNavMesh } = await import("@recast-navigation/three");
  const config = {
    cs: .1, ch: .1, walkableRadius: Math.ceil(radius / .1),
    walkableHeight: Math.max(3, Math.ceil(height / .1)), walkableClimb: 2
  };
  const build = tileSize ? threeToTiledNavMesh(meshes, { ...config, tileSize })
    : threeToSoloNavMesh(meshes, config);
  if (!build.success) throw Error(build.error);
  return build.navMesh;
}

export async function bakeNavigation(meshes, options) {
  const core = await import("@recast-navigation/core");
  await core.init();
  const mesh = await generateNavigation(meshes, options);
  try { return core.exportNavMesh(mesh); }
  finally { mesh.destroy(); }
}
