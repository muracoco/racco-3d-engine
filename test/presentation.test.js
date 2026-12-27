import test from "node:test";
import assert from "node:assert/strict";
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
