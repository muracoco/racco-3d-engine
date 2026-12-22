import { createFlow, violet, blood, arc, ink } from "./flow.js";

// Endpoints are borrowed. Surface contacts are optional for aerial beams.
export function drawBeam(
  h,
  id,
  t,
  ultra,
  reduced,
  light,
  shadow,
  { twist = 12, flatten = 1, hue = violet, waterY, intensity = 1 } = {},
) {
  const { a, b, radius: r, live } = h;
  const dx = b.x - a.x,
    dy = b.y - a.y,
    dz = b.z - a.z;
  const horizontal = Math.hypot(dx, dz),
    length = Math.hypot(horizontal, dy);
  if (length < 1e-6 || r <= 0) return;
  const nx = horizontal ? dz / horizontal : 1,
    nz = horizontal ? -dx / horizontal : 0;
  const slope = dy / length,
    lift = horizontal / length;
  const time = (id % 2 ? -1 : 1) * t,
    phase = id * 2.39996;
  const contact = waterY != null && horizontal > 1e-6;
  const strength = intensity * (reduced ? 0.63 : 1);
  // Keep the fulcrum, mantle and warning corridor exactly on the sampled ray.
  // Broad optical layers are straight. Spend the vertex budget on the turns.
  function spine(out, color, width, opacity, offset, water, seed) {
    out.line(color, phase + seed);
    const steps = ultra ? 48 : 24;
    for (let j = 0; j <= steps; j++) {
      const u = j / steps;
      const edge = Math.min(1, (1 - u) * steps, u * steps);
      out.point(
        a.x + u * dx + offset * nx,
        water ? waterY + 0.21 : a.y + u * dy,
        a.z + u * dz + offset * nz,
        width,
        opacity * (0.24 + 0.76 * edge),
        u * 18,
      );
    }
  }
  if (contact)
    for (const sign of [-1, 1]) {
      spine(
        light,
        h.aimOnWarning ? arc : 0xff4265,
        live ? 0.38 : 0.17,
        intensity * 0.64,
        sign * r,
        true,
        sign,
      );
    }
  if (!live) {
    spine(light, hue, r * 0.11, strength * 0.42, 0, false, 2);
    return;
  }
  const complement = hue === blood ? violet : blood;
  spine(shadow, ink, r * 1.42, strength * 0.92, 0, false, 3);
  spine(light, hue, r * 1.55, strength * 0.36, 0, false, 4);
  spine(light, complement, r * 0.63, strength * 0.48, 0, false, 5);
  spine(light, arc, r * 0.125, strength * 0.87, 0, false, 6);

  // Continuous phase in normalized distance, independent of tessellation.
  // The full layout fits three overlapping rays in the encounter batch.
  const strands = ultra ? 12 : 5;
  const steps = ultra
    ? Math.min(248, Math.max(96, Math.ceil(length * 2.25), Math.ceil(Math.abs(twist) * 7)))
    : 72;
  for (let k = 0; k < strands; k++) {
    const bolt = k % 4 === 3,
      inner = k % 4 === 0,
      seed = phase + k * 2.4;
    light.line(bolt ? arc : k % 3 ? hue : complement, seed);
    for (let j = 0; j <= steps; j++) {
      const u = j / steps,
        wave = u * twist - time * 5.4 + seed;
      const curl = Math.sin(u * 38 - time * 7 + seed) * 0.095 + Math.sin(u * 74 - time * 10 - seed) * 0.035;
      const charge = 0.5 + 0.5 * Math.cos(wave + u * 13 - time * 2);
      const p = wave + curl * (bolt ? 1.3 : 0.48);
      const reach = r * (inner ? 0.32 + curl * 0.56 : bolt ? 0.83 + curl : 0.55 + 0.095 * (k % 4) + curl);
      const x = reach * Math.cos(p),
        y = reach * Math.sin(p) * flatten;
      const width = inner ? 0.43 : bolt ? 0.039 : 0.145;
      const end = Math.min(1, u * 42, (1 - u) * 42);
      const gain = (bolt ? 0.76 : inner ? 0.42 : 0.54) * (0.42 + 0.58 * charge);
      light.point(
        a.x + dx * u + nx * x + nz * slope * y,
        a.y + dy * u + lift * y,
        a.z + dz * u + nz * x - nx * slope * y,
        r * width * (0.78 + 0.36 * charge) * end,
        strength * gain * end,
        u * 29,
      );
    }
  }
  if (!ultra || !contact || reduced) return;
  // Advect short steam crests along the boundary. Fade before wrapping.
  for (let k = 0; k < 40; k++) {
    const u = (k * 0.618034 + t * 0.22) % 1,
      sign = k % 2 ? 1 : -1;
    const fade = Math.min(1, u * 20, (1 - u) * 20);
    light.line(k % 3 ? 0x9975fe : 0xff6781, phase + k);
    for (let j = 0; j <= 6; j++) {
      const v = j / 6,
        f = u + v * 0.024 * (1 - u),
        x = sign * (r + v * v * 0.79);
      light.point(
        a.x + dx * f + nx * x,
        waterY + 0.21 + Math.sin(v * 2.9) * (0.31 + 0.17 * Math.sin(k + t * 6)),
        a.z + dz * f + nz * x,
        0.115 * (1 - v * v),
        intensity * 0.53 * fade * (1 - v),
        v * 2,
      );
    }
  }
}

export function createBeam({
  scene,
  camera,
  from,
  to,
  radius = 0.3,
  quality = "ultra",
  reducedMotion = false,
  ...params
}) {
  const shadow = createFlow(scene, 128, 12, true),
    light = createFlow(scene, 3600);
  const ray = { a: from, b: to, radius, live: true };
  const intensity = { value: params.intensity ?? 1 };
  let time = 0,
    closed = false;
  return {
    ray,
    intensity,
    update(dt) {
      if (closed) return;
      time += dt * (reducedMotion ? 0.22 : 1);
      light.begin(time, camera);
      shadow.begin(time, camera);
      params.intensity = intensity.value;
      drawBeam(ray, 0, time, quality === "ultra", reducedMotion, light, shadow, params);
      light.end();
      shadow.end();
    },
    dispose() {
      if (closed) return;
      closed = true;
      light.dispose();
      shadow.dispose();
    },
  };
}

// One call per emitter per frame. Negative age charges the socket, positive
// age follows the sampled ray. The caller owns the flow and particle pools.
export function beamAccents(flow, sparks, h, id, age, previous, charge, hue, waterY) {
  const a=h.a,b=h.b,r=h.radius, seed=id*2.39996;
  const t=Math.min(1,Math.max(0,1+age/charge));
  if(!t || age>h.life+.42)return;
  const p={},v={};
  if(age<0){
    for(let i=0;i<18;i++){
      const angle=i*2.4+seed+age*(2+3*t);
      const offset=(i*.618+t*(1.2+t))%1;
      flow.line(i%4?hue:arc,angle);
      for(let j=0;j<=24;j++){
        const u=j/24, d=(.05+u*u*3.3)*(1.2-.55*t)*r;
        const phi=angle+u*2.8+.25*Math.sin(i+u*6+age*4);
        const pulse=Math.exp(-60*(u-1+offset)**2);
        flow.point(a.x+d*Math.cos(phi),a.y+d*Math.sin(phi)*.72,
          a.z+d*Math.sin(i*7+u*3),r*(.012+.04*pulse+.05*(1-u)**5),
          t*(1-u)*(.4+pulse*2),u*5);
      }
    }
  }
  // Short pressure front at the source and a separate reflected crest.
  if(age>=0 && age<.38){
    const f=age/.38;
    for(let k=0;k<(waterY==null?1:2);k++){
      flow.line(k?hue:arc,seed+k);
      for(let j=0;j<=64;j++){
        const angle=j*Math.PI/32, d=r*(.42+2.9*(1-(1-f)**3))*(1+.036*Math.sin(angle*7+age*17));
        flow.point(a.x+d*Math.cos(angle),k?waterY+.22:a.y+d*Math.sin(angle),
          a.z+(k?d*Math.sin(angle):.14*Math.sin(3*angle)),r*.18*(1-f),.88*(1-f)**2,j*.14);
      }
    }
  }
  if(age>=h.life){
    const f=(age-h.life)/.42;
    for(let i=0;i<4;i++){
      flow.line(i?hue:arc,seed+i);
      for(let j=0;j<=80;j++){
        const u=j/80, angle=i*1.57+u*26+age*4;
        flow.point(a.x+(b.x-a.x)*u+r*.38*Math.cos(angle),a.y+(b.y-a.y)*u+r*(.36*Math.sin(angle)+f),
          a.z+(b.z-a.z)*u,r*.045,(1-f)**2*(.48+.32*Math.sin(angle*2)),u*18);
      }
    }
  }
  if(!sparks || previous>=age || previous>=h.life)return;
  // Count births in time rather than frames. The launch vector is copied once.
  const rate=180, end=Math.floor(Math.min(age,h.life)*rate);
  const burst=previous<0 && age>=0?96:0;
  for(let i=Math.max(end-24,Math.floor(previous*rate)+1)-burst;i<=end;i++){
    const firing=burst>0&&i<=end-Math.min(25,end-Math.floor(previous*rate)), phi=seed+i*2.4;
    const s=Math.sin(phi),c=Math.cos(phi), w=Math.sin(i*19.315);
    const gather=age<0, f=gather?3.3:firing?.18:.68;
    const u=gather||firing?0:((i*.618034)%1)*.64;
    p.x=a.x+(b.x-a.x)*u+c*r*f;
    p.y=a.y+(b.y-a.y)*u+s*r*f;
    p.z=a.z+(b.z-a.z)*u+w*r*f;
    const splash=!gather && !firing && waterY!=null && i%5===0;
    if(splash)p.y=waterY+.15;
    const velocity=gather?-r*f*5.5:firing?22+w*8:6+w*3;
    v.x=c*velocity;v.y=splash?7+4*w:s*velocity;v.z=w*velocity;
    sparks.launch(p,v);
  }
}
