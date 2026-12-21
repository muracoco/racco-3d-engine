// ABI 2. Each batch owns a stable contiguous range until release_batch.
constexpr unsigned Bits = 14, N = 1 << Bits, MaxBatches = 64;
struct Batch { unsigned base, capacity, freeHead, visible; };
struct Quat { float x,y,z,w; };
struct TRS { float x,y,z; Quat q; float sx,sy,sz; };
struct Slot {
    TRS prev, now;
    float radius;
    unsigned generation, batch, next;
    bool live, moving, dirty;
};
static Batch batches[MaxBatches];
static Slot slots[N];
static float planes[6][4];
#ifdef RACCO_PACKED
struct Output { float x,y,z; short qx,qy,qz,qw; float sx,sy,sz; };
static_assert(sizeof(Output)==32);
#else
using Output = float[16];
#endif
static Output transforms[N];
static unsigned rows[N], neighbors[N];
static unsigned short heads[N], links[N];
static bool gridDirty = true;

static unsigned handle(unsigned i) { return slots[i].generation << Bits | i; }
static Slot* find(unsigned id) {
    unsigned i = id & (N-1);
    return slots[i].live && handle(i) == id ? &slots[i] : nullptr;
}
static int cell(double x) {
    return x <= -2147483648.0 ? (-2147483647-1) :
           x >= 2147483647.0 ? 2147483647 : int(__builtin_floor(x));
}
static unsigned bucket(int x, int z) {
    unsigned h = unsigned(x)*73856093u ^ unsigned(z)*19349663u;
    return (h ^ (h >> 16)) & (N-1);
}
static void rebuild() {
    for (auto& h : heads) h = 0;
    for (unsigned i=0; i<N; ++i) if (slots[i].live) {
        auto& p = slots[i].now;
        auto& h = heads[bucket(cell(p.x),cell(p.z))];
        links[i] = h;
        h = i+1;
    }
    gridDirty = false;
}
static Quat normalize(Quat q) {
    float n = __builtin_sqrtf(q.x*q.x+q.y*q.y+q.z*q.z+q.w*q.w);
    if (!(n > 0 && __builtin_isfinite(n))) return {0,0,0,1};
    return {q.x/n,q.y/n,q.z/n,q.w/n};
}
static Quat interpolate(Quat a, Quat b, float t) {
    float u = 1-t;
    if (a.x*b.x+a.y*b.y+a.z*b.z+a.w*b.w < 0) t = -t;
#ifdef __wasm_simd128__
    using Vec = float __attribute__((vector_size(16)));
    Vec v = Vec{a.x,a.y,a.z,a.w}*u + Vec{b.x,b.y,b.z,b.w}*t;
    return normalize({v[0],v[1],v[2],v[3]});
#else
    return normalize({a.x*u+b.x*t,a.y*u+b.y*t,a.z*u+b.z*t,a.w*u+b.w*t});
#endif
}
#ifdef RACCO_PACKED
static short snorm(float v) {
    return short(__builtin_nearbyintf((v < -1 ? -1 : v > 1 ? 1 : v)*32767));
}
static void compose(Output& m, float x,float y,float z, Quat q,float sx,float sy,float sz) {
    m={x,y,z,snorm(q.x),snorm(q.y),snorm(q.z),snorm(q.w),sx,sy,sz};
}
#else
static void compose(float* m, float x,float y,float z, Quat q,float sx,float sy,float sz) {
    float a=q.x,b=q.y,c=q.z,d=q.w;
    m[0]=(1-2*(b*b+c*c))*sx; m[1]=2*(a*b+c*d)*sx; m[2]=2*(a*c-b*d)*sx;
    m[4]=2*(a*b-c*d)*sy; m[5]=(1-2*(a*a+c*c))*sy; m[6]=2*(b*c+a*d)*sy;
    m[8]=2*(a*c+b*d)*sz; m[9]=2*(b*c-a*d)*sz; m[10]=(1-2*(a*a+b*b))*sz;
    m[12]=x; m[13]=y; m[14]=z; m[15]=1;
}
#endif
static bool visible(float x,float y,float z,float r) {
    for (auto& p : planes)
        if (p[0]*x+p[1]*y+p[2]*z+p[3] < -r) return false;
    return true;
}
extern "C" {
unsigned abi() { return 2; }
unsigned* neighbor_ids() { return neighbors; }
unsigned query_nearby(float x,float z,float radius,unsigned limit) {
    if (!limit || radius<0 || !__builtin_isfinite(radius) ||
        !__builtin_isfinite(x) || !__builtin_isfinite(z)) return 0;
    unsigned count=0;
    double r=radius;
    auto visit = [&](unsigned i) {
        double dx=double(slots[i].now.x)-x, dz=double(slots[i].now.z)-z;
        if (dx*dx+dz*dz<=r*r) neighbors[count++]=handle(i);
        return count>=limit;
    };
    // Bound work for huge circles and avoid overflowing signed cell counters.
    if (r>=64) {
        for (unsigned i=0;i<N;++i) if (slots[i].live && visit(i)) break;
    } else {
        if (gridDirty) rebuild();
        for (long long u=cell(x-r);u<=cell(x+r);++u)
            for (long long v=cell(z-r);v<=cell(z+r);++v)
                for (unsigned k=heads[bucket(u,v)];k;k=links[k-1]) {
                    auto& p=slots[k-1].now;
                    if (cell(p.x)==u && cell(p.z)==v && visit(k-1)) return count;
                }
    }
    return count;
}

int create_batch(unsigned capacity) {
    if (!capacity || capacity>N) return -1;
    unsigned id=0;
    while (id<MaxBatches && batches[id].capacity) ++id;
    if (id==MaxBatches) return -1;
    unsigned base=0;
    for (;;) {
        unsigned start=base;
        for (auto& b : batches)
            if (b.capacity && base<b.base+b.capacity && base+capacity>b.base)
                base=b.base+b.capacity;
        if (base+capacity>N) return -1;
        if (start==base) break;
    }
    Batch& b=batches[id];
    b={base,capacity,N,0};
    for (unsigned i=base+capacity;i-->base;) {
        Slot& s=slots[i];
        if (!s.generation) s.generation=1;
        if (s.generation >= (1u<<(32-Bits))) continue;
        s.batch=id;
        s.next=b.freeHead;
        b.freeHead=i;
    }
    return id;
}
unsigned render_capacity(unsigned b) { return b<MaxBatches ? batches[b].capacity : 0; }
unsigned render_count(unsigned b) { return b<MaxBatches ? batches[b].visible : 0; }
#ifdef RACCO_PACKED
Output* render_trs(unsigned b) { return render_capacity(b) ? transforms+batches[b].base : nullptr; }
#else
float* render_matrices(unsigned b) { return render_capacity(b) ? transforms[batches[b].base] : nullptr; }
#endif
unsigned* render_ids(unsigned b) { return render_capacity(b) ? rows+batches[b].base : nullptr; }
float* frustum_planes() { return planes[0]; }

unsigned spawn(unsigned b,float x,float y,float z,float radius) {
    if (!render_capacity(b) || radius<0 || !__builtin_isfinite(radius) ||
        !__builtin_isfinite(x) || !__builtin_isfinite(y) || !__builtin_isfinite(z)) return 0;
    auto& batch=batches[b];
    unsigned i=batch.freeHead;
    if (i==N) return 0;
    auto& s=slots[i];
    batch.freeHead=s.next;
    s.prev=s.now={x,y,z,{0,0,0,1},1,1,1};
    s.radius=radius;
    s.moving=false;
    s.live=s.dirty=gridDirty=true;
    return handle(i);
}
bool destroy(unsigned id) {
    auto s=find(id);
    if (!s) return false;
    s->live=false;
    gridDirty=true;
    if (++s->generation < (1u<<(32-Bits))) {
        auto& b=batches[s->batch];
        s->next=b.freeHead;
        b.freeHead=id&(N-1);
    }
    return true;
}
bool release_batch(unsigned id) {
    if (!render_capacity(id)) return false;
    auto& b=batches[id];
    for (unsigned i=b.base;i<b.base+b.capacity;++i) if (slots[i].live) destroy(handle(i));
    b={};
    return true;
}
// Begin a fixed tick. Only changed transforms need a snapshot.
void world_step() {
    for (auto& b : batches) for (unsigned i=b.base;i<b.base+b.capacity;++i) {
        auto& s=slots[i];
        if (!s.live || !s.moving) continue;
        s.prev=s.now;
        s.moving=false;
        s.dirty=true;
    }
}
bool set_transform(unsigned id,float x,float y,float z,float a,float b,float c,float d,
                   float sx,float sy,float sz,bool teleport) {
    auto s=find(id);
    if (!s || !__builtin_isfinite(x) || !__builtin_isfinite(y) || !__builtin_isfinite(z) ||
        !__builtin_isfinite(sx) || !__builtin_isfinite(sy) || !__builtin_isfinite(sz)) return false;
    s->now={x,y,z,normalize({a,b,c,d}),sx,sy,sz};
    if (teleport) s->prev=s->now;
    s->moving=!teleport;
    s->dirty=gridDirty=true;
    return true;
}
// Apply an affine transform to all live positions in one call (row major).
void transform_positions(unsigned id,float a,float b,float c,float tx,float d,float e,float f,float ty,
                         float g,float h,float j,float tz) {
    if (!render_capacity(id)) return;
    auto& batch=batches[id];
    for (unsigned i=batch.base;i<batch.base+batch.capacity;++i) if (slots[i].live) {
        auto& p=slots[i].now;
        float x=p.x,y=p.y,z=p.z;
        float nx=a*x+b*y+c*z+tx, ny=d*x+e*y+f*z+ty, nz=g*x+h*y+j*z+tz;
        if (!__builtin_isfinite(nx) || !__builtin_isfinite(ny) || !__builtin_isfinite(nz)) continue;
        p.x=nx; p.y=ny; p.z=nz;
        slots[i].moving=true;
    }
    gridDirty=true;
}
void world_prepare_render(float alpha,bool cull) {
    float t=alpha>=0 && alpha<=1 ? alpha : 1, u=1-t;
    for (auto& b : batches) {
        b.visible=0;
        for (unsigned i=b.base;i<b.base+b.capacity;++i) {
            auto& s=slots[i];
            if (!s.live) continue;
            auto& p=s.prev; auto& q=s.now;
            float x=q.x,y=q.y,z=q.z,sx=q.sx,sy=q.sy,sz=q.sz;
            if (s.moving) {
                x=u*p.x+t*x; y=u*p.y+t*y; z=u*p.z+t*z;
                sx=u*p.sx+t*sx; sy=u*p.sy+t*sy; sz=u*p.sz+t*sz;
            }
            if (cull) {
                float scale=__builtin_fabsf(sx);
                if (__builtin_fabsf(sy)>scale) scale=__builtin_fabsf(sy);
                if (__builtin_fabsf(sz)>scale) scale=__builtin_fabsf(sz);
                if (!visible(x,y,z,s.radius*scale)) continue;
            }
            unsigned row=b.base+b.visible++;
            if (!s.moving && !s.dirty && rows[row]==handle(i)) continue;
            rows[row]=handle(i);
            compose(transforms[row],x,y,z,s.moving ? interpolate(p.q,q.q,t) : q.q,sx,sy,sz);
            s.dirty=false;
        }
    }
}
}
