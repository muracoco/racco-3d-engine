import "./fx.css";

const sections = [
  ["Projectiles", "plasma", "fluid", "trail", "beam", "chargedBeam"],
  ["Encounters", "impact", "aura", "environment", "rainbow", "sky", "spray", "charms", "aquatic"],
  ["Particles & fields", "particular", "form", "mir"],
  ["Paths & arrays", "tao", "stroke3d", "geo"],
  ["Light & optics", "starglow", "shine", "lux"],
  ["Sound & space", "soundKeys", "echospace", "horizon"]
];

const entries = {
  plasma: ["Plasma","Six spectral cores · Advected wakes"],
  fluid: ["Fluid","Bubble films · Tidal helix · Coral fans"],
  trail: ["Trail","History sampled in world space"],
  chargedBeam: ["Charged beam","Gather · Discharge · Dissipation"],
  sky: ["Sky trails","Distant streaks · Clear foreground"],
  spray: ["Spray","Focus · Foam · Powder · Diamond dust"],
  charms: ["Charms","Actor frame · Camera alignment · Orbit"],
  aquatic: ["Aquatic", "Water contact · Bioluminescence · Fin wakes"],
  beam: ["Beam","Dark core · Helical arcs · Surface wakes"],
  impact: ["Impact","Meteor descent · Radial detonation"],
  aura: ["Aura","Converging currents · Charge"],
  environment: ["Tides","Arrival · Shield break · Defeat"],
  rainbow: ["Rainbow","Prismatic currents · Twin receivers"],
  particular: ["Particular", "Ring emitter · Curl turbulence · Secondary spray"],
  form: ["Form", "Hex lattice · Moving spherical repulsor"],
  mir: ["Mir", "Ridged fractal terrain · Surface normals"],
  tao: ["Tao", "Six-sided sweep · Repeated paths · Flowing UVs"],
  stroke3d: ["3D Stroke", "Tapered curves · Camera-facing ribbons"],
  geo: ["Geo", "Radial shards · Animated force field"],
  starglow: ["Starglow", "Eight-way HDR diffraction · Local flare"],
  shine: ["Shine", "Radial light shafts · Moving solar disc"],
  lux: ["Lux", "Volumetric spotlight · Depth occlusion"],
  soundKeys: ["Sound Keys", "Play local tones to drive bass, mid and treble"],
  echospace: ["Echo Space", "Delayed transforms · Fading orbital trail"],
  horizon: ["Horizon", "Panoramic sky · Day to dusk · Solar halo"]
};

export function createPanel(canvas) {
  const main = document.querySelector("main");
  const status = document.querySelector("#status");
  const pause = document.querySelector("#pause");
  const names = sections.flatMap(([, ...group]) => group);
  const number = name => String(names.indexOf(name)+1).padStart(2, "0");
  const url = new URL(location.href);
  const chosen = url.searchParams.get("effect");
  const initial = names.includes(chosen) ? chosen : "tao";
  const $ = id => document.getElementById(id);
  document.body.classList.add("fx");
  document.title = "FX Studio · Racco 3D Engine";
  main.innerHTML = `
    <header>
      <svg width="34" height="34" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true">
        <path d="M3 24 13 6h10L8 32M17 32 32 6M26 32l7-12"/>
      </svg>
      <strong>Racco 3D</strong><span class="rule"></span><span>FX Studio</span>
      <div id="backend"></div><a href="./">Demos ↗</a>
    </header>
    <div class="workbench">
      <nav aria-label="Effect library" id="library">
      ${sections.map(([section, ...group]) => `<section><h2>${section}</h2>
        ${group.map(name => `<button data-fx="${name}"><small>${number(name)}</small>${entries[name][0]}</button>`).join("")}
      </section>`).join("")}
      </nav>
      <article>
        <div class="heading">
          <div><h1 id="name"></h1><p id="caption"></p></div>
          <button id="previous" aria-label="Previous effect">←</button>
          <button id="next" aria-label="Next effect">→</button>
        </div>
        <div id="stage">
          <span id="counter"></span>
          <button id="audio" hidden>Play tones</button>
          <button id="reset" aria-label="Reset camera" title="Reset camera">↺</button>
          <span id="notice" role="status"></span>
        </div>
        <div id="controls">
          <label>Intensity <input type="range" min="0" max="200" value="100" id="gain"><output id="level">100%</output></label>
          <label>Quality <select id="quality"><option>Low</option><option>Medium</option><option>High</option><option>Ultra</option></select></label>
        </div>
        <footer><code id="path"></code><a id="switcher"></a></footer>
      </article>
    </div>`;
  $("backend").append(status);
  $("stage").prepend(canvas);
  $("controls").prepend(pause);
  const quality = $("quality"), gain = $("gain");
  const q = (url.searchParams.get("quality") || "high").toLowerCase();
  quality.selectedIndex = Math.max(0, ["low","medium","high","ultra"].indexOf(q));
  let current = initial;
  function select(name) {
    current = name;
    url.searchParams.set("effect", name);
    url.searchParams.set("quality", quality.value.toLowerCase());
    history.replaceState(null, "", url.href);
    const other = new URL(url);
    const auto = url.searchParams.get("renderer") === "webgl2";
    if (auto) other.searchParams.delete("renderer");
    else other.searchParams.set("renderer", "webgl2");
    $("switcher").href = other.href;
    $("switcher").textContent = auto ? "Auto renderer ↗" : "Force WebGL2 ↗";
    $("name").textContent = entries[name][0];
    $("caption").textContent = entries[name][1];
    $("path").textContent = "racco-3d-engine/fx/"+name;
    $("counter").textContent = number(name)+" / "+names.length;
    canvas.setAttribute("aria-label", entries[name][0] + " — drag to orbit, scroll to zoom");
    for (const button of main.querySelectorAll("[data-fx]")) {
      button.setAttribute("aria-pressed", String(name === button.dataset.fx));
    }
  }
  function bind(load, reset, redraw) {
    $("library").onclick = e => {
      const button = e.target.closest("[data-fx]");
      if (button) load(button.dataset.fx);
    };
    $("next").onclick = () => load(names[(names.indexOf(current)+1)%names.length]);
    $("previous").onclick = () => load(names[(names.indexOf(current)+names.length-1)%names.length]);
    $("reset").onclick = reset;
    quality.onchange = () => load(current);
    gain.oninput = () => {
      $("level").textContent = gain.value+"%";
      redraw();
    };
  }
  return { initial, bind, select, quality, gain, notice: $("notice") };
}
