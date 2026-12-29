import { createVolley } from "./volley.js";
import { fluidPresets } from "./presets.js";
// ULTRA player rounds. The simulation supplies the centre and velocity of each
// surviving shot. Only the water surface and detached spray are animated here.
import {
  AdditiveBlending,
  NormalBlending,
  DoubleSide,
  StreamDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  SphereGeometry,
  Vector3,
} from "three/webgpu";
import {
  attribute,
  cameraPosition,
  cos,
  mix,
  mx_fractal_noise_float,
  positionGeometry,
  sin,
  uniform,
  uv,
  varying,
  vec3,
} from "three/tsl";
import { markAttributeRange, updateInstancePrefix } from "../instance-updates.js";
import { createParticular } from "./particular.js";

const up = new Vector3(0, 1, 0);
const palettes = {
  bubble: [0xffffff, 0x91fff9, 0x6ba9ff],
  tide: [0xffffed, 0xffce56, 0x30d5ec],
  sea: [0xfaffff, 0xff997b, 0xff3b59],
};

// A thin film with a clear centre. The highlight stays above the shot when
// the player pitches the camera, and thickness waves advect across the skin.
function bubble({ clock, centre, size, motion, seed, orient, membrane, detail }) {
  // Surface tension trades axial length for cross-section. Rotate the
  // transverse deformation too, so it reads even looking straight downrange.
  const n = positionGeometry.normalize();
  const phase = clock.mul(17).add(seed);
  const axial = sin(clock.mul(35).add(seed)).mul(0.24).mul(motion).add(1);
  const squeeze = sin(phase.mul(1.48)).mul(0.17).mul(motion).add(1);
  const scale = vec3(squeeze.div(axial.sqrt()), axial.sqrt().mul(squeeze).reciprocal(), axial);
  const c = cos(phase),
    s = sin(phase);
  const rotate = (q) => orient(q.x.mul(c).sub(q.y.mul(s)), q.x.mul(s).add(q.y.mul(c)), q.z);
  const wobble = sin(n.x.mul(4).add(phase)).mul(sin(n.y.mul(5).sub(phase.mul(0.73))));
  const point = centre.add(rotate(n.mul(scale)).mul(size.mul(wobble.mul(motion).mul(0.09).add(1))));
  const eddy = mx_fractal_noise_float(varying(n).mul(3).add(varying(phase)), 3);
  const normal = varying(rotate(n.div(scale)))
    .add(vec3(eddy.mul(0.17), eddy.mul(-0.22), 0))
    .normalize();
  const view = cameraPosition.sub(varying(point)).normalize();
  const grazing = normal.dot(view).abs().oneMinus().clamp();
  const film = grazing
    .mul(11)
    .add(normal.y.mul(4))
    .add(varying(wobble).mul(1.7))
    .add(varying(phase).mul(0.57));
  // Thin water film in air. Approximate RGB wavelengths (nm), attenuating
  // interference where a pixel spans several different optical paths.
  const incidence = grazing.oneMinus();
  const transmitted = incidence
    .mul(incidence)
    .oneMinus()
    .div(1.333 ** 2)
    .oneMinus()
    .sqrt();
  const filmNm = eddy
    .mul(58)
    .add(normal.y.mul(92))
    .add(sin(film.mul(0.55)).mul(36))
    .add(430);
  const optical = transmitted.mul(filmNm).mul(2 * 1.333 * Math.PI * 2);
  const interference = optical.mul(vec3(1 / 650, 1 / 535, 1 / 455));
  const spectrum = cos(interference)
    .mul(-0.43)
    .mul(interference.fwidth().smoothstep(1, 5).oneMinus())
    .add(0.57);
  const light = vec3(-0.46, 0.86, 0.24).normalize();
  const spec = normal.dot(light.add(view).normalize()).clamp();
  const rim = grazing.pow(2).mul(0.65).add(grazing.pow(5).mul(0.35));
  const caustic = normal.y
    .add(0.63)
    .add(sin(normal.x.mul(5).add(film.mul(0.32))).mul(0.09))
    .abs()
    .smoothstep(0.015, 0.13)
    .oneMinus();
  const color = mix(vec3(0.025, 0.62, 1), spectrum, 0.49)
    .mul(rim.mul(2.5).add(0.06))
    .add(vec3(0.41, 1, 1).mul(caustic).mul(0.56))
    .add(vec3(0.94, 1, 1).mul(spec.pow(78).mul(3.6).add(spec.pow(12).mul(0.38))));
  if (membrane) {
    // A dark underside keeps the target readable against the pale valve housing.
    const thickness = sin(film.add(eddy.mul(3)))
      .mul(0.5)
      .add(0.5);
    const sky = normal.y.add(eddy.mul(0.21)).smoothstep(0.05, 0.82);
    const base = mix(vec3(0.045, 0.012, 0.12), vec3(0.02, 0.3, 0.39), sky);
    const sheen = mix(vec3(0.48, 0.12, 1), vec3(0.14, 0.94, 1), thickness);
    const edge = normal.y.add(0.32).add(eddy.mul(0.22)).abs().smoothstep(0, 0.065).oneMinus();
    return {
      point,
      color: base.add(color.mul(0.88)).add(sheen.mul(edge.mul(0.44).add(rim))),
      alpha: grazing
        .smoothstep(0.86, 1)
        .oneMinus()
        .mul(rim.mul(1.5).add(0.42).add(spec.pow(12)).clamp()),
    };
  }
  const hue = film.mul(1.36).add(eddy.mul(2.6)).add(interference.y.mul(0.34));
  const prism = cos(vec3(0, 2.094, 4.189).add(hue))
    .mul(0.5)
    .add(0.5);
  const sparkle = cos(hue.mul(3)).max(0).pow(22).mul(eddy.add(0.4).clamp());
  const awakened = prism
    .pow(2)
    .mul(rim.mul(3.6).add(0.42))
    .add(color.mul(0.45))
    .add(vec3(1, 0.93, 0.7).mul(sparkle.mul(2.4)));
  return {
    point,
    color: mix(color, awakened, varying(detail.x)),
    alpha: grazing.smoothstep(0.84, 1).oneMinus(),
  };
}

// The jets peel off at the widest part of each rotating strand.
const tideSpin = 28,
  strandStep = (Math.PI * 2) / 3,
  releaseU = 0.21;

// Each streamline winds around the velocity vector. A fully charged shot
// lengthens the current and draws the outer gold strands into a tighter tip.
function tide({ clock, size, seed, detail, travel, place }) {
  const u = uv().x,
    v = uv().y.mul(2).sub(1);
  const charge = detail.x,
    strand = detail.y;
  const spin = clock.mul(tideSpin).add(seed).add(strand.mul(strandStep));
  const phase = spin.sub(u.sub(releaseU).mul(charge.mul(4).add(7)));
  const eddy = mx_fractal_noise_float(vec3(u.mul(4), strand, clock.mul(5).add(seed)), 2);
  const flow = sin(phase.mul(2))
    .mul(0.2)
    .add(eddy.mul(0.32).mul(u.sub(releaseU).abs()))
    .add(1);
  const width = u.smoothstep(0, releaseU).mul(u.smoothstep(0.38, 1).oneMinus()).sqrt();
  const radius = width.mul(flow).mul(v.mul(0.47).add(0.53)).mul(size);
  const length = size.mul(charge.mul(2).add(4)).min(travel.mul(0.68));
  const point = place(cos(phase).mul(radius), sin(phase).mul(radius), size.mul(0.42).sub(length.mul(u)));
  const centreline = v.abs().smoothstep(0.02, 0.92).oneMinus();
  const jet = v.add(sin(varying(phase).mul(1.45)).mul(0.26));
  const white = centreline
    .pow(6)
    .mul(0.57)
    .add(jet.mul(jet).mul(-68).exp().mul(v.fwidth().smoothstep(0.05, 0.8).oneMinus()).mul(0.44));
  const water = mix(vec3(1, 0.49, 0.045), vec3(0.03, 0.72, 1), varying(strand).mul(0.36));
  const bands = cos(varying(phase).mul(3)).mul(0.19).add(0.81);
  const color = water
    .add(vec3(1, 0.96, 0.72).mul(white))
    .mul(bands)
    .mul(varying(charge).mul(0.43).add(0.94));
  const alpha = centreline.mul(u.smoothstep(0.24, 1).oneMinus()).mul(u.smoothstep(0, 0.065));
  return { point, color, alpha };
}

// A curling breaker per pellet. Width is limited by the actual fan spacing,
// so a pellet hitting a pillar leaves a gap in the advancing crest.
function sea({ clock, size, seed, travel, place }) {
  const x = uv().x.mul(2).sub(1),
    v = uv().y;
  const crest = mx_fractal_noise_float(vec3(x.mul(1.55), seed.mul(13), clock.mul(5)), 2);
  const theta = v.mul(crest.mul(2).add(4.1)).sub(1.62);
  const surge = sin(x.mul(5).add(seed).sub(clock.mul(9)))
    .mul(0.15)
    .add(1);
  const span = travel.mul(0.052).min(size.mul(3.6));
  const taper = x.mul(x).mul(0.47).oneMinus();
  const h = size.mul(taper).mul(surge).mul(crest.mul(0.54).add(1.35));
  const point = place(
    x.mul(span),
    sin(theta).mul(h),
    cos(theta).sub(1).mul(h).sub(x.mul(x).mul(span).mul(0.12)).sub(v.oneMinus().pow(3).mul(size).mul(3)),
  );
  const noise = mx_fractal_noise_float(vec3(x.mul(7), v.mul(9).sub(clock.mul(4)), varying(seed)), 3);
  const lip = v.add(noise.mul(0.23));
  const bubbles = noise.add(sin(x.mul(24).add(v.mul(17)).sub(clock.mul(4))).mul(0.18));
  const foam = lip.smoothstep(0.61, 0.92).mul(bubbles.smoothstep(-0.5, 0.25).mul(0.58).add(0.42));
  const ripples = sin(v.mul(32).add(noise.mul(6)).sub(clock.mul(12)))
    .mul(0.16)
    .add(0.84);
  const water = mix(vec3(0.085, 0.32, 0.51), vec3(1, 0.078, 0.055), v.smoothstep(0.02, 0.57));
  const color = mix(water, vec3(0.71, 1, 1.14), foam)
    .mul(ripples)
    .add(vec3(1, 0.82, 0.69).mul(lip.sub(0.74).abs().smoothstep(0.01, 0.083).oneMinus()).mul(0.58));
  const alpha = x
    .abs()
    .smoothstep(0.79, 1)
    .oneMinus()
    .mul(v.smoothstep(0, 0.51))
    .mul(v.smoothstep(0.87, 1).oneMinus())
    .mul(noise.mul(0.35).add(0.62));
  return { point, color, alpha };
}

function batch(scene, capacity, kind, clock, membrane = false, quality = "ultra") {
  const build = { bubble, tide, sea }[kind];
  const base =
    kind === "bubble"
      ? new SphereGeometry(1, quality === "ultra" ? 40 : 28, quality === "ultra" ? 26 : 18)
      : new PlaneGeometry(1, 1, kind === "tide" ? 64 : 24, kind === "tide" ? 4 : 16);
  const geometry = new InstancedBufferGeometry().copy(base);
  base.dispose();
  geometry.instanceCount = 0;
  const names = ["waterCentre", "waterAxis", "waterSide", "waterDetail"];
  const streams = names.map((name) => {
    const stream = new InstancedBufferAttribute(
      new Float32Array(capacity * 4 * (kind === "bubble" ? 6 : kind === "tide" ? 3 : 1)),
      4,
    );
    geometry.setAttribute(name, stream.setUsage(StreamDrawUsage));
    return stream;
  });
  const [pos, axis, side, data] = names.map((name) => attribute(name, "vec4"));
  const vertical = axis.xyz.cross(side.xyz);
  const orient = (x, y, z) => side.xyz.mul(x).add(vertical.mul(y)).add(axis.xyz.mul(z));
  const place = (x, y, z) => pos.xyz.add(orient(x, y, z));
  const { point, color, alpha } = build({
    clock,
    centre: pos.xyz,
    size: pos.w,
    motion: data.w,
    seed: side.w,
    detail: data,
    travel: axis.w,
    place,
    orient,
    membrane,
  });
  const material = new MeshBasicNodeMaterial({
    color: 0,
    transparent: true,
    blending: AdditiveBlending,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
  });
  if (membrane) material.blending = NormalBlending;
  if (kind !== "bubble") material.side = DoubleSide;
  material.forceSinglePass = true;
  material.userData.transparentVfx = true;
  material.positionNode = point;
  material.emissiveNode =
    kind === "bubble" ? color : color.add(vec3(0.42, 0.31, 0.12).mul(varying(data.w).sub(1).max(0)));
  if (kind === "bubble" && !membrane) {
    // Same thin film and caustics, including all detached copies. Keep the
    // independent rainbow flag in waterDetail.x and share one draw call.
    const film = new InstancedBufferAttribute(new Float32Array(streams[0].count), 1);
    geometry.setAttribute("legendFilm", film.setUsage(StreamDrawUsage));
    streams.push(film);
    const gold = color.bgr.mul(vec3(1.65, 1.04, .44)).add(vec3(.28, .095, .012));
    material.emissiveNode = mix(color, gold, varying(attribute("legendFilm", "float")));
  }
  material.opacityNode = alpha.mul(varying(data.z));
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.name = "water-flight-" + kind;
  mesh.renderOrder = 31;
  scene.add(mesh);
  if (membrane) return { geometry, material, streams, mesh };
  const spray = createParticular({
    scene,
    quality,
    rate: 0,
    capacity: 384,
    blend: "additive",
    colors: palettes[kind],
    speed: kind === "sea" ? 2.8 : 1.3,
    speedRandom: 0.7,
    spread: 1.7,
    inherit: 0.12,
    gravity: [0, kind === "bubble" ? 3 : -7, 0],
    life: kind === "sea" ? 0.24 : 0.16,
    drag: 4,
    size: [0.008, 0.014, 0.006, 0],
    opacity: [0.75, 1, 0.45, 0],
    stretch: kind === "bubble" ? 0 : 2.4,
    intensity: 1.9,
    turbulence: { strength: 0.06, frequency: 5, speed: 4 },
  });
  spray.object.renderOrder = 32;
  return { geometry, material, streams, spray, mesh };
}

// Detached jets retain the launch point in world space. A single pool serves
// all shots. Each filament curls, decelerates and breaks up on its own clock.
function createJets(scene, clock) {
  const limit = 768;
  const base = new PlaneGeometry(1, 1, 16, 2);
  const geometry = new InstancedBufferGeometry().copy(base);
  base.dispose();
  geometry.instanceCount = 0;
  const names = ["jetOrigin", "jetVelocity", "jetCurl", "jetTint"];
  const buffers = names.map((name) => {
    const a = new InstancedBufferAttribute(new Float32Array(limit * 4), 4).setUsage(StreamDrawUsage);
    geometry.setAttribute(name, a);
    return a;
  });
  const [origin, velocity, curl, tint] = names.map((k) => attribute(k, "vec4"));
  const u = uv().x,
    v = uv().y.mul(2).sub(1);
  const age = clock.sub(origin.w).div(velocity.w).clamp();
  const t = age.mul(u.mul(0.74).add(0.26));
  const drift = velocity.xyz.mul(t.mul(2).negate().exp().oneMinus().mul(0.5));
  const angle = t.mul(8).add(curl.w);
  const axis = velocity.xyz.normalize(),
    radial = axis.cross(curl.xyz);
  const sweep = radial
    .mul(sin(angle))
    .add(curl.xyz.mul(cos(angle)))
    .mul(t.sqrt());
  const centre = origin.xyz
    .add(drift)
    .add(sweep)
    .sub(vec3(0, t.mul(t).mul(0.21), 0));
  const eye = cameraPosition.sub(centre).normalize();
  const across = eye.cross(axis).add(radial.mul(0.25)).normalize();
  const width = tint.w.mul(age.oneMinus().sqrt()).mul(u.mul(3.14159).sin().mul(0.92).add(0.08));
  const m = new MeshBasicNodeMaterial({
    color: 0,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    side: DoubleSide,
    toneMapped: false,
  });
  m.positionNode = centre.add(across.mul(width.mul(v)));
  const life = varying(age);
  const foam = mx_fractal_noise_float(vec3(u.mul(4).sub(life.mul(3)), v.mul(1.6), varying(curl.w)), 2)
    .mul(0.65)
    .add(0.48);
  const broken = foam.add(life.oneMinus()).smoothstep(0.36, 0.94);
  const stripe = v.abs().smoothstep(0, 1).oneMinus();
  m.emissiveNode = mix(varying(tint.rgb), vec3(1.4, 1.65, 1.7), foam.clamp().pow(3).mul(stripe.pow(4)));
  m.opacityNode = stripe.mul(broken).mul(life.oneMinus()).mul(life.smoothstep(0, 0.11)).mul(0.61);
  m.forceSinglePass = true;
  m.userData.transparentVfx = true;
  const mesh = new Mesh(geometry, m);
  mesh.name = "water-shear";
  mesh.frustumCulled = false;
  mesh.renderOrder = 32;
  scene.add(mesh);
  let cursor = 0,
    count = 0,
    written = 0,
    until = 0;
  const start = new Vector3(),
    tangent = new Vector3();
  function shed(kind, record, centre, axis, side, r, charge, speed) {
    const now = clock.value;
    const previous = (record.waterPoint ??= centre.clone());
    const sea = kind === "sea",
      tide = kind === "tide";
    const ticks = Math.min(5, Math.floor((now - (record.waterTime ?? now - 0.009)) * 120));
    if (ticks < 1) return;
    const strands = sea ? 2 : tide ? 6 : 4;
    written += ticks * strands;
    tangent.crossVectors(axis, side);
    for (let k = 0; k < ticks; k++)
      for (let j = 0; j < strands; j++) {
        const birth = now - (ticks - k - 1) / 120;
        const strand = j % 3;
        const a = tide
          ? birth * tideSpin + record.seed + strand * strandStep
          : birth * 17 + record.seed + j * 2.4;
        const rand = Math.sin(53.7 * a + 11 * k + j * 1.3);
        const c = Math.cos(a),
          s = Math.sin(a);
        const life = (tide ? 0.19 : 0.14) + rand * 0.035;
        const radius =
          r * (sea ? 1.65 : tide ? (0.53 + 0.2 * Math.sin(2 * a) * 0.53) * (j < 3 ? 1 : 0.72) : 0.86);
        start
          .lerpVectors(previous, centre, (k + 1) / ticks)
          .addScaledVector(side, c * radius)
          .addScaledVector(tangent, sea ? r * 0.77 : s * radius);
        if (tide) start.addScaledVector(axis, r * (0.42 - releaseU * (4 + 2 * charge)));
        const travel = speed * life * (0.79 + rand * 0.23);
        const spinDrift = tide ? radius * tideSpin * life : 0;
        const lift = r * (sea ? 4.8 + rand * 2.8 : s * 2.6) + c * spinDrift;
        const spread = c * r * (sea ? 3 : 2) - s * spinDrift;
        const bend = r * (tide ? 1 + charge * 0.7 : 1.35);
        buffers[0].setXYZW(cursor, start.x, start.y, start.z, birth);
        buffers[1].setXYZW(
          cursor,
          axis.x * travel + side.x * spread + tangent.x * lift,
          axis.y * travel + tangent.y * lift,
          axis.z * travel + side.z * spread + tangent.z * lift,
          life,
        );
        buffers[2].setXYZW(
          cursor,
          (side.x * s - tangent.x * c) * bend,
          -tangent.y * c * bend,
          (side.z * s - tangent.z * c) * bend,
          a,
        );
        const warm = tide && strand !== 2;
        buffers[3].setXYZW(
          cursor,
          warm || sea ? 1 : 0.06,
          warm ? 0.55 : sea ? 0.32 : 0.8,
          warm ? 0.04 : sea ? 0.22 : 1.25,
          r * (0.16 + 0.09 * rand),
        );
        cursor = (cursor + 1) % limit;
        count = Math.min(count + 1, limit);
        until = Math.max(until, birth + life);
      }
    previous.copy(centre);
    record.waterTime = now - ((now - (record.waterTime ?? now)) % (1 / 120));
  }
  return {
    shed,
    flush() {
      geometry.instanceCount = clock.value < until ? count : 0;
      // Existing jets animate in the shader. Only their birth records
      // change. Keep any pending ranges if a draw is skipped.
      if (!written) return;
      const first = (cursor - written % limit + limit) % limit;
      const tail = Math.min(written, limit - first);
      for (const b of buffers) {
        if (written >= limit) updateInstancePrefix(b, limit);
        else {
          markAttributeRange(b, first, tail);
          markAttributeRange(b, 0, written - tail);
        }
      }
      written = 0;
    },
    clear() {
      geometry.instanceCount = count = cursor = written = until = 0;
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      m.dispose();
    },
  };
}

export function createWaterFlight(group, capacity, clock, quality = "ultra") {
  const batches = new Map();
  const jets = createJets(group, clock);
  let previous = 0;
  const axis = new Vector3(),
    side = new Vector3(),
    point = new Vector3();
  // A host may submit an empty batch before the first shot. Allocate only
  // the requested variant, without advancing the clock or emitting spray.
  function prepare(kind) {
    if (!batches.has(kind)) batches.set(kind, batch(group, capacity, kind, clock, false, quality));
  }
  function add(p, record, r, time, travel, reduced) {
    const kind = p.element;
    prepare(kind);
    const { geometry, streams, spray } = batches.get(kind);
    const centre = p.position;
    axis.copy(p.velocity).normalize();
    side.crossVectors(up, axis);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    const seed = record.seed;
    const charge = p.charge ?? 0;
    const gain = (p.gain ?? 1) * (reduced ? 0.55 : 1) * Math.min(1, travel * 0.35) * (p.shotReveal ?? 1);
    const copies = kind === "bubble" && !reduced ? 6 : kind === "tide" ? 3 : 1;
    for (let j = 0; j < copies; j++) {
      let size = r,
        opacity = gain;
      point.copy(centre);
      if (kind === "bubble" && j > 0) {
        const age = (j * 0.2 + time * 3.2 + seed) % 1;
        const a = seed + j * 2.4 + age * 3;
        point
          .addScaledVector(axis, -Math.min(travel * 0.56, age * r * 6))
          .addScaledVector(side, Math.cos(a) * r * (0.4 + age));
        point.y += r * (Math.sin(a) + age * age * 1.6);
        size *= 0.13 + 0.16 * (1 - age);
        opacity *= 0.86 * (1 - age);
      }
      if (geometry.instanceCount >= streams[0].count) return;
      const i = geometry.instanceCount++;
      streams[0].setXYZW(i, point.x, point.y, point.z, size);
      streams[1].setXYZW(i, axis.x, axis.y, axis.z, travel);
      streams[2].setXYZW(i, side.x, side.y, side.z, seed);
      if (kind === "bubble") streams[4].setX(i, Number(!!p.goldFilm));
      const bond = p.rainbow;
      streams[3].setXYZW(
        i,
        kind === "bubble" ? Number(!!bond) : charge,
        j,
        opacity,
        Number(!reduced) + (bond && kind !== "bubble" ? 2 : 0),
      );
    }
    if ((p.shotReveal ?? 1) < 1) return;
    if (!reduced && travel > 1.8) jets.shed(kind, record, centre, axis, side, r, charge, p.velocity.length());
    if (reduced || travel < 1.8 || time < (record.nextMist ?? 0)) return;
    record.nextMist = time + 0.025;
    const n = kind === "sea" ? 7 : kind === "tide" ? 4 : 2;
    for (let j = 0; j < n; j++) {
      point
        .copy(centre)
        .addScaledVector(
          side,
          Math.sin(j * 2.4 + seed + time * 32) *
            (kind === "sea" ? Math.min(travel * 0.037, r * 3) : r * 0.72),
        );
      point.y += kind === "sea" ? r * 0.85 : Math.cos(j + time * 18) * r * 0.6;
      spray.emit(1, point, p.velocity);
    }
  }
  return {
    clock,
    prepare,
    add,
    begin(time, reduced, dt) {
      if (!reduced && dt != null) clock.value += dt;
      const delta = dt ?? Math.max(0, Math.min(0.08, time - previous));
      previous = time;
      if (reduced) jets.clear();
      for (const { spray } of batches.values()) {
        spray.update(reduced ? 1 : delta);
        spray.object.visible = !reduced;
      }
    },
    reset() {
      for (const { geometry, spray } of batches.values()) {
        geometry.instanceCount = 0;
        spray.object.visible = false;
      }
    },
    clear() {
      jets.clear();
      previous = 0;
      for (const { spray } of batches.values()) spray.update(1);
    },
    flush() {
      jets.flush();
      for (const { geometry, streams } of batches.values())
        for (const a of streams) updateInstancePrefix(a, geometry.instanceCount);
    },
    dispose() {
      jets.dispose();
      for (const { mesh, geometry, material, spray } of batches.values()) {
        spray.dispose();
        mesh.removeFromParent();
        geometry.dispose();
        material.dispose();
      }
    },
  };
}

// The valve skins and their detached droplets share one instanced draw.
export function createValveFilm(root) {
  const clock = uniform(0);
  const { mesh, geometry, streams, material } = batch(root, 32, "bubble", clock, true);
  mesh.name = "watergate-pressure-film";
  let count = 0;
  return {
    begin(time) {
      clock.value = time * 0.23;
      count = 0;
    },
    add(x, y, z, r, seed, alpha, motion) {
      if (count >= streams[0].count) return;
      streams[0].setXYZW(count, x, y, z, r);
      streams[1].setXYZW(count, 0, 0, 1, 0);
      streams[2].setXYZW(count, 1, 0, 0, seed);
      streams[3].setXYZW(count, 0, 0, alpha, motion);
      count++;
    },
    flush() {
      geometry.instanceCount = count;
      mesh.visible = count > 0;
      if (count) for (const stream of streams) updateInstancePrefix(stream, count);
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}

export function createFluid(options) {
  const { scene, capacity = 64, quality = "ultra" } = options;
  return createVolley(
    options,
    createWaterFlight(scene, capacity, uniform(0), quality),
    fluidPresets,
    "bubble",
  );
}
