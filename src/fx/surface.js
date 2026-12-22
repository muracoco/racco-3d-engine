import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Mesh,
  MeshBasicNodeMaterial,
} from "three/webgpu";
import { attribute, mix, mx_fractal_noise_float, uniform, varying, vec3 } from "three/tsl";
import { updateInstancePrefix } from "../instance-updates.js";
const steps = 64,
  strips = 160;
export function makeSurface(root, order, name = "boss-tidal-fronts") {
  const geometry = new BufferGeometry();
  const stream = (name, width) => {
    const buffer = new BufferAttribute(new Float32Array(strips * (steps + 1) * 2 * width), width);
    geometry.setAttribute(name, buffer.setUsage(DynamicDrawUsage));
    return buffer;
  };
  const pos = stream("position", 3),
    dye = stream("tideDye", 4),
    flow = stream("tideFlow", 3);
  const indices = [];
  for (let i = 0; i < strips; i++)
    for (let j = 0; j < steps; j++) {
      const k = 2 * (i * (steps + 1) + j);
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  geometry.setIndex(indices);
  geometry.setDrawRange(0, 0);
  const material = new MeshBasicNodeMaterial({
    color: 0,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    side: DoubleSide,
    toneMapped: false,
  });
  material.forceSinglePass = true;
  material.userData.transparentVfx = true;
  const clock = uniform(0),
    uv = varying(attribute("tideFlow", "vec3"));
  const ink = varying(attribute("tideDye", "vec4"));
  const current = uv.x.sub(clock.mul(3.6));
  const turbulence = mx_fractal_noise_float(vec3(current, uv.y.mul(1.4), uv.z.add(clock)), 3);
  const across = uv.y.add(turbulence.mul(0.36));
  const variance = uv.y
    .fwidth()
    .min(2)
    .pow(2)
    .mul(0.15)
    .add(1 / 82);
  const vein = across.mul(across).negate().div(variance).exp().div(variance.mul(82).sqrt());
  const shear = across.sub(turbulence.mul(0.5)).add(current.mul(1.65).sin().mul(0.25));
  const lace = shear
    .mul(shear)
    .negate()
    .div(variance.mul(2))
    .exp()
    .mul(current.mul(2.4).add(uv.z).sin().mul(0.4).add(0.6));
  const edge = across.abs().smoothstep(0.08, 0.97).oneMinus();
  const foam = turbulence.add(0.45).smoothstep(0.35, 0.98);
  material.emissiveNode = ink.rgb.mul(edge.mul(0.51).add(foam.mul(0.42)).add(lace.mul(0.44))).add(
    mix(ink.rgb, vec3(1.3, 1.6, 1.8), 0.68)
      .mul(vein)
      .mul(foam.add(0.6)),
  );
  material.opacityNode = ink.w.mul(uv.y.abs().smoothstep(0.66, 1).oneMinus()).mul(foam.mul(0.68).add(0.45));
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  root.add(mesh);
  let count = 0;
  return {
    begin(dt) {
      count = 0;
      clock.value += dt;
    },
    strand(e, seed, shape) {
      if (count >= strips) return;
      const base = count++ * (steps + 1) * 2;
      function section(j, x, y, z, dx, dy, dz, alpha) {
        const i = base + j * 2;
        pos.setXYZ(i, x - dx, y - dy, z - dz);
        pos.setXYZ(i + 1, x + dx, y + dy, z + dz);
        for (let h = 0; h < 2; h++) {
          dye.setXYZW(i + h, e.color.r, e.color.g, e.color.b, alpha);
          flow.setXYZ(i + h, (j / steps) * 12.8, 2 * h - 1, seed);
        }
      }
      for (let j = 0; j <= steps; j++) shape(j, j / steps, section);
    },
    flush() {
      geometry.setDrawRange(0, count * steps * 6);
      mesh.visible = count > 0;
      if (count) for (const stream of [pos, dye, flow]) updateInstancePrefix(stream, count * (steps + 1) * 2);
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
