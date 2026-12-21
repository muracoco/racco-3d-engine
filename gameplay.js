import * as T from "three";
import { createJoltWorld } from "./src/physics/jolt.js";
import { createNavigation } from "./src/navigation/detour.js";
import { createAnimatedInstances } from "./src/animation.js";

function makeRig() {
  const geometry = new T.CylinderGeometry(.1, .18, .95, 8, 5);
  const { position } = geometry.attributes;
  const indices = [], weights = [];
  for (let i=0; i<position.count; i++) {
    const upper = T.MathUtils.clamp(position.getY(i)*2 + .5, 0, 1);
    indices.push(0,1,0,0);
    weights.push(1-upper,upper,0,0);
  }
  geometry.setAttribute("skinIndex", new T.Uint16BufferAttribute(indices, 4));
  geometry.setAttribute("skinWeight", new T.Float32BufferAttribute(weights, 4));
  const root = new T.Bone(), tip = new T.Bone();
  tip.name = "Tip";
  root.add(tip);
  const rig = new T.SkinnedMesh(geometry, new T.MeshStandardMaterial({ color: 0x56e4cd }));
  rig.add(root);
  rig.bind(new T.Skeleton([root, tip]));
  return rig;
}

export async function createGameplay(scene, camera, renderer, draw) {
  const response = await fetch(new URL("./examples/walk.nav", import.meta.url));
  if (!response.ok) throw Error("Missing baked navigation");
  const nav = await createNavigation(new Uint8Array(await response.arrayBuffer()));
  const world = await createJoltWorld({ gameplay: true });
  const sun = new T.DirectionalLight(0xfff6dc, 3);
  sun.position.set(3, 7, 5);
  scene.add(sun, new T.HemisphereLight(0xe5f7ff, 0x665052, 1.5));
  camera.position.set(0, 6, 10);
  camera.lookAt(0, .6, 0);
  const objects = [];
  function prop(geometry, color, x,y,z) {
    const mesh = new T.Mesh(geometry, new T.MeshStandardMaterial({ color }));
    mesh.position.set(x,y,z);
    objects.push(mesh);
    scene.add(mesh);
    return mesh;
  }
  const floor = prop(new T.BoxGeometry(12,.2,4), 0x284964, 0,-.1,0);
  world.add(floor, { size: [12,.2,4], fixed: true });
  const pivot = world.add(prop(new T.BoxGeometry(.2,.2,.2), 0xffd875, 4,2.4,1),
    { size:[.2,.2,.2], fixed:true });
  const bob = world.add(prop(new T.BoxGeometry(.25,1,.25), 0xf9684d, 4.4,1.6,1),
    { size:[.25,1,.25] });
  const lock = world.join(pivot, bob);
  lock.dispose();
  world.join(pivot, bob, { type:"hinge", point:pivot.mesh.position, axis:{x:0,y:0,z:1} });
  const player = world.addCharacter(prop(new T.CapsuleGeometry(.25,.9), 0xffedb1, -1.6,.8,1),
    { height:1.4, radius:.25 });
  const gate = prop(new T.BoxGeometry(.55,1.6,.85), 0x53b1fa, 0,.85,1);
  gate.material.transparent = true;
  gate.material.opacity = .35;
  let crossings = 0;
  world.addSensor(gate, { size:[.55,1.6,.85] }, ({ other, type }) => {
    if (other !== player) return;
    gate.material.color.setHex(type === "enter" ? 0xff9f27 : 0x53b1fa);
    if (type === "exit") crossings++;
  });
  const source = makeRig();
  const clips = [.85,1.35].map((duration,i) => new T.AnimationClip("sway"+i, duration, [
    new T.NumberKeyframeTrack("Tip.rotation[z]", [0,duration/2,duration], [-.55,.55,-.55])
  ]));
  const actors = createAnimatedInstances(renderer, source, clips, 6);
  scene.add(actors.mesh);
  const matrix = new T.Matrix4();
  const agents = Array.from({length:6}, (_,i) => {
    const z = -.4 - (i%3)*.55;
    const agent = nav.addAgent({ x:-5+Math.floor(i/3), y:0, z });
    if (!agent?.moveTo({ x:5, y:0, z })) throw Error("Invalid baked route");
    return agent;
  });
  const label = document.createElement("span"), button = document.createElement("button");
  document.querySelector("#legend").prepend(button, label);
  let removed;
  function toggle() {
    if (!removed) removed = nav.removeTile(1,0);
    else if (nav.addTile(removed)) removed = null;
    button.textContent = removed ? "Restore tile" : "Remove tile";
  }
  button.textContent = "Remove tile";
  button.onclick = () => { toggle(); draw(); };
  let t = 0, direction = 1;
  addEventListener("pagehide", event => {
    if (event.persisted) return;
    button.disabled = true;
    world.dispose();
    nav.dispose();
    actors.dispose();
    source.skeleton.dispose();
    for (const mesh of [source,...objects]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  });
  return {
    step(dt) {
      t += dt;
      if (direction * player.mesh.position.x > 2.5) direction *= -1;
      player.move(direction*4, 0);
      world.step(dt);
      nav.step(dt);
    },
    sync() {
      world.sync();
      for (let i=0; i<agents.length; i++) {
        const p = agents[i].position();
        if (p) {
          actors.setMatrixAt(i, matrix.makeTranslation(p.x, p.y+.46, p.z));
          if (Math.abs(p.x) > 4.8) agents[i].moveTo({ x: -Math.sign(p.x)*5, y:0, z:p.z });
        }
        actors.setPose(i, i%2, t+i*.12);
      }
      label.textContent = [player.grounded ? "Grounded" : "Air", crossings+" crossings",
        actors.gpu ? "GPU skinning" : "Mixer"].join(" · ");
    }
  };
}
