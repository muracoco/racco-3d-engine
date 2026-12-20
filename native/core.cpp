// ABI 1. Batch ranges never move. IDs encode a generation and a 14-bit slot.
// Removing an entity compacts only its batch's draw list, never the IDs.
constexpr unsigned SlotBits = 14, Capacity = 1u << SlotBits, MaxBatches = 64;
struct Batch { unsigned base, capacity, count, freeHead; };
struct Slot { unsigned generation, batch, row, next; bool live; };
static Batch batches[MaxBatches];
static Slot slots[Capacity];
static unsigned batchCount, reserved, indices[Capacity];
static float x[Capacity], y[Capacity], z[Capacity], vx[Capacity], vy[Capacity], vz[Capacity];
static float angularY[Capacity], matrices[Capacity][16];

// Same 64x64 XZ buckets as grid.cpp. Each point needs just one link,
// indexed by slot. Zero ends the chain, so stored indices are offset by one.
constexpr unsigned Side = 64;
static unsigned short heads[Side * Side], links[Capacity];
static unsigned neighbors[Capacity];
static bool gridDirty = true;

// Use unit cells and keep outlying points in the border buckets.
// Exact distance filtering still works outside the central grid.
static unsigned cell(double v) {
    if (v <= -32) return 0;
    if (v >= 32) return Side - 1;
    return unsigned(__builtin_floor(v) + 32);
}

static void rebuild_grid() {
    for (auto& head : heads) head = 0;
    for (unsigned i = reserved; i-- > 0;) {
        if (!slots[i].live || !__builtin_isfinite(x[i]) || !__builtin_isfinite(z[i])) continue;
        auto& head = heads[cell(x[i]) * Side + cell(z[i])];
        links[i] = head;
        head = i + 1;
    }
    gridDirty = false;
}

extern "C" {
unsigned* neighbor_ids() { return neighbors; }

unsigned query_nearby(float cx, float cz, float radius, unsigned limit) {
    if (!limit || radius < 0 || !__builtin_isfinite(radius) ||
        !__builtin_isfinite(cx) || !__builtin_isfinite(cz)) return 0;
    if (gridDirty) rebuild_grid();
    if (limit > Capacity) limit = Capacity;
    double r = radius;
    unsigned count = 0;
    for (unsigned u = cell(cx - r); u <= cell(cx + r); ++u) {
        for (unsigned v = cell(cz - r); v <= cell(cz + r); ++v) {
            for (unsigned k = heads[u * Side + v]; k; k = links[k - 1]) {
                unsigned i = k - 1;
                double dx = double(x[i]) - cx, dz = double(z[i]) - cz;
                if (dx*dx + dz*dz > r*r) continue;
                neighbors[count++] = (slots[i].generation << SlotBits) | i;
                if (count == limit) return count;
            }
        }
    }
    return count;
}

unsigned abi() { return 1; }

int create_batch(unsigned capacity) {
    if (!capacity || capacity > Capacity - reserved || batchCount == MaxBatches) return -1;
    unsigned id = batchCount++;
    batches[id] = {reserved, capacity, 0, reserved};
    for (unsigned i = reserved; i < reserved + capacity; ++i)
        slots[i] = {1, id, 0, i + 1, false};
    reserved += capacity;
    return id;
}

unsigned render_capacity(unsigned b) { return b < batchCount ? batches[b].capacity : 0; }
unsigned render_count(unsigned b) { return b < batchCount ? batches[b].count : 0; }
float* render_matrices(unsigned b) { return b < batchCount ? matrices[batches[b].base] : nullptr; }

unsigned spawn(unsigned b, float px, float py, float pz,
               float dx, float dy, float dz, float omegaY) {
    if (b >= batchCount) return 0;
    Batch& batch = batches[b];
    unsigned i = batch.freeHead;
    if (i >= batch.base + batch.capacity) return 0;
    Slot& slot = slots[i];
    batch.freeHead = slot.next;
    gridDirty = true;
    slot.live = true;
    slot.row = batch.base + batch.count++;
    indices[slot.row] = i;
    x[i] = px; y[i] = py; z[i] = pz;
    vx[i] = dx; vy[i] = dy; vz[i] = dz;
    angularY[i] = omegaY;
    return (slot.generation << SlotBits) | i;
}

bool destroy(unsigned id) {
    unsigned i = id & (Capacity - 1);
    Slot& slot = slots[i];
    if (!slot.live || slot.generation != (id >> SlotBits)) return false;
    Batch& batch = batches[slot.batch];
    unsigned moved = indices[batch.base + --batch.count];
    indices[slot.row] = moved;
    slots[moved].row = slot.row;
    gridDirty = true;
    slot.live = false;
    // Retire exhausted slots instead of reviving an old handle.
    if (++slot.generation < (1u << (32 - SlotBits))) {
        slot.next = batch.freeHead;
        batch.freeHead = i;
    }
    return true;
}

void world_step(float dt) {
    gridDirty = true;
    for (unsigned b = 0; b < batchCount; ++b) {
        const Batch& batch = batches[b];
        for (unsigned row = batch.base; row < batch.base + batch.count; ++row) {
            unsigned i = indices[row];
            // Implicit midpoint rotation about Y, then linear translation.
            double t = 0.5 * angularY[i] * dt;
            double c = (1 - t*t) / (1 + t*t), s = 2*t / (1 + t*t);
            float oldX = x[i];
            x[i] = c*oldX + s*z[i] + vx[i]*dt;
            y[i] += vy[i]*dt;
            z[i] = c*z[i] - s*oldX + vz[i]*dt;
        }
    }
}

void world_prepare_render() {
    for (unsigned b = 0; b < batchCount; ++b) {
        const Batch& batch = batches[b];
        for (unsigned row = batch.base; row < batch.base + batch.count; ++row) {
            unsigned i = indices[row];
            float* m = matrices[row]; // Remaining elements are zero-initialized.
            m[0] = m[5] = m[10] = m[15] = 1;
            m[12] = x[i]; m[13] = y[i]; m[14] = z[i];
        }
    }
}
}
