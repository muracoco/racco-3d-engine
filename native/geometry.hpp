#pragma once
// Standalone numeric primitives. No DOM, game imports or world layout.
#define RACCO_EXPORT(name) extern "C" __attribute__((export_name(#name)))

namespace engine3d {
constexpr double Pi = 3.141592653589793, Inf = __builtin_inf();
inline double absd(double x) { return __builtin_fabs(x); }
inline double root(double x) { return __builtin_sqrt(x); }
inline double min(double x, double y) { return x < y ? x : y; }
inline double max(double x, double y) { return x > y ? x : y; }
inline double clamp(double x, double a, double b) { return max(a, min(b, x)); }
inline double sign(double x) { return x == 0 ? x : x > 0 ? 1 : -1; }
inline double lerp(double a, double b, double f) { return (1-f)*a + f*b; }
struct Vec {
  double x, y, z;
  Vec operator+(Vec v) const { return { x+v.x, y+v.y, z+v.z }; }
  Vec operator-(Vec v) const { return { x-v.x, y-v.y, z-v.z }; }
  Vec operator*(double f) const { return { x*f, y*f, z*f }; }
  Vec cross(Vec b) const { return { y*b.z-z*b.y, z*b.x-x*b.z, x*b.y-y*b.x }; }
  double dot(Vec b) const { return x*b.x + y*b.y + z*b.z; }
  double squared() const { return dot(*this); }
  double length() const { return root(squared()); }
  Vec unit() const { double l=length(); return *this * (l ? 1/l : 1); }
  void limit(double bound) {
    double l=length();
    *this = *this * (l ? 1/l : 1) * min(l,bound);
  }
};

// Keep the endpoint and degeneracy conventions of geometry.js.
static double pointDistance(Vec p,Vec a,Vec b) {
  Vec d=b-a;
  double len=d.squared();
  double t=len>1e-9 ? clamp((p-a).dot(d)/len,0,1) : 0;
  return (p-(a+d*t)).squared();
}
static bool sweptSegmentsOverlap(Vec a,Vec b,Vec c,Vec d,double r) {
  Vec u=b-a,v=d-c,w=a-c;
  double l=u.squared(),m=v.squared(),k=u.dot(v),f=u.dot(w),g=v.dot(w);
  double det=l*m-k*k,r2=r*r;
  if (det>1e-12*l*m) {
    double s=(k*g-f*m)/det, t=(l*g-k*f)/det;
    if (s>=0 && s<=1 && t>=0 && t<=1 && (w+u*s-v*t).squared()<=r2) return true;
  }
  return pointDistance(a,c,d)<=r2 || pointDistance(b,c,d)<=r2 ||
    pointDistance(c,a,b)<=r2 || pointDistance(d,a,b)<=r2;
}
static bool clipInterval(double a,double b,double low,double high,double& enter,double& exit) {
  double step=b-a;
  if (absd(step)<1e-9) return a>=low && a<=high;
  double s=(low-a)/step,t=(high-a)/step;
  enter=max(enter,min(s,t)); exit=min(exit,max(s,t));
  return enter<=exit;
}
} // namespace engine3d
