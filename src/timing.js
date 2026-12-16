// Time is measured in seconds. Pausing, visibility and when to reset are
// decisions for the owner of the loop. The return value is interpolation alpha.
export function createFixedStepClock({ step, maxCatchUp }) {
  if (!Number.isFinite(step) || step < 1e-9 || !Number.isFinite(maxCatchUp) || maxCatchUp < step) {
    throw new RangeError("Invalid fixed step or catch-up interval");
  }
  let remainder = 0;
  return {
    reset() {
      remainder = 0;
    },
    advance(elapsed, tick) {
      // Bound catch-up during a long render. Visibility and pause transitions reset separately.
      if (!Number.isFinite(elapsed) || elapsed < 0) return remainder / step;
      remainder += Math.min(maxCatchUp, elapsed);
      while (remainder + 1e-10 >= step) {
        remainder = Math.max(0, remainder - step);
        tick(step);
      }
      return remainder / step;
    }
  };
}

const DEFAULT_CAPACITY = 240;

export class FrameTimeSampler {
  constructor({ capacity = DEFAULT_CAPACITY, longFrameMs = 33.4 } = {}) {
    this.samples = new Float32Array(Math.max(1, Math.floor(capacity)));
    this.sorted = new Float32Array(this.samples.length);
    this.longFrameMs = longFrameMs;
    this.displayCadenceMs = null;
    this.cadenceSamples = [];
    this.reset("initial");
  }

  push(now) {
    if (this.paused || !Number.isFinite(now)) {
      this.lastNow = now;
      return false;
    }
    if (this.lastNow == null) {
      this.lastNow = now;
      return false;
    }
    const elapsed = now - this.lastNow;
    this.lastNow = now;
    if (elapsed <= 0 || elapsed >= 120) return false;
    if (this.displayCadenceMs == null && elapsed <= 50) {
      this.cadenceSamples.push(elapsed);
      if (this.cadenceSamples.length === 30) {
        const stable = [...this.cadenceSamples].sort((a, b) => a - b);
        this.displayCadenceMs = stable[Math.floor(stable.length / 2)];
      }
    }
    this.samples[this.cursor] = elapsed;
    this.cursor = (this.cursor + 1) % this.samples.length;
    this.count = Math.min(this.count + 1, this.samples.length);
    return true;
  }

  pause() {
    this.paused = true;
    this.lastNow = null;
  }

  resume(now = null) {
    this.paused = false;
    this.lastNow = Number.isFinite(now) ? now : null;
  }

  reset(reason = "unknown") {
    this.cursor = 0;
    this.count = 0;
    this.lastNow = null;
    this.paused = false;
    this.resetReason = reason;
    this.resetAt = typeof performance === "undefined" ? 0 : performance.now();
  }

  snapshot({ warmupMs = 0 } = {}) {
    for (let index = 0; index < this.count; index += 1) this.sorted[index] = this.samples[index];
    const values = this.sorted.subarray(0, this.count);
    values.sort();
    let total = 0;
    let maxMs = 0;
    let longFrameCount = 0;
    for (const value of values) {
      total += value;
      maxMs = Math.max(maxMs, value);
      if (value >= this.longFrameMs) longFrameCount += 1;
    }
    const percentile = (ratio) => this.count
      ? values[Math.min(this.count - 1, Math.floor((this.count - 1) * ratio))]
      : 0;
    return {
      sampleCount: this.count,
      warmupMs,
      avgMs: this.count ? Number((total / this.count).toFixed(2)) : 0,
      p50Ms: Number(percentile(0.5).toFixed(2)),
      p95Ms: Number(percentile(0.95).toFixed(2)),
      displayCadenceMs: Number((this.displayCadenceMs ?? percentile(0.5)).toFixed(2)),
      maxMs: Number(maxMs.toFixed(2)),
      longFrameCount,
      paused: this.paused,
      resetReason: this.resetReason
    };
  }
}

export function resolveFrameBudgetMs({ profileTargetMs = 18.5, displayCadenceMs }) {
  const refreshBudget = Number.isFinite(displayCadenceMs) ? Math.min(displayCadenceMs, 33.4) * 1.08 : 16.7;
  return Math.max(profileTargetMs, refreshBudget);
}

// Only a pressure level. Each game selects the effects to change or lock.
export class FrameBudgetController {
  constructor({ maxLevel, now = () => performance.now(), onLevelChange = () => {} }) {
    if (!Number.isInteger(maxLevel) || maxLevel < 0) throw new RangeError("Invalid maximum level");
    Object.assign(this, { maxLevel, now, onLevelChange });
    this.reset("initial");
  }

  evaluate(stats, { paused = false, hidden = false, profileTargetMs = 18.5 } = {}) {
    if (paused || hidden || !stats || stats.sampleCount < 30) return this.level;
    const budget = resolveFrameBudgetMs({ profileTargetMs, displayCadenceMs: stats.displayCadenceMs });
    this.lastStats = { ...stats };
    this.lastBudgetMs = budget;
    if (this.now() < this.warmupUntil) return this.level;
    const elapsed = this.now() - this.lastChangeAt;
    const severe = stats.p95Ms > budget * 1.45;
    const overloaded = stats.p95Ms > budget * 1.15;
    const healthy = stats.p95Ms < budget * 0.82;
    this.severeWindows = severe ? this.severeWindows + 1 : 0;
    this.overloadWindows = overloaded ? this.overloadWindows + 1 : 0;
    this.recoveryWindows = healthy ? this.recoveryWindows + 1 : 0;
    const overloadCooldownMs = severe ? 2000 : 5000;
    if ((this.severeWindows >= 2 || this.overloadWindows >= 2) && elapsed >= overloadCooldownMs && this.level < this.maxLevel) {
      this.level += 1;
      this.reason = severe ? "sustained-severe-p95" : "sustained-p95-over-budget";
      this.lastChangeAt = this.now();
      this.overloadWindows = this.severeWindows = this.recoveryWindows = 0;
      this.onLevelChange(this.level, this.reason);
    } else if (this.recoveryWindows >= 8 && elapsed >= 10000 && this.level > 0) {
      this.level -= 1;
      this.reason = "sustained-recovery";
      this.lastChangeAt = this.now();
      this.recoveryWindows = 0;
      this.onLevelChange(this.level, this.reason);
    }
    return this.level;
  }

  reset(reason = "reset", { keepLevel = false } = {}) {
    if (!keepLevel) this.level = 0;
    this.overloadWindows = this.severeWindows = this.recoveryWindows = 0;
    this.lastChangeAt = this.now();
    this.warmupUntil = this.lastChangeAt + 2500;
    this.reason = reason;
    this.lastStats = null;
    this.lastBudgetMs = 18.5;
  }
}
