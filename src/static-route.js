// The caller supplies a rectangular, immutable grid and a deterministic search
// that returns the next cell index or -1. Keep only the latest goal per start,
// so memory is linear in the grid size. A new grid also starts a new cache.
export function createStaticRouteLookup(search) {
  let grid, goals, steps;
  return (layout, start, goal) => {
    const width = layout[0].length;
    if (grid !== layout) {
      grid = layout;
      goals = new Int32Array(width * layout.length).fill(-1);
      steps = new Int32Array(goals.length);
    }
    const from = start.y * width + start.x;
    const to = goal.y * width + goal.x;
    if (goals[from] !== to) {
      steps[from] = search(layout, start, goal);
      goals[from] = to;
    }
    return steps[from];
  };
}
