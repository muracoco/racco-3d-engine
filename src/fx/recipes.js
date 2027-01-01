function presets(entries) {
  for (const entry of Object.values(entries)) {
    for (const field of Object.values(entry)) {
      if (field && typeof field === "object") Object.freeze(field);
    }
    Object.freeze(entry);
  }
  return Object.freeze(entries);
}

// These are immutable authoring defaults. Callers may override fields by spreading.
export const beamPresets = presets({
  helix: {charge: 1.4, life: 1.25, hue: 0x8620ff, twist: 12, radius: .32, kick: .14},
  breaker: {charge: .95, life: .86, hue: 0xe41247, twist: 7, flatten: .45, radius: .5, kick: .19},
  lance: {charge: .42, life: .3, hue: 0x27bfff, twist: 5, radius: .14, kick: .05},
});

export const impactPresets = presets({
  meteor: {radius: 2, flight: .65, life: .8, color: 0xd42b69, approach: .6},
  splash: {radius: 1.1, life: .54, color: 0x39dfff},
  crystal: {radius: .65, life: .32, color: 0xffce68},
});

export const particlePresets = presets({
  powder: {
    shape: "sphere", radius: .13, rate: 0, capacity: 430, life: .56,
    gravity: [0,-12,0], speed: 2.6, speedRandom: .58, spread: 1.1,
    drag: 2.65, inherit: 1, stretch: 1.15, blend: "normal",
    size: [.025,.069,.09,.014], opacity: [.84,.62,.21,0], colors: [0xfffdf4,0xb6f4ff,0x459ffa],
    turbulence: {strength: .125, frequency: 3.8, speed: 4.6, fadeIn: .13},
  },
  diamondDust: {
    shape: "box", dimensions: [29,11,23], capacity: 580, rate: 205, life: 2.15,
    gravity: [0,-.48,0], speed: .45, spread: 2.8, wind: [.36,0,.12], drag: .64,
    size: [.01,.027,.018,0], opacity: [.3,.8,.5,0], colors: [0xfff7da,0x8ff9ff,0x4283fc],
    intensity: 1.75, turbulence: {strength: .26, frequency: 1.1, speed: 1.2, fadeIn: .34},
  },
  foam: {
    shape: "ring", direction: [0,0,-1], radius: .45, rate: 0, capacity: 80,
    colors: [0x88ffff,0x8cafff,0xe393ff,0xffe7a1], life: .38, size: [.022,.073,.037,0],
    speed: 4.3, spread: 1.4, stretch: .22, gravity: [0,13,0], drag: 5.3,
    turbulence: {strength: .082, frequency: 5, speed: 6, fadeIn: .07},
  },
  focus: {
    rate: 0, capacity: 160, life: .35, gravity: [0,0,0], drag: .01, stretch: 3,
    size: [.012,.025,0], colors: [0xff9f19,0xffda57,0xfffbee], turbulence: {strength: 0},
  },
  discharge: {
    capacity: 1024, rate: 0, life: .44, size: [.022,.044,.017,0], opacity: [.65,1,.66,0],
    stretch: 5, drag: 4, gravity: [0,-6,0], colors: [0xfffaff,0xdf94ff,0xac2cff,0xe41247],
    intensity: 3.2, turbulence: {strength: .21, frequency: 1.7, speed: 4, fadeIn: .2},
  },
});

// World units. Bursts borrow a fraction of the water or animal velocity.
export const aquaticPresets = presets({
  marineSnow: { shape:"box", dimensions:[12,7.6,12], capacity:128, life:12, speed:.035,
    spread:2.5, stretch:.22, gravity:[0,-.006,0], wind:[.033,-.018,-.012], drag:.22,
    size:[.004,.014,.01,.003], opacity:[0,.34,.23,0], colors:[0xbde9f8,0xfffbe5,0x88d5eb],
    turbulence:{strength:.085,frequency:1.6,speed:.34,fadeIn:2} },
  bioluminescence: {capacity:144, life:1.3, speed:.29, spread:2.9, drag:2.2, stretch:.4,
    gravity:[0,.05,0], size:[.003,.021,.011,0], opacity:[.2,.95,.42,0], intensity:1.65,
    colors:[0xbcfffa,0x12eefa,0x047ece], turbulence:{strength:.047,frequency:4,speed:1.7,fadeIn:.35}},
  microBubble: {capacity:120, life:1.04, speed:.33, spread:1.36, drag:1.8, stretch:.1,
    gravity:[0,.88,0], size:[.004,.019,.012,0], opacity:[.15,.69,.39,0],
    colors:[0x7bd6f2,0xf0fffa,0x65cbee], turbulence:{strength:.045,frequency:5,speed:2,fadeIn:.24}},
  surfaceSplash: {capacity:128, life:.46, speed:2.4, spread:1.23, drag:1.55, stretch:1.9,
    gravity:[0,-10,0], size:[.014,.023,.011,0], opacity:[.88,.75,.42,0],
    colors:[0xffffff,0xb4ecfb,0x729ec3], turbulence:{strength:.018,fadeIn:.1}},
  finWake: {capacity:144, life:.72, speed:.19, spread:2.6, drag:1.45, stretch:3.2,
    gravity:[0,.05,0], size:[.003,.012,.007,0], opacity:[.21,.58,.28,0],
    colors:[0xceffff,0x63deee,0x499bc5], turbulence:{strength:.046,frequency:3,speed:1.8,fadeIn:.24}},
  sandPuff: {capacity:96, life:1.12, speed:.31, spread:1.4, drag:2, stretch:.25, blend:"normal",
    gravity:[0,-.32,0], size:[.005,.026,.02,0], opacity:[.45,.42,.18,0],
    colors:[0xffedcd,0xe6c99e,0xb8906d], turbulence:{strength:.025,fadeIn:.45}},
  waterGlint: {mode:"local",radiance:1.55,width:.008,length:.115,shimmer:.075,
    directions:[1,.42,1,.42],colors:[0xfff7d7,0xeaffff,0x79ceff]},
});

// A generation token prevents a late release from stopping a reused emitter.
// Reset the instance in start(), including any seeded random state.
export function createEffectPool({ capacity, create }) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw RangeError('Invalid effect capacity');
  const slots = [];
  let closed = false;
  function stop(slot) {
    slot.active = false;
    slot.fx.stop();
  }
  return {
    play(params, life, curve = [1,0]) {
      if (closed) throw Error('Disposed effect pool');
      if (!(Number.isFinite(life) && life>0 && curve.length>=2 && curve.every(Number.isFinite)))
        throw RangeError('Invalid envelope');
      let slot = slots.find(s => !s.active);
      if (!slot) {
        if (slots.length === capacity) return null;
        slot = {fx:create(slots.length), generation:0};
        slots.push(slot);
      }
      const token = ++slot.generation;
      slot.fx.start(params);
      Object.assign(slot, { age:0, life, curve, active:true });
      return () => { if (slot.active && token === slot.generation) stop(slot); };
    },
    update(dt) {
      if (!(dt>=0 && Number.isFinite(dt))) throw RangeError('Invalid time');
      for (const s of slots) if (s.active) {
        s.age += dt;
        if (s.age >= s.life) { stop(s); continue; }
        const t = s.age / s.life, x = t * (s.curve.length-1), i = Math.floor(x);
        s.fx.update(dt,t,s.curve[i]+(s.curve[i+1]-s.curve[i])*(x-i));
      }
    },
    dispose() {
      closed = true;
      for (const s of slots) {
        if (s.active) stop(s);
        s.fx.dispose();
      }
      slots.length = 0;
    }
  };
}
