import { createResourceScope } from '../resources.js';

// Consume L / (1 + L) in the alpha of an existing downsample. No CPU
// readback, full-resolution target, or dependency on a temporal history.
// Present reads the previous frame's scalar. A single writer reduces the
// histogram and clears it for the next dispatch, after all readers finish.
export function createExposure(T,N,source,{
  key=.18,minGain=.5,maxGain=2,brightSeconds=.35,darkSeconds=.9,
  width=480,height=270
}={}){
  if(![width,height].every(n=>Number.isInteger(n)&&n>0) ||
     !(key>0&&minGain>0&&minGain<=maxGain&&brightSeconds>0&&darkSeconds>0))
    throw new RangeError('Invalid exposure settings');
  const owner=createResourceScope();
  const bins=owner.own(new T.StorageBufferAttribute(64,1,Uint32Array));
  const gain=owner.own(new T.StorageBufferAttribute(new Float32Array([1]),1));
  const histogram=N.storage(bins,'uint',64).toAtomic();
  const state=N.storage(gain,'float',1).element(0);
  const dimensions=N.uniform(new T.Vector2()),dt=N.uniform(0);
  const extent=N.ivec2(dimensions).min(N.ivec2(width,height));
  const count=extent.x.mul(extent.y);
  const collect=owner.own(N.Fn(()=>{
    const i=N.int(N.instanceIndex);
    N.If(i.lessThan(count),()=>{
      const p=N.ivec2(i.mod(extent.x),i.div(extent.x));
      const at=N.ivec2(N.vec2(p).add(.5).mul(dimensions).div(N.vec2(extent)));
      const guide=N.textureLoad(source,at,0).a.clamp(0,1);
      const l=guide.div(guide.oneMinus().max(.00001));
      const bin=N.uint(l.max(1/256).log2().add(8).mul(64/12).floor().clamp(0,63));
      N.atomicAdd(histogram.element(bin),N.uint(1));
    });
  })().computeKernel().setName('Exposure / log histogram'));
  const reduce=owner.own(N.Fn(()=>{
    const total=N.float(count),lo=total.mul(.05),hi=total.mul(.90);
    const sum=N.float(0).toVar(),prefix=N.float(0).toVar();
    N.Loop(64,({i})=>{
      const slot=histogram.element(i);
      const end=prefix.add(N.float(N.atomicLoad(slot))).toVar();
      const kept=end.min(hi).sub(prefix.max(lo)).max(0);
      sum.addAssign(kept.mul(N.float(i).add(.5).mul(12/64).sub(8)));
      prefix.assign(end);
      N.atomicStore(slot,N.uint(0));
    });
    const target=sum.div(hi.sub(lo).max(.00001)).negate().exp2().mul(key).clamp(minGain,maxGain);
    const tau=target.lessThan(state).select(N.float(brightSeconds),N.float(darkSeconds));
    // A cut must also reset the stored gain. Hiding it only in the
    // presentation pass brings the old scene back on the following frame.
    const next=N.mix(state,target,dt.negate().div(tau).exp().oneMinus());
    state.assign(dt.lessThan(0).select(N.float(1),next));
  })().compute(1,[1]).setName('Exposure / trimmed mean'));
  let samples=0;
  return {
    gain:N.storage(gain,'float',1).toReadOnly().element(0),
    collect(renderer){
      const {width:w,height:h}=source.image;
      dimensions.value.set(w,h);
      samples=Math.min(width,w)*Math.min(height,h);
      if(samples>0)renderer.compute(collect,samples);
    },
    adapt(renderer,seconds,restart=false){
      dt.value=restart?-1:Math.max(0,Math.min(.1,seconds));
      if(samples>0||restart)renderer.compute(reduce);
    },
    dispose:owner.dispose
  };
}
