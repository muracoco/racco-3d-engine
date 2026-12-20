import * as THREE from "three";
import { createNavigation } from "./src/navigation/detour.js";

export async function createCrowd(scene, camera, redraw) {
  camera.position.set(0, 16, 11);
  camera.lookAt(0, 0, 0);
  const sun = new THREE.DirectionalLight(0xfff4db, 2.6);
  sun.position.set(-4, 8, 5);
  scene.add(sun, new THREE.HemisphereLight(0xe7fcff, 0x526482, 1.8));

  function box(width, height, depth, x, y, z, color) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth),
      new THREE.MeshStandardMaterial({ color }));
    mesh.position.set(x, y, z);
    scene.add(mesh);
    return mesh;
  }
  const field = [
    box(16, .2, 9, 0, -.1, 0, 0x23455e),
    box(2, 1.4, 4, 0, .7, 0, 0xff984b),
    box(1, 1.4, 2, -3.5, .7, -3.5, 0xff984b),
    box(1, 1.4, 2, 3.5, .7, 3.5, 0xff984b)
  ];
  const nav = await createNavigation(field);
  const line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffdf80 }));
  scene.add(line);
  const capsule = new THREE.CapsuleGeometry(.24, .45, 4, 12);
  const teal = new THREE.MeshStandardMaterial({ color: 0x31e4cc });
  const ring = new THREE.RingGeometry(.23, .31, 24);
  const gold = new THREE.MeshBasicMaterial({ color: 0xffdf80 });
  const members = Array.from({ length: 10 }, (_, i) => {
    const mesh = new THREE.Mesh(capsule, teal);
    const goal = new THREE.Mesh(ring, gold);
    goal.rotation.x = -Math.PI / 2;
    scene.add(mesh, goal);
    return { mesh, goal, x: 5.4 + Math.floor(i / 5), z: (i % 5 - 2) * .95 };
  });
  let side;
  function aim(direction) {
    side = direction;
    for (const m of members) {
      m.goal.position.set(side*m.x, .025, m.z);
      if (!m.agent.moveTo(m.goal.position)) throw Error("Unreachable crowd target");
    }
    const lead = members[2];
    const route = nav.path(lead.agent.position(), lead.goal.position);
    line.geometry.dispose();
    line.geometry = new THREE.BufferGeometry().setFromPoints(route);
  }
  function reset() {
    for (const m of members) {
      m.agent?.dispose();
      m.agent = nav.addAgent({ x: -m.x, y: 0, z: m.z });
      if (!m.agent) throw Error("Invalid crowd start");
    }
    aim(1);
  }
  reset();
  const label = document.querySelector("#legend");
  for (const [title, action] of [["Reset crowd", reset], ["Switch target", () => aim(-side)]]) {
    const button = document.createElement("button");
    button.textContent = title;
    button.onclick = () => { action(); redraw(); };
    document.querySelector("#pause").after(button);
  }
  addEventListener("pagehide", event => {
    if (event.persisted) return;
    nav.dispose();
    for (const mesh of [...field, line]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    for (const item of [capsule, teal, ring, gold]) item.dispose();
  });
  return {
    step: nav.step,
    sync() {
      let arrived = 0;
      for (const m of members) {
        const p = m.agent.position();
        m.mesh.position.set(p.x, p.y + .4, p.z);
        if (Math.hypot(p.x - m.goal.position.x, p.z - m.goal.position.z) < .45) arrived++;
      }
      label.textContent = "Goal " + (side > 0 ? "east" : "west") + " · " + arrived + " / 10 arrived";
    }
  };
}
