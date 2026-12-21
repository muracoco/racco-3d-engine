// One owner per static geometry. Leave Three.js prototypes untouched.
export async function attachStaticBVH(mesh, { worker = false, signal } = {}) {
  const { geometry, raycast } = mesh;
  if (!mesh.isMesh || mesh.isSkinnedMesh || mesh.isInstancedMesh || mesh.isBatchedMesh ||
      geometry.morphAttributes.position || geometry.boundsTree) {
    throw Error("Expected a static mesh with an unclaimed geometry");
  }
  let builder, tree, disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    geometry.removeEventListener("dispose", dispose);
    signal?.removeEventListener("abort", dispose);
    if (tree) {
      if (mesh.raycast === acceleratedRaycast) mesh.raycast = raycast;
      if (geometry.boundsTree === tree) disposeBoundsTree.call(geometry);
    }
  }
  function check() {
    signal?.throwIfAborted();
    if (disposed || mesh.geometry !== geometry || geometry.boundsTree)
      throw new DOMException("Geometry no longer available", "AbortError");
  }
  let acceleratedRaycast, computeBoundsTree, disposeBoundsTree;
  geometry.addEventListener("dispose", dispose);
  signal?.addEventListener("abort", dispose, { once: true });
  try {
    check();
    ({ acceleratedRaycast, computeBoundsTree, disposeBoundsTree } = await import("three-mesh-bvh"));
    check();
    if (worker) {
      const { GenerateMeshBVHWorker } = await import("three-mesh-bvh/worker");
      check();
      builder = new GenerateMeshBVHWorker();
      const result = await builder.generate(geometry, {
        indirect: true, transferBuffers: false, setBoundingBox: false
      });
      check();
      tree = geometry.boundsTree = result;
    } else {
      tree = computeBoundsTree.call(geometry, { indirect: true });
    }
    mesh.raycast = acceleratedRaycast;
    return { dispose };
  } catch (error) {
    dispose();
    throw error;
  } finally {
    builder?.dispose();
  }
}
