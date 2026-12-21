import { AnimationMixer, DataTexture, FloatType, Group, InstancedBufferAttribute,
  InstancedMesh, Matrix4, MeshStandardNodeMaterial, RGBAFormat } from "three/webgpu";
import { attribute, int, ivec2, mat3, mat4, normalLocal, positionLocal, texture, vec4 } from "three/tsl";
import { clone } from "three/addons/utils/SkeletonUtils.js";

// One local-space bone palette per row. Bake a dedicated rig, not a live actor.
export function bakeClips(source, clips, fps = 24) {
  if (!source.isSkinnedMesh || !clips.length || !Number.isFinite(fps) || fps <= 0)
    throw TypeError("Expected a skinned mesh, clips and positive fps");
  const bones = source.skeleton.bones.length;
  let rows = 0;
  const ranges = clips.map(({ duration }) => {
    if (!Number.isFinite(duration) || duration <= 0) throw RangeError("Invalid clip duration");
    const start = rows, count = Math.ceil(fps * duration);
    rows += count;
    return { start, count, duration };
  });
  const data = new Float32Array(rows * bones * 16);
  const mixer = new AnimationMixer(source), matrix = new Matrix4();
  try {
    for (const [index, clip] of clips.entries()) {
      const { start, count, duration } = ranges[index];
      const action = mixer.clipAction(clip).play();
      for (let frame = 0; frame < count; frame++) {
        mixer.setTime(duration * frame / count);
        source.updateMatrixWorld(true);
        source.skeleton.update();
        for (let i = 0; i < bones; i++) {
          matrix.fromArray(source.skeleton.boneMatrices, i*16)
            .premultiply(source.bindMatrixInverse).multiply(source.bindMatrix)
            .toArray(data, ((start+frame)*bones+i)*16);
        }
      }
      action.stop();
    }
  } finally {
    mixer.stopAllAction();
    mixer.uncacheRoot(source);
    source.updateMatrixWorld(true);
  }
  const atlas = new DataTexture(data, bones*4, rows, RGBAFormat, FloatType);
  atlas.needsUpdate = true;
  return { atlas, ranges };
}

function skinMaterial(source, atlas) {
  const palette = texture(atlas);
  class PaletteMaterial extends MeshStandardNodeMaterial {
    setupPosition(builder) {
      const indices = attribute("skinIndex", "uvec4"), weights = attribute("skinWeight", "vec4");
      const row = int(attribute("clipRow", "float"));
      function bone(index) {
        const x = int(index).mul(4);
        const column = i => palette.load(ivec2(x.add(i), row));
        return mat4(column(0), column(1), column(2), column(3));
      }
      const skin = bone(indices.x).mul(weights.x).add(bone(indices.y).mul(weights.y))
        .add(bone(indices.z).mul(weights.z)).add(bone(indices.w).mul(weights.w)).toVar();
      positionLocal.assign(skin.mul(vec4(positionLocal, 1)).xyz);
      normalLocal.assign(mat3(skin).mul(normalLocal).normalize());
      return super.setupPosition(builder);
    }
  }
  return new PaletteMaterial({ color: source.color, map: source.map,
    roughness: source.roughness ?? 1, metalness: source.metalness ?? 0, side: source.side });
}

function regularInstances(source, clips, count) {
  const mesh = new Group();
  const actors = Array.from({ length: count }, () => {
    const actor = clone(source);
    const mixer = new AnimationMixer(actor);
    mesh.add(actor);
    return { actor, mixer, actions: clips.map(clip => mixer.clipAction(clip)) };
  });
  return {
    mesh, gpu: false,
    setMatrixAt(index, matrix) {
      const { actor } = actors[index];
      matrix.decompose(actor.position, actor.quaternion, actor.scale);
    },
    setPose(index, clip, seconds) {
      const item = actors[index], next = item.actions[clip];
      if (item.current !== next) {
        item.current?.stop();
        item.current = next.play();
      }
      item.mixer.setTime(seconds);
    },
    dispose() {
      mesh.removeFromParent();
      for (const { actor, mixer } of actors) {
        mixer.stopAllAction();
        mixer.uncacheRoot(actor);
        actor.skeleton.dispose();
      }
      mesh.clear();
      actors.length = 0;
    }
  };
}

export function createAnimatedInstances(renderer, source, clips, count, { fps = 24 } = {}) {
  const limit = renderer.backend?.device?.limits.maxTextureDimension2D ??
    (renderer.backend?.isWebGLBackend ? renderer.getContext().getParameter(0x0d33) : 0);
  const rows = clips.reduce((sum, clip) => sum + Math.ceil(clip.duration * fps), 0);
  if (!limit || rows > limit || source.skeleton.bones.length * 4 > limit)
    return regularInstances(source, clips, count);

  const { atlas, ranges } = bakeClips(source, clips, fps);
  const geometry = source.geometry.clone();
  const frames = new InstancedBufferAttribute(new Float32Array(count), 1);
  geometry.setAttribute("clipRow", frames);
  const material = skinMaterial(source.material, atlas);
  const mesh = new InstancedMesh(geometry, material, count);
  mesh.frustumCulled = false;
  let disposed = false;
  return {
    mesh, gpu: true,
    setMatrixAt(index, matrix) {
      mesh.setMatrixAt(index, matrix);
      mesh.instanceMatrix.needsUpdate = true;
    },
    setPose(index, clip, seconds) {
      const { start, count, duration } = ranges[clip];
      const phase = seconds / duration;
      const row = start + Math.floor((phase - Math.floor(phase)) * count);
      if (frames.getX(index) !== row) {
        frames.setX(index, row);
        frames.needsUpdate = true;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mesh.removeFromParent();
      mesh.dispose();
      geometry.dispose();
      material.dispose();
      atlas.dispose();
    }
  };
}
