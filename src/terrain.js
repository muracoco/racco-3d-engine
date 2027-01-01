// Reference settings for large outdoor scenes. Foliage thresholds use
// projected height in drawing-buffer pixels, including the camera zoom.
export const terrainBudgets = {
  ultra:{trees:[62,35],shadow:2048,cloudSteps:24,cloudScale:.5,cloudLimit:1024,
    cloudShadow:192,local:{width:96,height:54,depth:24},pbr:true,temporal:true,blur:11},
  high:{trees:[104,49],shadow:1536,cloudSteps:16,cloudScale:.34,cloudLimit:768,
    cloudShadow:128,local:{width:64,height:36,depth:16},pbr:true,temporal:true,blur:6},
  medium:{trees:[162,65],shadow:1024,cloudSteps:10,cloudScale:.25,cloudLimit:512,
    cloudShadow:96,blur:3},
  low:{trees:[Infinity,92],shadow:512,cloudSteps:8,cloudScale:.19,cloudLimit:320,
    cloudShadow:64,blur:0}
};
for (const tier of Object.values(terrainBudgets)) {
  Object.freeze(tier.trees);
  if (tier.local) Object.freeze(tier.local);
  Object.freeze(tier);
}
Object.freeze(terrainBudgets);

// Compact one instance into at most two neighbouring screen-door intervals.
// Reuse out across the loop. Low detail gets [start,split), high [split,end).
export function projectedDetail(out, height, depth, focalPixels, thresholds, start = 0, end = 1, previous) {
  const pixels = height * focalPixels / Math.max(.1, depth - height * .3);
  let level = 0;
  // Shift the cross-fade band slightly toward the old representation.
  // Without per-instance state preserve the original projection exactly.
  const bias = i => previous == null ? 1 : previous > i ? 1.04 : .96;
  while (level < thresholds.length && pixels < thresholds[level] * .85 * bias(level)) level++;
  let split = start;
  if (level < thresholds.length) {
    const boundary = thresholds[level] * bias(level);
    const lo = boundary * .85, hi = boundary * 1.15;
    if (pixels < hi) {
      const t = (pixels - lo) / (hi - lo);
      split += (end - start) * (1 - t * t * (3 - 2 * t));
    }
  }
  out.level = level;
  out.split = split;
  return out;
}

// Indices only. Positions, the full heightfield and collision samples remain
// owned by the asset. Stitch every perimeter cell to the full-resolution rim,
// independently of the neighbouring sectors' strides.
export function terrainIndices(columns, rows, x0, z0, x1, z1, stride = 1) {
  if (![columns, rows, x0, z0, x1, z1, stride].every(Number.isSafeInteger) ||
      x0 < 0 || z0 < 0 || x1 > columns || z1 > rows || x1 <= x0 || z1 <= z0 ||
      stride < 1 || stride > 0x40000000 || (stride & (stride - 1))) {
    throw new RangeError("Expected a grid sector in cells and a power-of-two stride");
  }
  while ((x1 - x0) % stride || (z1 - z0) % stride) stride /= 2;
  const pitch = columns + 1, indices = [], border = [];
  for (let z = z0; z < z1; z += stride) {
    for (let x = x0; x < x1; x += stride) {
      const a = z * pitch + x, b = a + stride * pitch, c = a + stride, d = b + stride;
      if (stride === 1 || (x !== x0 && z !== z0 && x + stride !== x1 && z + stride !== z1)) {
        indices.push(a, b, c, c, b, d);
        continue;
      }
      border.length = 0;
      border.push(a);
      if (x === x0) for (let k = 1; k < stride; k++) border.push(a + k * pitch);
      border.push(b);
      if (z + stride === z1) for (let k = 1; k < stride; k++) border.push(b + k);
      border.push(d);
      if (x + stride === x1) for (let k = 1; k < stride; k++) border.push(d - k * pitch);
      border.push(c);
      if (z === z0) for (let k = 1; k < stride; k++) border.push(c - k);
      const middle = a + stride / 2 * (pitch + 1);
      for (let k = 0; k < border.length; k++) indices.push(middle, border[k], border[(k + 1) % border.length]);
    }
  }
  return indices;
}
