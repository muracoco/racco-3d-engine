// Only static opaque instanced geometry in the primary WebGPU view.
// A pyramid is valid for one immutable occluder set and one EXACT clip
// matrix. Never reuse a per-object rejection. A moving view draws normally.
const reduce = `
@group(0) @binding(0) var source: texture_depth_2d;
@group(0) @binding(1) var<storage,read_write> tiles: array<f32>;
var<workgroup> samples: array<f32,64>;
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) p:vec3u, @builtin(local_invocation_index) i:u32,
  @builtin(workgroup_id) block:vec3u, @builtin(num_workgroups) grid:vec3u) {
  let size=textureDimensions(source);
  samples[i]=1.;
  if(all(p.xy<size)){samples[i]=textureLoad(source,vec2i(p.xy),0);}
  workgroupBarrier();
  for(var span=32u;span>0u;span=span/2u) {
    if(i<span){samples[i]=max(samples[i],samples[i+span]);}
    workgroupBarrier();
  }
  if(i==0u){tiles[block.x+grid.x*block.y]=samples[0];}
}`;

// Read back one conservative farthest depth per 8x8 block asynchronously.
// Complete the tiny upper levels on CPU. Padding is clear depth, never an
// extrapolated border that could cover a real opening.
export function depthPyramid(width,height,tiles) {
  let w=Math.ceil(width/8), h=Math.ceil(height/8);
  if (!(width>0 && height>0) || tiles.length!==w*h) throw RangeError("Invalid depth tiles");
  const levels=[{w,data:tiles}];
  while (w>1 || h>1) {
    const sx=Math.ceil(w/2), sy=Math.ceil(h/2), data=new Float32Array(sx*sy).fill(1);
    for (let y=0;y+1<h;y+=2) for (let x=0;x+1<w;x+=2) {
      const i=x+w*y;
      data[(y>>1)*sx+(x>>1)]=Math.max(tiles[i],tiles[i+1],tiles[i+w],tiles[i+w+1]);
    }
    levels.push({w:sx,data});
    w=sx; h=sy; tiles=data;
  }
  return (box,clip) => {
    let left=width,top=height,right=0,bottom=0,near=1;
    const m=clip.elements;
    for (let i=0;i<8;i++) {
      const x=(i&1?box.max:box.min).x, y=(i&2?box.max:box.min).y, z=(i&4?box.max:box.min).z;
      const w=m[3]*x+m[7]*y+m[11]*z+m[15];
      if (!(w>.001)) return false;
      const depth=(m[2]*x+m[6]*y+m[10]*z+m[14])/w;
      const u=((m[0]*x+m[4]*y+m[8]*z+m[12])/w+1)*width*.5;
      const v=(1-(m[1]*x+m[5]*y+m[9]*z+m[13])/w)*height*.5;
      if (!(depth>0 && depth<1 && u>=1 && u<width-1 && v>=1 && v<height-1)) return false;
      left=Math.min(left,u); right=Math.max(right,u);
      top=Math.min(top,v); bottom=Math.max(bottom,v);
      near=Math.min(near,depth);
    }
    const level=Math.min(levels.length-1,Math.max(0,Math.floor(Math.log2(Math.max(right-left,bottom-top,1)/8))));
    const {w,data}=levels[level], stride=8*2**level;
    for (let y=Math.floor((top-1)/stride);y<=Math.floor((bottom+1)/stride);y++)
      for (let x=Math.floor((left-1)/stride);x<=Math.floor((right+1)/stride);x++)
        if (!(near>data[y*w+x]+.0002)) return false;
    return true;
  };
}

function eligible(o) {
  const m=o.material;
  return o.visible && o.isInstancedMesh && o.count && !o.morphTargetInfluences &&
    m?.visible && !m.transparent && m.depthWrite && m.depthTest && !m.alphaTest &&
    !m.displacementMap && !m.alphaMap && !m.vertexNode && !m.positionNode &&
    !m.clippingPlanes && !m.polygonOffset && m.side===0;
}

export function createStaticOcclusion(T, renderer) {
  const {device}=renderer.backend;
  const previous=new T.Matrix4(), sources=[], stats={submitted:0,tested:0,rejected:0};
  let group, width, height, target, scene, material, pipeline, output, read, ready, pending=false, epoch=0;
  function reset() {
    epoch++; ready=group=null; pending=false;
    for (const row of sources) row.proxy.dispose();
    sources.length=0;
    target?.dispose(); material?.dispose(); output?.destroy(); read?.destroy();
    target=material=output=read=scene=null;
  }
  function build(root,camera,w,h) {
    scene=new T.Scene();
    material=new T.MeshBasicNodeMaterial();
    material.colorWrite=false;
    for (const source of root.children) if (eligible(source) && camera.layers.test(source.layers)) {
      const proxy=new T.InstancedMesh(source.geometry,material,source.count);
      proxy.instanceMatrix.array.set(source.instanceMatrix.array.subarray(0,16*source.count));
      proxy.matrixAutoUpdate=false;
      proxy.matrix.multiplyMatrices(root.matrixWorld,source.matrix);
      proxy.frustumCulled=false;
      proxy.layers.mask=camera.layers.mask;
      scene.add(proxy);
      sources.push({source,proxy,version:source.instanceMatrix.version,geometry:source.geometry,
        matrix:source.matrix.clone(),position:source.geometry.attributes.position.version,
        index:source.geometry.index?.version, start:source.geometry.drawRange.start, count:source.geometry.drawRange.count});
    }
    if (!sources.length) return;
    target=new T.RenderTarget(w,h,{depthTexture:new T.DepthTexture(w,h,T.UnsignedIntType)});
    const prior=renderer.getRenderTarget(),auto=renderer.autoClear;
    try {
      renderer.autoClear=false;
      renderer.setRenderTarget(target);
      renderer.clear(false,true,false);
      renderer.render(scene,camera);
    } finally { renderer.setRenderTarget(prior); renderer.autoClear=auto; }
    const x=Math.ceil(w/8),y=Math.ceil(h/8),size=x*y*4;
    pipeline??=device.createComputePipeline({layout:"auto",compute:{
      module:device.createShaderModule({code:reduce}),entryPoint:"main"}});
    output=device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
    read=device.createBuffer({size,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    const depth=renderer.backend.get(target.depthTexture).texture;
    const bind=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
      {binding:0,resource:depth.createView({aspect:"depth-only"})},{binding:1,resource:{buffer:output}}]});
    const encoder=device.createCommandEncoder(), pass=encoder.beginComputePass();
    pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(x,y);pass.end();
    encoder.copyBufferToBuffer(output,0,read,0,size);
    device.queue.submit([encoder.finish()]);
    pending=true;
    stats.submitted++;
    const version=epoch, buffer=read;
    buffer.mapAsync(GPUMapMode.READ).then(()=>{
      if (version!==epoch) return;
      const data=new Float32Array(buffer.getMappedRange()).slice();
      buffer.unmap();
      ready=depthPyramid(w,h,data);
      pending=false;
    },()=>{ if(version===epoch) reset(); });
  }
  function reject(box) {
    stats.tested++;
    if (!ready(box,previous)) return false;
    stats.rejected++;
    return true;
  }
  return {
    stats, reset, dispose:reset,
    begin(root,camera,clip,w,h) {
      if (!camera.isPerspectiveCamera || camera.reversedDepth || renderer.racco?.lost ||
          !root.visible || !(w>0 && h>0)) { reset(); return; }
      if (group!==root || width!==w || height!==h || !previous.equals(clip) ||
          sources.some(({source,proxy,version,geometry,matrix,position,index,start,count}) =>
            !eligible(source) || source.parent!==root || !camera.layers.test(source.layers) ||
            source.count!==proxy.count || version!==source.instanceMatrix.version ||
            !source.matrix.equals(matrix) || source.geometry!==geometry ||
            position!==geometry.attributes.position.version || index!==geometry.index?.version ||
            start!==geometry.drawRange.start || count!==geometry.drawRange.count)) {
        reset();
        group=root; previous.copy(clip); width=w; height=h;
        return;
      }
      if (ready) return reject;
      if (!pending && !scene) build(root,camera,w,h);
    }
  };
}
