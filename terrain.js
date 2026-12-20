import * as THREE from "three";
import { createAssetLoader } from "./src/mesh-library.js";
import { attachStaticBVH } from "./src/bvh.js";

export async function createTerrain(scene, camera, renderer) {
  const loader = await createAssetLoader(renderer);
  const url = new URL("./terrain.glb", import.meta.url).href;
  const { scene: root } = await loader.loadGLTF(url).finally(() => loader.dispose());
  const mesh = root.getObjectByName("Terrain");
  if (!mesh?.material.map) throw Error("Missing terrain texture");
  const bvh = await attachStaticBVH(mesh);
  root.updateMatrixWorld(true);
  const marker = new THREE.Mesh(new THREE.SphereGeometry(.075),
    new THREE.MeshBasicMaterial({ color: 0xffb333 }));
  const sun = new THREE.DirectionalLight(0xfff4df, 2.5);
  sun.position.set(3, 5, 1);
  scene.add(root, marker, sun, new THREE.HemisphereLight(0xffffff, 0x88bbff, 1.6));
  camera.position.set(4, 3.8, 5);
  camera.lookAt(0, .35, 0);
  const ray = new THREE.Raycaster();
  ray.firstHitOnly = true;
  ray.ray.direction.set(0, -1, 0);
  const label = document.querySelector("#legend");
  let t = 0;
  addEventListener("pagehide", event => {
    if (event.persisted) return;
    bvh.dispose();
    mesh.material.map.dispose();
    mesh.material.dispose();
    mesh.geometry.dispose();
    marker.material.dispose();
    marker.geometry.dispose();
  });
  return {
    step(dt) { t += dt; },
    sync() {
      ray.ray.origin.set(1.5 * Math.cos(t), 3, 1.2 * Math.sin(2*t));
      const [hit] = ray.intersectObject(mesh, false);
      marker.visible = !!hit;
      if (hit) marker.position.copy(hit.point);
      label.textContent = hit ? "BVH hit · height " + hit.point.y.toFixed(3) : "BVH miss";
    }
  };
}
