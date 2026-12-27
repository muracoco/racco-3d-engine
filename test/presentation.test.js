import test from "node:test";
import assert from "node:assert/strict";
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
