import { budget } from "./quality.js";

const defaults = [
  { hz: [30, 200] }, { hz: [200, 2000] }, { hz: [2000, 14000] }
];

// Tap an existing node in parallel. Never request a microphone, start playback,
// attach a second audible path or close an application-owned context.
export function createSoundKeys({ source, analyser, bands = defaults, quality, fftSize } = {}) {
  if (!analyser && !source?.context) throw TypeError("Provide an AudioNode or AnalyserNode");
  if (bands.length < 1 || bands.length > 3) throw RangeError("Expected one to three bands");
  const node = analyser ?? source.context.createAnalyser();
  if (!analyser) {
    node.fftSize = fftSize ?? [1024, 2048, 4096, 8192][budget(quality).index];
    node.smoothingTimeConstant = 0;
  }
  const bins = new Uint8Array(node.frequencyBinCount);
  const hz = node.context.sampleRate / node.fftSize;
  const channels = bands.map(({ hz: [lo, hi], threshold = .12, mode = "instant",
    falloff = "exponential", decay = .22, range = [0, 1] }) => {
    if (!(hi > lo && lo >= 0 && threshold >= 0 && threshold < 1)) throw RangeError("Invalid audio band");
    return { start: Math.floor(lo/hz), end: Math.min(bins.length, Math.ceil(hi/hz)),
      threshold, mode, falloff, decay, range, envelope: 0, sum: 0, high: false };
  });
  const values = new Float32Array(bands.length);
  let closed = false;
  function reset() {
    channels.forEach((channel, i) => {
      channel.envelope = channel.sum = 0;
      channel.high = false;
      values[i] = channel.range[0];
    });
  }
  reset();
  if (!analyser) source.connect(node);
  function update(dt) {
    if (closed || !Number.isFinite(dt) || dt < 0) return values;
    node.getByteFrequencyData(bins);
    for (let i = 0; i < channels.length; i++) {
      const b = channels[i];
      let peak = 0;
      for (let j = b.start; j < b.end; j++) peak = Math.max(peak, bins[j]);
      const strength = Math.max(0, (peak/255-b.threshold)/(1-b.threshold));
      let tail = 0;
      if (b.decay > 0) {
        if (b.falloff === "linear") tail = b.envelope-dt/b.decay;
        if (b.falloff === "exponential") tail = b.envelope*Math.exp(-dt/b.decay);
      }
      b.envelope = Math.max(strength, tail);
      let value = b.envelope;
      if (b.mode === "integrate") value = b.sum = Math.min(1, b.sum + dt*value);
      if (b.mode === "trigger") value = strength > 0 && !b.high ? 1 : 0;
      b.high = strength > 0;
      values[i] = b.range[0]+value*(b.range[1]-b.range[0]);
    }
    return values;
  }
  return {
    analyser: node, values, update, reset,
    dispose() {
      if (closed) return;
      closed = true;
      reset();
      if (!analyser) {
        try { source.disconnect(node); }
        catch (e) { if (e.name !== "InvalidAccessError") throw e; }
        node.disconnect();
      }
    }
  };
}
