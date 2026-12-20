// A tab can be hidden, frozen or in the back/forward cache, in any order.
// Keep a single source of foreground time for render loops and deadlines.
const pages = new WeakMap();
export function pageActive() {
  const doc = globalThis.document;
  return !doc || (!doc.hidden && !pages.get(doc)?.suspended);
}

export function observeActivity(notify) {
  const doc = globalThis.document;
  if (!doc) return () => {};
  let state = pages.get(doc);
  if (!state) {
    const win = doc.defaultView ?? globalThis.window;
    const changes = new EventTarget();
    let active = !doc.hidden, frozen = false, away = false;
    function update({ type }) {
      if (type === "freeze") frozen = true;
      if (type === "resume") frozen = false;
      if (type === "pagehide") away = true;
      if (type === "pageshow") away = frozen = false;
      state.suspended = frozen || away;
      if (active === pageActive()) return;
      active = !active;
      changes.dispatchEvent(new Event("change"));
    }
    const listeners = [[doc, "visibilitychange"], [doc, "freeze"], [doc, "resume"],
      [win, "pagehide"], [win, "pageshow"]];
    for (const [target, type] of listeners) target?.addEventListener(type, update);
    state = { changes, suspended: false, count: 0, remove() {
      for (const [target, type] of listeners) target?.removeEventListener(type, update);
      pages.delete(doc);
    } };
    pages.set(doc, state);
  }
  const change = () => notify(pageActive());
  state.changes.addEventListener("change", change);
  state.count++;
  let listening = true;
  return () => {
    if (!listening) return;
    listening = false;
    state.changes.removeEventListener("change", change);
    if (!--state.count) state.remove();
  };
}

export function visibleTimeout(onTimeout, ms) {
  let timer, started, remaining = ms;
  const unsubscribe = observeActivity(change);
  function stop() {
    clearTimeout(timer);
    unsubscribe();
  }
  function change() {
    const now = performance.now();
    if (timer != null) {
      clearTimeout(timer);
      remaining -= now - started;
      timer = undefined;
    }
    if (pageActive()) {
      started = now;
      timer = setTimeout(() => {
        if (!pageActive()) return change();
        stop();
        onTimeout();
      }, Math.max(0, remaining));
    }
  }
  change();
  return stop;
}

// Register only on the canvas that owns this device. The host decides
// whether it can rebuild on restore or must mount a fresh view.
export function observeContext(canvas, { lost, restored }) {
  let missing = false;
  function lose(event) {
    event.preventDefault();
    if (missing) return;
    missing = true;
    lost(event);
  }
  function restore(event) {
    if (!missing) return;
    missing = false;
    restored?.(event);
  }
  canvas.addEventListener("webglcontextlost", lose);
  canvas.addEventListener("webglcontextrestored", restore);
  return () => {
    canvas.removeEventListener("webglcontextlost", lose);
    canvas.removeEventListener("webglcontextrestored", restore);
  };
}

// CSS size, browser chrome, fullscreen and pixel density can change
// independently. Only invalidate here. Each host decides when to resize.
export function observeSize(element, invalidate) {
  let density, closed = false;
  function change() {
    if (!closed && pageActive()) invalidate();
  }
  function watchDensity() {
    density?.removeEventListener?.("change", resolution);
    density = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    density?.addEventListener?.("change", resolution);
  }
  function resolution() {
    if (closed) return;
    watchDensity();
    change();
  }
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(change);
  observer?.observe(element);
  const targets = [[window, "resize"], [window.visualViewport, "resize"], [document, "fullscreenchange"]];
  for (const [target, type] of targets) target?.addEventListener(type, change);
  watchDensity();
  const unsubscribe = observeActivity(active => { if (active) resolution(); });
  return {
    observed: !!observer,
    dispose() {
      closed = true;
      unsubscribe();
      observer?.disconnect();
      density?.removeEventListener?.("change", resolution);
      for (const [target, type] of targets) target?.removeEventListener(type, change);
    },
  };
}
