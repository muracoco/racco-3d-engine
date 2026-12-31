import { createResourceScope } from '../resources.js';

// A ray writes the integral and optionally a second incident volume.
// This is a capability check only, allocation can still fail under pressure.
export function supportsLocalAir(renderer, { width=96, height=54, depth=24, history=true }={}) {
  const limits=renderer?.backend?.device?.limits;
  return Boolean(limits && typeof renderer.compute==='function' &&
    typeof renderer.initTexture==='function' &&
    limits.maxTextureDimension3D>=Math.max(width,height,depth) &&
    limits.maxStorageTexturesPerShaderStage>=(history?2:1));
}

// One front-to-back work item per ray. The first interval starts at the
// eye. Logarithmic sample locations are the far ends of the intervals.
// Local extinction is achromatic. Store *only* its additional optical
// depth in A, so RGB transmittance is recoverable without a second grid.
export function createLocalAir(T,N,air,{
  width=96,height=54,depth=24,near=.5,far=260,
  sample, phase, history=true, optical=true, layered=true,
}={}) {
  if (![width,height,depth].every(x=>Number.isInteger(x)&&x>=2) ||
      !(near>0 && far>near) || typeof sample!=='function') throw Error('Invalid local atmosphere');
  const {vec2,vec3,vec4,float,int,uniform}=N;
  const owner=createResourceScope();
  const step=Math.log2(far/near)/(depth-1);
  const endpoint=i=>float(i).mul(step).exp2().mul(near);
  // Accumulated radiance lives at interval ends, but incident history
  // lives at midpoints. The first cell is excluded from reprojection.
  const midpoint=(1+2**(-step))*.5;
  const indexAt=d=>d.max(near).div(near).log2().div(step).clamp(0,depth-1);
  // Optical interpolation addresses two integer slices. Filtering each in
  // XY avoids a redundant hardware blend in Z. Histories still need XYZ.
  // WebGPU guarantees at least 256 array layers on all supported devices.
  const layers=layered && optical && depth<=256 && !!T.StorageArrayTexture;
  function volume(name,Type=T.Storage3DTexture){
    const t=owner.own(new Type(width,height,depth));
    t.type=T.HalfFloatType;t.format=T.RGBAFormat;t.generateMipmaps=false;
    t.name=name;
    return t;
  }
  const integral=volume('Local atmosphere / S, local optical depth',layers ? T.StorageArrayTexture : T.Storage3DTexture);
  const incident=history?[volume('Incident A'),volume('Incident B')]:[];
  const inverse=uniform(new T.Matrix4()),rotation=uniform(new T.Matrix4());
  const previous=uniform(new T.Matrix4()),previousEye=uniform(new T.Vector3());
  const drift=uniform(new T.Vector3()),valid=uniform(0);
  const {extinction,scatter,columnAt,illumination}=air.clear;
  const scatteringPhase=phase??(()=>float(1));
  let index=0,ready=false;
  const fixedProjection = new T.Matrix4();
  let requested, committed;
  // Cache only completed static submissions. The caller supplies a revision
  // covering all lighting, field and animation inputs. Omit it for dynamic
  // media. A reprojection or its last live history must never be reused.
  function remember() {
    committed = requested;
    requested = undefined;
  }
  function kernel(write){
    return owner.own(N.Fn(()=>{
      const id=int(N.instanceIndex), xy=N.ivec2(id.mod(int(width)),id.div(int(width)));
      const uv=vec2(xy).add(.5).div(vec2(width,height));
      const v=inverse.mul(vec4(uv.mul(vec2(2,-2)).add(vec2(-1,1)),1,1));
      const ray=rotation.mul(vec4(v.xyz.normalize(),0)).xyz.toVar();
      const S=vec3(0).toVar(),tr=vec3(1).toVar(),tau=float(0).toVar();
      const lo=float(0).toVar(),column=float(0).toVar();
      const light=illumination(ray), angular=scatteringPhase(ray).toVar();
      const ambient=light.ambient.toVar(),solar=light.direct.toVar();
      N.Loop(depth,({i})=>{
        const hi=endpoint(i).toVar(), len=hi.sub(lo).toVar();
        const mid=lo.add(len.mul(.5)), p=air.eye.add(ray.mul(mid)).toVar();
        const cell=sample(p,ray,len);
        const density=cell.density.max(0).toVar();
        const visibility=cell.sun.clamp().toVar();
        // A coloured incident path (light passing through water or glass)
        // affects both the host medium and the suspended material.
        const transmission=cell.sunRGB?cell.sunRGB.clamp().mul(visibility).toVar():visibility;
        const incoming=air.irradiance.mul(transmission).toVar();
        const at=N.ivec3(xy,i);
        if(history){
          // Only the unphased solar incident field has a history. Local
          // emitters, view phase and the pixel termination depth never do.
          // A newly occluded sample must go dark immediately.
          N.If(valid.greaterThan(0).and(density.greaterThan(1e-5))
            .and(visibility.greaterThan(.01)).and(mid.greaterThan(Math.max(3,near))),()=>{
            const old=p.sub(previousEye).sub(drift);
            const clip=previous.mul(vec4(old,0)), distance=old.length();
            const tc=clip.xy.div(clip.w.max(.0001)).mul(vec2(.5,-.5)).add(.5);
            const displacement=tc.sub(uv).length();
            const allowed=tc.min(tc.oneMinus());
            N.If(clip.w.greaterThan(0).and(allowed.x.min(allowed.y).greaterThan(0))
              .and(distance.lessThanEqual(far)).and(displacement.lessThan(.05)),()=>{
              const coord=vec3(tc,indexAt(distance.div(midpoint)).add(.5).div(depth));
              const oldLight=N.texture3DLevel(incident[1-write],coord,0);
              const weight=displacement.smoothstep(.006,.05).oneMinus()
                .mul(oldLight.a.sub(density).abs().div(density.max(.0001)).smoothstep(.15,.65).oneMinus())
                .mul(oldLight.rgb.sub(incoming).length().div(incoming.length().max(.02)).smoothstep(.08,.4).oneMinus());
              incoming.assign(N.mix(incoming,oldLight.rgb,weight.mul(.68)));
            });
          });
          N.textureStore(incident[write],at,vec4(incoming,density));
        }
        // Add the clear optical column and the local source *before*
        // integration. Visibility attenuates only directional irradiance.
        const hiColumn=columnAt(ray,hi).toVar(), dc=hiColumn.sub(column).max(0).toVar();
        const local=density.mul(len).toVar(), depthRGB=extinction.mul(dc).add(local);
        const clearFlux=ambient.mul(cell.openness.clamp()).add(solar.mul(transmission));
        const extra=cell.ambient.add(incoming.mul(angular)).mul(cell.albedo.clamp()).mul(local);
        const energy=clearFlux.mul(scatter).mul(dc).add(extra);
        const Tseg=depthRGB.negate().exp().toVar();
        const weight=N.mix(depthRGB.mul(-.5).add(1),Tseg.oneMinus().div(depthRGB.max(1e-9)),N.step(.001,depthRGB));
        S.addAssign(tr.mul(energy).mul(weight));
        tr.mulAssign(Tseg);tau.addAssign(local);
        if(layers)N.storageTexture(integral,xy,vec4(S,tau)).depth(i).toStack();
        else N.textureStore(integral,at,vec4(S,tau));
        lo.assign(hi);column.assign(hiColumn);
      });
    })().compute(width*height).setName('Local atmosphere / '+write));
  }
  const kernels=history?[kernel(0),kernel(1)]:[kernel(0)];
  function read(distance,uv,dir) {
    const at=layers ? k=>N.texture(integral,uv).depth(int(k)).level(0)
      : k=>N.texture3DLevel(integral,vec3(uv,k.add(.5).div(depth)),0);
    const cell=indexAt(distance).floor();
    if(!optical){
      // One filtered lookup for thin media or a constrained device.
      const t=distance.div(endpoint(cell)).sub(1).div(2**step-1).clamp();
      return at(cell.add(t)).mul(distance.div(near).clamp());
    }
    // The first segment starts with zero radiance at the eye. Clamp the
    // last cell so its far endpoint stays inside the volume, even for sky.
    const k=cell.min(depth-2),after=N.step(near,distance);
    const a=endpoint(k).mul(after),b=endpoint(k.add(after));
    const u=distance.sub(a).div(b.sub(a).max(1e-6)).clamp();
    const lo=at(k).mul(after).toVar(),hi=at(k.add(after)).toVar();
    // Within one cell the incident source is constant. Its integral grows
    // as 1-exp(-tau*u), whereas the local optical depth grows linearly.
    // Integrate a density ramp once. Other media expose only the
    // cumulative column and keep the endpoint difference.
    const column=air.clear.columnBetween?.(dir,a,b) ?? columnAt(dir,b).sub(columnAt(dir,a)).max(0);
    // Keep the scalar optical depth separate. An additive effect reads
    // only T and should never compile the spectral scattering weight.
    const tau=extinction.mul(column).add(hi.a.sub(lo.a).max(0));
    const weight=tau.mul(u).negate().exp().oneMinus().div(tau.negate().exp().oneMinus().max(1e-6));
    const t=N.mix(vec3(u),weight,N.step(.003,tau));
    return { rgb:N.mix(lo.rgb,hi.rgb,t), a:N.mix(lo.a,hi.a,u) };
  }
  // The clear interval beyond the local grid is (S_b-S_a)/T_a, T_b/T_a.
  // Multiplying by T_local = T_a exp(-tau) cancels the division exactly.
  // Sky already contains its clear-air path and needs the same subtraction.
  function transport(delta,uv,sky=null) {
    const distance=delta.length().max(.00001);
    const dir=delta.div(distance);
    const d=distance.min(far),local=read(d,uv,dir), trans=local.a.negate().exp();
    const {ambient,direct}=illumination(dir);
    const source=ambient.add(direct).mul(scatter).div(extinction.max(1e-9));
    const Ta=extinction.mul(columnAt(dir,d)).negate().exp();
    const Tb=extinction.mul(columnAt(dir,distance)).negate().exp();
    // The sky table already contains clear-air radiance at infinity.
    const end=sky?sky.select(vec3(1),Tb):Tb;
    return {S:local.rgb.add(Ta.sub(end).mul(source).mul(trans)),T:end.mul(trans)};
  }
  // Native WebGPU depth in [0,1], top-left-origin UV; the matrices are
  // exactly those used by begin(), including sub-pixel projection jitter.
  function fromDepth(depth,uv,maxDistance=null) {
    const point=inverse.mul(vec4(uv.mul(vec2(2,-2)).add(vec2(-1,1)),depth,1));
    let delta=rotation.mul(vec4(point.xyz.div(point.w.max(1e-7)),0)).xyz;
    if(maxDistance!==null)delta=delta.mul(float(maxDistance).div(delta.length().max(1e-5)).clamp());
    return transport(delta,uv);
  }
  return {
    integral,incident,transport,fromDepth,
    size:[width,height,depth],bytes:width*height*depth*8*(1+incident.length),
    // Test the actual allocations while still under the load cover. Pop
    // both scopes synchronously, before yielding to any other device user.
    async allocate(renderer){
      const device=renderer.backend.device;
      device.pushErrorScope('out-of-memory');
      device.pushErrorScope('validation');
      let validation,memory;
      try{
        renderer.initTexture(integral);
        for(const t of incident)renderer.initTexture(t);
      }finally{
        validation=device.popErrorScope();memory=device.popErrorScope();
      }
      const errors=await Promise.all([validation,memory]);
      return !errors.some(Boolean);
    },
    begin(camera,projection,continuous,advection,revision){
      requested = revision !== undefined && !continuous && advection.lengthSq() === 0 ? revision : undefined;
      if (requested !== undefined && requested === committed && !ready &&
          rotation.value.equals(camera.matrixWorld) && fixedProjection.equals(projection)) return false;
      committed = undefined;
      if (requested !== undefined) fixedProjection.copy(projection);
      inverse.value.copy(projection).invert();rotation.value.copy(camera.matrixWorld);
      valid.value=ready&&continuous?1:0;
      drift.value.copy(advection);
      return true;
    },
    draw(renderer){renderer.compute(kernels[index]); remember();},
    commit(camera,projection,eye,save){
      ready=save;
      if(!save)return;
      previous.value.multiplyMatrices(projection,camera.matrixWorldInverse);
      previousEye.value.copy(eye);
      if(history)index=1-index;
    },
    reset(){ready=false;valid.value=0;requested=committed=undefined;},
    warm(renderer){
      valid.value=0;ready=false;
      for(const k of kernels) renderer.compute(k);
      remember();
    },
    dispose:owner.dispose
  };
}
