// Local 2D plume. Velocity is in cells/second. Dye and density are
// premultiplied. Pressure uses a separate ping-pong pair, never a readback.
const shader = `
struct Cell { velocity: vec2f, divergence:f32, pressure:f32, dye:vec4f }
struct Input { point:vec2f, force:vec2f, dye:vec4f, dt:f32, radius:f32, decay:f32, size:u32 }
@group(0) @binding(0) var<uniform> u:Input;
@group(0) @binding(1) var<storage,read> src:array<Cell>;
@group(0) @binding(2) var<storage,read_write> dst:array<Cell>;
@group(0) @binding(3) var image:texture_storage_2d<rgba8unorm,write>;
fn at(p:vec2i)->u32 {
  let q=vec2u(clamp(p,vec2i(0),vec2i(i32(u.size)-1)));
  return q.y*u.size+q.x;
}
@compute @workgroup_size(8,8)
fn stepField(@builtin(global_invocation_id) id:vec3u) {
  if(any(id.xy >= vec2u(u.size))){return;}
  let p=vec2i(id.xy); let i=at(p);
  let x=vec2i(1,0); let y=vec2i(0,1);
  var cell=src[i];
  if (MODE==0) {
    let q=vec2f(p)-cell.velocity*u.dt;
    let f=fract(q); let j=vec2i(floor(q));
    let a=src[at(j)];let b=src[at(j+x)];let c=src[at(j+y)];let d=src[at(j+x+y)];
    let offset=(vec2f(p)+.5-u.point*f32(u.size))/u.radius;
    let w=exp(-dot(offset,offset));
    cell.velocity=mix(mix(a.velocity,b.velocity,f.x),mix(c.velocity,d.velocity,f.x),f.y)*exp(-u.dt)+u.force*w;
    cell.dye=clamp(mix(mix(a.dye,b.dye,f.x),mix(c.dye,d.dye,f.x),f.y)*exp(-u.dt*u.decay)+u.dye*w,vec4f(0),vec4f(1));
    cell.pressure=0.;
  } else {
    let l=src[at(p-x)];let r=src[at(p+x)];let b=src[at(p-y)];let t=src[at(p+y)];
    if(MODE==1) {
      cell.divergence=.5*(r.velocity.x-l.velocity.x+t.velocity.y-b.velocity.y);
    } else if(MODE==2) {
      cell.pressure=.25*(l.pressure+r.pressure+b.pressure+t.pressure-cell.divergence);
    } else {
      cell.velocity-=.5*vec2f(r.pressure-l.pressure,t.pressure-b.pressure);
      cell.velocity=select(cell.velocity,vec2f(0), (id.xy==vec2u(0)) | (id.xy==vec2u(u.size-1u)));
      textureStore(image,p,cell.dye);
    }
  }
  dst[i]=cell;
}`;

export function createFlowField(device, { size = 96, iterations = 8, decay = 1.2 } = {}) {
  if (!Number.isInteger(size) || size<8 || size>512 || !Number.isInteger(iterations) ||
      iterations<1 || iterations>40 || !(decay>=0 && Number.isFinite(decay))) throw RangeError('Invalid flow field');
  const buffers = [], input = new Float32Array(12);
  let image, closed = false;
  function dispose() {
    if (closed) return;
    closed = true;
    for (const buffer of buffers) buffer.destroy();
    image?.destroy();
  }
  function buffer(bytes,usage) {
    const value = device.createBuffer({size:bytes,usage});
    buffers.push(value);
    return value;
  }
  try {
    const params = buffer(48,GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const state = [0,1].map(()=>buffer(size*size*32,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST));
    image = device.createTexture({size:[size,size],format:'rgba8unorm',
      usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC});
    const layout = device.createBindGroupLayout({entries:[
      {binding:0,visibility:GPUShaderStage.COMPUTE,buffer:{type:'uniform'}},
      {binding:1,visibility:GPUShaderStage.COMPUTE,buffer:{type:'read-only-storage'}},
      {binding:2,visibility:GPUShaderStage.COMPUTE,buffer:{type:'storage'}},
      {binding:3,visibility:GPUShaderStage.COMPUTE,storageTexture:{format:'rgba8unorm'}}
    ]});
    const pipelineLayout = device.createPipelineLayout({bindGroupLayouts:[layout]});
    const pipelines = [0,1,2,3].map(mode=>device.createComputePipeline({
      layout:pipelineLayout,compute:{entryPoint:'stepField',module:device.createShaderModule({
        code:'const MODE = '+mode+';\n'+shader
      })}
    }));
    const groups = [0,1].map(i=>device.createBindGroup({layout,entries:[
      {binding:0,resource:{buffer:params}},{binding:1,resource:{buffer:state[i]}},
      {binding:2,resource:{buffer:state[1-i]}},{binding:3,resource:image.createView()}
    ]}));
    let cursor=0;
    function step(dt,{point=[.5,.5],force=[0,0],dye=[0,0,0,0],radius=4}={}) {
      if (closed) throw Error('Disposed flow field');
      if (!(dt>=0 && radius>0) || point.length!==2 || force.length!==2 || dye.length!==4 ||
          ![dt,radius,...point,...force,...dye].every(Number.isFinite)) throw RangeError('Invalid flow injection');
      input.set(point);input.set(force,2);input.set(dye,4);
      input.set([Math.min(dt,.05),radius,decay],8);
      new Uint32Array(input.buffer)[11]=size;
      device.queue.writeBuffer(params,0,input);
      const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
      function dispatch(stage) {
        pass.setPipeline(pipelines[stage]);
        pass.setBindGroup(0,groups[cursor]);
        pass.dispatchWorkgroups(Math.ceil(size/8),Math.ceil(size/8));
        cursor=1-cursor;
      }
      dispatch(0);dispatch(1);
      for(let i=0;i<iterations;i++)dispatch(2);
      dispatch(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
    return {image,step,dispose};
  } catch (error) { dispose(); throw error; }
}
