import { Frustum, Matrix4 } from "three";
export { loadCore } from "./core-loader.js";
export { createSpatialIndex } from "./core-spatial.js";

// World-space batches use identity mesh transforms. Omit camera to disable culling.
export function createCoreRenderPass(core) {
  const planes = new Float32Array(core.memory.buffer, core.frustum_planes(), 24);
  const clip = new Matrix4();
  const frustum = new Frustum();
  return (alpha = 1, camera) => {
    if (camera) {
      camera.updateWorldMatrix(true, false);
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(clip, camera.coordinateSystem, camera.reversedDepth);
      for (let i = 0; i < 6; i++) {
        const plane = frustum.planes[i];
        plane.normal.toArray(planes, i*4);
        planes[i*4+3] = plane.constant;
      }
    }
    core.world_prepare_render(alpha, !!camera);
  };
}
