// Prepare a few radiance keys on the loading screen, not on sun movement.
// radiance(direction, out) returns linear RGB per steradian in world axes.
// Three's L2 evaluator includes the cosine convolution. Do not bake it twice.
export function createIrradianceKeys(T, N, keys) {
  if (!keys.length) throw new RangeError("No radiance keys");
  const normal = new T.Vector3(), value = new T.Vector3(), basis = new Float64Array(9);
  const count = 96;
  const probes = keys.map(({ radiance }) => {
    const sh = new T.SphericalHarmonics3();
    for (let i = 0; i < count; i++) {
      const y = 1 - 2 * (i + .5) / count;
      const r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5));
      normal.set(r * Math.cos(a), y, r * Math.sin(a));
      radiance(normal, value);
      T.SphericalHarmonics3.getBasisAt(normal, basis);
      for (let j = 0; j < 9; j++) {
        sh.coefficients[j].addScaledVector(value, basis[j] * 4 * Math.PI / count);
      }
    }
    return sh;
  });
  const active = probes[0].clone();
  // A probe is immutable over one render. Sharing the binding avoids
  // allocating and uploading the same 9 coefficients for every object.
  const packed = N.uniformArray(active.coefficients, 'vec3').setGroup(N.renderGroup);
  let last = 0;
  function update(progress) {
    if (keys.length === 1) return;
    const p = Math.min(1, Math.max(0, progress));
    if (Math.abs(p - last) < 1 / 4096 && p !== 0 && p !== 1) return;
    if (p === last) return;
    let i = 0;
    while (i < keys.length - 2 && p > keys[i + 1].at) i++;
    const u = T.MathUtils.smoothstep(p, keys[i].at, keys[i + 1].at);
    active.copy(probes[i]).lerp(probes[i + 1], u);
    last = p;
  }
  return { update, at: normal => N.getShIrradianceAt(normal, packed).max(0) };
}
