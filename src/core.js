import { Frustum, Matrix4 } from "three";
import { instantiateWasm } from "./wasm.js";

// Validate a module returning i8x16.splat(0) before fetching either binary.
export function loadCore({ fetcher, simd = true, packed = false } = {}) {
  const supported = simd && WebAssembly.validate(new Uint8Array([
    0,97,115,109,1,0,0,0, 1,5,1,96,0,1,123, 3,2,1,0,
    10,8,1,6,0,65,0,253,15,11
  ]));
  if (packed) {
    const url = supported ? new URL("../wasm/core-trs-simd.wasm", import.meta.url)
                          : new URL("../wasm/core-trs.wasm", import.meta.url);
    return instantiateWasm(url, { abi: 2, fetcher });
  }
  const url = supported ? new URL("../wasm/core-v2-simd.wasm", import.meta.url)
                        : new URL("../wasm/core-v2.wasm", import.meta.url);
  return instantiateWasm(url, { abi: 2, fetcher });
}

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
