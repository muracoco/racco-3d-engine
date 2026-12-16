// Stable broad phase only. The JS integration supplies inclusive grid bounds,
// calculated in double precision, and owns all game state and exact tests.
using U16 = unsigned short;
constexpr int Items = 2048, Queries = 80, Side = 64, Links = 8192, Results = 16384;
struct Bounds { int x0, x1, z0, z1; };
struct Link { U16 item, next; };
static Bounds boxes[Items + Queries];
static U16 heads[Side * Side], seen[Items], offsets[Queries + 1], matches[Results];
static Link links[Links + 1]; // 0 terminates a bucket.

extern "C" {
Bounds* input() { return boxes; }
U16* starts() { return offsets; }
U16* output() { return matches; }

int search(unsigned count, unsigned queries) {
  if (count > Items || queries > Queries) return -1;
  for (auto& head : heads) head = 0;
  unsigned used = 0, found = 0;
  // Prepending in reverse preserves encounter order within each cell.
  for (int i = int(count) - 1; i >= -int(queries); --i) {
    const bool inserting = i >= 0;
    int q = -1 - i;
    const Bounds& b = boxes[inserting ? i : count + q];
    if (b.x0 < -32 || b.x1 >= 32 || b.z0 < -32 || b.z1 >= 32 ||
        b.x0 > b.x1 || b.z0 > b.z1) return -1;
    if (inserting) seen[i] = 0;
    else offsets[q] = found;
    for (int x = b.x0; x <= b.x1; ++x) {
      for (int z = b.z0; z <= b.z1; ++z) {
        auto& head = heads[(x + 32) * Side + z + 32];
        if (inserting) {
          if (++used > Links) return -1;
          links[used] = { U16(i), head };
          head = used;
        } else {
          for (auto k = head; k; k = links[k].next) {
            auto item = links[k].item;
            if (seen[item] == q + 1) continue;
            if (found == Results) return -1;
            seen[item] = q + 1;
            matches[found++] = item;
          }
        }
      }
    }
  }
  offsets[queries] = found;
  return int(found);
}
}
