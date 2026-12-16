// Shared by the two ocean backends. Slots 0 and 1 alternate during motion.
// Slots 2 and 3 keep the first two transforms of this spectrum on the device.
// The first step after restarting blends 3 with 0, leaving both originals intact.
export const spectralPairs = [[0, 1], [1, 0], [2, 3], [3, 0]];

export function createSpectralFrames() {
  let first = null, next = null, cachedStep = null;
  return {
    pair: 0,
    alpha: 0,
    reset() { first = next = null; },
    update(time, rate, transform, pass) {
      const step = 1 / Math.max(10, Math.min(60, rate));
      if (first === null || time < first || time - next > .25) {
        first = time;
        next = time + step;
        this.pair = time === 0 ? 2 : 0;
        if (time !== 0 || cachedStep !== step) {
          const slots = spectralPairs[this.pair];
          transform(first, slots[0], pass);
          transform(next, slots[1], pass);
          if (time === 0) cachedStep = step;
        }
      } else if (time > next) {
        first = next;
        next = Math.max(first + step, time + step * .5);
        this.pair = this.pair === 2 ? 3 : this.pair === 0 ? 1 : 0;
        transform(next, spectralPairs[this.pair][1], pass);
      }
      this.alpha = Math.max(0, Math.min(1, (time - first) / (next - first)));
    }
  };
}
