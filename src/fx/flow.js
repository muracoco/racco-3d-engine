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
import { attribute, varying, uniform, vec3, mx_fractal_noise_float, positionView } from "three/tsl";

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
  const n = mx_fractal_noise_float(vec3(uv.x.sub(t.mul(4)), uv.y.mul(1.8), uv.z.add(t)), 3);
  const d = uv.y.add(n.mul(0.29)).abs(),
    glow = d.mul(d).mul(-4).exp();
  const vein = d.mul(d).mul(-135).exp().mul(n.add(0.65).max(0));
  m.emissiveNode = dark ? c.rgb : c.rgb.mul(glow.mul(1.35)).add(c.rgb.sqrt().mul(vein.mul(1.9)));
  m.opacityNode = uv.y
    .abs()
    .smoothstep(0.48, 1)
    .oneMinus()
    .mul(c.a)
    .mul(dark ? glow.mul(1.5).min(1) : n.add(0.86).clamp(0.25, 1))
    .mul(positionView.z.negate().smoothstep(0.14, 1.3));
  const mesh = new Mesh(g, m);
  mesh.name = dark ? "abyss-extinction" : "abyss-flux";
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  root.add(mesh);
  let used = 0,
    count = 0,
    start = 0;
  function begin(time, camera) {
    used = count = start = 0;
    t.value = time;
    eye.copy(camera?.position ?? { x: 0, y: 2, z: 15 });
  }
  function line(hex) {
    start = used;
    rgb.setHex(hex);
  }
  function point(x, y, z, width, opacity, u, hex) {
    if (used >= capacity) return;
    if (hex !== undefined) rgb.setHex(hex);
    const k = used * 2;
    if (used === start) side.set(width, 0, 0);
    else {
      const a = pos.array,
        j = (k - 2) * 3;
      delta.set(
        x - (a[j] + a[j + 3]) * 0.5,
        y - (a[j + 1] + a[j + 4]) * 0.5,
        z - (a[j + 2] + a[j + 5]) * 0.5,
      );
      side.set(eye.x - x, eye.y - y, eye.z - z).cross(delta);
      if (side.lengthSq() < 1e-10) side.set(1, 0, 0);
      side.setLength(width);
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
    flow.setXYZ(k, u, -1, start * 0.037);
    flow.setXYZ(k + 1, u, 1, start * 0.037);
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
    end,
    dispose() {
      mesh.removeFromParent();
      g.dispose();
      m.dispose();
    },
  };
}
