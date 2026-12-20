// One owner per static geometry. Leave Three.js prototypes untouched.
export async function attachStaticBVH(mesh) {
  const { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } = await import("three-mesh-bvh");
  const { geometry, raycast } = mesh;
  if (!mesh.isMesh || mesh.isSkinnedMesh || mesh.isInstancedMesh || mesh.isBatchedMesh ||
      geometry.morphAttributes.position || geometry.boundsTree) {
    throw Error("Expected a static mesh with an unclaimed geometry");
  }
  const tree = computeBoundsTree.call(geometry, { indirect: true });
  mesh.raycast = acceleratedRaycast;
  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      if (mesh.raycast === acceleratedRaycast) mesh.raycast = raycast;
      if (geometry.boundsTree === tree) disposeBoundsTree.call(geometry);
    }
  };
}
