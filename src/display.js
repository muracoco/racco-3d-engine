// Device capabilities select the backend at mount. These choices do not
// request an adapter or change the simulation or the camera.
const VALID_QUALITIES = new Set(["low", "medium", "high", "ultra"]);
export const resolutionScales = Object.freeze({ native: 1, "0.75": 0.75, "0.5": 0.5 });

export function selectInitialGraphicsQuality({ storedQuality } = {}) {
  return VALID_QUALITIES.has(storedQuality)
    ? { quality: storedQuality, reason: "stored-user-choice" }
    : { quality: "ultra", reason: "default-ultra" };
}

// A narrow desktop window or a touch-enabled
// laptop alone should not switch an existing desktop to half resolution.
export function displayDefaults({
  userAgent = "", maxTouchPoints = 0, coarse = false, anyFine = false
} = {}) {
  const mobile = /Android|iPhone|iPad|iPod/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
  const mobileDefaults = mobile || (coarse && !anyFine && !/Windows NT|CrOS/i.test(userAgent));
  return { mobile, mobileDefaults, touch: mobile || coarse };
}

export function selectInitialResolution({ storedResolution, ...device } = {}) {
  const { mobileDefaults, touch } = displayDefaults(device);
  const resolution = Object.hasOwn(resolutionScales, storedResolution)
    ? storedResolution : mobileDefaults ? "0.5" : "native";
  return { resolution, touch };
}

export function drawingPixelRatio({ width, height, dpr = 1, resolution, touch, edgeLimit = Infinity, minimumPixels = 1 }) {
  const scale = resolutionScales[resolution] ?? 1;
  // The reduced presets avoid supersampling a dense touch display.
  // Keep native explicit and clamp only to the renderer's hardware limits.
  const mobileCap = touch && resolution !== "native" ? 1.8 * scale : Infinity;
  return Math.min(Math.max(minimumPixels / Math.min(width, height), Math.min(dpr * scale, mobileCap)),
    edgeLimit / Math.max(width, height));
}

// Size the last, UI-free writer independently from the scene buffers.
// Retain the device's native ceiling and the reduced touch DPR cap.
export function presentationRatio(internal, { dpr = 1, touch = false, edgeLimit = Infinity,
  width, height, enabled = true }) {
  return enabled ? Math.max(internal, Math.min(dpr, touch ? 1.8 : Infinity,
    internal * 2, edgeLimit / Math.max(width, height))) : internal;
}
