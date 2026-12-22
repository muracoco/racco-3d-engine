import { createFlow, streak, tau, arc } from "./flow.js";
import { budget } from "./quality.js";

export const skyPatterns = Object.freeze([
  "rain", "sweep", "cross", "helix", "petals", "wave", "orbit",
  "curtain", "wings", "shear", "spiral", "pulse", "converge",
]);

// Cosmetic trails above a world-space axis. No target, contact or damage events.
export function createSkyTrails({scene, camera, origin, aim, ceiling = Infinity,
  height = 6, charge = 1.4, life = 1.8, tail = .55, quality = "ultra",
  reducedMotion: reduced = false, color = 0x604aff, highlight = arc}) {
  if (!origin || !aim || ![height, charge, life, tail].every(v => Number.isFinite(v) && v > 0))
    throw RangeError("Expected origin, aim and positive height and durations");
  const tier = budget(quality).index;
  const count = reduced ? 6 : 8 << tier;
  const flow = createFlow(scene, count * 26);
  const skyHead = {}, skyTail = {}, intensity = {value: 1};
  let age = 0, index = 0, active = false, closed = false;
  function play(pattern = "rain") {
    if (closed) return;
    const next = skyPatterns.indexOf(pattern);
    if (next < 0) throw RangeError("Unknown sky pattern");
    index = next;
    age = 0;
    active = true;
  }
  function update(dt) {
    if (!active || closed || dt < 0 || !Number.isFinite(dt)) return;
    age += dt;
    const release = age - charge;
    const span = Math.min(height, ceiling - aim.y - .45);
    flow.begin(reduced ? 0 : age, camera);
    if (release >= life + tail) active = false;
    if (active && span > 0) draw(release, span);
    flow.end();
  }
  function draw(release, height) {
    const fade = intensity.value * Math.max(0, Math.min(1, age * 2, (life + tail - release) / tail));
    const heading=Math.atan2(origin.x-aim.x,origin.z-aim.z);
    const fx=Math.sin(heading),fz=Math.cos(heading);
    const depth=height/Math.tan((camera?.fov??65)*Math.PI/360)*1.6;
    const gather=Math.max(0,-release/charge);
    const burst=Math.min(1,Math.max(0,release*1.6));
    const time=reduced ? 0 : age;
    for(let i=0;i<count;i++){
      const seed=i*2.39996, side=i%2?1:-1;
      const phase=(time*(.3+.08*Math.sin(seed))+.618034*i+.12)%1;
      const wave=phase*tau+seed;
      let x=Math.sin(seed), y=Math.cos(wave), sweep=side*.48;
      switch(index) {
        case 0: y=1-2*phase; break;
        case 1: x=Math.sin(time+seed*.05); sweep=.9; break;
        case 2: x=side*(1-2*phase); y=2*phase-1; break;
        case 3: x=side*Math.cos(wave); y=side*Math.sin(wave); break;
        case 4: y=Math.cos(5*seed)*Math.sin(phase*Math.PI); break;
        case 5: y=Math.sin(4*x-time*3); sweep=.8; break;
        case 6: x=side*Math.sin(wave); y=Math.cos(wave*2); break;
        case 7: x=2*(i+.5)/count-1; y=1-2*phase; sweep=.06; break;
        case 8: x=side*.6+.35*Math.cos(wave); y=Math.sin(wave); break;
        case 9: x=side*(2*phase-1); sweep=side*1.1; break;
        case 10: x=Math.cos(wave); y=Math.sin(wave); sweep=Math.sin(wave); break;
        case 11: x=Math.sin(time*1.8-i*.1); sweep=.65; break;
        case 12: x=side*(1-phase); sweep=-side*.8; break;
      }
      const spread=reduced ? .65 : .24+.54*gather+.64*burst;
      const across=depth*(spread*x+.12*gather*Math.cos(seed+time*4));
      const reach=depth*(1+.14*Math.sin(seed));
      skyHead.x=aim.x+fx*reach+fz*across;
      skyHead.z=aim.z+fz*reach-fx*across;
      skyHead.y=aim.y+height*(.75+.19*y);
      skyTail.x=skyHead.x-fz*sweep*depth*.26-fx*.65;
      skyTail.z=skyHead.z+fx*sweep*depth*.26-fz*.65;
      skyTail.y=skyHead.y+.32;
      const strength=fade*(reduced?.3:Math.sin(Math.PI*phase)**2);
      streak(flow,skyHead,skyTail,i%3?color:0x379edd,.105,strength*.44,seed,.18);
      streak(flow,skyHead,skyTail,i%5?highlight:0xffdf94,.032,strength*.8,seed,.18);
    }
  }
  return {play, update, intensity, object: flow.mesh, get active() {return active;},
    dispose() {
      if (closed) return;
      closed = true;
      active = false;
      flow.dispose();
    }
  };
}
