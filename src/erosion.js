// Offline thermal transport, measured in height units per sample. Compute
// every transfer against the same surface before moving any material.
// Closed boundaries conserve mass. Locked cells neither donate nor receive.
export function erodeTerrain(source, width, {
  iterations = 24, talus = .45, rate = .35, locked
} = {}) {
  const n = source.length;
  if (!Number.isSafeInteger(width) || width < 2 || n < width*2 || n%width ||
      !(iterations >= 0 && Number.isSafeInteger(iterations)) || !Number.isFinite(talus) ||
      talus < 0 || !(rate > 0 && rate <= .5) || !source.every(Number.isFinite) ||
      (locked && locked.length !== n)) throw RangeError('Invalid height field');
  const height = Float64Array.from(source), change = new Float64Array(n);
  const erosion = new Float32Array(n), deposition = new Float32Array(n);
  function transfer(i, j) {
    if (locked?.[i] || locked?.[j]) return;
    const difference = height[i]-height[j];
    const flow = Math.sign(difference)*Math.max(0,Math.abs(difference)-talus)*rate*.25;
    change[i] -= flow;
    change[j] += flow;
  }
  for (let pass=0;pass<iterations;pass++) {
    for (let i=0;i<n;i++) {
      if ((i+1)%width) transfer(i,i+1);
      if (i+width<n) transfer(i,i+width);
    }
    for (let i=0;i<n;i++) {
      height[i] += change[i];
      erosion[i] += Math.max(0,-change[i]);
      deposition[i] += Math.max(0,change[i]);
      change[i] = 0;
    }
  }
  return {height,erosion,deposition};
}
