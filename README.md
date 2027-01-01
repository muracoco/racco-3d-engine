# Racco 3D Engine 2.6

Use one Racco 3D Engine runtime per mounted site view or game. The runtime
owns initialization, fixed updates when requested, and teardown. Enable only
the features the view needs. Keep input, artwork, rules and saves in the app.
The examples use local assets and run without site files or credentials.

## 新作を始めるときの手順（開発者・AIエージェント共通）

1. 下の最小起動例を使い、画面ごとに `createRuntime()` を一度だけ呼ぶ。エンジンの改変は不要。ゲーム側が入力、ルール、セーブ、素材、描画ループを担当する。
2. まず箱だけを表示する。必要な機能は下表から選び、利用が決まった時点で `runtime.enable()` 内から動的に読み込む。機能名を渡すだけで起動する仕組みではない。
3. 画面終了時はループを止め、非同期の破棄を待ってから `runtime.dispose()` を呼ぶ。途中で起動に失敗した場合も同様。端末やシーンだけを交換するときは `runtime.scope()` に所有させる。

### 最小起動（Vite）

次の依存を入れ、`index.html` に `<canvas></canvas><script type="module" src="/main.js"></script>` を置く。下の JavaScript を `main.js` に保存し、`npx vite` で起動する。

Use Node.js 22+ and Vite. Install a reviewed commit from GitHub or a local
tarball produced by `npm pack`. The package is private to prevent registry
publication. Pin the same Three.js version in the app to share one module graph.

```sh
npm install ./racco-3d-engine-2.6.1.tgz three@0.188.0
npm install -D vite@6
```

Start with a canvas and a module script. Use the same runtime for renderer
selection, clock and resource ownership. Pass a factory to `enable()` only
when the feature is needed. Put its dynamic import inside that factory so
unused features issue no network requests.

```js
import * as T from "three";
import { selectRenderer, createWebGPURenderer } from "racco-3d-engine";
import { createRuntime } from "racco-3d-engine/runtime";

const runtime = createRuntime({ timing: { step: 1/120, maxCatchUp: .05 } });
const renderer = await runtime.enable(() => selectRenderer(document.querySelector("canvas"), {
  createWebGL: canvas => new T.WebGLRenderer({ canvas }),
  createWebGPU: async (canvas, adapter, diagnostics) =>
    createWebGPURenderer(await import("three/webgpu"), canvas, adapter, { diagnostics })
}));
renderer.setSize(640, 360);
const scene = new T.Scene();
const camera = new T.PerspectiveCamera(45, 16/9, .1, 100);
camera.position.z = 4;
const box = new T.Mesh(runtime.own(new T.BoxGeometry()), runtime.own(new T.MeshNormalMaterial()));
scene.add(box);
const { clock } = runtime;
let last, frame;
function draw(now) {
  const alpha = clock.advance(last == null ? 0 : (now-last)/1000, dt => {
    box.rotation.y += dt;
  });
  last = now;
  renderer.racco?.beginFrame();
  renderer.render(scene, camera);
  frame = requestAnimationFrame(draw);
}
frame = requestAnimationFrame(draw);
function dispose() {
  cancelAnimationFrame(frame);
  runtime.dispose();
}
document.addEventListener("visibilitychange", () => {
  last = undefined;
  clock.reset();
}, { signal: runtime.signal });
window.addEventListener("pagehide", event => {
  if (!event.persisted) dispose();
}, { signal: runtime.signal });
```

Call `dispose()` on unmount or failed startup. `runtime.enable(factory)`
passes an AbortSignal to the factory, adopts disposable results and releases
late arrivals after shutdown. Use `runtime.scope()` for a replaceable device
or scene and pass that scope as the second argument to `enable`. Register
synchronous resources with `own` and callbacks with `defer`. Never adopt
borrowed cache entries. Static views can omit `timing`.

On pause or tab changes reset the clock and
`last`. Use the returned alpha for fixed-step interpolation. A component
keeping a canvas reference should read `renderer.domElement` after selection.

Serve via HTTP on localhost or HTTPS in production. Keep generated Wasm,
worker scripts and chunks beside the build. For KTX2 copy the package's
`public/basis` into the app's public directory. Serve .wasm as
`application/wasm` and avoid external CDNs. For Vite development exclude
the engine from dependency prebundling when resolving local Wasm URLs.
Use `worker: { format: "es" }` in Vite for workers with dynamic imports.

### 機能の選び方と公開サブパス

例として物理を使うステージに入るときだけ、次の関数を呼ぶ。返されたワールドの `step(dt)` は上の `clock.advance` の固定更新内で呼ぶ。ステージを離れたら更新を止め、`runtime.release(world)` で早期解放できる。

```js
async function startPhysics() {
  return runtime.enable(async () => {
    const { createJoltWorld } = await import("racco-3d-engine/physics");
    return createJoltWorld();
  });
}
```

各パスの先頭に `racco-3d-engine` を付ける。下の機能別サンプルにある静的 import は、その機能専用の遅延ロード先に置く。

| パス | 使い始める API と役割 |
| --- | --- |
| ルート、`/runtime`、`/timing` | ルートの `selectRenderer`、`/runtime` の `createRuntime({ timing })`。時計は `runtime.clock` を使い、計測が必要なら `/timing` の `FrameTimeSampler` を使う |
| `/display`、`/renderer`、`/webgpu/device` | [画質と解像度の選択、WebGPUの初期化](#webgpuを優先して画質を切り替える) |
| `/terrain`、`/webgpu/foliage`、`/webgpu/tracks` | 樹林の描き分け、地形の継ぎ目、雪面の圧密と滑走跡 |
| `/water`、`/webgpu/water-light`、`/static-view` | 天窓と波の採光、岸の濡れ、反射用の静止物選択 |
| `/pixel-texture`、`/fx/soft-depth` | 共有画像の再転送、深度がない時の粒子表示 |
| `/readiness` | `prepareResources` で描画準備、`createStallTrace` で長いフレームとイベントを記録 |
| `/webgpu/pass-plan`、`/webgpu/trace` | `createPassPlan` で描画順を定義。必要なときだけ `createPresentationTrace` と `attachPassTrace` で[パス別に計測](#frame-and-pass-tracing) |
| `/core` | `await loadCore()` で ABI 2 を取得。`createSpatialIndex` の `attach(core)` で空間検索、`createCoreRenderPass(core)` で描画準備。直接作ったバッチは `core.release_batch(id)` で返す |
| `/precompile`、`/pipeline` | `precompileScene` で事前準備。`createRenderPipeline(renderer, scene, camera)` → `await prepare("ultra")` → 毎描画で `render()`。終了時は `runtime.forget(pipeline)` 後に `await pipeline.dispose()` |
| `/physics`、`/navigation` | `createJoltWorld`、`createNavigation(meshesOrBytes)` を await し、固定更新で各 `step(dt)` を呼ぶ。`/navigation/bake` の `bakeNavigation` は事前生成用 |
| `/animation`、`/vfx` | `createAnimatedInstances` でキャラクターを生成。`await loadFlipbook(renderer, url)` でプールを作り、`play` と `update(dt, camera)` で再生 |
| `/fx/<name>` | 粒子、曲面、パス、光学効果、音声解析、残像、空を個別に読み込む。弾・ビーム・衝撃波の作例は [Combat FX](#combat-fx-21)、基本機能は [Procedural FX](#procedural-fx) と `/?demo=fx` を参照 |
| `/trs`、`/worker` | `loadCore({ packed: true })` と `trsView` を `createTRSBatch` に渡す。別スレッドを使う場合は親の `createWorkerSimulation` と子の `runSimulationWorker` を組み合わせる |
| `/loaders`、`/decoder`、`/bvh` | `createAssetLoader` で圧縮モデルと KTX2、単独デコードは `MeshoptDecoder`、静的メッシュには `attachStaticBVH` |
| `/batches`、`/assets`、`/chunks` | `createDetailBatch` で LOD、`createAssetCache` でメモリ予算、`createChunkStream` で周辺のロードと解放 |

**未使用時の追加通信を 0 バイトに保つ。** 任意機能の一括 import、先読み、全機能の起動時初期化は禁止。ビルドに出力された別チャンクと実際の通信を区別し、最小画面の Network で未使用の Wasm・デコーダ・Worker が取得されないことを確認する。エンジンや Three.js の複製、独自のフォールバックや二重時計、外部 CDN、Wasm メモリの直接転送は避ける。

`enable` は戻り値に `dispose` がある場合に所有権を引き取る。生の Wasm API や独自の解除処理には `runtime.defer` を使う。スコープの解放は同期的で、Promise の完了は待たない。TSL の描画には WebGPURenderer が必要。従来の WebGLRenderer に切り替わった場合の制限は下の Quality and precompilation を参照。

### 2.3 の描画と読み込み

- `createPassPlan` に `outputs` を指定すると、出力に必要な処理と履歴への書き込みだけを残す。読み戻しなどの副作用には `retain: true` を指定する。指定を省けば従来の順序で全件実行する。`describe()` の `logicalTargets` と `plannedTargets` は計画上の数。実際の生成数は描画診断で確認する。
- `/display` の `presentationRatio` で最後の描画先を決める。シーンと履歴には従来の内部解像度を渡す。写真とUIを除き、輪郭補正は `/webgpu/presentation` の `restoreDetail` で一度だけ行う。明部を既に圧縮している出力では `shoulder: false` も選べる。
- `/precompile` の `preparePrograms(renderer, generation, layout, entries, options)` は描画先ごとに最初の表示、直後の演出、要求された任意演出の順で準備する。項目には `name`、`run`、`phase`（`visible`、`near`、`optional`）を指定する。任意演出の名前は `options.demand` に渡す。`generation` は所有者オブジェクト。描画先を交換したら `layout` を変更する。
- `/mesh-detail` は制作時専用。初期化後、材質の領域ごとに `simplifyDetail` で境界と指定属性を保った遠景用インデックスを作る。元の形状と衝突判定は残す。`compactDetail` は属性が完全一致する頂点だけを共有する。
- `/texture-stream` でUASTC＋Zstdの2D KTX2を分割する。配信前に `joinMipChain` で原本との一致を確認する。対象のURL直下に `levels.json` を置き、キーごとにファイル接頭辞 `base` と各バイト長 `low`、`high` を指定する。ファイル末尾は `.low.ktx2` と `.high.bin`。デバイスに対応したデコーダーを `createTextureStream` に渡す。破棄時は `dispose()`、通常の読み込み完了時は `drain()` を待ってからデコーダーを解放する。

次の3機能は実機で負荷の低下を確認した場面に限り有効化する。

| 機能 | 使用条件 |
| --- | --- |
| `/webgpu/local-lights` の `clustered` | 透視カメラを `update` の第3引数に渡す。少数灯は短いループ、区画上限を超えた場合は全候補を使う |
| `/webgpu/depth-pyramid` の `createStaticOcclusion` | 静止した主視点の不透明な固定インスタンスだけを使う。カメラ・寸法・遮蔽物の変更時は再構築し、結果待ちは全件表示する |
| `/fx/particular` の `createParticularBatch` | 加算合成専用の層で `batchable: true` の発生器を登録する。既存の更新後に `flush(ordered, camera)` を呼ぶ。ソフト深度、材質の変更、別視点は個別描画を保つ |

### 最終出力と診断

WebGPU の描画経路で `/webgpu/presentation` を読み込む。描画先のスコープで
`createPresentation(T, N, renderer, frame)` を一度だけ作り、スコープの
`own()` に渡す。T は `three/webgpu`、N は `three/tsl`。各フレームの末尾で
`output.present(null, cut)` を一回呼ぶ。写真を保存する場合は最終画像の
ターゲットを第1引数に渡す。積算中のサンプルは線形色のままにする。
後処理を使わない画面では `presentScene(renderer, scene, camera)` で直接描く。

| frame の項目 | 渡す値 |
| --- | --- |
| `color` | シーンの線形 HDR 色を表す TSL の vec3 |
| `depth`, `depthSpace` | 任意の深度テクスチャとその意味。通常の WebGPU 深度は `"webgpu"`（0〜1）。深度を渡すときは種類を明記する |
| `motion`, `reactive` | 任意。左上原点で現在の UV から前回の UV を引いた値と、履歴の影響を抑える 0〜1 のマスク |
| `grade(rgb)` | 作品ごとの階調、露出、色調を線形色で返す任意の関数 |
| `transfer` | `"renderer"` は Three に出力変換を任せる。`"srgb"` は一度だけ明示変換し生の出力に書く。`"auto"` は出力先が sRGB 変換する場合に手動変換を省く |
| `finish(rgb)`, `dither` | 出力変換後の任意の演出と 8 bit 向けの微細なノイズ |

入力画像と履歴は呼び出し元が所有する。出力の大きさは描画先またはキャンバスから取得する。
描画中に例外が出ても直前の描画先に戻す。画質変更、別デバイスへの切替時は古いスコープを破棄する。
`createLocalAir` は格子両端の積算光を減衰に沿って補間する。`verticalDensity` を指定した水中では
両端の間だけ密度を積分する。視点から各端までの積算値の差を取る際の丸め誤差を抑えられる。
積算光は256層までの格子で2D配列に格納し、各層の内側だけを線形補間する。
フレーム間の履歴は奥行きも補間するため、従来どおり3Dテクスチャに格納する。
通常は `transport` または `fromDepth` で読む。生の `integral` に3Dテクスチャが必要な場合は
`layered: false` を指定すると、同じ2点補間を3Dテクスチャで行う。
薄い霧で参照回数を抑える場合は `optical: false` で従来の3Dテクスチャの1点参照に戻せる。
加算合成で発光を減衰させるだけなら `transport` の戻り値の `T` だけを使う。散乱光 `S` の補間式は生成されない。
露出計算は画像の各辺を上限までに制限し、現在の画素数で集計する。
`createParticular` は発生・衝突・行の入れ替えで変更した範囲だけを転送する。
非表示の間も保留区間は自動で引き継ぐため、呼び出し元での再送は不要。

診断は URL に `?raccoProfile=1` を付けるか、`selectRenderer` の
`diagnostics` に取得関数を受け取るコールバックを指定すると有効になる。
`createWebGPU` の第3引数を `createWebGPURenderer` の `options.diagnostics` へ渡す。
`createViewport` 以外でフレームを管理する場合は描画直前の `probe?.begin(renderer, hasPassTrace)`
と finally 内の `probe?.end()` を対にする。既存の `attachPassTrace` がある場合は
`hasPassTrace` に true を渡す。初回の完了待ちは既存の `waitForPresentation` で記録する。

`renderer.racco?.diagnostics?.snapshot()` は起動時の能力、要求と許可、初期化時間、
現在の資源数と作成回数、CPU・GPU・完了待ちの時間、描画回数と三角形数、
描画先、切替理由を返す。`firstSubmissionMs` は選択開始から最初の完了待ちが
終了するまでの経過時間。タイムアウトの場合は `failure` も確認する。
同じ記録で WebGL2 に切り替えたときは、失ったデバイスの時間・描画回数・資源を
`previousDevice` に移し、現在値を初期化する。
`requestedBufferBytes` は作成要求の累計で、GPU の常駐量を表す値ではない。
`timestamp-query` が使えない場合は `gpu.lastMs` が null のままになる。
選択前に `window.addEventListener("racco-renderer", event => { ... })` を登録すると
WebGL2 への切替時も `event.detail.snapshot()` を取得できる。値は外部に送信しない。

### 静的ブラウザー配信

ビルド時に `racco-3d-engine/browser` の `browser` を読む。形式 1 の
`entries` と `directories` が公開入口、`authoring` が制作専用の除外ファイル、
`packages` が依存元、`imports`、`overrides`、`aliases`
がモジュール解決、`three`、`addons`、`vendor`、`files` が同梱物とライセンスを指定する。
`minify` の対象は公開名を維持して個別の ESM として縮小できる。
ビルド側で静的 import、再エクスポート、リテラルの動的 import と
`new URL(path, import.meta.url)` をたどる。任意機能は使うときだけブラウザーが取得する。
配信時は同じモジュールの全参照に同じ版を使い、Three と Meshopt の実体を一つずつに保つ。

### WebGPUを優先して画質を切り替える

起動時に `/renderer` の `selectRenderer` へ `createWebGPU` と `createWebGL` を渡す。
前者の中だけで `three/webgpu` と `/webgpu/device` を読み込み、
`createWebGPURenderer(three, canvas, adapter, options)` を返す。
アダプターが使えない場合は元のキャンバスでWebGL2を起動する。
画質の変更は同じデバイスで行う。カメラ、物理、保存値、解像度は維持する。

```js
// アプリの保存形式を読み取った後、既存の初期化処理で呼ぶ。
const display = await import("racco-3d-engine/display");
const { quality } = display.selectInitialGraphicsQuality({ storedQuality: saved.quality });
const { resolution, touch } = display.selectInitialResolution({
  storedResolution: saved.resolution, userAgent: navigator.userAgent,
  maxTouchPoints: navigator.maxTouchPoints, coarse: matchMedia("(pointer:coarse)").matches,
  anyFine: matchMedia("(any-pointer:fine)").matches
});
const ratio = display.drawingPixelRatio({
  width, height, dpr: devicePixelRatio, resolution, touch, edgeLimit
});
```

画質は `low / medium / high / ultra` の4段階。未設定時はULTRA。解像度は
`native / 0.75 / 0.5` の文字列で、携帯端末の初期値は0.5。幅と高さは正のCSSピクセル、
`edgeLimit` は描画先の最大辺。寸法をアプリで丸める場合は `minimumPixels: 0` も指定できる。
`terrainBudgets[quality]` と `waterBudgets[quality]` は個別に使える読み取り専用の設定例。

#### 屋外、遠景、滑走跡

- `/terrain` の `terrainIndices(columns, rows, x0, z0, x1, z1, stride)` は格子の**セル数**と区画の両端を受け取る。頂点列の幅は `columns + 1`。2の累乗の間引き幅を区画に合わせ、境界だけ全頂点を残す。元の高さや衝突判定は変更しない。
- 樹木の表示サイズは `projectedDetail(out, height, depth, focalPixels, budget.trees, start, end)` で求める。`out` はループで再利用する。親の描画区間のうち `[start, split)` を遠い側、`[split, end)` を `level` に割り当てる。末段では区間全体を遠景へ渡す。
- `/webgpu/foliage` の `createFoliageBatch(T, N, {atlas, extent, capacity, staticCapacity, origin, focalPixels, shade})` が、`/webgpu/landscape` の `hemispherePair` と同じ2枚のアトラスを使用する。`extent` は高さに対する横幅・縦幅、`origin` は移動原点のVector3、`focalPixels` は描画高さ×投影行列の要素5÷2を返す関数。`shade({albedo, center, normal})` はシーンの照明を反映したTSLの色を返す。
- `scene.add(batch.mesh)` 後、毎フレーム `reset()` → 固定群の `append({x,y,z,h,rot}, layer, lo, hi, id)` → `keepPrefix()` → `begin()` → 移動群の `append` → `submit()`。固定群だけ正の不変IDを使う。中心は絶対座標、回転はラジアン。`append` が `false` なら元の立体モデルを残す。破棄は `batch.dispose()`、アトラスは呼び出し側で解放する。
- `/webgpu/tracks` の `createTrackHistory(T)` は左右の接地点を既定で64 m分保持する。`stamp(a, b)` に `{z, edges: [leftMin, leftMax, rightMin, rightMax]}` の2点を渡す。空中は書き込まない。`createTrackProfile(N, history)` は材質用のTSL関数で、XZから圧密、粗さの差、横傾斜、縁の盛り上がりを返す。画質切替時は履歴を維持し、滑走をやり直すときだけ `history.clear()` する。

#### 水中の採光、反射、粒子

- `/water` の `createApertureMap(T, {width, levels, split})` で天窓の透過量を表す正方形テクスチャを作る。`updateApertureMap(plate, pixels)` に1画素1バイトの配列か同期書き込み関数を渡す。通常はR8。軽量合成の `split: true` は中心光と半影を分離してからRG8を縮小する。両方式で `waterCoefficients` と `seabedReturn` を共有できる。
- `/src/viewport.js` の `createViewport` は `createWebGPU` と `createWebGL` の生成関数を受け取る。両方を指定する場合、後者で代替描画のモジュールを遅延取得し、渡されたキャンバスでだけWebGL2を確保できる。事前確保した `reserved` も引き続き使える。
- 水面を動かすときは、世界座標XZに対応する正方形のレンダーターゲットの赤チャンネルを天窓の代わりに使える。光の芯を32/255より明るく格納し、ミップを生成してから `sampleLight` を呼ぶ。水面、砂、粒子には同じ `apertureAt(xz, lod)` を使う。テクスチャの寿命と動的な更新番号は呼び出し側が管理する。
- `/webgpu/water-light` の `createWaterLight(T, N, {plate, size, sun, height, meanLevel, spectrumSize})` にはR8の天窓、世界単位の幅、太陽へ向かう方向ノード、天井と水面の高さ、波の解像度を渡す。`setSpectrum(displacement, normals, span, scroll)` は大波の変位と次の帯域の法線を借り、引数なしで解除する。`setShadow(light.shadow)` は平行光源の影を借りる。`sampleLight(p, ray, step, baked, allowShafts)` は `/webgpu/local-air` のサンプル内で使い、岸の材質は `shoreline(roughness, light)` が設定する `light.sunThroughRoof` を直射光に掛ける。停止中の履歴判定には `observeInputs` と波の更新番号を含める。解放時は光の所有者を先に破棄する。
- `/static-view` の `staticBounds(T, geometry, instances)` はローカル行列を持つ静止物の配列を受け取る。`createStaticView(T, source, bounds, {cacheProjection})` は視点ごとに作成し、`select(frustum, clip, camera, world, pixelScale)` の後に `packet` を描く。反射用の行範囲は作業用の行列に `cropFrustumRows(clip, bottom, rows, height)` を適用する。元のジオメトリと材質は借用する。
- `/pixel-texture` の `bufferedTexture(T, source)` は端末の再初期化に備えて共有画像をRGBA8に変換する。読み出せない場合は入力を返すので、元画像との同一性を確認して解放する。
- `/fx/soft-depth` の `bindSoftDepth(materials, camera, width, height, depth, color, distort)` をプリパス後と解除時に呼ぶ。対象は `userData.softParticle` 付きの材質。深度がない場合は解像度を1×1に戻す。シェーダーで `softResolution.x > 1.0` の時だけ深度を読み、通常のアルファは維持する。
- `/webgpu/trace` の `watchDevice(device, trace)` は診断時だけ有効にする。`snapshot()` は描画フェーズ別のパイプライン生成数とバッファ要求量などを返す。実際のVRAM使用量ではない。計測終了時に `dispose()` で元のメソッドを復元する。

## Run the demo

Use Node.js 22 or newer.

```sh
npm ci
npm run dev
```

Open the address printed by Vite. The demo shows the chosen renderer and offers a forced WebGL2 mode for comparison. It tries native WebGPU first and falls back to WebGL2 if initialization fails. The cube also has a pause control and starts paused when reduced motion is preferred.

```sh
npm test       # module imports, clock, renderer selection and real Wasm spatial queries
npm run build  # static demo in dist/
```

## Orbital currents

Choose **10,000 instances** in the starter or open `/?demo=orbits`.
The demo uses `racco-3d-engine/core` (ABI 2). `await loadCore()` fetches only
the supported binary (SIMD128 or scalar, 4 MiB fixed memory). Use
`loadCore({ simd: false })` to force scalar. Both support 64 batches and
16,384 slots. See `orbits.js` for batch movement and Three.js binding.

1. Reserve a contiguous range with `create_batch(capacity)` (-1 on failure).
   Call `spawn(batch, x, y, z, radius)` with an origin-centered local sphere.
   Store the generation ID (0 on failure). Use `destroy(id)` to remove it.
2. Begin each fixed tick with `world_step()`, then call
   `set_transform(id,x,y,z,qx,qy,qz,qw,sx,sy,sz,teleport)`. Pass true to
   reset interpolation. For bulk movement `transform_positions(batch, ...affine)`
   takes three rows of four numbers. Unchanged entities need no writes.
3. Create `const prepare = createCoreRenderPass(core)` once. Call
   `prepare(alpha, camera)` before binding sync each frame. Omit the camera
   for unculled drawing. Use identity mesh transforms. The first
   `render_count(batch)` uint32s at `render_ids(batch)` map visible rows
   to IDs. XZ queries include hidden entities and use current simulation state.
4. Detach the mesh and discard bindings before `release_batch(batch)`.
   The batch number and memory range may be reused. Old entity IDs stay invalid.

Add `&renderer=webgl2` to force WebGL2.

### Spatial queries in the v2 core

Call `query_nearby(x, z, radius, limit)` for the number of live points inside
an inclusive XZ circle across all batches. The grid rebuilds on the first
query after a step, spawn or removal. Read the first returned count entries of
`new Uint32Array(core.memory.buffer, core.neighbor_ids(), 16384)` as generation
IDs before the next query or world change. Results stop at the smaller of
the unsigned limit and 16,384, in grid order.

The binary is included. To rebuild it, install Clang and wasm-ld (tested with
LLVM 19) on PATH and run `node native/build-core.mjs`. Set CXX to select a
versioned compiler such as `clang++-19`.

For application-owned records, let one spatial core serve multiple batches.
Reserve a separate batch per index. Its coordinates are **cell units**.
Keep these proxy batches out of worlds queried in metres.

```js
const { loadCore, createSpatialIndex } = await import("racco-3d-engine/core");
const core = await runtime.enable(() => loadCore());
const index = runtime.own(createSpatialIndex({ capacity: 1024, cellSize: 2 }));
index.attach(core);
index.rebuild([{ position: { x: 101, z: 0 }, radius: .25 }]);
const hits = index.query({ x: 99, z: 0 }, { x: 103, z: 0 }, .1);
```

The default accessors read `position`, optional `previousPosition` and
`radius`. Supply `position`, `previous`, `radius` and `include` callbacks for
other layouts. Results are borrowed until the next query or rebuild.
Insertion order is stable. Set `cellOrder: true` for first common X/Z cell
order. The application still performs exact contact tests. Before attachment
or when capacity is exceeded, `rebuild` returns false and queries scan the
same bounds without dropping candidates. Dispose the index to release its
batch. Rebuilding only changes live entries and reuses their IDs.

A live renderer made with `createWebGPURenderer` reports an externally destroyed device through `onFailure` once, even when no frame is pending. Call `renderer.dispose()` to retire the owner normally without requesting recovery.

## Limits

Three.js is pinned to 0.188.0. Some WebGPU helpers use its internal APIs; check compatibility before upgrading. Initialization fallback and the module boundary are covered by tests; native rendering and hardware performance depend on the browser, GPU, and scene. No real-device performance claim is made for this standalone version.

See [third-party notices](THIRD_PARTY_NOTICES.md) for reused code and attributions. Original project code is [MIT licensed](LICENSE).

## Compressed terrain and static raycasts

Open `/?demo=terrain` to trace the height of a generated meshopt-compressed
GLB with an embedded KTX2 grid texture. Vite serves and copies the Basis
transcoder from `public/basis/`. Keep that directory beside the deployed
index page or pass a local `basisPath` ending in a slash. For custom streams
load `MeshoptDecoder` from `racco-3d-engine/decoder` on demand and await
`MeshoptDecoder.ready`. Use the host’s static presentation if Wasm is unavailable.

```js
import { createAssetLoader } from "racco-3d-engine/loaders";
import { attachStaticBVH } from "racco-3d-engine/bvh";

const loader = await createAssetLoader(renderer);
const gltf = await loader.loadGLTF(url).finally(() => loader.dispose());
const mesh = gltf.scene.getObjectByName("Terrain");
gltf.scene.updateMatrixWorld(true);
const bvh = await attachStaticBVH(mesh);
raycaster.firstHitOnly = true;
const [hit] = raycaster.intersectObject(mesh, false);
bvh.dispose();
```

Use `loader.loadKTX2(url)` for standalone textures or pass `loader.parse`
to `createMeshLibrary` for self-contained geometry templates before disposal.
Attach one BVH per static geometry. Dispose it before modifying the geometry.
The caller owns the loaded geometry, materials and textures.

## Optional Jolt physics

Open `/?demo=physics` and use **Drop again** to replace the moving bodies.
The official single-thread Jolt module and local Wasm load on first use.
The simulation runs independently of the optional spatial core.

```js
import { createJoltWorld } from "racco-3d-engine/physics";
import { createFixedStepClock } from "racco-3d-engine/timing";

const world = await createJoltWorld();
const clock = createFixedStepClock({ step: 1/120, maxCatchUp: .05 });
world.add(floor, { size: [12, .4, 12], fixed: true });
const ball = world.add(sphere, { radius: .46 });
world.add(box, { size: [1, 1, 1] });

function update(elapsedSeconds) {
  clock.advance(elapsedSeconds, world.step);
  world.sync();
  return world.raycast({ x: 0, y: 10, z: 0 }, { x: 0, y: -12, z: 0 });
}
```

Use world-space mesh transforms and full box dimensions. The second ray
argument is the displacement to the endpoint. A hit returns the nearest
`{ handle, fraction }` or null on a miss. Reset the clock and frame timestamp
on visibility changes. Call `ball.dispose()` to remove one body and
`world.dispose()` to release the remaining simulation. The caller owns the
Three.js meshes and materials.

## Optional Recast navigation

Open `/?demo=crowd` to switch destinations or reset ten agents. The gold line
shows one agent's planned path. The official wasm-compat bundle includes the
Wasm binary and loads locally on the first navigation request.

```js
import { createNavigation } from "racco-3d-engine/navigation";

const nav = await createNavigation([floor, ...walls]);
const route = nav.path(start, goal);
const agent = nav.addAgent(start);
if (agent) agent.moveTo(goal);

// In the existing fixed-step loop
clock.advance(elapsedSeconds, nav.step);
const position = agent?.position();
```

Supply static Three.js meshes with XYZ position attributes and world-space
points such as `{ x: 1, y: 0, z: 2 }`. Defaults are 32 agents, radius 0.25,
height 1 and a 0.1-unit grid. Points must be over a polygon within one unit
vertically. Missing or incomplete paths return an empty array. Invalid starts
and full crowds return null. Rejected moves return false and keep the previous
target. Use `agent.dispose()` for individual removal and `nav.dispose()` to
release all agents, the crowd and its query, and the navmesh. Source meshes
remain owned by the caller.

## Large scenes (optional imports)

- `racco-3d-engine/batches` exports `createDetailBatch({ material, maxInstances,
  maxVertices, maxIndices, nearRadius, pixelError, hysteresis })`. Add its
  `mesh` to the scene. Call `add(geometry, matrix, { reduced, error })` for an
  instance ID, then `setMatrix(id, matrix)`, `update(camera, cssHeight)` per
  frame and `remove(id)` when done. Use compatible Three BatchedMesh layouts
  and budget both shapes. LOD uses the same object-space error and thresholds
  as createRangeDetail. Batch disposal leaves source assets with the caller.
- `racco-3d-engine/assets` exports `createAssetCache({ budget, onPressure })`.
  Call `acquire(key, create, estimate?)` with a synchronous factory for a ready
  texture or geometry. Use one stable key per shared resource. Each lease
  exposes `asset` and `release()`. The cache owns disposal. Its `bytes` counts
  estimated buffer and texture bytes, excluding driver overhead. Supply a
  custom size function for other layouts. Pressure reports `{ bytes, budget }`
  after idle eviction. Cache disposal defers active assets until last release.
- `racco-3d-engine/chunks` exports `createChunkStream({ root, size, loadRadius,
  unloadRadius, load, onError })`. Call `update(worldX, worldZ)` as the viewer
  moves. Radii are integer cell counts with unloadRadius greater than loadRadius.
  Async `load(cellX, cellZ, signal)` returns `{ object, dispose }` in cell-local
  coordinates. Forward the signal to fetch and release leases in dispose.
  Call `stream.dispose()` on exit.
- `await attachStaticBVH(mesh, { worker: true, signal })` builds off-thread
  from copied buffers. Keep the geometry stable until completion. Abort or
  dispose the geometry to discard a pending result. Call the returned handle's
  `dispose()` to detach. Omit options for the original main-thread path.

### Optional range streaming

Use the existing runtime and replace its scope when the device, route or
quality changes. For example, supply application-specific functions to
load numeric data, prepare a disposable chunk and attach it to the scene.

```js
const scope = runtime.scope();
const stream = await runtime.enable(async () => {
  const { createRangeStream } = await import("racco-3d-engine/chunks");
  return createRangeStream({ load, decode, mount, downloads: 3, decodes: 1, onLate });
}, scope);
stream.update([{ id: "ridge", priority: 1, deadline: performance.now() + 500 }], ["valley"]);
```

Call `update(requests, retainIds)` as priorities change. Retention never starts
a new request. The stream owns the result of `load(id, signal)`, optional
`decode(raw, id, signal)` and synchronous `mount(content, id)` publication.
For mixed queues, pass `needsDecode(id)` to publish raw transfers directly
when it returns false. These jobs still share download slots, cancellation and
pause handling but do not wait for a decoder. The default decodes every job.
Provide `dispose()` on owned results to detach objects and release leases.
Direct cache and worker leases with only `release()` are also supported.
During `pause()`, in-flight results wait for `resume()` before publication.
Raw inputs are disposed after decode unless the decoder returns the same object.
P0 precedes P1–P4, then earlier absolute deadlines (performance clock in ms)
and insertion order. Within `lead` ms (default 100), promote background jobs
to P1. `onLate(id, delayMs)` fires once per missed deadline at update or completion.
For skiing, choose P0 for contact and nearby gates, P1 for visible terrain
and skyline, P2 for the route ahead, P3 for decoration and P4 for replay.
Promote around bends and for shadow casters in the application.

- From `/chunks`, use `createFrameQueue({ cpuMs: 1, gpuBytes: 1048576, onSample })`.
  Call `enqueue({ id, priority, deadline, signal, bytes, costMs, run })` with
  synchronous slices. Resubmitting the same ID replaces pending work. Return
  `false` to continue next frame. Split large transfers and publish only after
  the last slice. Call `tick({ slow })` once per presentation, not per simulation
  update. Slow frames defer background work. Pause and resume with visibility.
  Samples report elapsedMs, bytes, overrun, pending and late. Work is cooperative,
  so a single call cannot be preempted.
- From `/worker`, use `createChunkWorker({ create: () => new Worker(url, { type: "module" }), bytes, fallback: write })`
  inside the runtime. The worker entry calls `runChunkWorker(write)`.
  `write(input, buffer, id, signal)` fills one of two scratch buffers and returns
  metadata. Split larger jobs in the caller. Await `run(id, input, { signal })`
  within decode. Copy needed data from the returned `buffer` and `meta`, then
  call `release()` in finally. Inputs are cloned. For unavailable workers,
  use a budgeted fallback or precomputed data. Pause, release leases and await
  `drain()` before replacing the owner. Close the scope on exit.
- From `/assets`, await `cache.acquireAsync(key, signal => fetchAsset(signal),
  { signal, priority, reserve, estimate })`. Include version, LOD, quality
  and device generation in compatible CPU/GPU keys. Concurrent callers share
  one fetch, with one release per lease. Each pending key counts its largest
  live `reserve` estimate. P2–P4 requests reject with QuotaExceededError if
  the reservation or actual size would exceed budget. Retry after pressure
  falls. P0–P1 can exceed budget. Pressure includes pending reservations
  in `bytes` and reports that portion separately as `pendingBytes`. `usage()` reports
  activeBytes, idleBytes, pendingBytes and pending count.

## Quality and precompilation

Open `/?demo=pipeline`. Import `precompileScene` from
`racco-3d-engine/precompile` for a standalone warm-up. Pass
`(renderer, scene, camera, { signal })` and await settlement before disposal.
Classic WebGL uses cancellable parallel-compile polling. Native compilation
finishes before a superseded result is discarded.

If a regular scene pass already submits its inactive geometry, use
`const variantsFor = createVariantManifest(renderer)` from `/precompile`.
Get `const ready = variantsFor(sceneOwner, layoutRevision)` before the pass.
Include dormant draws when `!ready.has(passName)`, then call `ready.add(passName)`
only on success. Change the owner object on a rebuild and the revision on
a target layout change. A different GPU device starts empty. This records
submission only. Use `waitForPresentation` for the presentation boundary.

For a covered scene replacement on the same r188 WebGPU renderer, take
`const lease = renderer.racco?.beginHandoff?.()` before dropping old meshes.
Call `lease?.dispose()` after the replacement's first submission, including
failure, or give it to `createMaterialHandoff().retire` with the outgoing
resources. It borrows compiled vertex, fragment and render pipelines across
one handoff. Geometry, bindings and textures still follow their owners. It
does not pin compute pipelines. Starting another handoff or disposing the
renderer also releases the lease. Other backends may return no lease.

For WebGPU first-frame passes, `await compileTargets(renderer, passes, { signal, current })`
from the same entry point before drawing. Each pass supplies `{ name, scene, camera, target, mrt }`.
Use the actual objects and attachments, including `target: null` for the screen.
A `QuadMesh` can provide its own camera. Optional `bind(defer)` registers temporary
state changes with `defer(restore)`. Keep the renderer exclusive until completion.
Three compiles pipelines concurrently within a pass. Attachments change in order.
The result includes wall time per pass in `elapsedMs`. Use `prepareVariants` for
dormant variants requiring a one-pixel draw on an offscreen target, the screen (`target: null`), or a compute step.
Its synchronous `beforeSubmit()` hook can restore all instances after compiling a
representative subset. Cleanup registered in `bind(defer)` also runs on hook failure.
`submitProbe(renderer, target, draw)` also permits a standalone synchronous draw
on a borrowed offscreen target. For the actual presentation pass use
`submitProbe(renderer, null, () => renderer.render(scene, camera))` while the
loading screen still covers the canvas. Both paths disable automatic clears and
restrict drawing to a 1×1 scissor in renderer units. Do not clear explicitly or
change the scissor in the callback. The probe restores attachments, scissor and
automatic clears on return or throw. It does not restore overwritten pixels.

```js
import { createRenderPipeline } from "racco-3d-engine/pipeline";
const pipeline = createRenderPipeline(renderer, scene, camera, {
  environment: equirectangularSky, csm: { light: sun, cascades: 3, maxFar: 80 }
});
await pipeline.prepare("ultra");
pipeline.render();
await pipeline.dispose();
```

Use a directional sun already in the scene. Omit either option if unneeded.
Ultra selects AgX, the supplied IBL sky, emissive MRT bloom and FXAA.
Override individual defaults with `agx`, `ibl`, `bloom` or `fxaa` booleans.
Pause draws while awaiting `prepare("standard")` or a quality switch.
RenderPipeline and CSMShadowNode require Three's WebGPURenderer with a
WebGPU or WebGL2 backend. Classic WebGLRenderer keeps direct output, IBL,
tone mapping and conventional shadows. HDR effects require float targets.

## Characters, navigation and animation

Open `/?demo=gameplay`. With `createJoltWorld({ gameplay: true })` use
`addCharacter(mesh, { radius, height })` for a centered capsule, then
`move(vx, vz)`, `jump(speed)` and `grounded`. Call `world.join(a, b)` for
a fixed joint or supply `{ type: "hinge", point, axis }` in world space.
`world.addSensor(mesh, shape, callback)` reports `{ type, sensor, other }`
on enter and exit after a step. Dispose handles individually or release the world.

Use `bakeNavigation(meshes, { tileSize: 40 })` from
`racco-3d-engine/navigation/bake` during authoring. Save the returned bytes.
The repository's `node examples/bake-navigation.mjs` regenerates the sample.
Pass a trusted Uint8Array from that same version to `createNavigation` to
skip generators. `removeTile(x, y, layer)` returns bytes for `addTile(bytes)`.
Agents on remaining tiles replan. Agents on removed ground are retired and
return null from position(). Recreate them on valid ground.

`createAnimatedInstances(renderer, source, clips, count, { fps: 24 })` from
`racco-3d-engine/animation` bakes a dedicated SkinnedMesh with child bones
and one standard material. Attach `mesh`, call `setMatrixAt(i, matrix)` and
`setPose(i, clipIndex, seconds)`, then `dispose()` on exit. Classic renderers
and oversized palettes use cloned actors with AnimationMixer.

## Flipbooks

Open `/?demo=vfx`. The example uses original art in the
[TsubuNova Atlas.json v1 format](https://github.com/HarukiExplorer/tsubunova/blob/d2433204d9d9061402192c18422d5f827c7bf258/lib/flipbook.mjs).
Use the exported atlas with straight alpha and top-left UVs. Project files
and editor runtimes are outside the player.

```js
import { loadFlipbook } from "racco-3d-engine/vfx";
const fx = await loadFlipbook(renderer, "./vfx/Atlas.json", {
  capacity: 64, blend: "additive", fadeOut: .12
});
scene.add(fx.mesh);
const id = fx.play({ x: 0, y: 1, z: 0, color: 0xffaa33, emission: 2, scale: 1.5 });
fx.update(elapsedSeconds, camera);
```

For a regular sheet pass the image URL and `grid: { cols: 4, rows: 4, fps: 16 }`.
Use `image: "./Atlas.ktx2"` relative to the manifest to override a PNG.
Options include `loop`, `fadeIn`, `fadeOut` in seconds and normal/additive
blending. Call update once per draw. Full pools return 0. Stop early via
`stop(id)`. Dispose borrowed `createFlipbook(renderer, atlas, sheet, options)`
pools before disposing the loader-owned pool and its texture.

## Procedural FX

Run `npm run dev` and open `/?demo=fx` in the engine repository. Drag to
orbit, scroll to zoom, or use `/?demo=fx&effect=starglow&renderer=webgl2` to
open a study directly. Sound Keys starts local test tones on **Play tones**.
These original, procedural effects use geometry, TSL and Web Audio. They
require no external player, sprite atlas or remote service.

### Connect to the existing runtime

Use the starter above. For a view that uses TSL, replace its `createWebGL`
callback with the following so the same nodes run on both backends. The
classic `WebGLRenderer` cannot evaluate them.

```js
async function createWebGL(canvas) {
  const { WebGPURenderer } = await import("three/webgpu");
  const gl = new WebGPURenderer({ canvas, forceWebGL: true });
  await gl.init();
  return gl;
}
```

Acquire only the effects used by this scene. For example, this burst uses
GPU flight with CPU contact and child emission events. It reuses a bounded
pool and limits auxiliary particles to one generation.

```js
const owner = runtime.scope();
const sparks = await runtime.enable(async () => {
  const { createParticular } = await import("racco-3d-engine/fx/particular");
  return createParticular({
    scene, quality: "high", shape: "cone", rate: 0, floor: -1,
    colors: [0xffffff, 0x83eaff, 0x195aff], intensity: 2,
    turbulence: { strength: .14, fadeIn: .2 }, aux: { onCollision: 3 }
  });
}, owner);
sparks.emit(120);

// Call once before drawing, with elapsed seconds from the app clock.
function updateFX(dt) {
  sparks.update(dt, camera);
}

// Stop calling updateFX, then call owner.dispose() on scene exit.
```

All factories take one options object. Select `quality` at creation
(`low`, `medium`, `high` by default, or `ultra`). Density, subdivisions,
sample counts or FFT size scale by effect. Replace the scope on a device
or quality change. The effects never start a render loop. Geometry effects
attach `.object` to the supplied `scene`. Omit the scene to parent it
yourself. Update exposed uniforms such as `sparks.intensity.value` in
place. Do not dispose shared light, texture, source, audio or pass inputs
with the effect. Each handle supports repeated `dispose()`.

### Combat FX (2.1)

Open `/?demo=fx&effect=plasma&quality=ultra` for the combat studies.
Enable only what the view uses. With an existing runtime, scene and camera
using the TSL renderer above, this launches a cosmetic round.

```js
const effects = runtime.scope();
const plasma = await runtime.enable(async () => {
  const { createPlasma } = await import("racco-3d-engine/fx/plasma");
  return createPlasma({ scene, camera, quality: "ultra", capacity: 64 });
}, effects);
const shot = plasma.emit({
  preset: "dark-lightning", position: [-3, 0, 0], velocity: [3, 0, 0],
  radius: .35, life: 2, color: 0x8620ff, intensity: 1.5,
  turbulence: 1.2, trail: true
});
// In the existing frame loop, after camera.updateMatrixWorld(), before rendering
plasma.update(dtSeconds);
// On exit or quality change, call effects.dispose().
```

Positions use world units and velocities use units per second. Both volley
factories accept arrays or Vector3s and copy them on emission. A full pool
returns null. Call `shot?.stop()` to end a flight early. Pass
`clearance: true` for first-person shots or set `clearance: {start: 1.6, end: 3.6}`.
The fade uses the smaller distance from origin and eye. Supply `reducedMotion`
to suppress secondary motion. The simulation retains all hit decisions.

For applications that already simulate shots, create a `createPlasmaBatch`
inside the renderer scope. Call the optional `batch.reserve(elements)`
with the numeric `element` values of the known presets before compiling the
opening view. Reserved emitters do not advance or make a visible shot. The
application can submit the hidden paths and wakes with zero draw ranges
under cover. On each logical shot's retirement, call `batch.release(record)`
before discarding its record. Samples are cleared on reuse and the pool
cannot grow beyond batch capacity. Each colour shares one path texture even
when several rounds are visible. The batch retains no gameplay entities.

| Import under `racco-3d-engine/fx/` | Entry and controls |
| --- | --- |
| plasma | createPlasma, presets pressure, fire, storm, blade, gold, void, dark-lightning |
| fluid | createFluid, same emit/update interface, presets bubble, rainbow, goldBubble, tide, sea. Charge ranges from 0 to 1 |
| presets | plasmaPresets and fluidPresets, data only |
| projectile | shotReveal(position, origin, eye, start, end) and shotRadius(radius, travel, reveal) |
| trail | createTrail({scene,camera,source,color,radius}) follows a mutable Vector3 |
| beam | createBeam({scene,camera,from,to,radius,hue,twist,waterY}) reads two Vector3s. Set ray.live to false to telegraph. Omit waterY for an airborne beam |
| impact | createImpact({scene,camera}). Call emit({position,from,radius,color}) with Vector3s. Omit from for immediate detonation |
| aura | createAura({scene,source,kind,color,radius,period}) follows a Vector3. Choose charge, awaken, block or unlock |
| environment | createTides({scene,onWake}) uses the XZ plane at y=0. Call emit(kind,position,color,{end,contact,follow,water}). See tidePresets for 13 event names. onWake(water,event,position) bridges into the host water simulation |
| rainbow | createRainbow({scene,camera,colors}). Call draw(seconds,origin,left,right,forward,progress,reduced) with Vector3 anchors and up to 14 progress values from 0 to 1 |
| flow, surface | createFlow and makeSurface expose the shared ribbon and water strand batches for custom choreography |

Call update(dtSeconds) once per frame except for explicitly drawn batches and rainbow.
The host owns input vectors, scene, camera and water. Dispose the scope on exit.
For authoritative shots use createPlasmaBatch(scene,capacity,camera) or
createWaterFlight(scene,capacity,clockUniform). Call reset(), begin(elapsedSeconds,
reducedMotion), add(packet, history, radius, elapsedSeconds, travel, reducedMotion)
per visible shot, then flush() once. Keep one history object with a numeric seed
per flight. Packets use position and velocity Vector3s, plus the fields of the
chosen preset. The fluid batch borrows your clock uniform. Advance it yourself
or supply dtSeconds as the third begin argument. Optionally call
`water.prepare("bubble")`, `water.prepare("tide")` or `water.prepare("sea")`
before an existing warm-up frame. This creates the requested empty batch
once, without emitting a shot, changing the clock or rendering a frame.
For a gold film, use `preset: "goldBubble"` with `createFluid`, or
`{ element: "bubble", goldFilm: true }` in a water batch. The gold and
rainbow flags are independent. No material edits or second draw are needed.
Other batches remain lazy. See examples/fx-combat.js for live studies using
the high-level interface.


### Public modules

Append the exact name to `racco-3d-engine/fx/`. Angles use radians,
durations use seconds and dimensions use scene units. Numeric curves and
`colors` arrays are evenly spaced from start to end. For emission use
`blend: "additive"` or `"normal"`. For translucent HDR highlights keep the
scene linear until the final output transform.

| Name | Factory | Main options and live controls |
| --- | --- | --- |
| `particular` | `createParticular` | `shape` point/box/sphere/ring/cone, `rate`, `capacity`, `direction`, `spread`, `speed`, `speedRandom`, `inherit`, `life`, `size`, `opacity`, `gravity`, `wind`, `drag`, `floor`, `bounce`, `turbulence` (strength, frequency, speed, fadeIn), `aux` (interval, onCollision). Move `.emitter` and `.velocity` or call `.emit(count, positionVector, velocityVector)`. |
| `form` | `createForm` | `shape` box/sphere/hex, `dimensions`, `density` as XYZ, `disperse`, `twist`, `displacement`, `sizeNoise`, `opacityNoise`, `edge`, `forces`, optional `image` texture (red channel), `.audio.value`. |
| `mir` | `createMir` | `shape` plane/cylinder/sphere, `segments: [x,y]`, `amplitude`, `ridge`, `mode` fill/wireframe/points, `flat`, `fresnel`, `environment`, `reflection`, scene `fog`. Add lights for lit surfaces. |
| `tao` | `createTao` | `points`, `section` ribbon/tube/polygon/spheres, `sides`, `thickness`, `taper`, `displacement`, `map`, `uvSpeed`, `fresnel`, `repeat`. |
| `stroke3d` | `createStroke3D` | Camera-facing path with `points`, `start`, `end`, `offset`, `loop`, `speed`, `thickness`, `feather`, `tail`, `head` or a custom `taper`, `repeat`. |
| `geo` | `createGeo` | `source` mesh or geometry, `mode` linear/grid/radial/sphere, `count`, `grid`, `spacing`, `radius`, `increment`, `jitter`, `lookAt` point or object, `displacement`, `scaleNoise`, `scaleForce`, `forces`. |
| `starglow` | `createStarglow` | `mode` post/local, `threshold`, `length`, `rotation`, `shimmer`, `colors`, `directions` (1–8 evenly spaced length multipliers, 0 disables a ray). Local mode uses a 3D core and tapered beams. |
| `shine` | `createShine` | `source` as top-left UV [u,v], world XYZ or Object3D, `length`, `threshold`, `shimmer`, `colors` from shadow to highlight, `blend` additive/screen. |
| `lux` | `createLux` | `light` PointLight or SpotLight, `reach`, `falloff`, `feather`, `noise`, `frequency`, `speed`, `depthFade`. The first opaque depth limits the light volume. |
| `soundKeys` | `createSoundKeys` | Existing `source` AudioNode or connected `analyser`, optional `fftSize`, 1–3 `bands`. Call `.reset()` to clear triggers and accumulators. |
| `echospace` | `createEchospace` | `source` mesh or group, `delay`, `count`, `sampleRate`, local `position`, `rotation`, `scale`, `opacity`, `jitter`. Child layouts are captured once. Call `.reset()` after teleporting the parent. |
| `horizon` | `createHorizon` | Perspective sky with `panorama` equirectangular texture or `zenith`, `horizon`, `ground`, `height`, `softness`, `sunDirection`, `sunSize`, `halo`, `azimuth`, `exposure`, `saturation`. Supply a second sky as `dusk` and animate `.blend.value` from 0 to 1. |

- **Fields** use `frequency`, `octaves`, XYZ `scroll` and `speed`. Form and
  Geo accept `forces: [{ position: [0,0,0], radius: 1, feather: .7, strength: 1 }]`.
  Negative strengths attract. Animate `.forces[i].position.value` in local space.
- **Paths** take at least two XYZ points, three for a loop. Use `.setPath(points)`
  or `.pushPoint(point)` for live trails. Trim with `.start.value`, `.end.value`
  and `.offset.value` in 0–1. `repeat` accepts `count`, `position`, `rotation`,
  `scale`, `timeOffset` and `decay`.
- **Optics** take `{ renderer, scene, camera }`. Call `.update(dt)` after moving
  the camera and lights, then `.render()` as the only final draw. For a shared
  TSL graph, pass an existing `scenePass` from `pass(scene, camera)` and optionally
  the preceding RGBA node as `base`. Use `.outputNode` in the app's single
  `RenderPipeline`. The app owns that pass and pipeline. Local Starglow is a
  geometry effect. WebGL2 without float color targets uses LDR for owned passes.
- **Audio** taps an existing signal without starting playback. Each band takes
  `{ hz: [30, 200], threshold: .12, falloff: "exponential", decay: .22, mode: "instant", range: [0, 1] }`.
  Falloff supports none/linear/exponential. Integrate accumulates up to 1
  before range mapping, trigger fires on rising edges. Use lower-case mode
  names. Read the reused output array once per frame, e.g.
  `form.audio.value = keys.update(dt)[0]`, before updating visuals.

## Packed transforms and workers

Open `/?demo=transfer`. The main-thread matrix path stays the default.
A packed core provides `render_trs` in place of `render_matrices`. Keep using
the same ABI 2 fixed ticks, frustum pass and visible ID indices.

```js
import { loadCore, createCoreRenderPass } from "racco-3d-engine/core";
import { createTRSBatch, trsView } from "racco-3d-engine/trs";
const core = await loadCore({ packed: true });
const id = core.create_batch(512);
core.spawn(id, 0, 0, 0, 1);
const batch = createTRSBatch(geometry, { color: 0x42d6b4 }, trsView(core, id));
scene.add(batch.mesh);
const prepare = createCoreRenderPass(core);
prepare(1, camera);
batch.sync(core.render_count(id));
```

Use a TSL renderer. Each little-endian instance has float32 XYZ at byte 0,
snorm16 XYZW at 12 and float32 scale XYZ at 20. The vertex stage normalizes
the quaternion, uses inverse scale for normals and shares position with the
shadow pass. Dispose the batch before releasing the Wasm range.

For a module worker use `racco-3d-engine/worker` in both files. See
`examples/transfer.worker.js` and `transfer.js` for the complete Jolt example.
The worker calls `runSimulationWorker(async initial => ({ step, write }))`.
Implement `step(dt, input)` and `write(buffer, alpha)` returning the visible
count. Copy the active rows into the provided buffer. Never transfer Wasm memory.

```js
import { createWorkerSimulation } from "racco-3d-engine/worker";
const batch = createTRSBatch(geometry, {}, 512);
const worker = new Worker(new URL("./simulation.js", import.meta.url), { type: "module" });
const simulation = await createWorkerSimulation(worker, {
  bytes: 512*32, initial: 512,
  onFrame(buffer, count) { batch.sync(count, buffer); }
});
simulation.advance(elapsedSeconds, input);
```

Only the latest input and bounded elapsed time are pending. The buffer
returns to the worker when onFrame settles. If both buffers are held,
simulation continues without new snapshots. No shared memory or cross-origin
isolation headers are required. Use `pause()` and `resume()` on visibility
changes. Call `simulation.dispose()` to terminate its dedicated worker and
`batch.dispose()` to release GPU objects. Start a fresh pair for a new world.

### 戦闘FXの画質設計と参考資料

色と攻撃タイミングはゲームが決め、共通FXは表示だけを担当する。以下は設計の参考にした公開資料と、各モジュールでの使い方。

- **beam / flow**　[Three.js の線の被覆処理](https://github.com/mrdoob/three.js/blob/r188/src/materials/nodes/Line2NodeMaterial.js)と[Godot の軌跡分割](https://github.com/godotengine/godot-docs/blob/master/tutorials/3d/particles/trails.rst)を参照。芯は直線に保ち、螺旋は長さと巻き数で細分化する。画面上で細くなる光は微分幅でなじませる。固定更新の場合は描画用の両端を補間して渡す。
- **trail / impact**　[Three.js の曲線補間](https://github.com/mrdoob/three.js/blob/r188/src/extras/curves/CatmullRomCurve3.js)を参考に、履歴の間を接線付きで補う。着弾では閃光と飛沫の減衰を分ける。
- **fluid / plasma**　[薄膜干渉](https://github.com/mrdoob/three.js/blob/r188/src/renderers/shaders/ShaderChunk/iridescence_fragment.glsl.js)を視線角と膜厚による色の近似に利用。[乱流の細かさと負荷](https://github.com/Unity-Technologies/Graphics/blob/master/Packages/com.unity.visualeffectgraph/Documentation~/Block-Turbulence.md)を踏まえ、プラズマの細部は遠方で弱める。
- **surface / environment / aura / rainbow**　[水面の視線依存反射](https://github.com/mrdoob/three.js/blob/r188/examples/jsm/objects/WaterMesh.js)と[Filament の局所光減衰](https://github.com/google/filament/blob/main/shaders/src/surface_light_punctual.fs)を参考に、水際の光沢を視線に合わせ、光量や虹色の変化を連続させる。

### Combat accents

- `fx/beam.beamAccents(flow, sparks, ray, id, age, previousAge, chargeSeconds, hue, waterY)` takes a ray with endpoints, radius and life. Use negative age for gathering and keep sampling for 0.42 s after release ends. Budget 450 flow points per ray. Pass a shared Particular pool with zero rate. Its `launch(position, velocity)` copies vectors and returns false when full. Call update once after all births.
- `fx/impact.drawApproach` continues a falling path backwards during its warning. `fx/flow.streak` draws a tapered decorative trail. Neither adds collision or timing events.
- `fx/impulse.createImpulse()` accepts trigger(strength, seconds, direction, distance, reach), update(dt), sample(vector), reset() and dispose(). Apply its local displacement only for rendering and restore the camera afterwards. Reset on pause, reduced motion and scene changes.

### 演出の選び方と再利用

FX Studio の `/?demo=fx&effect=chargedBeam&quality=ultra` で確認できる。
末尾の effect を `sky`、`spray`、`charms`、`impact`、`rainbow` に変える。
各モジュールは `racco-3d-engine/fx/` 以下の独立した入口。数値は秒とワールド単位。

| 表現したいこと | 選ぶ機能 | 組み合わせ方 |
| --- | --- | --- |
| 狙いを知らせてから大技を放つ | chargedBeam の helix、breaker、lance | 順に螺旋、幅広い波面、短い貫通光。発射時だけ onRelease からカメラに衝撃を渡す |
| 攻撃範囲の外にも迫力を出す | sky の createSkyTrails | play("rain") で降下、"helix" で旋回、"converge" で収束。skyPatterns に全13種。上空だけに描き、当たり判定には使わない |
| 落下と着弾をひと続きにする | impact の createImpact | emit に impactPresets.meteor と from、position を渡す。approach 秒の高空予告、flight 秒の落下後に onImpact が一度発火。即時の水しぶきは splash、結晶は crystal |
| 照準、飛沫、雪面を描き分ける | spray の createSpray | focus はローカルXY面から中心へ、foam は泡、powder は移動速度を引き継ぐ雪煙。burst(48) で放出。diamondDust は持続型で emitter を追従。discharge は launch(position,velocity) 用 |
| キャラクターに固有の動きを付ける | charms の createCharms | parent、camera、map と pattern を指定。crown は上、wall は下、orbit は周回。charmPatterns に全13種。offset は親の原点からの高さ等、scale は全体倍率。親が回ってもカメラ向き。絵柄は作品から借りる |
| 支援が順に届く | rainbow の advanceSupport | Float32Array(14) と経過秒を渡し、戻った新規到達数で効果音を鳴らす。同じ配列を draw の flights に渡す。waveSize、interval、flight、gap で調整 |

`fx/recipes` は描画に依存しない設定集。beamPresets、particlePresets、impactPresets の各項目をスプレッドして調整できる。
既存の `fx/presets` は弾用。ロード時には使う機能だけを以下のように有効にする。

```js
const scope = runtime.scope();
const beam = await runtime.enable(async () => {
  const {createChargedBeam} = await import("racco-3d-engine/fx/chargedBeam");
  return createChargedBeam({
    scene, camera, from: muzzle, to: target, preset: "helix",
    quality: "ultra", waterY: 0, reducedMotion,
    onRelease: strength => impulse.trigger(strength, .24)
  });
}, scope);
beam.play(); // 使用中の再発動は false
// 描画ループで毎フレーム1回
beam.update(dtSeconds);
// 終了・デバイス交換時
scope.dispose();
```

muzzle と target は既存の Vector3。impulse は別途所有する createImpulse() の戻り値。
揺らさない場合は onRelease を省く。水面がない場合は waterY を省く。
ゲーム側で射線と発射時刻が確定している場合は既存の drawBeam と beamAccents に
その状態を直接渡す。二重に発射しない。sky は origin（発射側）と aim（視点側）を借用し、
ceiling 以下に光跡を置く。beam、sky は play 後、spray、charms は生成後に update(dtSeconds)。
画質や reducedMotion の変更はスコープを交換する。UI・顔・照準を避け、強い明滅は短くする。

### Aquatic FX

Open `/?demo=fx&effect=aquatic`. Inside the existing runtime's enable factory,
import `createAquatic` from `racco-3d-engine/fx/aquatic` and return
`createAquatic({scene,camera,quality,reducedMotion})`. Call
`fx.emit("finWake", {position,velocity,strength:1,count:12})` with world Vector3s
at the fin, then `fx.update(dtSeconds)` once per frame. Use surfaceSplash and
waterGlint at a wave contact, microBubble below it, sandPuff at the bed and
bioluminescence at night. For continuous snow use aquaticPresets.marineSnow
from /fx/recipes with createParticular and a low rate. Hide fx.object during
auxiliary passes. reset() releases the lazy pools. Dispose the owner on exit.

### Optional WebGPU frame diagnostics and culling

Import `createQueueTimer` and `createVisibilityHints` from
`racco-3d-engine/webgpu/frame` only on native WebGPU. Own both objects in
the renderer scope. The timer requires the optional timestamp-query feature
and reports an interval in milliseconds including queue waits. Never add it
to CPU time. Register immutable Three.js Box3 arrays per course. Submit camera
and shadow frusta with their shared world origin. Each returned Uint32 entry
packs one-based candidate plane indices in the low and high nibbles. Zero
means unknown. Always check the current plane before rejecting a box, then
use normal CPU frustum tests for remaining instances. Small or overflowing
batches can use the original CPU path. No render step awaits GPU results.

### Frame and pass tracing

長いフレームを調べるには、診断時のみ `runtime.enable` 内で `racco-3d-engine/readiness` を読み込む。
`const log = createStallTrace(80)` で直近80件を保持し、`log.record("ready")` で節目を記録する。
毎描画の直後に `log.frame(startMs, submitMs, () => ({ stage }))` を呼ぶ。更新前と描画送信前の
`performance.now()` を渡すと、開始間隔または処理時間が100 ms以上のときだけ詳細を記録する。
`log.snapshot()` はイベント配列を返す。

パス単位で調べる場合は、初期化済みのレンダラーとその子スコープ `owner` を使う。
以下は既存の描画ループから `draw` を呼ぶ例。計測なしでも `plan.run()` だけで順に実行できる。

```js
const plan = await runtime.enable(async () => {
  const { createPassPlan } = await import("racco-3d-engine/webgpu/pass-plan");
  return createPassPlan({}, [{ name: "scene", run: () => renderer.render(scene, camera) }]);
}, owner);

let trace, timer;
if (diagnostics && renderer.backend?.isWebGPUBackend) {
  timer = await runtime.enable(async () => {
    const { createPresentationTrace, attachPassTrace } = await import("racco-3d-engine/webgpu/trace");
    trace = createPresentationTrace();
    return attachPassTrace(renderer.backend, trace);
  }, owner);
}

function draw(phase, distance) {
  trace?.begin(phase, distance);
  timer?.begin();
  try { plan.run(timer); }
  finally { timer?.end(); trace?.end(); }
}
```

`plan.run` に渡すのは `pass(name)` を持つタイマー。結果は `trace.snapshot().frames` で確認する。
GPU時間は非同期で届き、タイムスタンプ非対応時や未取得時のパス時間は `null` になる。
リソースを指定する場合は `{ format, size, usage, alpha, lifetime, target }` と各パスの
`reads`・`writes` を宣言する。`owner.dispose()` で計測フックを解除し、プランが第3引数の
`{ allocate }` で作成した `scratch` だけを破棄する。`external` と `history` は貸し手が解放する。

既存の `createFrameTrace` はルートと `/readiness` では `createStallTrace`、
`/webgpu/trace` では `createPresentationTrace` の別名として利用できる。

### Screen-space optics

Import `hdrPyramid` and `contactBands` from `racco-3d-engine/webgpu/optics` inside a renderer feature. Pass the Three.js TSL namespace as the first argument. The graph borrows all resources. Supply `hdrPyramid` with a linear HDR source target, an emissive RGB node, full viewport size and threshold nodes, and pairs of distinct, bilinear HDR targets starting at half resolution and halving per level. The supplied `pass(target, rgb)` callback must preserve order. Three levels produce five draws and return glow and diffraction nodes. Evaluate diffraction at reduced resolution. For contact bands supply positive linear view depth via `depthAt(uv)`, the full viewport size node and a projected radius scale. The two channels measure local and broad occlusion. No module-owned render loop or history is required.

With RGBA scratch levels, set `localLight: true` to return a spatial light guide in the same fetch as glow. The scheduler must accept `pass(target, rgba, true)` and preserve alpha. The guide filters scene luminance compressed as L/(1+L) before thresholding or adding emissive effects. Compare it with the same transform of the source to adjust local contrast. No extra target or pass is required.

For perspective cameras, `depthHistory(N, {current, previous, expectedDepth, depth, minColor, maxColor, weight})` returns RGBA for a floating-point history pair. Provide current RGB, reprojected prior RGBA, previous and current positive eye-space distances (in the same units), RGB neighbourhood bounds and a history weight. Set the weight to zero on cuts, resets and invalid reprojections. Alpha stores distance, so keep coverage separately.

### Optional WebGPU history and contact lighting

Load these subpaths with `runtime.enable` in the scope owning the renderer. Both return TSL graphs, borrow all textures and add no render loop. The caller owns and disposes materials, history targets and scratch buffers.

- `createTemporalSequence(maxGapSeconds = .1)` in `webgpu/temporal` serves one view. Use the boolean from `begin(seconds, scope, active)` for colour, motion vectors and optical history. Supply the same stable scope while the view is continuous. `delta` is zero after cuts, clock rollback or inactive frames. Call `commit()` only after successful submission. A failed frame breaks continuity. Call `reset()` on resize or camera cut and create a new sequence for a new device. To clear the GPU exposure state, call `meter.adapt(renderer, 0, true)` after collection on the first discontinuous frame. The existing two-argument call still adapts normally.
- `webgpu/temporal` exports `hdrHistory(N, options)`. Supply the linear HDR texture node `source`, current sample UV `coord` including jitter correction, full pixel `size`, reconstructed `current` RGB, reprojected `previous` RGBA, axial `expectedDepth` and `depth`, and normalized nodes for `weight`, `speed` and `reactive`. Set weight to zero on invalid reprojection. Advance history and transforms together after a successful frame. Alpha magnitude is depth in metres. Negative values reject reactive history. Set `exposureRatio` only for pre-exposed inputs. The default compressed YCoCg filter uses nine neighbours. Choose `five` for a cross or `catmull` for cubic current reconstruction at graph creation.
- `webgpu/occlusion` exports `receiverField(N,{history,size,focal,valid,mode,contact})` for a half-size linear RGBA target. Pass the previous history texture node, full pixel dimensions, positive perspective projection scales and a validity node. Choose `bands`, `gtao` or `material` (no indirect estimate). Pass `sample => sunContact(N,sample,light)` for optional rays using the unit direction toward the key in the history camera's view space.
- Read it with `receiveField(N,{map,previousClip,normal,view})` using the borrowed texture, previous clip position, unit view-space normal and direction to the camera. Red is indirect loss. Green is lost key visibility. Combine each with the corresponding existing visibility using minimum transmittance. For short analytic casters use `segmentContact(N,point,light,a,b,radius)` with TSL nodes in a common metric frame. Keep emissive, local lights and transparent signals independent. Finish all receivers before reusing this target.

### Optional landscape data (WebGPU)

Import `racco-3d-engine/webgpu/landscape` inside `runtime.enable`. It has no asset loaders, scene ownership or default passes. The caller prepares the data and registers the resulting materials for precompilation in its own renderer scope.

- `horizonVisibility(N, light, elevation, bearings?, halfAngle?)` takes a unit world direction towards the light. Elevations are in UNORM quarter turns. Supply a single key elevation for a fixed bearing, or two vec4s for eight bearings in 45° steps from +X toward +Z. The default half-angle is 0.5°. Apply visibility to direct lighting only.
- `projectedLod(distance, height, focalPixels, crossoverPixels, transitionWidth)` returns the near fraction. Use positive lengths in one unit and a positive crossover in physical pixels. Compute focal pixels as half the buffer height times the vertical projection scale. Use the same threshold for both intervals of a complementary screen mask.
- `hemispherePair(N, atlas, view)` takes an atlas descriptor with `color`, `surface`, `cols`, `rows`, `stacks`, `tile` (pixel width and height) and `levels`. Supply two linear textures with independently filtered and padded tiles. The first holds premultiplied RGB and coverage. The second holds coverage-weighted object normals encoded into [0,1] and front depth, increasing toward the eye. Capture columns start at +Z toward +X, rows go from the equator to the pole, and stacks run vertically. Pass per-instance TSL nodes `direction` (normalized toward the camera), `rotation` (radians about Y), `stack` (zero-based), `projectedHeight` (pixels) and interpolated `uv`. The result contains unassociated albedo, coverage and an object-space normal. Rotate normals into the lighting frame and apply the same atmospheric model as the solid geometry. Dispose both borrowed textures with the owning view.

### Linear light and atmosphere (experimental WebGPU subpaths)

Keep the application renderer, its runtime and the course resource scope. None of these features creates a clock, reads GPU results or owns the caller's lights, materials, camera or targets.

- `webgpu/output` supplies scalar `linearToSrgb`, `srgbToLinear` and RGB TSL `encodeSrgb(N,rgb,writerEncodes)`, `decodeSrgb(N,rgb)`. Use one transfer per boundary. Mark color textures sRGB, leave data linear, and omit the manual decode for hardware-decoded samples.
- `webgpu/lighting` exposes `separateLighting(material,{key,transmission,visibility,irradiance,backscatter,keyResponse})` for r188 standard node materials. Apply it before compilation. Fold visibility into the received shadow node on shadow receivers. Transmission affects only the key light. Optional diffuse irradiance replaces hemisphere and environment diffuse before AO. Specular PMREM, local lamps and emission remain independent. Optional `backscatter(lightDirection)` returns a view-space thin-sheet diffuse BRDF (including tint and normalization). It is evaluated only for the shadowed key, before tonemapping.
- Experimental `webgpu/surface` is opt-in through the same runtime. `reorientDetail(N,base,detail)` composes positive-Z unit tangent normals. Apply `detailFilter(N,tangentNormal[,varianceLimit])` to each perceptual roughness in uniform fragment flow before Three adds geometric roughness. `layeredDielectric(N,{broad,smooth,coverage,scatter,glint})` returns a `keyResponse` for a non-metal physical material without clearcoat or sheen. Supply the same filtered broad node as material roughness, 0–1 coverage and diffuse redistribution, and optionally a linear BRDF callback of the view-space light direction. The key hook replaces optional backscatter and receives shadowed radiance and a function for evaluating the original BRDF into separate direct accumulators. Other lights and indirect terms are unchanged. No extra pass, textures, or history. Warm the material before first use and dispose it in its owner scope.
- `webgpu/irradiance` exposes `createIrradianceKeys(T,N,keys)`. Supply sorted unit progress keys with `at` and `radiance(direction,out)` writing linear RGB into a Vector3. Prepare once, call `update(progress)` before scene rendering, and sample `at(worldNormal)` for incident flux. Nine coefficients interpolate without new material variants. The coefficient buffer is shared for a render. Update it before drawing a view.
- Load `webgpu/atmosphere` inside `runtime.enable`. Return `createAtmosphere(T,N,state,options)` from the factory, owned by the current view scope. State holds TSL nodes for unit `sun`, metre-space `eye`, linear `irradiance`, `horizon`, `zenith`, `dark` in [0,1], plus the caller's weather values. Supply fixed RGB Rayleigh and ozone extinction and scalar Mie in inverse metres. Replace the feature on medium changes.
- Call `update(renderer,sunY,heightM,dark,power)` before dependent draws, including the covered first frame. It prepares linear half-float transmittance (256×64), multiple scattering (32²), then sky (192×108). After warm-up only sky refreshes, at 0.25° elevation, 80 m, 0.01 darkness or 0.04 intensity changes. Read the table descriptors from `tables`. Use `skyAt(direction)` and `airAt(worldDelta,screenUV)`. An optional `gridCamera` plus conservative TSL `gridFar` adds a 32³ view grid. Schedule `grid.draw(renderer)` after sky and before geometry. The next pass binds its own target.
- `segment(N,extinction,scattering,radiance,metres)` returns RGB `{S,T}`. `composeAir(front,back)` composes two successive intervals. `applyAir(path,radiance,coverage)` expects premultiplied light and zero coverage for additive emitters. Use the optional `resolved` texture node in `hdrPyramid` for resolved HDR that already includes FX. Its `source` remains the separate scene exposure reference.

### Optional local lighting, atmosphere and metering

Import these subpaths inside the existing runtime's `enable` factory. Pass the renderer's Three module and TSL namespace as `T,N`. Keep one set per view and generation. Place kernels in the covered preparation step and release the scope on replacement.

- `webgpu/local-lights` exports `createLocalLights(T,N)`. Feed `update(absoluteEye,candidates)` a list ordered by decreasing importance with stable IDs as tie breakers. Entries supply `position`, finite positive `radius`, linear `color`, `intensity` and numeric `kind`. For up to ten lights, `at(world,response)` tests the list directly. Above ten it reads an 8 × 8 XZ tile table (32 m pitch) with at most 32 of the first 64 candidates per cell. Keep contributing spheres inside that grid. Inspect `stats` for overflow. Return a TSL RGB contribution from `response(attenuatedRGB,direction,kind)`. The same bank can light surfaces and participating media. Pass replaced light instances as `replacedLights` to `separateLighting` to avoid counting their direct light twice.
- `webgpu/local-air` exports `createLocalAir(T,N,atmosphere,{sample,phase,history})`. Use the result of `createAtmosphere`. Return TSL nodes for `density` (local extinction per metre), `sun` (visibility), `openness`, `ambient` (including local lights) and `albedo` from `sample(absolutePoint,ray,intervalLength)`. Pass an angular phase function of the ray. The default grid has 96 × 54 rays and 24 log-spaced ends from 0.5 to 260 m. It uses one RGBA16F integral and, unless history is disabled, two phase-free incident fields. Check the device limits, then await `allocate(renderer)`. On false, dispose and use an analytic path. Call `warm(renderer)` with all inputs ready. Each frame call `begin(camera,projection,continuous,windDisplacement)` before `draw(renderer)`, after updating the light and shadow inputs. `transport(eyeRelativePoint,uv,optionalSkyMask)` returns the entire path for `applyAir`, including just the clear-air interval beyond the grid. With a sky mask the caller supplies the clear sky radiance. Call `commit(camera,projection,absoluteEye,save)` only on success. Use `reset()` on cuts and `dispose()` on teardown. Textures passed by the application remain borrowed.
- `webgpu/temporal` also exports `cloudHistory(T,N,[current,previous])` for two borrowed, matching two-attachment MRTs. Call `warm(draw)` under cover, `begin(eye,windDisplacement,sun,intensity,continuous)` before each frame, draw to `target`, then `commit(camera,projection,eye,sun,intensity,save)` or `reset()`. `resolve(rgba,ray,distance,limit,uv)` expects premultiplied radiance with transmission in A. Store distance, transmission and opaque range in RGB of attachment 1. Supply absolute eyes, displacements in metres and an unjittered projection for the previous frame.
- `webgpu/exposure` exports `createExposure(T,N,source,options)`. Borrow a reduced HDR texture carrying pre-FX `L/(1+L)` in A. `hdrPyramid` can carry this channel from `guideSource` with `localLight` enabled and use `exposure` for lens thresholds. Keep temporal depth separate. Read the returned TSL `gain` for the entire frame, then call `collect(renderer)` and `adapt(renderer,seconds)` in sequence. The 64-bin trimmed log mean and gain occupy 260 bytes of storage buffer payload. Warm both calls with zero seconds. Skip both for a locked frame and `dispose()` on teardown.

### Static TSL program libraries

For authored effects shared with an existing GLSL path, call `emitProgramLibrary(entries)` from
`racco-3d-engine/webgpu/bake` **at development time**. Pass the complete set of
trusted local `{source, defines}` pairs. Write the returned ES module to the consumer
and import its `programs` export with `createProgramLibrary(THREE, TSL, programs, onMissing)`
from `/webgpu/programs`. This is a drop-in graph factory for the material and fullscreen
adapters. No parser, shader source evaluation or dynamic code generation is required in
the player. The supported subset is the same as the optional source reader. Rebuild after
any source or macro change. A missing program reports its key and fails explicitly.
For surfaces split across several material hooks, build a second table indexed by
`programKey(source, defines)`. Store the keys of the compiled functions for each role.
Use `createProgramLookup(table, onMissing)` to resolve those immutable records from
the full signature. Bind the functions to the live uniforms with `createProgramGraph`.
This keeps the boundaries of the shader stages in the authoring tool.

Native NodeMaterial and Compute nodes do not need this compatibility step.

For homogeneous media `createHomogeneousMedium` in `/webgpu/atmosphere` supplies the
optical inputs for `createLocalAir` in `/webgpu/local-air`. Coefficients use inverse
world units. Check `supportsLocalAir`, allocate and warm both incident histories before
presentation, then call begin, draw and commit for each camera. Use fromDepth with
native WebGPU depth and top-left UVs. Reset on cuts and release the grid with the device.

### 2.4 の追加機能

- `/webgpu/pass-plan` の `fuse(prev, key)` は、直前の非公開 scratch 出力を読み取る処理を単一の描画に変換できる場合だけ実行関数を返す。副作用には retain を付ける。describe のバイト数は宣言された入出力を各1回とした推定値。unknown は集計外。`createLightPass` は同じ UV の加算光を RGB のみに合成する。
- `/webgpu/optics` の representativeDepth、guidedSample、localExposure は正の線形深度と露出用チャンネルを使う。`/webgpu/temporal` の dilateMotion は前画面の UV、現深度、前深度を持つ人物用テクスチャに限る。
- `/texture-stream` の createMipBudget(bytes) はデコード後の GPU 転送対象を集計。CPU に元の mip 列を保持する。stream の budget に渡し、表示サイズの変更時は touch(texture, pixels, priority, aheadPixels) とフレーム境界の commit() で更新。最低画質の合計が予算を超える場合は overBudget を返す。
- `/webgpu/optimization` の createStaticBundle は固定された不透明メッシュ群専用。主視点の render を包み、束縛する資源が変わるときは invalidate、機器交換時は dispose する。利用不能なら null。`/fx/particular` の createBurstBudget は装飾専用。毎フレーム reset 後、NDC 中心、正の奥行き、NDC 半径、粒子数を claim に渡して発生割合を得る。

### 2.5 の追加機能

- 制作時に `/mesh-detail` の buildDetailChain(input, tiers) に境界と属性を保持する単一材質の入力、fraction を下げ tolerance を上げる段階列を渡す。実行時は `/detail` の selectDetailLevel(levels, previous, distance, focalPixels, pixelError) が前回の段階を考慮して選択する。元の衝突形状を保持する。
- 遠景用 `/webgpu/foliage` はオプション parallax により、被覆率で重み付けした前面深度を2視点のサンプリング位置に反映する。深度を持たない素材は既定の 0 を使う。
- `/webgpu/surface` の wetFilm は薄膜の反射率と粗さを返す。createWaterLight の wetLayer に渡せる。`/webgpu/presentation` の frame.lut は {first,second,fade,strength}。同じ線形色空間、R が最速の立方体 Data3DTexture、線形補間を使う。2枚目は任意。色域外の明るさを残す。
- `/fx/flow-field` の createFlowField(device,{size:96,iterations:8}) は装飾用の局所領域。step(dt,{point,force,dye,radius}) に秒、正規化座標、セル毎秒の速度加算、乗算済み RGBA、セル半径を渡す。image は同じ機器でサンプルできる GPUTexture。非表示なら step を止め、不要時は dispose する。物理判定には使わない。
- `/fx/recipes` の createEffectPool({capacity,create}) は start(params)、update(dt,t,value)、stop()、dispose() を持つ発生器を再利用する。play(params,life,curve) は停止関数または満杯時に null を返す。life は秒、curve は等間隔の値。動作中はプールの update(dt) を1回だけ呼ぶ。

### 2.6 の選択機能

- 制作専用の `/terrain/erosion` は erodeTerrain(heights,width,{iterations,talus,rate,locked}) で熱侵食をシミュレートする。高さは行優先、境界は閉じ、固定点には出入りさせない。戻り値は height と侵食・堆積の累積量 erosion、deposition。生成後に走路と衝突用モデルの整合を確認する。
- `/webgpu/optics` の lensGather は写真用の TSL。正の線形深度を返す depthAt と線形 RGB の read、uv、focus、縦画角基準の aperture、aspect（高さ/幅, 1）を渡す。任意の motion、softness、samples（3〜32）に対応。
- `/webgpu/indirect` の createIndirectBatch(device,capacity,indexCount) は不透明物の同一メッシュ専用。upload(Float32Array) に世界座標の球 xyzw（w が半径）、encode(encoder,planes) に内向きの平面 xyzw を6枚渡す。頂点側で visible[instance_index] を元の ID として読み、同じ encoder で drawIndexedIndirect(args,0) を呼ぶ。書込先は1視点につき1組。一度 submit するまで次の upload、encode は行わない。並び順に依存する半透明には使わない。
- `/webgpu/splats` の createSplatView(THREE,TSL,bytes,limit) は1点32バイトの非圧縮 .splat 入力用。所有者が mesh をシーンに追加し、透視カメラを動かした後 update(camera,width,height) を呼ぶ。座標はワールド固定。カメラの奥行きで CPU ソートし、楕円をインスタンス描画する。既定上限は10万点。PLY、ストリーミング、球面調和係数には非対応。両 GPU 機能は不要時に dispose する。

### 2.6.1 — optional rendering modules

Use `/webgpu/hdr` for the HDR pyramid, contact bands, depth history and local exposure. Load `/webgpu/guided` only for depth-guided reconstruction and `/webgpu/lens` for photo blur. The lens weights samples across edges by the defocus of the nearer surface, retaining motion and softness at zero aperture. Use `trial` from `/src/quality.js` to decide which features to enable before importing them. The former `/webgpu/optics` and `/webgpu/optimization` imports remain valid.

For `createStaticBundle`, use a fixed opaque hierarchy and a single main camera. Bind its output before calling `render(draw)`. Only the visible main-pass meshes enter the bundle. A nested shadow pass on another target traverses the original hierarchy. Rebuild the owner when the hierarchy changes.
