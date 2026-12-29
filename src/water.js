// Sampling cost is separate from output size. Both water paths share the
// same linear pigments and fixed solar footprint. A zero rate means analytic
// waves and no spectral compute. Only the top two tiers need a 3D light grid.
export const waterBudgets = Object.freeze({
  ultra: Object.freeze({ waterSurfaceSegments: 128, waterDetail: 2, waterLines: 11, waterRings: 14,
    volumetricShaftCount: 10, spectrumRate: 30, reflectionScale: .6, reflectionUpdateInterval: 1 }),
  high: Object.freeze({ waterSurfaceSegments: 48, waterDetail: 2, waterLines: 11, waterRings: 14,
    volumetricShaftCount: 10, spectrumRate: 0, reflectionScale: .32, reflectionUpdateInterval: 2 }),
  medium: Object.freeze({ waterSurfaceSegments: 32, waterDetail: 1, waterLines: 5, waterRings: 7,
    volumetricShaftCount: 0, spectrumRate: 0, reflectionScale: .24, reflectionUpdateInterval: 3 }),
  low: Object.freeze({ waterSurfaceSegments: 28, waterDetail: 0, waterLines: 0, waterRings: 0,
    volumetricShaftCount: 0, spectrumRate: 0, reflectionScale: 0, reflectionUpdateInterval: 0 })
});

// Square cross-section perpendicular to world Y. Keep the original R8
// coverage for the volume, or separate beam and penumbra in RG8 for a
// compact screen resolve. The caller owns the texture.
export function createApertureMap(T, { width = 256, split = false, levels = 3 } = {}) {
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isInteger(levels) ||
      levels < 0 || levels > 16 || width % (2 ** levels)) {
    throw new RangeError("Aperture map width must be divisible by 2 ** levels");
  }
  const channels = split ? 2 : 1;
  const plate = new T.DataTexture(new Uint8Array(width * width * channels),
    width, width, split ? T.RGFormat : T.RedFormat);
  plate.magFilter = T.LinearFilter;
  plate.minFilter = levels ? T.LinearMipmapLinearFilter : T.LinearFilter;
  plate.generateMipmaps = false;
  plate.mipmaps = [plate.image];
  for (let i = 1; i <= levels; i++) {
    const size = width / 2 ** i;
    plate.mipmaps.push({ width: size, height: size, data: new Uint8Array(size * size * channels) });
  }
  return plate;
}

// Write one byte per texel before filtering. A synchronous writer may decode
// directly into the backing storage, including in compact mode.
export function updateApertureMap(plate, source) {
  const { data, width } = plate.image;
  const size = width * width;
  const energy = data.length === size ? data : data.subarray(0, size);
  if (typeof source === "function") source(energy);
  else {
    if (source.length !== size) throw new RangeError("Expected one byte per aperture texel");
    energy.set(source);
  }
  if (data.length === 2 * size) {
    // Expand in reverse. Thresholding after mip generation would erase thin beams.
    for (let i = size - 1; i >= 0; i--) {
      const value = energy[i];
      data[i * 2] = Math.max(0, value - 32);
      data[i * 2 + 1] = Math.min(255, value * 8);
    }
  }
  filterApertureLevels(plate.mipmaps);
  plate.needsUpdate = true;
}

// Area filter for distant sections of a shaft. Each new texel is the mean
// incident energy, including the rock (zero), over four previous texels.
export function filterApertureLevels(levels) {
  for (let i = 1; i < levels.length; i++) {
    const { width, data } = levels[i];
    const { width: stride, data: source } = levels[i-1];
    const channels = data.length / (width * width);
    const row = stride * channels;
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) {
        const dest = (y * width + x) * channels;
        for (let c = 0; c < channels; c++) {
          const p = (y * stride + x) * (2 * channels) + c;
          data[dest+c] = (source[p] + source[p+channels] + source[p+row] + source[p+row+channels] + 2) >> 2;
        }
      }
    }
  }
}

// Shared spectral coefficients, in inverse metres. A cheaper integral must
// still transmit and scatter the same pigments in every hall.
export function waterCoefficients(tint, extinction, scatter, sky, waterTint, wallTint, { darkRatio = 0, grain = false } = {}, depthFactor = 1) {
  tint.set(
    0.046 + 0.14 * (sky?.r ?? 0.15) + 0.12 * waterTint.r + 0.22 * wallTint.r,
    0.104 + 0.26 * (sky?.g ?? 0.45) + 0.1 * waterTint.g + 0.09 * wallTint.g,
    0.174 + 0.45 * (sky?.b ?? 0.6) + 0.095 * waterTint.b + 0.05 * wallTint.b
  );
  // Silt in low light redistributes the incident light
  // into shadow. Leave the direct shafts and their shadows alone.
  const diffuseSilt = grain ? darkRatio : 0;
  tint.x *= .72;
  tint.y *= .93;
  tint.z *= 1.05;
  tint.multiplyScalar(1 - darkRatio * 0.43 + diffuseSilt * 1.65);
  extinction.set(0.030 - 0.005 * wallTint.r, 0.0148, 0.0105).multiplyScalar(depthFactor);
  scatter
    .set(0.0048 + 0.002 * wallTint.r, 0.009, 0.0102)
    .multiplyScalar(depthFactor * (1 + diffuseSilt * 0.8));
  return diffuseSilt;
}

// Integrate the coarse return from the bed once per view. Suspended
// sand redistributes this light across the undersides of the vaults.
export function seabedReturn(out, daylight, tint, diffuseSilt = 0) {
  const fill = 1 + 4.6 * diffuseSilt;
  out.set(
    (.28 * daylight.x + .67 * tint.x) * fill,
    (.52 * daylight.y + .67 * tint.y) * fill,
    (.56 * daylight.z + .67 * tint.z) * fill
  );
}
