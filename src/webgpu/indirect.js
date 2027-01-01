// Unordered opaque instances only. Produce remap indices and the five
// drawIndexedIndirect arguments in the same encoder as the subsequent draw.
// No delayed visibility decision or CPU readback.
const code = `
struct Args {
  indices:u32, instances:atomic<u32>, firstIndex:u32, baseVertex:i32, firstInstance:u32
}
struct View { planes:array<vec4f,6>, count:u32 }
@group(0) @binding(0) var<uniform> view:View;
@group(0) @binding(1) var<storage,read> spheres:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> visible:array<u32>;
@group(0) @binding(3) var<storage,read_write> args:Args;
@compute @workgroup_size(64)
fn cull(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x;
  if (i>=view.count) {return;}
  let s=spheres[i];
  for(var p=0u;p<6u;p++) {
    if(dot(view.planes[p],vec4f(s.xyz,1.)) < -s.w){return;}
  }
  let slot=atomicAdd(&args.instances,1u);
  visible[slot]=i;
}`;

export function createIndirectBatch(device, capacity, indexCount) {
  if (![capacity,indexCount].every(n=>Number.isSafeInteger(n)&&n>0&&n<=0xffffffff) ||
      capacity*16>device.limits.maxStorageBufferBindingSize ||
      Math.ceil(capacity/64)>device.limits.maxComputeWorkgroupsPerDimension)
    throw RangeError('Invalid indirect capacity');
  const live = [];
  let closed = false, count = 0;
  function allocate(size, flags) {
    const buffer = device.createBuffer({size,usage:flags});
    live.push(buffer);
    return buffer;
  }
  function dispose() {
    closed = true;
    for (const buffer of live.splice(0)) buffer.destroy();
  }
  try {
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    const view = allocate(112,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
    const bounds = allocate(capacity*16,usage);
    const visible = allocate(capacity*4,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC);
    const args = allocate(20,usage|GPUBufferUsage.INDIRECT|GPUBufferUsage.COPY_SRC);
    device.queue.writeBuffer(args,0,new Uint32Array([indexCount,0,0,0,0]));
    const pipeline = device.createComputePipeline({layout:'auto',
      compute:{module:device.createShaderModule({code}),entryPoint:'cull'}});
    const group = device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
      entries:live.map((buffer,binding)=>({binding,resource:{buffer}}))});
    function upload(spheres) {
      if (closed || !(spheres instanceof Float32Array) || spheres.length%4 ||
          spheres.length>capacity*4 || !spheres.every((x,i)=>Number.isFinite(x)&&(i%4!==3||x>=0)))
        throw RangeError('Invalid sphere array');
      count = spheres.length/4;
      if (count) device.queue.writeBuffer(bounds,0,spheres);
    }
    const data = new Float32Array(28), bits = new Uint32Array(data.buffer);
    function encode(encoder, planes) {
      if (closed || planes.length!==24 || !planes.every(Number.isFinite)) throw RangeError('Invalid planes');
      for (let i=0;i<24;i+=4) {
        const length = Math.hypot(planes[i],planes[i+1],planes[i+2]);
        if (!length) throw RangeError('Empty clipping plane');
        for(let j=0;j<4;j++) data[i+j]=planes[i+j]/length;
      }
      bits[24]=count;
      device.queue.writeBuffer(view,0,data);
      encoder.clearBuffer(args,4,4);
      if (!count) return;
      const pass=encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0,group);
      pass.dispatchWorkgroups(Math.ceil(count/64));
      pass.end();
    }
    return {visible,args,upload,encode,dispose};
  } catch (error) { dispose(); throw error; }
}
