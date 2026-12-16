#include "geometry.hpp"
using namespace engine3d;

// Ray and Mesh intersection conventions match Three.js r181 (MIT). Transfer
// only the current candidate's original float positions and integer indices.
constexpr unsigned MaxMeshes=1024, MaxVertices=8192, MaxIndices=16384;
struct Sphere { Vec center; double radius; };
static Sphere spheres[MaxMeshes];
static unsigned hits[MaxMeshes], indices[MaxIndices];
static float vertices[MaxVertices*3];
static double transform[32], hit[7];
RACCO_EXPORT(sphereData) Sphere* sphereData() { return spheres; }
RACCO_EXPORT(rayHits) unsigned* rayHits() { return hits; }
RACCO_EXPORT(indexData) unsigned* indexData() { return indices; }
RACCO_EXPORT(vertexData) float* vertexData() { return vertices; }
RACCO_EXPORT(rayTransform) double* rayTransform() { return transform; }
RACCO_EXPORT(rayResult) double* rayResult() { return hit; }

static bool intersects(Vec origin,Vec dir,double far,Sphere s) {
  Vec diff=s.center-origin;
  double r2=s.radius*s.radius;
  if (diff.squared()<=r2) return true;
  double along=diff.dot(dir), d2=diff.squared()-along*along;
  if (d2>r2) return false;
  double h=root(r2-d2);
  if (along+h<0) return false;
  Vec p=origin+dir*(along-h<0?along+h:along-h);
  return (origin-p).squared()<=far*far;
}
RACCO_EXPORT(rayBounds) int rayBounds(unsigned n,double x,double y,double z,double dx,double dy,double dz,double far,double near) {
  if (n>MaxMeshes) return -1;
  unsigned count=0;
  Vec dir={dx,dy,dz}, start=Vec{x,y,z}+dir*near;
  for (unsigned i=0;i<n;i++) if (intersects(start,dir,far-near,spheres[i])) hits[count++]=i;
  return count;
}
static Vec apply(Vec p,const double* m,bool direction=false) {
  double w=direction?1:1/(m[3]*p.x+m[7]*p.y+m[11]*p.z+m[15]);
  return {(m[0]*p.x+m[4]*p.y+m[8]*p.z+(direction?0:m[12]))*w,
          (m[1]*p.x+m[5]*p.y+m[9]*p.z+(direction?0:m[13]))*w,
          (m[2]*p.x+m[6]*p.y+m[10]*p.z+(direction?0:m[14]))*w};
}
static Vec vertex(unsigned id) {
  unsigned i=id*3;
  return {vertices[i],vertices[i+1],vertices[i+2]};
}
static double intersectTriangle(Vec a,Vec b,Vec c,Vec origin,Vec dir,bool cull) {
  Vec e=b-a, f=c-a, normal=e.cross(f), diff=origin-a;
  double det=dir.dot(normal);
  if (!det || (cull && det>0)) return -1;
  double s=sign(det);
  det=absd(det);
  double u=s*dir.dot(diff.cross(f));
  if (u<0) return -1;
  double v=s*dir.dot(e.cross(diff));
  if (v<0 || u+v>det) return -1;
  return -s*diff.dot(normal)/det;
}
RACCO_EXPORT(rayMesh) int rayMesh(unsigned n,unsigned start,unsigned end,int indexed,int side,int any,
    double x,double y,double z,double dx,double dy,double dz,double far,double near) {
  if (n>MaxVertices || end>(indexed?MaxIndices:n) || start>end || (end-start)%3) return -1;
  Vec world={x,y,z}, origin=apply(world,transform+16), dir=apply({dx,dy,dz},transform+16,true).unit();
  double nearest=Inf;
  for (unsigned j=start;j<end;j+=3) {
    unsigned ia=indexed?indices[j]:j, ib=indexed?indices[j+1]:j+1, ic=indexed?indices[j+2]:j+2;
    if (ia>=n || ib>=n || ic>=n) return -1;
    Vec a=vertex(ia),b=vertex(ib),c=vertex(ic);
    double t=side==1 ? intersectTriangle(c,b,a,origin,dir,true) : intersectTriangle(a,b,c,origin,dir,side==0);
    if (t<0) continue;
    Vec point=apply(origin+dir*t,transform);
    double distance=(world-point).length();
    if (distance<near || distance>far || distance>=nearest) continue;
    if (any) return 1;
    nearest=distance;
    Vec normal=(c-b).cross(a-b).unit();
    hit[0]=point.x; hit[1]=point.y; hit[2]=point.z;
    hit[3]=normal.x; hit[4]=normal.y; hit[5]=normal.z; hit[6]=distance;
  }
  return nearest<Inf;
}
