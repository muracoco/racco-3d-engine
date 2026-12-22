// Render-only displacement in camera-local units. Strongest pulse wins.
export function createImpulse() {
  let age=0, duration=1, peak=0, side=1;
  const envelope=()=>peak*(1-age/duration)**2;
  function reset(){peak=age=0;}
  return {
    trigger(strength, seconds, direction=1, distance=0, reach=Infinity) {
      const gain=strength*Math.max(0,1-distance/reach);
      if (!(seconds>0 && gain>envelope())) return;
      peak=gain; duration=seconds; side=Math.sign(direction)||1; age=0;
    },
    update(dt){age=Math.min(duration,age+Math.max(0,dt));},
    sample(out){
      const a=envelope();
      return out.set(side*a*Math.sin(age*73+.46),a*.78*Math.cos(age*94),a*1.25*Math.cos(age*55));
    },
    reset, dispose:reset
  };
}
