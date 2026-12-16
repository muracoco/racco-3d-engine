// Single fixed-memory ray workspace per module. The caller supplies Three,
// chooses the meshes, and updates their matrices before calling prepare.
// Hits and the last point, normal and distance are borrowed typed views.
export function createMeshQuery(THREE, { api, call, view, fallback }) {
  const memory=api.memory.buffer;
  const spheres=view(api.sphereData,1024*4), hits=new Uint32Array(memory,api.rayHits(),1024);
  const positions=new Float32Array(memory,api.vertexData(),8192*3), indices=new Uint32Array(memory,api.indexData(),16384);
  const matrix=view(api.rayTransform,32), result=view(api.rayResult,7);
  const inverse=new THREE.Matrix4(), sphere=new THREE.Sphere();
  const hit={point:new THREE.Vector3(),face:{normal:new THREE.Vector3()}};
  let geometry, version, indexVersion, count=0;
  function prepare(meshes) {
    count=0;
    if (meshes.length>hits.length) return fallback("ray scene capacity");
    for (let i=0;i<meshes.length;i++) {
      const mesh=meshes[i], g=mesh.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      sphere.copy(g.boundingSphere).applyMatrix4(mesh.matrixWorld);
      sphere.center.toArray(spheres,i*4); spheres[i*4+3]=sphere.radius;
    }
    count=meshes.length;
    return true;
  }
  function candidates(origin, direction, far, near=0) {
    return call("rayBounds",count,origin.x,origin.y,origin.z,direction.x,direction.y,direction.z,far,near);
  }
  function trace(mesh,x,y,z,dx,dy,dz,far,any,near=0) {
    const g=mesh.geometry, attr=g.attributes.position, index=g.index, range=g.drawRange;
    if (!attr || attr.count>8192 || index?.count>16384 || Array.isArray(mesh.material) ||
        attr.normalized || attr.isInterleavedBufferAttribute || attr.itemSize!==3 ||
        !(attr.array instanceof Float32Array) || g.morphAttributes.position?.length) return fallback("ray geometry");
    if (geometry!==g || version!==attr.version || indexVersion!==index?.version) {
      positions.set(attr.array);
      if (index) indices.set(index.array);
      geometry=g; version=attr.version; indexVersion=index?.version;
    }
    matrix.set(mesh.matrixWorld.elements);
    inverse.copy(mesh.matrixWorld).invert().toArray(matrix,16);
    const end=Math.min(index?.count??attr.count,range.start+range.count);
    const found=call("rayMesh",attr.count,Math.max(0,range.start),end,+!!index,mesh.material.side,+any,x,y,z,dx,dy,dz,far,near);
    if (found===null || found<0) return null;
    return !!found;
  }
  return {
    prepare, candidates, trace, hits, result,
    clear() { geometry=null; count=0; },
    contact(mesh,from,dir,far,out) {
      const found=trace(mesh,from.x,from.y,from.z,dir.x,dir.y,dir.z,far,false);
      if (found===null) return null;
      out.length=0;
      if (found) {
        hit.point.fromArray(result); hit.face.normal.fromArray(result,3); out.push(hit);
      }
      return found;
    }
  };
}
