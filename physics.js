import * as THREE from "three";
import { createJoltWorld } from "./src/physics/jolt.js";

export async function createPhysics(scene, camera, redraw) {
  const world = await createJoltWorld();
  const floor = new THREE.Mesh(new THREE.BoxGeometry(12, .4, 12),
    new THREE.MeshStandardMaterial({ color: 0x254562 }));
  floor.position.y = -.2;
  floor.name = "Floor";
  world.add(floor, { size: [12, .4, 12], fixed: true });
  const sun = new THREE.DirectionalLight(0xffefdb, 3);
  sun.position.set(3, 8, 5);
  const grid = new THREE.GridHelper(12, 12, 0x759ab5, 0x446783);
  grid.position.y = .005;
  scene.add(floor, grid, sun, new THREE.HemisphereLight(0xe2faff, 0xaabbee, 1.6));
  camera.position.set(6, 6, 10);
  camera.lookAt(0, 2.1, 0);
  const shapes = [
    { name: "Box", geometry: new THREE.BoxGeometry(.95, .95, .95),
      material: new THREE.MeshStandardMaterial({ color: 0xff9645 }), size: [.95, .95, .95] },
    { name: "Sphere", geometry: new THREE.SphereGeometry(.46, 24, 16),
      material: new THREE.MeshStandardMaterial({ color: 0x38dfcc }), radius: .46 }
  ];
  const handles = [];
  function reset() {
    for (const handle of handles) {
      handle.dispose();
      scene.remove(handle.mesh);
    }
    handles.length = 0;
    for (let i = 0; i < 12; i++) {
      const row = Math.floor(i / 3);
      const shape = shapes[(i + 1) % 2];
      const mesh = new THREE.Mesh(shape.geometry, shape.material);
      mesh.name = shape.name;
      mesh.position.set((i % 3 - 1) * 1.45, 1.6 + row * 1.38, row * .06);
      mesh.rotation.set(.06 * row, .23 * i, .08 * row);
      handles.push(world.add(mesh, shape));
      scene.add(mesh);
    }
  }
  reset();
  const origin = new THREE.Vector3(0, 10, 0);
  const delta = new THREE.Vector3(0, -12, 0);
  const label = document.querySelector("#legend");
  const button = document.createElement("button");
  button.textContent = "Drop again";
  button.onclick = () => { reset(); redraw(); };
  document.querySelector("#pause").after(button);
  addEventListener("pagehide", event => {
    if (event.persisted) return;
    button.disabled = true;
    world.dispose();
    for (const item of [floor, grid, ...shapes]) {
      item.geometry.dispose();
      item.material.dispose();
    }
  });
  return {
    step: world.step,
    sync() {
      world.sync();
      const hit = world.raycast(origin, delta);
      label.textContent = hit
        ? "Center ray · " + hit.handle.mesh.name + " · height " + (origin.y + delta.y * hit.fraction).toFixed(2)
        : "Center ray · miss";
    }
  };
}
