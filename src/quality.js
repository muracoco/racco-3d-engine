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

// Quality is a user setting. This controller only schedules repeat draws
// whose previous result can be reused. Measure independent windows so a
// single compilation stall cannot trigger several consecutive demotions.
export function createEffectBudget({ targetMs = 1000 / 60, windowMs = 1000, cooldownMs = 4000 } = {}) {
  const sampler = new FrameTimeSampler({ capacity: 180 });
  let last, next, level = 0, slow = 0, fast = 0, until = 0;
  function clear() {
    sampler.reset();
    last = next = undefined;
    slow = fast = 0;
  }
  return {
    get level() { return level; },
    reset() { level = until = 0; clear(); },
    update(active, now = performance.now()) {
      if (!active || !Number.isFinite(now)) { clear(); return 0; }
      if (last === undefined || now <= last || now - last >= 120) {
        clear();
        next = now + windowMs;
      }
      last = now;
      sampler.push(now);
      if (now < next) return level;
      const { sampleCount, p95Ms } = sampler.snapshot();
      next = now + windowMs;
      sampler.reset();
      if (now < until || sampleCount < 8) return level;
      slow = p95Ms > targetMs * 1.45 ? slow + 1 : 0;
      fast = p95Ms <= targetMs * 1.12 ? fast + 1 : 0;
      if ((slow >= 3 && level < 2) || (fast >= 6 && level > 0)) {
        level += slow >= 3 ? 1 : -1;
        until = now + cooldownMs;
        slow = fast = 0;
      }
      return level;
    }
  };
}

// Explicit opt-in for trials until measured on a physical adapter. Never read
// location at module evaluation or turn a renderer switch into a quality change.
export function trial(search, name) {
  const features = new URLSearchParams(search).get('racco24')?.split(',');
  return !!features && (features.includes('all') || features.includes(name));
}
