import { FrameTimeSampler } from "./timing.js";

export function resolveQualityProfile(quality) {
  const enhanced = quality === "ultra";
  return { enhanced, contactSteps: enhanced ? 16 : 6, reflectionScale: enhanced ? 1.15 : 1 };
}

// Use absolute frame time so a slow display cannot promote itself.
export function createAutoQuality({ budgetMs = 18.5 } = {}) {
  const sampler = new FrameTimeSampler({ capacity: 120 });
  let start, last, next, healthy, slow, enhanced;
  function reset(now = performance.now()) {
    sampler.reset();
    start = last = now;
    next = start + 2500;
    healthy = slow = 0;
    enhanced = false;
  }
  reset();
  return {
    reset,
    update(now = performance.now()) {
      if (now - last > 120) reset(now);
      last = now;
      sampler.push(now);
      if (now < next) return enhanced;
      next = now + 1000;
      const stats = sampler.snapshot();
      const spare = stats.sampleCount >= 30 && stats.p95Ms <= budgetMs;
      healthy = spare ? healthy + 1 : 0;
      slow = spare ? 0 : slow + 1;
      if (healthy >= 8) enhanced = true;
      if (enhanced && slow >= 2) {
        reset(now);
        next = now + 10000;
      }
      return enhanced;
    }
  };
}
