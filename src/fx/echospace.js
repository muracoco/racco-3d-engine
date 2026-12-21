import { Euler, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Quaternion, Vector3 } from "three/webgpu";
import { attribute, texture } from "three/tsl";
import { updateInstancePrefix } from "../instance-updates.js";
import { budget, controls, curve, glow, gradient, mount, randomStream, vector } from "./base.js";

function pose() {
  return { time: 0, p: new Vector3(), q: new Quaternion(), s: new Vector3() };
}

export function createEchospace(options = {}) {
  const { source, scene, count = 12, delay = .065, sampleRate = 60, position = [0,0,0],
    rotation = [0,0,0], scale = 1, opacity = [.55, .15, 0],
    colors = [0x72ffff, 0x6270ff, 0x690542], jitter = 0, seed, blend } = options;
  if (!source?.isObject3D || !(delay >= 0 && sampleRate > 0 && count >= 1)) throw TypeError("Invalid echo source or timing");
  const copies = Math.max(1, Math.ceil(count*budget(options.quality).fraction));
  const history = Array.from({ length: Math.ceil(copies*delay*sampleRate)+3 }, pose);
  const root = new Group(), params = controls(options);
  const random = randomStream(seed);
  const move = vector(position), angles = vector(rotation);
  const offsets = Array.from({ length: copies }, (_, i) => {
    const j = i+1;
    const noise = () => (random()*2-1)*jitter;
    const p = move.clone().multiplyScalar(j).add(new Vector3(noise(), noise(), noise()));
    const q = new Quaternion().setFromEuler(new Euler(angles.x*j, angles.y*j, angles.z*j));
    return new Matrix4().compose(p, q, new Vector3().setScalar(scale**j));
  });
  const world = new Matrix4(), inv = new Matrix4(), draw = new Matrix4();
  source.updateWorldMatrix(true, true);
  inv.copy(source.matrixWorld).invert();
  // Capture the static child layout once; only the parent transform is delayed.
  const t = attribute("echoPhase", "float");
  source.traverse(child => {
    if (!child.isMesh || !child.visible) return;
    const geometry = child.geometry.clone();
    const phase = new InstancedBufferAttribute(new Float32Array(copies), 1);
    for (let i = 0; i < copies; i++) phase.setX(i, i/Math.max(1,copies-1));
    geometry.setAttribute("echoPhase", phase);
    const tint = gradient(colors, t).mul(params.intensity);
    const map = child.material?.map;
    const material = glow(map ? tint.mul(texture(map).rgb) : tint, curve(opacity, t), blend);
    const mesh = new InstancedMesh(geometry, material, copies);
    mesh.count = 0;
    mesh.userData.relative = new Matrix4().multiplyMatrices(inv, child.matrixWorld);
    root.add(mesh);
  });
  let head = 0, used = 0;
  const current = pose(), interpolated = pose();
  const back = i => history[(head+history.length-1-i)%history.length];
  function tick() {
    const now = params.time.value;
    source.updateWorldMatrix(true, false);
    source.matrixWorld.decompose(current.p, current.q, current.s);
    current.time = now;
    if (!used || now-back(0).time >= 1/sampleRate-1e-8) {
      const slot = history[head];
      slot.time = now;
      slot.p.copy(current.p); slot.q.copy(current.q); slot.s.copy(current.s);
      head = (head+1)%history.length;
      used = Math.min(used+1, history.length);
    }
    root.updateWorldMatrix(true, false);
    inv.copy(root.matrixWorld).invert();
    let cursor = 0, visible = 0;
    for (let i = 0; i < copies; i++) {
      const sample = now-(i+1)*delay;
      while (cursor < used && back(cursor).time > sample) cursor++;
      if (cursor === used) break;
      const a = back(cursor), b = cursor ? back(cursor-1) : current;
      const u = b.time > a.time ? (sample-a.time)/(b.time-a.time) : 0;
      const { p,q,s } = interpolated;
      p.lerpVectors(a.p, b.p, u);
      q.slerpQuaternions(a.q, b.q, u);
      s.lerpVectors(a.s, b.s, u);
      world.compose(p,q,s).premultiply(inv).multiply(offsets[i]);
      for (const mesh of root.children) mesh.setMatrixAt(i, draw.multiplyMatrices(world, mesh.userData.relative));
      visible++;
    }
    for (const mesh of root.children) {
      mesh.count = visible;
      updateInstancePrefix(mesh.instanceMatrix, visible);
    }
  }
  const fx = mount(scene, root, params, tick);
  fx.reset = () => {
    head = used = 0;
    for (const mesh of root.children) mesh.count = 0;
  };
  tick();
  return fx;
}
