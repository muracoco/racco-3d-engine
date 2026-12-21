export function budget(quality = "high") {
  const index = ["low", "medium", "high", "ultra"].indexOf(quality.toLowerCase());
  if (index < 0) throw RangeError("Expected low, medium, high or ultra");
  return { index, fraction: [.25, .5, .75, 1][index] };
}
