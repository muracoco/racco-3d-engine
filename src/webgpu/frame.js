// Profile the queue between two submissions without waiting for the GPU.
// The interval includes dependencies and idle time between the submissions.
export function createQueueTimer(device, report) {
  if (!device.features.has('timestamp-query')) return null;
  const querySet = device.createQuerySet({type:'timestamp', count:2});
  const resolve = device.createBuffer({size:16, usage:GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC});
  const result = device.createBuffer({size:16, usage:GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
  let busy = false, closed = false;
  function mark(end) {
    const encoder = device.createCommandEncoder();
    const stamp = end ? {endOfPassWriteIndex:1} : {beginningOfPassWriteIndex:0};
    encoder.beginComputePass({timestampWrites:{querySet,...stamp}}).end();
    if (end) {
      encoder.resolveQuerySet(querySet,0,2,resolve,0);
      encoder.copyBufferToBuffer(resolve,0,result,0,16);
    }
    device.queue.submit([encoder.finish()]);
  }
  return {
    measure(draw) {
      if (busy || closed) return draw();
      busy = true;
      mark(false);
      try { return draw(); }
      finally {
        mark(true);
        result.mapAsync(GPUMapMode.READ).then(() => {
          if (closed) return;
          const times = new BigUint64Array(result.getMappedRange());
          const ms = Number(times[1]-times[0])/1e6;
          result.unmap();
          if (ms>=0) report(ms);
        }, () => {}).finally(() => { busy=false; });
      }
    },
    dispose() {
      closed=true;
      result.destroy();
      resolve.destroy();
      querySet.destroy();
    }
  };
}

// Test static world-space boxes against two six-plane frusta. The output is
// a separating plane index, never a visibility decision for a future frame.
const shader = `
struct Box { low: vec4f, high: vec4f }
@group(0) @binding(0) var<storage,read> boxes: array<Box>;
@group(0) @binding(1) var<uniform> planes: array<vec4f,12>;
@group(0) @binding(2) var<storage,read_write> result: array<u32>;
fn outside(b: Box, first: u32) -> u32 {
  var worst = 0.;
  var witness = 0u;
  for(var i=0u; i<6u; i++) {
    let p=planes[first+i];
    let corner=select(b.low.xyz,b.high.xyz,p.xyz>=vec3f(0.));
    let d=dot(p.xyz,corner)+p.w;
    if (d<worst) { worst=d; witness=i+1u; }
  }
  return witness;
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i=id.x;
  if(i>=arrayLength(&boxes)){return;}
  let b=boxes[i];
  result[i]=outside(b,0u) | (outside(b,6u)<<4u);
}`;

// Each array of immutable boxes has one stable slot range. A single pending
// readback is shared across all batches. Revalidate every rejection even if
// a camera cut or a rebase happened while the result was in flight.
export function createVisibilityHints(device, capacity=16384, trace=null) {
  const offsets=new WeakMap(), hints=new Uint32Array(capacity);
  const planes=new Float32Array(48);
  let count=0, pending=false, closed=false, uploaded=0;
  const buffer=(size,usage)=>device.createBuffer({size,usage});
  const boxes=buffer(capacity*32,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
  const input=buffer(192,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
  const output=buffer(capacity*4,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC);
  const read=buffer(capacity*4,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST);
  const pipeline=device.createComputePipeline({layout:'auto', compute:{
    module:device.createShaderModule({code:shader}), entryPoint:'main'}});
  const bind=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
    entries:[boxes,input,output].map((buffer,binding)=>({binding,resource:{buffer}}))});
  return {
    // Execute one real workgroup under the loading cover. Leave the CPU
    // hint stream untouched. submit() overwrites the whole used prefix.
    prime() {
      if (closed || uploaded || pending) return;
      const encoder=device.createCommandEncoder();
      const pass=encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0,bind);
      pass.dispatchWorkgroups(1);
      pass.end();
      device.queue.submit([encoder.finish()]);
    },
    register(list) {
      if(closed || !list.length || count+list.length>capacity && !offsets.has(list)) return null;
      if(offsets.has(list)) return offsets.get(list);
      const data=new Float32Array(8*list.length);
      for(let i=0;i<list.length;i++){
        list[i].min.toArray(data,i*8);
        list[i].max.toArray(data,i*8+4);
      }
      device.queue.writeBuffer(boxes,count*32,data);
      const range=hints.subarray(count,count+list.length);
      offsets.set(list,range);
      count+=list.length;
      return range;
    },
    submit(view,shadow,origin) {
      if(closed || pending || count<256) return;
      const n=count;
      for(let i=0;i<12;i++){
        const p=(i<6?view:shadow).planes[i%6];
        p.normal.toArray(planes,i*4);
        planes[i*4+3]=p.constant-p.normal.dot(origin);
      }
      device.queue.writeBuffer(input,0,planes);
      const encoder=device.createCommandEncoder();
      const writes=trace?.stamp('visibility');
      const pass=encoder.beginComputePass(writes ? {timestampWrites:writes} : undefined);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0,bind);
      pass.dispatchWorkgroups(Math.ceil(n/64));
      pass.end();
      encoder.copyBufferToBuffer(output,0,read,0,n*4);
      device.queue.submit([encoder.finish()]);
      pending=true;
      read.mapAsync(GPUMapMode.READ,0,n*4).then(()=>{
        if(closed)return;
        hints.set(new Uint32Array(read.getMappedRange(0,n*4)));
        read.unmap();
        uploaded++;
      },()=>{}).finally(()=>{pending=false;});
    },
    get stats(){return {count,uploaded};},
    dispose(){
      closed=true;
      for(const b of [boxes,input,output,read]) b.destroy();
    }
  };
}
