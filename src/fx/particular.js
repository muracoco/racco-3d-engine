import { AdditiveBlending, Matrix4, StreamDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Mesh,
  OctahedronGeometry, Quaternion, Vector3 } from "three/webgpu";
import { attribute, cos, dot, positionGeometry, sin, uniform, varying, vec3 } from "three/tsl";
import { updateInstanceSpan } from "../instance-updates.js";
import { budget, controls, curve, glow, gradient, mount, randomStream, vector } from "./base.js";

const up = new Vector3(0, 1, 0);
const tau = Math.PI * 2;
const packets = new WeakMap();
const batched = Symbol("batched");

// Analytic flight in the vertex stage, with a sparse CPU mirror for contact
// and child births. World matrices never cross the JS/GPU boundary per particle.
export function createParticular(options = {}) {
  const { scene, shape = "point", radius = .35, dimensions = [1, 1, 1], direction = up,
    spread = .45, speed = 3, speedRandom = .3, inherit = 0, rate = 240, capacity = 2048,
    life = 1.6, size = [.016, .035, 0], opacity = [1, 1, .8, 0],
    colors = [0xfffada, 0xff9d40, 0xd13066], blend, stretch = 1.6,
    gravity = [0, -3, 0], wind = [0, 0, 0], drag = .65, floor, bounce = .45,
    turbulence = {}, aux = {}, seed } = options;
  if (!["point", "box", "sphere", "ring", "cone"].includes(shape)) throw RangeError("Unknown emitter");
  const { strength = .18, frequency = 2, speed: flowSpeed = 1.7, fadeIn = .32 } = turbulence;
  const { interval = 0, onCollision = 0, size: childSize = .52, life: childLife = .42,
    speed: scatter = .7, inherit: childInherit = .38 } = aux;
  const { fraction } = budget(options.quality);
  const limit = Math.max(1, Math.floor(capacity * fraction));
  const random = randomStream(seed);
  const ctrl = controls(options);
  ctrl.rate = rate;
  ctrl.emitter = vector(options.position ?? [0, 0, 0]);
  ctrl.velocity = vector(options.velocity ?? [0, 0, 0]);
  ctrl.turbulence = uniform(strength);
  const geometry = new InstancedBufferGeometry().copy(new OctahedronGeometry(1));
  // Rely on updateInstanceSpan: DynamicDrawUsage also uploads unchanged
  // streams on every WebGPU pass, even with zero instances.
  const streams = ["fxOrigin", "fxMotion", "fxBirth"].map(name => {
    const attr = new InstancedBufferAttribute(new Float32Array(limit * 4), 4).setUsage(StreamDrawUsage);
    geometry.setAttribute(name, attr);
    return attr;
  });
  geometry.instanceCount = 0;
  const [origin, motion, birth] = ["fxOrigin", "fxMotion", "fxBirth"]
    .map(key => attribute(key, "vec4"));
  const combined = options[batched];
  const clock = combined && attribute("fxClock","vec4");
  const time = combined ? clock.x : ctrl.time;
  const age = time.sub(birth.x).max(0);
  const phase = age.div(birth.y).clamp();
  const t = time.sub(origin.w).max(0);
  const acceleration = vector(gravity).addScaledVector(vector(wind), drag);
  const k = Math.max(0, drag);
  const travel = k > .001 ? t.mul(-k).exp().oneMinus().div(k) : t;
  const fall = k > .001 ? t.sub(travel).div(k) : t.mul(t).mul(.5);
  const ballistic = origin.xyz.add(motion.xyz.mul(travel)).add(uniform(acceleration).mul(fall));
  // Divergence-free curl field with an advected phase and per-particle seed.
  const q = ballistic.mul(frequency).add(time.mul(flowSpeed)).add(birth.z);
  const curl = sin(q.zxy).add(cos(q.yzx)).negate();
  const drift = (combined ? clock.z : ctrl.turbulence).mul(t.smoothstep(0, Math.max(.001, fadeIn)));
  let center = ballistic.add(curl.mul(drift));
  if (floor != null) center = vec3(center.x, center.y.max(floor), center.z);
  const axis = motion.xyz.div(motion.xyz.length().max(.0001));
  const body = positionGeometry.add(axis.mul(dot(positionGeometry, axis)).mul(phase.oneMinus()).mul(stretch));
  const material = glow(gradient(colors, varying(phase)).mul(combined ? varying(clock.y) : ctrl.intensity), curve(opacity, varying(phase)), blend);
  material.positionNode = center.add(body.mul(curve(size, phase)).mul(motion.w));
  if (combined) {
    const local = material.positionNode;
    const row = name => {
      geometry.setAttribute(name,new InstancedBufferAttribute(new Float32Array(limit*4),4).setUsage(StreamDrawUsage));
      const axis = attribute(name,"vec4");
      return dot(axis.xyz,local).add(axis.w);
    };
    material.positionNode = vec3(row("fxX"),row("fxY"),row("fxZ"));
    geometry.setAttribute("fxClock",new InstancedBufferAttribute(new Float32Array(limit*4),4).setUsage(StreamDrawUsage));
  }
  const mesh = new Mesh(geometry, material);
  const axisRotation = new Quaternion().setFromUnitVectors(up, vector(direction).normalize());
  const box = vector(dimensions), p = new Vector3(), v = new Vector3(), child = new Vector3();
  const nextBirth = new Float64Array(limit);
  let count = 0, credit = 0, first = limit, end = 0;
  function mark(row) {
    first = Math.min(first, row);
    end = Math.max(end, row + 1);
  }
  const signed = () => random() * 2 - 1;
  function radial(out, y) {
    const a = random() * tau, r = Math.sqrt(Math.max(0, 1 - y*y));
    return out.set(r * Math.cos(a), y, r * Math.sin(a));
  }
  function birthAt(pos, velocity, isChild) {
    if (count >= limit) return;
    const now = ctrl.time.value;
    streams[0].setXYZW(count, pos.x, pos.y, pos.z, now);
    streams[1].setXYZW(count, velocity.x, velocity.y, velocity.z, isChild ? childSize : 1);
    streams[2].setXYZW(count, now, Math.max(.001, isChild ? childLife : life), random()*tau, isChild ? 1 : 0);
    mark(count);
    nextBirth[count++] = now + interval;
  }
  function emit(n = 1, at = ctrl.emitter, parent = ctrl.velocity) {
    if (effect.disposed) return 0;
    const total = Math.min(limit - count, Math.max(0, Math.floor(n)));
    for (let i = 0; i < total; i++) {
      p.set(0, 0, 0);
      radial(v, 1 - random() * (1 - Math.cos(spread)));
      if (shape === "sphere") radial(p, signed()).multiplyScalar(radius * Math.cbrt(random()));
      if (shape === "box") p.set(signed(), signed(), signed()).multiply(box).multiplyScalar(.5);
      if (shape === "ring") radial(p, 0).multiplyScalar(radius);
      if (shape === "cone") p.copy(v).multiplyScalar(random() * radius);
      p.applyQuaternion(axisRotation).add(at);
      v.applyQuaternion(axisRotation).multiplyScalar(speed * (1 + signed()*speedRandom)).addScaledVector(parent, inherit);
      birthAt(p, v, false);
    }
    sync();
    return total;
  }
  function sync() {
    if (end || count < geometry.instanceCount) {
      for (const stream of streams) updateInstanceSpan(stream, first, end, count);
      first = limit;
      end = 0;
    }
    geometry.instanceCount = count;
  }
  // Evaluate the same flight at a contact or emission time. Restart a
  // ballistic segment on bounce without restarting the lifetime curves.
  function events(i, now) {
    const [a, b, c] = streams;
    const t = now - a.getW(i);
    const distance = k > .001 ? -Math.expm1(-k*t)/k : t;
    const drop = k > .001 ? (t-distance)/k : t*t*.5;
    v.fromBufferAttribute(b, i);
    p.fromBufferAttribute(a, i).addScaledVector(v, distance).addScaledVector(acceleration, drop);
    const phase = now*flowSpeed + c.getZ(i);
    const x = p.x*frequency + phase, y = p.y*frequency + phase, z = p.z*frequency + phase;
    const f = Math.min(1, t / Math.max(.001, fadeIn));
    const amp = ctrl.turbulence.value * f*f*(3-2*f);
    p.x -= amp*(Math.sin(z) + Math.cos(y));
    p.y -= amp*(Math.sin(x) + Math.cos(z));
    p.z -= amp*(Math.sin(y) + Math.cos(x));
    v.multiplyScalar(k > .001 ? Math.exp(-k*t) : 1).addScaledVector(acceleration, distance);
    const hit = floor != null && p.y <= floor && v.y < 0;
    if (hit) {
      p.y = floor;
      v.y *= -bounce;
      a.setXYZW(i, p.x, p.y, p.z, now);
      b.setXYZ(i, v.x, v.y, v.z);
      mark(i);
    }
    if (c.getW(i)) return; // one generation only
    let children = hit && v.y > .08 ? onCollision : 0;
    if (interval > 0 && now >= nextBirth[i]) {
      nextBirth[i] = now + interval;
      children++;
    }
    for (let j = 0; j < children && count < limit; j++) {
      radial(child, hit ? random() : signed()).multiplyScalar(scatter).addScaledVector(v, childInherit);
      birthAt(p, child, true);
    }
  }
  function tick(dt) {
    const now = ctrl.time.value, c = streams[2];
    for (let i = count-1; i >= 0; i--) {
      if (now - c.getX(i) >= c.getY(i)) {
        --count;
        if (i !== count) {
          for (const stream of streams) stream.copyAt(i, stream, count);
          nextBirth[i] = nextBirth[count];
          mark(i);
        }
      } else if (floor != null || (interval > 0 && !c.getW(i) && now >= nextBirth[i])) events(i, now);
    }
    credit += Math.max(0, effect.rate) * fraction * dt;
    emit(Math.floor(credit));
    credit %= 1;
  }
  const effect = mount(scene, mesh, ctrl, tick);
  if (!combined && options.batchable && material.blending===AdditiveBlending) {
    // Only bare additive emitters opt in. Custom materials and soft-depth
    // nodes require a different contract and always retain their own draw.
    const key = JSON.stringify([colors,size,opacity,stretch,acceleration.toArray(),k,floor,
      frequency,flowSpeed,fadeIn]);
    packets.set(effect,{key,options,material,geometry,position:material.positionNode,
      emissive:material.emissiveNode,opacity:material.opacityNode,shape:geometry.attributes.position});
  }
  effect.emit = emit;
  // Queue exact world-space launch vectors. One upload on the next update, including update(0).
  effect.launch = (position, velocity) => {
    if (effect.disposed || count >= limit) return false;
    birthAt(position, velocity, false);
    return true;
  };
  return effect;
}

// The host supplies a single isolated additive layer, in draw order, after
// normal simulation. Birth/death, per-emitter PRNG and contacts remain in
// their original slots. This owner has no update loop and advances no time.
export function createParticularBatch({scene,camera,renderOrder,capacity=512,minimum=2}) {
  if (!scene || !camera || !(minimum>=2) || !Number.isInteger(capacity) || capacity<1)
    throw Error("Invalid additive layer");
  const sources=[], transform=new Matrix4(), inverse=new Matrix4();
  const attributes=["fxOrigin","fxMotion","fxBirth","fxX","fxY","fxZ","fxClock"];
  let batch, style, closed=false;
  function reset() {
    if (batch) batch.object.visible=false;
    for (const fx of sources) if (!fx.disposed) fx.object.visible=true;
    sources.length=0;
  }
  function flush(ordered,activeCamera) {
    reset();
    if (closed || camera!==activeCamera || ordered.length<minimum) return 0;
    let count=0, first;
    for (const fx of ordered) {
      const row=packets.get(fx);
      if (!row || fx.disposed) return 0;
      const {object:o}=fx, {material:m,geometry:g}=o;
      if (!o.visible || !g.instanceCount) continue;
      if (m!==row.material || m.positionNode!==row.position || m.emissiveNode!==row.emissive ||
          m.opacityNode!==row.opacity || g!==row.geometry || g.attributes.position!==row.shape ||
          !m.visible || m.blending!==AdditiveBlending || !m.transparent || m.depthWrite ||
          !m.depthTest || m.map || m.alphaMap || m.userData.softParticle || m.fragmentNode ||
          o.renderOrder!==renderOrder || o.layers.mask!==1 || (first && first.key!==row.key)) return 0;
      let parent=o.parent;
      while (parent && parent!==scene && parent.visible) parent=parent.parent;
      if (parent!==scene) return 0;
      first??=row;
      count+=g.instanceCount;
    }
    if (!first || count>capacity || (style && first.key!==style)) return 0;
    const live=ordered.filter(fx=>fx.object.visible && fx.object.geometry.instanceCount);
    if (live.length<minimum || new Set(live).size!==live.length) return 0;
    if (!batch) {
      style=first.key;
      batch=createParticular({...first.options,scene,capacity,rate:0,quality:"ultra",[batched]:true});
      batch.object.renderOrder=renderOrder;
    }
    const geometry=batch.object.geometry, out=geometry.attributes;
    if (count>out.fxClock.count) return 0;
    scene.updateWorldMatrix(true,false);
    inverse.copy(scene.matrixWorld).invert();
    let cursor=0;
    for (const fx of live) {
      const o=fx.object, g=o.geometry;
      o.updateWorldMatrix(true,false);
      const m=transform.multiplyMatrices(inverse,o.matrixWorld).elements;
      for (let k=0;k<3;k++) {
        const name=attributes[k];
        out[name].array.set(g.attributes[name].array.subarray(0,4*g.instanceCount),4*cursor);
      }
      for (let i=0;i<g.instanceCount;i++,cursor++) {
        out.fxX.setXYZW(cursor,m[0],m[4],m[8],m[12]);
        out.fxY.setXYZW(cursor,m[1],m[5],m[9],m[13]);
        out.fxZ.setXYZW(cursor,m[2],m[6],m[10],m[14]);
        out.fxClock.setXYZW(cursor,fx.time.value,fx.intensity.value,fx.turbulence.value,0);
      }
    }
    for (const name of attributes) updateInstanceSpan(out[name],0,count,count);
    geometry.instanceCount=count;
    batch.object.visible=true;
    for (const fx of live) { sources.push(fx); fx.object.visible=false; }
    return live.length-1;
  }
  return {flush,reset,get object(){return batch?.object;},
    dispose(){if(!closed){closed=true;reset();batch?.dispose();}}};
}

// Cosmetic bursts only. The slots belong to the caller; re-evaluate their
// projected footprint each frame instead of charging a fixed particle count.
export function createBurstBudget({ area = .35, particles = 300 } = {}) {
  if (!(area > 0 && particles >= 1)) throw RangeError('Invalid particle budget');
  let remaining, free;
  function reset() { remaining = area; free = particles; }
  reset();
  return {
    reset,
    claim(x, y, depth, radius, count, priority = false) {
      if (priority) return 1;
      if (depth <= 0 || Math.abs(x) > 1+radius || Math.abs(y) > 1+radius) return 0;
      const coverage = Math.min(1, Math.PI * radius * radius / 4);
      const fraction = Math.max(0, Math.min(1, free / Math.max(1,count),
        remaining / Math.max(.00001,coverage), radius * 120));
      free -= Math.ceil(count * fraction);
      remaining -= coverage * fraction;
      return fraction;
    }
  };
}
