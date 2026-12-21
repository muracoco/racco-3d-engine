import { writeFile } from "node:fs/promises";
import { BoxGeometry, Mesh } from "three";
import { bakeNavigation } from "racco-3d-engine/navigation/bake";

const path = new Mesh(new BoxGeometry(12, .2, 4));
path.position.y = -.1;
path.updateMatrixWorld();
const data = await bakeNavigation([path], { tileSize: 40 });
await writeFile(new URL("./walk.nav", import.meta.url), data);
