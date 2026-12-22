// Paired vertices follow the world-space spine. Noise only erodes the light,
// never displacing the sampled warning or moving the collision centre.
import {
  BufferGeometry,
  BufferAttribute,
  DynamicDrawUsage,
  MeshBasicNodeMaterial,
  Mesh,
  DoubleSide,
  AdditiveBlending,
  NormalBlending,
  Color,
  Vector3,
} from "three/webgpu";
import { sin, mix, attribute, varying, uniform, vec3, mx_fractal_noise_float, positionView } from "three/tsl";

export const violet = 0x8620ff,
  blood = 0xe50945,
  arc = 0xd9bcff,
  ink = 0x130623;
export const tau = Math.PI * 2;

export function createFlow(root, capacity, order = 14, dark = false) {
  const g = new BufferGeometry(),
    rgb = new Color(),
    eye = new Vector3(),
    side = new Vector3(),
    delta = new Vector3();
  function stream(key, n) {
    const a = new BufferAttribute(new Float32Array(capacity * 2 * n), n).setUsage(DynamicDrawUsage);
    g.setAttribute(key, a);
    return a;
  }
  const pos = stream("position", 3),
    flow = stream("streamCoord", 3),
    color = stream("streamColor", 4);
  const indices = new BufferAttribute(
    new (capacity > 32767 ? Uint32Array : Uint16Array)(capacity * 6),
    1,
  ).setUsage(DynamicDrawUsage);
  g.setIndex(indices);
  g.setDrawRange(0, 0);
  const m = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    color: 0,
    blending: dark ? NormalBlending : AdditiveBlending,
    toneMapped: false,
  });
  m.forceSinglePass = true;
  m.userData.transparentVfx = true;
  const t = uniform(0),
    uv = varying(attribute("streamCoord", "vec3")),
    c = varying(attribute("streamColor", "vec4"));
  // Only the coarse field moves the filament. Filter the hot strand
  // over the pixel footprint, preserving its energy when it becomes thin.
  const advect = uv.x.sub(t.mul(3.2));
  const n = mx_fractal_noise_float(vec3(advect, uv.y.mul(1.55), uv.z.add(t.mul(0.57))), 3);
  const d = uv.y.add(n.mul(0.24));
  const variance = uv.y.fwidth().min(2).pow(2).mul(0.16).add(0.008);
  const hot = d.mul(d).negate().div(variance).exp().mul(variance.reciprocal().mul(0.008).sqrt());
  const glow = d.mul(d).mul(-4).exp();
  const modulation = n.mul(0.66).add(0.85).clamp(0.38, 1.18);
  const pulse = sin(advect.mul(2.1).add(uv.z).add(n.mul(1.6)))
    .mul(0.5)
    .add(0.5);
  const fiber = d.add(sin(advect.mul(1.4).add(uv.z)).mul(0.34));
  const filament = fiber
    .mul(fiber)
    .negate()
    .div(variance.add(0.009))
    .exp()
    .mul(pulse)
    .mul(uv.y.fwidth().smoothstep(0.18, 1).oneMinus());
  const hue = mix(c.rgb, c.rgb.sqrt(), 0.28);
  m.emissiveNode = dark
    ? c.rgb
    : c.rgb
        .mul(glow.mul(1.13))
        .add(hue.mul(filament).mul(0.54))
        .add(
          mix(hue, vec3(1, 0.94, 1), 0.24)
            .mul(hot)
            .mul(pulse.mul(0.75).add(1.18)),
        );
  m.opacityNode = uv.y
    .abs()
    .smoothstep(0.39, 1)
    .oneMinus()
    .mul(c.a)
    .mul(dark ? glow.mul(1.38).min(1) : modulation)
    .mul(positionView.z.negate().smoothstep(0.18, 1.55));
  const mesh = new Mesh(g, m);
  mesh.name = dark ? "abyss-extinction" : "abyss-flux";
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  root.add(mesh);
  let used = 0,
    count = 0,
    start = 0;
  function begin(time, camera) {
    used = count = start = serial = 0;
    t.value = time;
    eye.copy(camera?.position ?? { x: 0, y: 2, z: 15 });
  }
  let seed = 0,
    serial = 0,
    previousWidth = 0;
  const previousSide = new Vector3();
  function line(hex, phase) {
    seed = phase ?? ++serial * 1.37;
    start = used;
    rgb.setHex(hex);
  }
  function point(x, y, z, width, opacity, u, hex) {
    if (used >= capacity) return;
    if (hex !== undefined) rgb.set(hex);
    const k = used * 2;
    if (used === start) side.set(0, 0, 0);
    else {
      const a = pos.array,
        j = (k - 2) * 3;
      delta.set(
        x - (a[j] + a[j + 3]) * 0.5,
        y - (a[j + 1] + a[j + 4]) * 0.5,
        z - (a[j + 2] + a[j + 5]) * 0.5,
      );
      side.set(eye.x - x, eye.y - y, eye.z - z).cross(delta);
      // A view down the spine has no unique normal. Carry the last frame
      // through a reversal and bisect adjacent tangents at shared vertices.
      if (side.lengthSq() < 1e-10) {
        if (used > start + 1) side.copy(previousSide);
        else side.set(1, 0, 0);
      }
      side.normalize();
      if (used > start + 1 && side.dot(previousSide) < 0) side.negate();
      if (used === start + 1) previousSide.copy(side);
      const join = previousSide.add(side).setLength(previousWidth);
      const px = x - delta.x,
        py = y - delta.y,
        pz = z - delta.z;
      pos.setXYZ(k - 2, px - join.x, py - join.y, pz - join.z);
      pos.setXYZ(k - 1, px + join.x, py + join.y, pz + join.z);
      previousSide.copy(side);
      side.multiplyScalar(width);
      const b = indices.array;
      b[count++] = k - 2;
      b[count++] = k - 1;
      b[count++] = k;
      b[count++] = k;
      b[count++] = k - 1;
      b[count++] = k + 1;
    }
    pos.setXYZ(k, x - side.x, y - side.y, z - side.z);
    pos.setXYZ(k + 1, x + side.x, y + side.y, z + side.z);
    previousWidth = width;
    flow.setXYZ(k, u, -1, seed);
    flow.setXYZ(k + 1, u, 1, seed);
    for (let i = k; i <= k + 1; i++) color.setXYZW(i, rgb.r, rgb.g, rgb.b, opacity);
    used++;
  }
  function end() {
    mesh.visible = count > 0;
    g.setDrawRange(0, count);
    if (count)
      for (const a of [pos, flow, color, indices]) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, a === indices ? count : used * 2 * a.itemSize);
        a.needsUpdate = true;
      }
  }
  return {
    mesh,
    begin,
    line,
    point,
    capacity,
    end,
    dispose() {
      mesh.removeFromParent();
      g.dispose();
      m.dispose();
    },
  };
}

// One luminous filament. Width and energy fall to zero at its trailing end.
export function streak(flow, head, tail, color, width, energy, seed, curl=0) {
  flow.line(color,seed);
  for(let j=0;j<=12;j++){
    const u=j/12, bend=curl*Math.sin(Math.PI*u);
    flow.point(head.x+(tail.x-head.x)*u+bend*Math.cos(seed+4*u),
      head.y+(tail.y-head.y)*u,head.z+(tail.z-head.z)*u+bend*Math.sin(seed+4*u),
      width*(1-.94*u),energy*(1-u)**1.6,u*3);
  }
}
