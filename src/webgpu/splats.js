// Bounded, in-memory 32-byte .splat reader. Little endian XYZ, sigma XYZ,
// sRGB + opacity and unsigned WXYZ rotation centred at 128. No external assets.
export function decodeSplats(bytes, limit = 100000) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length%32 ||
      !Number.isSafeInteger(limit) || bytes.length/32>limit) throw RangeError('Invalid splat data');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const count=bytes.length/32, points=new Float32Array(count*16);
  const linear=x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4;
  for(let i=0;i<count;i++){
    const offset=i*32, row=i*16;
    const value=k=>view.getFloat32(offset+4*k,true);
    const [px,py,pz,sx,sy,sz]=[0,1,2,3,4,5].map(value);
    const q=bytes.subarray(offset+28,offset+32);
    const norm=Math.hypot(...Array.from(q,v=>v-128));
    if (!norm || ![px,py,pz,sx,sy,sz].every(Number.isFinite) || Math.min(sx,sy,sz)<=0)
      throw RangeError('Malformed splat '+i);
    const [w,x,y,z]=Array.from(q,v=>(v-128)/norm);
    // Store the three principal axes; their outer products form covariance.
    points.set([px,py,pz,
      sx*(1-2*(y*y+z*z)),sx*2*(x*y+w*z),sx*2*(x*z-w*y),
      sy*2*(x*y-w*z),sy*(1-2*(x*x+z*z)),sy*2*(y*z+w*x),
      sz*2*(x*z+w*y),sz*2*(y*z-w*x),sz*(1-2*(x*x+y*y)),
      linear(bytes[offset+24]/255),linear(bytes[offset+25]/255),linear(bytes[offset+26]/255),bytes[offset+27]/255],row);
  }
  return points;
}

// Project covariance with the perspective Jacobian. A Cholesky factor maps
// the unit disk onto the elliptical footprint without a per-fragment inverse.
// Positions are world-space. Update after moving the perspective camera.
export function createSplatView(T,N,bytes,limit) {
  const data=decodeSplats(bytes,limit), count=data.length/16;
  const geometry=new T.InstancedBufferGeometry();
  geometry.setIndex([0,1,2,2,1,3]);
  geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,1,-1,0,-1,1,0,1,1,0],3));
  const streams=['splatCenter','splatFactor','splatColor'].map(key=>{
    const stream=new T.InstancedBufferAttribute(new Float32Array(count*4),4).setUsage(T.StreamDrawUsage);
    geometry.setAttribute(key,stream);
    return stream;
  });
  const [center,factor,color]=Object.keys(geometry.attributes).slice(1).map(key=>N.attribute(key,'vec4'));
  const p=N.positionGeometry.xy.mul(3);
  const shift=N.vec2(factor.x.mul(p.x),factor.y.mul(p.x).add(factor.z.mul(p.y)));
  const material=new T.NodeMaterial();
  material.transparent=true;
  material.depthWrite=false;
  material.vertexNode=N.vec4(center.xy.add(shift),center.z,1);
  const radial=N.varying(p), tint=N.varying(color);
  const alpha=radial.dot(radial).mul(-.5).exp().mul(tint.a);
  material.fragmentNode=N.vec4(tint.rgb,alpha);
  const mesh=new T.Mesh(geometry,material);
  mesh.frustumCulled=false;
  geometry.instanceCount=0;
  const order=[],depth=new Float32Array(count);
  let closed=false;
  function update(camera,width,height){
    if (closed || !camera.isPerspectiveCamera || !(width>0 && height>0)) throw Error('Invalid splat view');
    camera.updateMatrixWorld();
    const m=camera.matrixWorldInverse.elements, proj=camera.projectionMatrix.elements;
    order.length=0;
    for(let i=0;i<count;i++){
      const j=i*16;
      const d=-(m[2]*data[j]+m[6]*data[j+1]+m[10]*data[j+2]+m[14]);
      if (d>=camera.near && d<=camera.far && data[j+15]>0) {
        depth[i]=d;
        order.push(i);
      }
    }
    order.sort((a,b)=>depth[b]-depth[a]);
    let live=0;
    for(const i of order){
      const j=i*16,d=depth[i];
      const x=(m[0]*data[j]+m[4]*data[j+1]+m[8]*data[j+2]+m[12])/d;
      const y=(m[1]*data[j]+m[5]*data[j+1]+m[9]*data[j+2]+m[13])/d;
      const cx=proj[0]*x-proj[8],cy=proj[5]*y-proj[9];
      let xx=0,xy=0,yy=0;
      for(let k=j+3;k<j+12;k+=3){
        const a=data[k],b=data[k+1],c=data[k+2];
        const z=m[2]*a+m[6]*b+m[10]*c;
        const u=proj[0]*(m[0]*a+m[4]*b+m[8]*c+x*z)/d;
        const v=proj[5]*(m[1]*a+m[5]*b+m[9]*c+y*z)/d;
        xx+=u*u;xy+=u*v;yy+=v*v;
      }
      const determinant=Math.max(0,xx*yy-xy*xy);
      xx+=1/(width*width);yy+=1/(height*height);
      if (Math.abs(cx)>1+3*Math.sqrt(xx)||Math.abs(cy)>1+3*Math.sqrt(yy)) continue;
      const a=Math.sqrt(xx), b=xy/a;
      const coverage=Math.min(1,Math.sqrt(determinant/Math.max(1e-30,xx*yy-xy*xy)));
      streams[0].setXYZW(live,cx,cy,proj[14]/d-proj[10],1);
      streams[1].setXYZW(live,a,b,Math.sqrt(Math.max(0,yy-b*b)),0);
      streams[2].setXYZW(live,data[j+12],data[j+13],data[j+14],data[j+15]*coverage);
      live++;
    }
    geometry.instanceCount=live;
    for (const stream of streams) {
      stream.clearUpdateRanges();
      if (live) {stream.addUpdateRange(0,live*4);stream.needsUpdate=true;}
    }
    return live;
  }
  return {mesh,update,dispose(){
    if(closed)return;
    closed=true;
    mesh.removeFromParent();geometry.dispose();material.dispose();
  }};
}
