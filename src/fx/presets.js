function presets(entries) {
  for (const entry of Object.values(entries)) Object.freeze(entry);
  return Object.freeze(entries);
}

export const plasmaPresets = presets({
  pressure: { element: 0, color: 0x00baff },
  fire: { element: 1, color: 0xff5203 },
  storm: { element: 2, color: 0x8f21ff },
  blade: { element: 3, color: 0xff092a },
  gold: { element: 4, color: 0xffbe1a },
  void: { element: 5, color: 0x00ff99, hollow: true },
  "dark-lightning": { element: 2, color: 0x8620ff, dark: true },
});

export const fluidPresets = presets({
  bubble: { element: "bubble" },
  rainbow: { element: "bubble", rainbow: true },
  goldBubble: { element: "bubble", goldFilm: true },
  tide: { element: "tide", charge: 1 },
  sea: { element: "sea" },
});
