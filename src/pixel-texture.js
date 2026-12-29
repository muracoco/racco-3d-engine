// Decode a shared image once. Retaining its RGBA8 payload permits a fresh
// device upload without relying on a previously consumed external bitmap.
// The original remains with the caller, including on the fallback path.
export function bufferedTexture(T, source, surface = globalThis.document?.createElement("canvas")) {
  const { width, height } = source.image ?? {};
  if (!surface || !width || !height || source.isDataTexture) return source;
  surface.width = width;
  surface.height = height;
  try {
    const context = surface.getContext("2d", { willReadFrequently: true });
    if (!context) return source;
    context.drawImage(source.image, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    const texture = new T.DataTexture(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width, height);
    for (const key of ["name", "colorSpace", "wrapS", "wrapT", "magFilter", "minFilter",
      "generateMipmaps", "flipY", "anisotropy", "premultiplyAlpha", "channel", "mapping", "rotation", "matrixAutoUpdate"]) {
      texture[key] = source[key];
    }
    for (const key of ["center", "offset", "repeat", "matrix"]) texture[key].copy(source[key]);
    texture.needsUpdate = true;
    return texture;
  } catch (error) {
    if (error.name === "SecurityError") return source;
    throw error;
  } finally {
    surface.width = surface.height = 0;
  }
}
