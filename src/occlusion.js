// Adapted from RACCO SKI v50 for Three.js r181 and the shooter camera range.
/* Screen-space horizon integral adapted from XeGTAO (Jimenez et al. GTAO).
 * https://github.com/GameTechDev/XeGTAO
 * Copyright (C) 2016-2021, Intel Corporation
 *
 * MIT License
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
 * of the Software, and to permit persons to whom the Software is furnished to do
 * so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const RaccoOcclusion={integral:`
float aoSlice(float h0,float h1,float angle,float sine,float cosine){
 return .5*cosine+.5*(h0+h1)*sine-.25*(cos(2.*h0-angle)+cos(2.*h1-angle));
}
`,material:`
uniform highp sampler2D screenAO;uniform vec2 screenAOResolution;uniform float screenAOActive,screenAOFar;
bool raccoLightFacing(vec3 light,vec3 normal,vec3 coatNormal){
 #ifdef USE_CLEARCOAT
 return dot(normal,light)>0. || dot(coatNormal,light)>0.;
 #else
 return dot(normal,light)>0.;
 #endif
}
vec2 screenOcclusion(float z){
 if(screenAOActive<.5)return vec2(1.);
 vec4 sampleAO=texture2D(screenAO,gl_FragCoord.xy/screenAOResolution);
 float sampledDepth=(sampleAO.g+sampleAO.b/255.)*screenAOFar;
 float valid=1.-smoothstep(.15+z*.004,.35+z*.016,abs(sampledDepth-z));
 return mix(vec2(1.),sampleAO.ra,valid);
}
// GTAO diffuse multibounce approximation (Jimenez et al. 2016). Bright stone returns
// much more indirect light than dark rock; neither should lose direct light.
vec3 aoMultiBounce(float visibility,vec3 albedo){
 vec3 a=2.0404*albedo-.3324,b=-4.7951*albedo+.6417,c=2.7552*albedo+.6903;
 return clamp(max(vec3(visibility),((visibility*a+b)*visibility+c)*visibility),0.,1.);
}
`,apply:`
if(screenAOActive>.5){
 float visibility=raccoScreenOcclusion.x;
 reflectedLight.indirectDiffuse*=aoMultiBounce(visibility,clamp(diffuseColor.rgb,0.,1.));
 #ifdef USE_CLEARCOAT
 clearcoatSpecularIndirect*=visibility;
 #endif
 #ifdef USE_SHEEN
 sheenSpecularIndirect*=visibility;
 #endif
 #if defined(USE_ENVMAP) && defined(STANDARD)
 reflectedLight.indirectSpecular*=computeSpecularOcclusion(saturate(dot(geometryNormal,geometryViewDir)),visibility,material.roughness);
 #endif
}
`};
// Short sun rays complement the local shadow map. No extra target/pass:
// AO uses red; contact visibility uses the previously unused alpha channel.
RaccoOcclusion.contact=`
uniform vec3 contactSun;
float sunContact(vec2 uv,vec3 p,vec3 n,float noise){
 float facing=dot(n,contactSun),z=-p.z;
 if(facing<=.015||z>1100.)return 1.;
 float pixelWorld=2.*z/(projection[1][1]*resolution.y);
 float bias=max(.015,pixelWorld*.35),lengthRay=min(10.,max(.6,pixelWorld*40.));
 vec3 start=p+n*bias;
 if(contactSun.z>0.)lengthRay=min(lengthRay,(-start.z-.11)/contactSun.z);
 if(lengthRay<=0.)return 1.;
 vec3 end=start+contactSun*lengthRay;
 vec4 a=projection*vec4(start,1.),b=projection*vec4(end,1.);
 vec2 from=a.xy/a.w*.5+.5,to=b.xy/b.w*.5+.5;
 float pixels=length((to-from)*resolution),limit=min(1.,24./max(.001,pixels));
 if(pixels<.8)return 1.;
 float thickness=max(.04,pixelWorld*1.5),hit=0.;
 for(int i=0;i<SKI_CONTACT_STEPS;i++){
  float f=(float(i)+.5+(noise-.5)*.8)/float(SKI_CONTACT_STEPS),t=f*limit;
  vec2 q=from+(to-from)*t;
  if(min(q.x,q.y)<0.||max(q.x,q.y)>1.)break;
  float d=texture2D(depth,q).r;if(d>=.9999999)continue;
  float rayDepth=1./mix(1./(-start.z),1./(-end.z),t),delta=rayDepth-linearZ(d);
  if(delta<=0.||delta>=thickness)continue;
  // A geometric receiver plane prevents a smooth stone slope from shadowing
  // itself due to depth quantization or its material's normal-map grain.
  vec2 sampleUV=(floor(q*resolution)+.5)/resolution;
  vec4 surface=inverseProjection*vec4(sampleUV*2.-1.,d*2.-1.,1.);
  if(dot(surface.xyz/surface.w-p,n)<bias)continue;
  float edge=smoothstep(0.,.03,min(min(q.x,q.y),min(1.-q.x,1.-q.y)));
  float confidence=smoothstep(0.,thickness*.15,delta)*(1.-smoothstep(thickness*.6,thickness,delta));
  hit=max(hit,confidence*edge*(1.-smoothstep(.6,1.,f)));
 }
 return 1.-hit*.9*smoothstep(.015,.18,facing)*(1.-smoothstep(650.,1100.,z))*smoothstep(.8,2.,pixels);
}
`;
RaccoOcclusion.main=RaccoOcclusion.integral+RaccoOcclusion.contact+`
float sampleHorizon(vec2 uv,vec3 p,vec3 view,vec3 n,float horizon){
 if(min(uv.x,uv.y)<0.||max(uv.x,uv.y)>1.)return horizon;
 uv=(floor(uv*resolution)+.5)/resolution;
 vec3 delta=point(uv)-p;float distance2=dot(delta,delta),height=dot(delta,n);
 if(distance2>=2.8*2.8 || height<=.008)return horizon;
 float dist=sqrt(distance2);
 float weight=(1.-smoothstep(.55,2.8,dist))*smoothstep(.008,.035,height);
 return mix(horizon,dot(delta/max(.00001,dist),view),weight);
}
void main(){
 vec2 uv=(floor(vUv*resolution)+.5)/resolution;
 float d=texture2D(depth,uv).r;
 if(d>=.9999999){gl_FragColor=vec4(1.,farClip,0.,1.);return;}
 vec3 p=unprojectDepth(uv,d),view=normalize(-p);float z=-p.z;
 float radius=2.8*projection[1][1]*resolution.y/(2.*max(.1,z));
 if(radius<1.3){gl_FragColor=vec4(1.,z,0.,1.);return;}
 // Reconstruct the geometric normal. Normal-map grain must not self-occlude
 // an otherwise open floor plane. Select the neighbour on this surface.
 vec2 px=1./resolution;
 vec3 dl=p-point(uv-vec2(px.x,0)),dr=point(uv+vec2(px.x,0))-p;
 vec3 db=p-point(uv-vec2(0,px.y)),dt=point(uv+vec2(0,px.y))-p;
 vec3 n=cross(abs(dl.z)<abs(dr.z)?dl:dr,abs(db.z)<abs(dt.z)?db:dt);
 if(dot(n,n)<1e-12){gl_FragColor=vec4(1.,z,0.,1.);return;}
 n=normalize(n);if(dot(n,view)<0.)n=-n;p*=.99999;
 float noise=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
 float visible=0.,open=0.;
 for(int slice=0;slice<3;slice++){
  float phi=(float(slice)+noise)*3.14159265359/3.;
  vec2 direction=vec2(cos(phi),sin(phi));vec3 tangent=vec3(direction,0.);
  tangent-=view*dot(tangent,view);vec3 axis=normalize(cross(tangent,view));
  vec3 projected=n-axis*dot(n,axis);float len=max(.00001,length(projected));
  float angle=sign(dot(tangent,projected))*acos(clamp(dot(projected,view)/len,0.,1.));
  float sine=sin(angle),cosine=cos(angle);
  float low0=-sine,low1=sine,h0=low0,h1=low1;
  for(int step=0;step<SKI_AO_STEPS;step++){
   float jitter=fract(noise+float(slice+step*3)*.61803398875);
   float s=(float(step)+jitter)/float(SKI_AO_STEPS);float distance=1.3+s*s*min(radius,150.);
   vec2 offset=floor(direction*distance+.5)/resolution;
   h0=max(h0,sampleHorizon(uv+offset,p,view,n,low0));
   h1=max(h1,sampleHorizon(uv-offset,p,view,n,low1));
  }
  // An unobstructed slice already spans the exact normalization interval.
  float openSlice=len*(cosine+angle*sine);
  visible+=(h0==low0 && h1==low1) ? openSlice : len*aoSlice(-acos(clamp(h1,-1.,1.)),acos(clamp(h0,-1.,1.)),angle,sine,cosine);
  open+=openSlice;
 }
 // Normalize this finite angular quadrature to its unobstructed plane so steep
 // planes stay bright, and blend subpixel occlusion out at long distances.
 float visibility=mix(1.,clamp(visible/max(.00001,open),.03,1.),strength);
 visibility=mix(1.,visibility,smoothstep(1.3,5.,radius));
 gl_FragColor=vec4(visibility,z,0.,sunContact(uv,p,n,noise));
}
`;

export const OCCLUSION = RaccoOcclusion;
export const OCCLUSION_FRAGMENT = `
varying vec2 vUv;
uniform highp sampler2D depth;
uniform mat4 inverseProjection,projection;
uniform vec2 resolution;
uniform float nearClip,farClip,strength;
float linearZ(float d){return 2.*nearClip*farClip/(farClip+nearClip-(d*2.-1.)*(farClip-nearClip));}
vec3 unprojectDepth(vec2 uv,float d){
 vec2 ray=(uv*2.-1.)*vec2(inverseProjection[0][0],inverseProjection[1][1])+inverseProjection[3].xy;
 float w=inverseProjection[2][3]*(d*2.-1.)+inverseProjection[3][3];
 return vec3(ray,inverseProjection[3].z)/w;
}
vec3 point(vec2 uv){return unprojectDepth(uv,texture2D(depth,uv).r);}
${RaccoOcclusion.main}
`;
export const OCCLUSION_FILTER = `
varying vec2 vUv;
uniform highp sampler2D source,depth;
uniform vec2 pixel;
uniform float nearClip,farClip;
float z(float d){return 2.*nearClip*farClip/(farClip+nearClip-(d*2.-1.)*(farClip-nearClip));}
void main(){float center=z(texture2D(depth,vUv).r),sum=0.,contact=0.,total=0.;
 for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
  vec2 q=vUv+vec2(float(i),float(j))*pixel;
  float dz=abs(z(texture2D(depth,q).r)-center),w=exp(-dz/max(.08,center*.012))*(i==0&&j==0?2.:1.);
  vec4 a=texture2D(source,q);sum+=a.r*w;contact+=a.a*w;total+=w;
 }
 float packedDepth=clamp(center/farClip,0.,1.)*255.;
 gl_FragColor=vec4(sum/max(.0001,total),floor(packedDepth)/255.,fract(packedDepth),contact/max(.0001,total));
}
`;
