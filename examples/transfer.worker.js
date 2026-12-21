import { Object3D } from "three";
import { loadCore } from "racco-3d-engine/core";
import { createJoltWorld } from "racco-3d-engine/physics";
import { runSimulationWorker } from "racco-3d-engine/worker";

runSimulationWorker(async count => {
  const [world, core] = await Promise.all([createJoltWorld(), loadCore({ packed: true })]);
  const batch = core.create_batch(count);
  if (batch < 0) throw RangeError("Invalid batch capacity");
  const rows = new Uint32Array(core.memory.buffer, core.render_trs(batch), count*8);
  const floor = new Object3D();
  floor.position.y = -.1;
  world.add(floor, { fixed: true, size: [12,.2,8] });
  const bodies = Array.from({ length: count }, (_, i) => {
    const mesh = new Object3D();
    mesh.position.set((i%4-1.5)*1.45, 1.4+Math.floor(i/4)*1.6, .1*Math.sin(i));
    mesh.rotation.set(.08*i, .3*i, .14);
    const size = [1,.65,.8];
    world.add(mesh, { size });
    const { x,y,z } = mesh.position;
    const id = core.spawn(batch, x,y,z, 1);
    function sync(teleport) {
      const p = mesh.position, q = mesh.quaternion;
      core.set_transform(id,p.x,p.y,p.z,q.x,q.y,q.z,q.w,size[0],size[1],size[2],teleport);
    }
    sync(true);
    return sync;
  });
  return {
    step(dt) {
      core.world_step();
      world.step(dt);
      world.sync();
      for (const sync of bodies) sync(false);
    },
    write(buffer, alpha) {
      core.world_prepare_render(alpha, false);
      new Uint32Array(buffer).set(rows);
      return core.render_count(batch);
    }
  };
});
