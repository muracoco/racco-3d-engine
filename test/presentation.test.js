import test from "node:test";
import { createTemporalSequence } from "racco-3d-engine/webgpu/temporal";
import assert from "node:assert/strict";
import { createVariantManifest } from "racco-3d-engine/precompile";
import { createPassPlan } from "racco-3d-engine/webgpu/pass-plan";
import { attachPassTrace, createFrameTrace } from "racco-3d-engine/webgpu/trace";

test("native passes preserve draw counts, event association and missing timestamps", () => {
  const backend = {
    device: { features: new Set() },
    initTimestampQuery() {},
    draw(object, info) { if (object.visible) ++info.render.drawCalls; }
  };
  const draw = backend.draw, info = { render: { drawCalls: 0 } };
  const trace = createFrameTrace(), probe = attachPassTrace(backend, trace);
  trace.begin("playing");
  probe.begin();
  trace.event("turn");
  probe.stamp("fft");
  backend.initTimestampQuery({ camera: { isOrthographicCamera: true } }, {});
  backend.draw({ visible: true }, info);
  probe.pass("refraction");
  backend.initTimestampQuery({}, {});
  for (const visible of [true, false, true]) backend.draw({ visible }, info);
  probe.end();
  trace.end();
  trace.interval(52);
  trace.begin("playing");
  const snap = trace.snapshot();
  assert.deepEqual(snap.stalls[0].passes, [
    { name: "fft", ms: null, draws: 0 },
    { name: "shadow", ms: null, draws: 1 },
    { name: "refraction", ms: null, draws: 2 }
  ]);
  assert.deepEqual(snap.stalls[0].events, ["turn"]);
  probe.dispose();
  assert.equal(backend.draw, draw);
});

test("draws resume on the parent render context after a nested shadow", () => {
  const backend = {
    device: { features: new Set() },
    initTimestampQuery() {},
    draw(object, info) { ++info.render.drawCalls; }
  };
  const info = { render: { drawCalls: 0 } };
  const trace = createFrameTrace(), probe = attachPassTrace(backend, trace);
  const eye = { camera: {} }, shadow = { camera: { isOrthographicCamera: true } };
  trace.begin("playing");
  probe.begin();
  backend.initTimestampQuery(eye, {});
  backend.draw({ context: eye }, info);
  backend.initTimestampQuery(shadow, {});
  backend.draw({ context: shadow }, info);
  backend.draw({ context: eye }, info);
  probe.pass("present");
  backend.initTimestampQuery(eye, {});
  backend.draw({ context: eye }, info);
  probe.end();
  trace.end();
  const { frames } = trace.snapshot();
  assert.deepEqual(frames[0].passes.map(p => [p.name, p.draws]), [
    ["scene", 2], ["shadow", 1], ["present", 1]
  ]);
  probe.dispose();
});

test("only disjoint, compatible transient views may share a borrowed target", () => {
  let disposed = 0;
  const target = { dispose: () => disposed++ };
  const first = { target, size: [100, 50], format: "rgba16float", alpha: "raw",
    lifetime: "transient", usage: "color", samples: 1 };
  const second = { ...first, alpha: "light" };
  const run = ({ a, b }) => assert.equal(a,b);
  const steps = [{ name: "a", writes: ["a"], run }, { name: "b", writes: ["b"], run }];
  const plan = createPassPlan({ a: first, b: second }, steps);
  plan.run();
  plan.dispose();
  assert.equal(disposed, 0);
  for (const change of [{ usage: "depth" }, { samples: 4 }, { lifetime: "history" },
    { lifetime: "external" }, { size: [50, 100] }, { format: "rgba8" }]) {
    assert.throws(() => createPassPlan({ a: first, b: { ...second, ...change } }, steps), /Unsafe alias/);
  }
  const consume = { name: "late", reads: ["a"], run };
  assert.throws(() => createPassPlan({ a: first, b: second }, [...steps, consume]), /Unsafe alias/);
  assert.throws(() => createPassPlan({ a: first, b: second }, [consume, ...steps]), /uninitialized/);
  assert.throws(() => createPassPlan({ a: first, b: second }, [steps[0], { ...steps[1], reads: ["a"] }]), /Unsafe alias/);
});

test("a submitted layout belongs only to its scene generation and GPU device", () => {
  const renderer = { backend: { device: {} } };
  const variantsFor = createVariantManifest(renderer);
  const first = {}, next = {};
  const active = variantsFor(first, 1);
  active.add("reflection");
  assert.equal(variantsFor(first, 1), active);
  assert.equal(variantsFor(first, 1).has("eye"), false);
  assert.equal(variantsFor(next, 1).has("reflection"), false);
  const resized = variantsFor(first, 2);
  assert.equal(resized.size, 0);
  resized.add("eye");
  renderer.backend.device = {};
  const restored = variantsFor(first, 2);
  resized.add("late");
  assert.equal(restored.size, 0);
  assert.equal(variantsFor(first, 1).size, 0);
});

test("history is local to consecutive successful submissions of one view", () => {
  const seq = createTemporalSequence();
  const first = {}, second = {};
  function frame(t, scope = first, active = true) {
    const result = seq.begin(t, scope, active);
    assert.equal(seq.valid, false);
    seq.commit();
    return result;
  }
  assert.equal(frame(0), false);
  assert.equal(frame(.016), true);
  assert.equal(seq.delta, .016);
  assert.equal(frame(.14), false);
  assert.equal(seq.delta, 0);
  assert.equal(frame(.07), false);
  assert.equal(frame(.08, second), false);
  assert.equal(frame(.09, second), true);
  assert.equal(frame(.1, second, false), false);
  const stopped = seq.revision;
  assert.equal(frame(.11, second, false), false);
  assert.equal(seq.revision, stopped);
  assert.equal(frame(.12, second), false);
  assert.equal(seq.begin(.13, second), true);
  assert.equal(frame(.14, second), false, "failed pass must break continuity");
  assert.equal(frame(.15, second), true);
  seq.reset();
  assert.equal(frame(.16, second), false, "resize or device change");
  assert.equal(frame(Infinity, second), false);
  assert.equal(frame(.17, second), false);
  assert.throws(() => createTemporalSequence(0), RangeError);
});
