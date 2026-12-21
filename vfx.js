import { GridHelper } from "three";
import { loadFlipbook, createFlipbook } from "./src/vfx.js";

export async function createVFX(scene, camera, renderer) {
  const bursts = await loadFlipbook(renderer, "./vfx/Atlas.json",
    { capacity: 6, blend: "additive", fadeOut: .18 });
  const loops = await createFlipbook(renderer, bursts.atlas, { cols: 4, rows: 4, fps: 12 },
    { capacity: 3, loop: true, fadeIn: .1, fadeOut: .2 });
  const grid = new GridHelper(16, 16, 0x447487, 0x284052);
  scene.add(grid, bursts.mesh, loops.mesh);
  for (let i = -1; i <= 1; i++)
    loops.play({ x: i*2, y: 1, z: -1, scale: 2.6, color: 0x49eadf });
  camera.position.set(0, 3, 8);
  camera.lookAt(0, 1.3, 0);
  const label = document.createElement("span");
  document.querySelector("#legend").prepend(label);
  let total = 0, timer = 0, elapsed = 0;
  const shot = { x: 0, y: 0, z: 1, scale: 2, emission: 1.6, color: 0xff9a42 };
  addEventListener("pagehide", event => {
    if (event.persisted) return;
    loops.dispose();
    bursts.dispose();
    grid.geometry.dispose();
    grid.material.dispose();
  });
  return {
    step(dt) {
      elapsed += dt;
      timer -= dt;
      if (timer > 0) return;
      timer += .16;
      shot.x = (total % 5 - 2)*1.25;
      shot.y = 1.45 + .72*Math.sin(total*2.4);
      shot.color = total % 2 ? 0xffb940 : 0xff627e;
      if (bursts.play(shot)) total++;
      label.textContent = total+" bursts · 6 pooled slots · 3 loops";
    },
    sync() {
      bursts.update(elapsed, camera);
      loops.update(elapsed, camera);
      elapsed = 0;
    }
  };
}
