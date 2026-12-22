import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Color,
  DynamicDrawUsage,
  Mesh,
  MeshBasicNodeMaterial,
  Vector3,
} from "three/webgpu";
import { attribute, mix, mx_fractal_noise_float, sin, uniform, varying, vec3 } from "three/tsl";
import { updateInstancePrefix } from "../instance-updates.js";
// A continuous wake sampled in simulation time. Shared cross sections keep
// the strands joined on turns, including when render and physics rates differ.
const steps = 12,
  interval = 1 / 60;
export function createWake(scene, capacity, clock, camera) {
  const geometry = new BufferGeometry();
  const rows = steps * 2 + 1,
    count = capacity * rows * 2;
  function stream(name, width) {
    const a = new BufferAttribute(new Float32Array(count * width), width).setUsage(DynamicDrawUsage);
    geometry.setAttribute(name, a);
    return a;
  }
  const positions = stream("position", 3),
    coords = stream("wakeUV", 3),
    colors = stream("wakeColor", 4);
  const indices = [];
  for (let i = 0; i < capacity; i++)
    for (let j = 0; j < rows - 1; j++) {
      const k = (i * rows + j) * 2;
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  geometry.setIndex(indices);
  const mat = new MeshBasicNodeMaterial({
    color: 0,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    toneMapped: false,
    side: DoubleSide,
  });
  mat.forceSinglePass = true;
  mat.userData.transparentVfx = true;
  const coord = varying(attribute("wakeUV", "vec3")),
    dye = varying(attribute("wakeColor", "vec4"));
  const u = coord.x,
    v = coord.y,
    t = clock.mul(6).add(coord.z);
  const wave = u.mul(14).sub(t);
  const swirl = mx_fractal_noise_float(vec3(wave.mul(0.46), v.mul(1.35), t.mul(0.39)), 3);
  const y = v.add(swirl.mul(0.31)).add(sin(wave).mul(u).mul(0.24));
  const footprint = v.fwidth().min(2).pow(2).mul(0.12);
  const filament = (d, k) => {
    const coverage = footprint.mul(k).add(1);
    return d.mul(d).mul(-k).div(coverage).exp().div(coverage.sqrt());
  };
  const split = sin(wave.add(swirl.mul(2)))
    .mul(0.37)
    .mul(u.sqrt());
  const hot = filament(y, 92).mul(u.oneMinus());
  const fibers = filament(y.sub(split), 170)
    .add(filament(y.add(split), 120))
    .mul(0.34);
  const mist = filament(y, 5).mul(swirl.add(0.6).clamp());
  mat.emissiveNode = dye.rgb.mul(mist.add(fibers)).add(mix(dye.rgb, vec3(1), 0.48).mul(hot));
  mat.opacityNode = u.oneMinus().pow(1.6).mul(v.abs().smoothstep(0.65, 1).oneMinus()).mul(dye.w);
  const mesh = new Mesh(geometry, mat);
  mesh.name = "plasma-wakes";
  mesh.renderOrder = 30;
  mesh.frustumCulled = false;
  scene.add(mesh);
  const side = new Vector3(),
    eye = new Vector3(),
    tangent = new Vector3(),
    lastSide = new Vector3();
  // Interpolate only the render spine. Preserve the fixed history and its duration.
  const spine = Array.from({ length: rows }, () => new Vector3());
  let used = 0;
  function add(record, pos, time, radius, tint) {
    if (used >= count) return;
    const h = (record.wake ??= {
      points: Array.from({ length: steps }, () => pos.clone()),
      last: pos.clone(),
      time,
      next: time + interval,
    });
    const elapsed = time - h.time;
    if (elapsed < 0 || elapsed > 0.2 || h.last.distanceToSquared(pos) > 16) {
      for (const point of h.points) point.copy(pos);
      h.next = time + interval;
    }
    while (h.next <= time && elapsed > 0) {
      const sample = h.points.pop().lerpVectors(h.last, pos, (h.next - h.time) / elapsed);
      h.points.unshift(sample);
      h.next += interval;
    }
    h.last.copy(pos);
    h.time = time;
    if (h.points[steps - 1].distanceToSquared(pos) < radius * radius * 0.1) return;
    spine[0].copy(pos);
    for (let j = 0; j < steps; j++) spine[2 * j + 2].copy(h.points[j]);
    for (let j = 1; j < rows; j += 2) {
      const a = spine[j - 1],
        b = spine[j + 1];
      const prev = spine[Math.max(0, j - 3)],
        next = spine[Math.min(rows - 1, j + 3)];
      const mid = spine[j].lerpVectors(a, b, 0.5);
      // Bound Hermite tangents near a pause or a short first interval.
      const limit = a.distanceTo(b) * 0.125;
      mid.add(tangent.subVectors(b, prev).multiplyScalar(0.0625).clampLength(0, limit));
      mid.sub(tangent.subVectors(next, a).multiplyScalar(0.0625).clampLength(0, limit));
    }
    lastSide.set(0, 0, 0);
    const fraction = (h.next - time) / interval;
    for (let i = 0; i < rows; i++) {
      const p = spine[i];
      const age = Math.max(0, (i * 0.5 - Math.min(1, i * 0.5) * fraction) / steps);
      tangent.subVectors(spine[Math.max(0, i - 1)], spine[Math.min(rows - 1, i + 1)]).normalize();
      eye.subVectors(camera.position, p).normalize();
      side.crossVectors(eye, tangent);
      const visibility = Math.min(1, side.length() * 1.8);
      if (side.dot(lastSide) < 0) side.negate();
      if (side.lengthSq() < 1e-6) side.copy(lastSide);
      lastSide.copy(side.normalize());
      side.multiplyScalar(radius * (1.32 - 0.91 * age));
      for (const sign of [-1, 1]) {
        positions.setXYZ(used, p.x + side.x * sign, p.y + side.y * sign, p.z + side.z * sign);
        coords.setXYZ(used, age, sign, record.seed);
        colors.setXYZW(used, tint.r, tint.g, tint.b, visibility);
        used++;
      }
    }
  }
  function reset() {
    used = 0;
    mesh.visible = false;
  }
  return {
    add,
    reset,
    flush() {
      mesh.visible = used > 0;
      geometry.setDrawRange(0, (used / (2 * rows)) * (rows - 1) * 6);
      for (const a of [positions, coords, colors]) updateInstancePrefix(a, used);
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      mat.dispose();
    },
  };
}

export function createTrail({ scene, camera, source, radius = 0.14, color = 0x42ceff }) {
  const clock = uniform(0),
    tint = new Color(color),
    dye = new Color();
  const wake = createWake(scene, 1, clock, camera),
    record = { seed: 0 };
  const intensity = { value: 1 };
  let closed = false;
  return {
    intensity,
    update(dt) {
      if (closed) return;
      clock.value += dt;
      wake.reset();
      wake.add(record, source, clock.value, radius, dye.copy(tint).multiplyScalar(intensity.value));
      wake.flush();
    },
    dispose() {
      if (!closed) wake.dispose();
      closed = true;
    },
  };
}
