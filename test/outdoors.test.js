import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three/webgpu";
import * as N from "three/tsl";
import { projectedDetail, terrainBudgets } from "racco-3d-engine/terrain";
import { createFoliageBatch } from "racco-3d-engine/webgpu/foliage";
import { createTrackHistory } from "racco-3d-engine/webgpu/tracks";
import { createApertureMap, updateApertureMap } from "racco-3d-engine/water";
import { createWaterLight } from "racco-3d-engine/webgpu/water-light";

test("foliage shares a fade interval and restores immutable rows after a moving view overwrites them", () => {
  const { level, split } = projectedDetail({}, 10, 103, 350, terrainBudgets.ultra.trees, .25, .75);
  assert.equal(level, 1);
  assert.ok(Math.abs(split - .5) < 1e-6);
  const color = new T.Texture(), surface = new T.Texture();
  const batch = createFoliageBatch(T, N, {
    atlas: { color, surface, tile: [16,16], levels: 2, cols: 8, rows: 8, stacks: 1 },
    extent: [1,1], capacity: 2, staticCapacity: 2, focalPixels: () => 350
  });
  const tree = { x: 4, y: 8, z: 0, h: 16, rot: 0 };
  const second = { ...tree, x: 12 };
  batch.append(tree, 0, 0, 1, 1);
  batch.append(second, 0, 0, 1, 2);
  batch.submit();
  batch.reset();
  batch.append(tree, 0, 0, 1, 1);
  batch.keepPrefix();
  batch.begin();
  batch.append(tree, 0, .25, split);
  assert.equal(batch.append(second, 0), false);
  batch.submit();
  const { crownCenter, crownView } = batch.mesh.geometry.attributes;
  assert.equal(crownView.getW(1), .5);
  batch.reset();
  batch.append(tree, 0, 0, 1, 1);
  batch.append(second, 0, 0, 1, 2);
  batch.submit();
  assert.equal(crownCenter.getX(1), 12);
  batch.dispose();
  color.dispose();
  surface.dispose();
});

test("airborne gaps remain empty after a track wraps", () => {
  const h = createTrackHistory(T, { capacity: 4, samplesPerUnit: 1 });
  const sample = z => ({ z, edges: [-2, -1, 1, 2] });
  h.stamp(sample(0), sample(3));
  h.stamp(sample(6), sample(7));
  assert.equal(h.rows[0].y, 0);
  assert.equal(h.rows[1].w, 0);
  assert.equal(h.rows[2].x, -1.5);
  h.clear();
  assert.ok(h.rows.every(row => row.lengthSq() === 0));
});

test("compact apertures separate light before filtering, water columns borrow the light and wave textures", () => {
  const plate = createApertureMap(T, { width: 2, levels: 1, split: true });
  updateApertureMap(plate, pixels => pixels.set([0, 32, 255, 0]));
  assert.deepEqual([...plate.mipmaps[1].data], [56, 128]);
  const volume = createApertureMap(T, { width: 2, levels: 1 });
  const light = createWaterLight(T, N, { plate: volume, size: 4, sun: N.vec3(0, 1, 0) });
  const waves = new T.Texture();
  for (const input of [volume, waves]) input.addEventListener("dispose", () => assert.fail("borrowed texture released"));
  light.setSpectrum(waves, waves, { x: 64, y: 16 });
  assert.equal(light.spectral, true);
  light.setSpectrum();
  assert.equal(light.spectral, false);
  light.dispose();
  light.dispose();
  plate.dispose();
});
