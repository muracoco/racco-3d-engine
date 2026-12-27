import { createWake } from "./trail.js";
import { createVolley } from "./volley.js";
import { plasmaPresets } from "./presets.js";
// Integrate an emissive field in world space on five depth slices.
// The carrier has no visible surface, normals or light response.
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  Vector3,
} from "three/webgpu";
import {
  attribute,
  cos,
  uv,
  mix,
  mx_fractal_noise_float,
  positionGeometry,
  sin,
  uniform,
  varying,
  vec3,
} from "three/tsl";
import { updateInstancePrefix } from "../instance-updates.js";
import { createParticular } from "./particular.js";
import { createStroke3D } from "./stroke3d.js";
import { createTao } from "./tao.js";

const WATER = 0,
  FIRE = 1,
  STORM = 2,
  BLADE = 3,
  GOLD = 4,
  VOID = 5;
const spectral = ["pressure", "fire", "storm", "blade", "gold", "void"].map(
  (name) => new Color(plasmaPresets[name].color),
);
function field(capacity) {
  const geometry = new InstancedBufferGeometry();
  const positions = [],
    indices = [];
  for (let i = -2; i <= 2; i++) {
    const base = positions.length / 3;
    for (const [x, y] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ])
      positions.push(x * 2.25, y * 2.25, i * 0.355);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setIndex(indices);
  geometry.instanceCount = 0;
  const names = ["orbCenter", "orbTint", "orbPhase", "orbAxis"];
  const streams = names.map((name) => {
    const a = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage);
    geometry.setAttribute(name, a);
    return a;
  });
  const noise = new InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(DynamicDrawUsage);
  geometry.setAttribute("orbNoise", noise);
  streams.push(noise);
  const [center, tint, params, axis] = names.map((name) => attribute(name, "vec4"));
  const right = uniform(new Vector3()),
    up = uniform(new Vector3()),
    back = uniform(new Vector3());
  const clock = uniform(0);
  const offset = right
    .mul(positionGeometry.x)
    .add(up.mul(positionGeometry.y))
    .add(back.mul(positionGeometry.z));
  const elongated = offset.add(axis.xyz.mul(offset.dot(axis.xyz)).mul(axis.w));
  const material = new MeshBasicNodeMaterial({
    color: 0,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: AdditiveBlending,
    toneMapped: false,
  });
  material.userData.transparentVfx = true;
  material.positionNode = center.xyz.add(elongated.mul(center.w));
  const p = varying(offset),
    phase = varying(params),
    dye = varying(tint);
  const kind = phase.x,
    time = clock.add(phase.y);
  const is = (k) => kind.sub(k).abs().smoothstep(0.05, 0.5).oneMinus();
  const flame = is(FIRE),
    vortex = is(WATER).add(is(STORM)).add(is(VOID));
  const dark = phase.w;
  // Compress the leading edge and draw the outer flow into the slipstream.
  const motion = varying(axis);
  const along = p.dot(motion.xyz);
  const speed = motion.w.min(0.6);
  const warped = p.add(motion.xyz.mul(along.abs()).mul(speed).mul(0.63));
  const lift = flame.mul(warped.y.smoothstep(-0.3, 1.2));
  const q = vec3(
    warped.x.add(
      sin(time.mul(4).add(warped.y.mul(4)))
        .mul(lift)
        .mul(0.19),
    ),
    warped.y.sub(lift.mul(0.35)),
    warped.z,
  );
  const dist = q.length();
  const spin = dist.mul(2.65).sub(time.mul(2.1)).mul(vortex);
  const flow = vec3(
    q.x.mul(cos(spin)).sub(q.z.mul(sin(spin))),
    q.y,
    q.z.mul(cos(spin)).add(q.x.mul(sin(spin))),
  );
  // Independent large eddies and fine counterflow. Both sample the same
  // volume across all slices, even when the camera turns.
  const drift = vec3(time.mul(0.41), time.mul(flame.mul(-1.6).sub(0.86)), time.mul(0.67)).add(
    motion.xyz.mul(varying(tint.w)),
  );
  const billow = mx_fractal_noise_float(flow.mul(2.15).add(drift), 4);
  // Damp detail below pixel scale to keep distant projectiles stable.
  const footprint = p.fwidth().length();
  const detail = footprint.smoothstep(0.09, 0.54).oneMinus();
  const shear = vec3(flow.y, flow.z, flow.x).mul(billow.mul(0.46));
  const fine = mx_fractal_noise_float(
    flow.add(shear).mul(4.95).sub(drift.mul(1.46)).add(billow.mul(0.96)),
    3,
  ).mul(detail);
  const turbulence = billow
    .mul(0.48)
    .add(fine.mul(0.17))
    .mul(varying(attribute("orbNoise", "float")));
  const r = dist.add(turbulence.mul(dist.smoothstep(0, 0.66))).max(0);
  const strands = fine.add(billow.mul(0.5)).abs().smoothstep(0.015, 0.19).oneMinus();
  const heat = r.smoothstep(0.18, 1.19).oneMinus();
  const torn = r.smoothstep(0.55, 1.31).oneMinus().mul(fine.add(0.35).smoothstep(-0.15, 0.48));
  const hollow = dark.mul(r.smoothstep(0.46, 0.8).oneMinus()).oneMinus();
  const coreRadius = dist.add(turbulence.mul(0.245)).max(0);
  const folds = r.sub(0.77).add(billow.mul(0.18)).abs().smoothstep(0.01, 0.125).oneMinus();
  const rim = folds.mul(strands.mul(0.7).add(0.16)).mul(fine.add(0.54).clamp());
  const core = coreRadius.mul(coreRadius).mul(-19).exp().mul(3.45).mul(dark.oneMinus());
  const corona = mix(dye.rgb, vec3(1, 0.97, 0.91), heat.pow(5).mul(0.68).mul(dark.oneMinus()));
  const plasma = corona.mul(heat.mul(0.33).add(torn.mul(strands.mul(0.82).add(0.16))));
  const filament = fine
    .sub(billow.mul(0.58))
    .abs()
    .smoothstep(0.01, 0.092)
    .oneMinus()
    .mul(detail)
    .mul(heat)
    .mul(dist.smoothstep(0.21, 0.67));
  const halo = dist.mul(dist).mul(-1.21).exp().mul(0.068).add(dist.mul(dist).mul(-0.6).exp().mul(0.012));
  const edge = p.length().smoothstep(1.58, 2.22).oneMinus();
  const weight = positionGeometry.z.abs().mul(-1.8).exp();
  material.emissiveNode = plasma
    .add(dye.rgb.mul(halo.add(rim)))
    .add(mix(dye.rgb, vec3(1), 0.29).mul(filament).mul(0.43))
    .mul(hollow)
    .add(vec3(core));
  material.opacityNode = edge.mul(varying(weight)).mul(phase.z);
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.name = "volumetric-plasma";
  mesh.renderOrder = 31;
  return { mesh, streams, clock, right, up, back };
}

function filament(kind, scene, quality) {
  const blade = kind === BLADE,
    water = kind === WATER;
  const points = Array.from({ length: 41 }, (_, i) => {
    const t = i / 40,
      a = t * (blade ? 5.85 : water ? 7.8 : 4.9);
    const r = blade ? 1.12 : water ? 0.82 : 0.98 + 0.11 * Math.sin(i * 2.7) + 0.09 * Math.cos(i * 5);
    return [r * Math.cos(a), r * Math.sin(a), (t - 0.5) * (water ? 1.14 : 0.34) + 0.1 * Math.sin(4 * a)];
  });
  const colors = [spectral[kind].getHex(), 0xffffff, spectral[kind].getHex()];
  const common = {
    scene,
    points,
    quality,
    segments: 72,
    colors,
    blend: "additive",
    uvSpeed: 0.65,
    taper: [0, 0.44, 1, 0.54, 0],
    repeat: { count: 2, rotation: [0.72, 0.18, 2.8], timeOffset: 0.25, decay: 0.61 },
  };
  const effect =
    blade || water
      ? createTao({
          ...common,
          section: "ribbon",
          thickness: blade ? 0.066 : 0.032,
          displacement: blade ? 0.035 : 0.12,
          frequency: 3,
          flow: 2,
          intensity: blade ? 3.2 : 1.9,
        })
      : createStroke3D({
          ...common,
          thickness: 0.028,
          displacement: 0.14,
          frequency: 12,
          flow: 6,
          feather: 0.95,
          intensity: 3,
        });
  if (blade || water) {
    const mat = effect.object.material;
    mat.opacityNode = mat.opacityNode.mul(uv().y.mul(2).sub(1).abs().smoothstep(0.08, 1).oneMinus());
  }
  effect.object.renderOrder = 32;
  return effect;
}

function particles(kind, scene, quality) {
  const fire = kind === FIRE,
    gold = kind === GOLD;
  const emitter = createParticular({
    scene,
    quality,
    rate: 0,
    capacity: 768,
    blend: "additive",
    shape: "sphere",
    radius: 0.095,
    spread: fire ? 1.45 : Math.PI,
    speed: gold ? 1.55 : 2.45,
    speedRandom: 0.55,
    life: gold ? 0.43 : 0.27,
    drag: 3.6,
    inherit: 0.08,
    gravity: [0, fire ? 4 : -2, 0],
    size: [0.009, 0.019, 0.01, 0],
    opacity: [0, 1, 0.77, 0],
    stretch: 2.6,
    intensity: 3.2,
    colors: [0xffffff, spectral[kind].getHex(), spectral[kind].getHex()],
    turbulence: { strength: 0.18, frequency: 5, speed: 3, fadeIn: 0.08 },
  });
  emitter.object.renderOrder = 33;
  return emitter;
}
export function createPlasmaBatch(root, capacity, camera, quality = "ultra") {
  const scene = new Group(),
    layer = field(capacity);
  root.add(scene);
  scene.add(layer.mesh);

  const wake = createWake(scene, capacity, layer.clock, camera);
  const { geometry, material } = layer.mesh;
  const [centers, tints, phases, axes] = layer.streams;
  const axis = new Vector3(),
    point = new Vector3();
  const paths = spectral.map(() => []),
    templates = new Array(spectral.length),
    used = spectral.map(() => 0),
    dust = new Map(),
    waiting = new Map();
  // Every copy in a family follows the same immutable centreline. Share its
  // path texture, streams, material and phase. Only the pose is per projectile.
  function instance(kind, index) {
    const list = paths[kind];
    if (list[index]) return list[index];
    if (!templates[kind]) {
      const template = templates[kind] = filament(kind, scene, quality);
      list.push(template.object);
    }
    while (list.length <= index) {
      const copy = list[0].clone(false);
      scene.add(copy);
      list.push(copy);
    }
    return list[index];
  }
  // Only applications that know the next encounter opt in. Unused emitters
  // remain stopped until first emission, with the same phase as a cold start.
  function reserve(elements) {
    for (const kind of elements) {
      if (!Number.isInteger(kind) || !paths[kind]) throw new RangeError("Unknown plasma element");
      if (kind !== FIRE && kind !== GOLD && !paths[kind].length) {
        instance(kind, 0).visible = false;
      }
      if (kind === STORM || kind === VOID || dust.has(kind) || waiting.has(kind)) continue;
      const emitter = particles(kind, scene, quality);
      emitter.object.visible = false;
      waiting.set(kind, emitter);
    }
  }
  let previous = 0,
    dt = 0,
    still = false;

  function begin(time, reduced) {
    dt = Math.max(0, Math.min(0.08, time - previous));
    previous = time;
    still = reduced;
    if (!still) layer.clock.value += dt;

    layer.right.value.setFromMatrixColumn(camera.matrixWorld, 0);
    layer.up.value.setFromMatrixColumn(camera.matrixWorld, 1);
    layer.back.value.setFromMatrixColumn(camera.matrixWorld, 2);
    for (const emitter of dust.values()) {
      emitter.update(still ? 1 : dt);
      emitter.object.visible = !still;
    }
  }

  function add(p, record, r, time) {
    if (geometry.instanceCount >= capacity) return;
    const { element: kind, position: pos, hollow, beam } = p;
    const tint = p.tint ?? spectral[kind];
    const speed = p.velocity?.length() ?? 0;
    if (speed > 0.001) axis.copy(p.velocity).normalize();
    else axis.set(0.91, 0.12, -0.38).normalize();
    const stretch = beam ? 2.3 : Math.min(0.55, speed * 0.019);
    const radius = r * (beam ? 0.57 : 1);
    const seed = record.seed;
    const i = geometry.instanceCount++;
    record.advection = (record.advection ?? 0) + (still ? 0 : Math.min(speed, 30) * dt * 0.29);
    layer.streams[4].setX(i, p.turbulence ?? 1);
    centers.setXYZW(i, pos.x, pos.y, pos.z, radius);
    tints.setXYZW(i, tint.r, tint.g, tint.b, record.advection);
    phases.setXYZW(i, kind, seed, (still ? 0.61 : 1) * (p.gain ?? 1), p.dark ? 0.72 : Number(!!hollow));
    axes.setXYZW(i, axis.x, axis.y, axis.z, stretch);
    if (still) {
      wake.release(record);
      return;
    }
    if (p.trail !== false && !hollow && (speed > 0.01 || record.wake))
      wake.add(record, pos, time, radius, tint);
    // Bound path draws per family. Every shot keeps the complete volume.
    point.copy(pos).project(camera);
    if (point.z > 1 || point.z < -1 || Math.abs(point.x) > 1.15 || Math.abs(point.y) > 1.15) return;
    if (kind !== FIRE && kind !== GOLD && used[kind] < 6) {
      const i = used[kind]++;
      const obj = instance(kind, i);
      obj.visible = true;
      obj.position.copy(pos);
      obj.scale.setScalar(radius);
      obj.rotation.set(
        0.61 + Math.sin(time * 2 + seed) * 0.48,
        seed + time * (beam ? 7 : 1.8),
        seed + time * (kind === BLADE ? 11 : 3),
      );
      if (i === 0) templates[kind].update(dt);
    }
    if (
      (kind === WATER || kind === FIRE || kind === GOLD || kind === BLADE) &&
      time >= (record.nextSpark ?? 0)
    ) {
      if (!dust.has(kind)) {
        const emitter = waiting.get(kind) ?? particles(kind, scene, quality);
        waiting.delete(kind);
        emitter.object.visible = true;
        dust.set(kind, emitter);
      }
      const emitter = dust.get(kind);
      const first = record.nextSpark == null;
      for (let j = 0; j < (first ? 30 : 7); j++) {
        const a = seed + j * 2.4 + time * 17;
        point
          .set(Math.cos(a), Math.sin(a * 1.7), Math.sin(a))
          .multiplyScalar(radius * 0.94)
          .add(pos);
        emitter.emit(1, point, p.velocity ?? axis);
      }
      if (first && emitter.time.value === 0) emitter.update(0.085);
      record.nextSpark = time + 0.036;
    }
  }
  function reset() {
    geometry.instanceCount = 0;

    wake.reset();
    used.fill(0);
    for (const list of paths) for (const obj of list) obj.visible = false;
    for (const fx of dust.values()) fx.object.visible = false;
  }
  return {
    scene,
    clock: layer.clock,
    reserve,
    release: wake.release,
    begin,
    add,
    reset,
    clear() {
      reset();
      for (const emitter of dust.values()) emitter.update(1);

      previous = 0;
    },
    flush() {
      wake.flush();
      for (const stream of layer.streams) updateInstancePrefix(stream, geometry.instanceCount);
    },
    stats(out = {}) {
      let calls = 0,
        triangles = 0;
      for (const child of scene.children)
        if (child.visible && child.geometry.instanceCount !== 0) {
          const g = child.geometry;
          calls++;
          triangles += g.isInstancedBufferGeometry
            ? (g.instanceCount * (g.index?.count ?? g.attributes.position.count)) / 3
            : g.drawRange.count / 3;
        }
      out.calls = calls;
      out.triangles = triangles;
      out.resources = scene.children.length * 2;
      return out;
    },
    dispose() {
      for (const list of paths) {
        for (let i = 1; i < list.length; i++) list[i].removeFromParent();
        list.length = 0;
      }
      for (const template of templates) template?.dispose();
      for (const fx of dust.values()) fx.dispose();
      for (const fx of waiting.values()) fx.dispose();
      wake.dispose();
      geometry.dispose();
      material.dispose();
      scene.removeFromParent();
    },
  };
}

export function createPlasma(options) {
  const { scene, camera, capacity = 64, quality = "ultra" } = options;
  const batch = createPlasmaBatch(scene, capacity, camera, quality);
  return createVolley(options, batch, plasmaPresets, "storm");
}
