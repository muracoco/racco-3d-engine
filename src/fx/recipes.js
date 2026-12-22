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
