/**
 * The presence sensor's pure half (M23, FR-23.1 and FR-23.5). A face landmarker's output goes in, one `PresenceFrame`
 * comes out: is a face there, how the head is turned and where it sits, which way the eyes point inside the head, and
 * whether the picture is good enough to trust. Nothing here touches a camera, a worker or the network, so it is tested
 * without a browser; the worker that runs MediaPipe and feeds this is the only part that needs a real camera.
 *
 * It measures where a head and eyes are, never how anyone feels (M23 FR-23.12), and a frame never leaves the page.
 *
 * Landmark indices are the standard Face Mesh ones with the iris refinement (478 points). Matrix and sign conventions
 * are marked where a real camera has to confirm them. Every number is [chosen] and provisional: M12's thresholds
 * (its spec 6.5) are not in this repository, so the gate takes them as options rather than copying figures from memory.
 */

/** What the sensor emits per frame. The same shape as M23's `PresenceFrame`; the two repositories share it by shape. */
export interface PresenceFrame {
  /** Milliseconds since session start (the caller's clock). */
  t: number;
  facePresent: boolean;
  faceCount: number;
  headYawDeg: number;
  headPitchDeg: number;
  headRollDeg: number;
  /** Head position relative to its own recent resting place, each axis -1 to 1. Drives depth. */
  headOffset: { x: number; y: number; z: number };
  /** Iris within the eye, each axis about -1 to 1, uncalibrated. Null when the iris landmarks are not there. */
  eyeDir: { x: number; y: number } | null;
  quality: { ok: boolean; reason?: "lighting" | "framing" | "fps" };
}

export interface Landmark {
  x: number;
  y: number;
  z?: number;
}

/** The part of a landmarker's result this file reads. MediaPipe's `FaceLandmarkerResult` has this shape. */
export interface LandmarkerResult {
  faceLandmarks: Landmark[][];
  /** 4x4, column-major (OpenGL order), one per face, as MediaPipe returns them. */
  facialTransformationMatrixes?: { data: ArrayLike<number> }[];
}

/** What the camera frame itself says, measured by the worker from the pixels it already has. */
export interface FrameMeasures {
  /** Average brightness of the face region, 0 to 255. */
  faceLuma: number;
  /** Average brightness of the area around the face, 0 to 255. */
  surroundLuma: number;
  /** The camera's recent frame rate. */
  fps: number;
}

export const SENSOR = {
  /** [chosen] The face box must be at least this share of the frame's height. */
  minFaceHeight: 0.15,
  /** [chosen] Darker than this and the landmarks are not trusted. */
  minLuma: 50,
  /** [chosen] A bright surround this many times the face's brightness is backlight. */
  backlitRatio: 1.8,
  /** [chosen] Below this the sensor says unknown (the floor in M23 6.1). */
  minFps: 8,
  /** [chosen] Which way an unset head position drifts back to: the baseline's time constant. */
  baselineTauMs: 20000,
  /** [chosen] After the face has been gone this long the baseline is set afresh where it returns: a student who sits back down elsewhere is not "offset" for the next 20 s. */
  reseatMs: 3000,
  /** [chosen] Head travel, in the matrix's units (centimetres), that maps to an offset of 1. */
  offsetRangeCm: 30,
} as const;

// Standard Face Mesh indices with iris refinement. To confirm against real frames.
const RIGHT_EYE = { outer: 33, inner: 133, upper: 159, lower: 145, iris: 468 } as const;
const LEFT_EYE = { outer: 263, inner: 362, upper: 386, lower: 374, iris: 473 } as const;
export const LANDMARKS_WITH_IRIS = 478;

const DEG = 180 / Math.PI;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const ok = (...v: number[]) => v.every(Number.isFinite);

export interface HeadAngles {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

/**
 * Head angles from a column-major 4x4 transform. The rotation is taken as Ry(yaw) * Rx(pitch) * Rz(roll). Positive yaw
 * turns toward the camera's right and positive pitch tips the face up in this convention; both signs, and the camera's
 * mirroring, are to be confirmed on a real camera before anything depends on direction (the tests pin the maths only).
 */
export function headAngles(m: ArrayLike<number>): HeadAngles | null {
  if (m.length < 16) return null;
  const r = (row: number, col: number) => m[col * 4 + row];
  const r02 = r(0, 2), r10 = r(1, 0), r11 = r(1, 1), r12 = r(1, 2), r22 = r(2, 2);
  if (!ok(r02, r10, r11, r12, r22)) return null;
  return {
    yawDeg: Math.atan2(r02, r22) * DEG,
    pitchDeg: Math.asin(clamp(-r12, -1, 1)) * DEG,
    rollDeg: Math.atan2(r10, r11) * DEG,
  };
}

/** The head's translation from the same matrix, in the matrix's units. */
export function headTranslation(m: ArrayLike<number>): { x: number; y: number; z: number } | null {
  if (m.length < 16 || !ok(m[12], m[13], m[14])) return null;
  return { x: m[12], y: m[13], z: m[14] };
}

/** Where the iris sits in each eye, averaged over both: x along the eye, y across it, about -1 to 1. */
export function eyeDirection(lm: Landmark[]): { x: number; y: number } | null {
  if (lm.length < LANDMARKS_WITH_IRIS) return null;
  const one = (e: typeof RIGHT_EYE | typeof LEFT_EYE) => {
    const a = lm[e.outer], b = lm[e.inner], up = lm[e.upper], lo = lm[e.lower], iris = lm[e.iris];
    const cx = (a.x + b.x) / 2, cy = (up.y + lo.y) / 2;
    const half = Math.hypot(a.x - b.x, a.y - b.y) / 2;
    if (!ok(cx, cy, half, iris.x, iris.y) || half <= 1e-6) return null;
    // Both axes are scaled by the eye's half-width: a half-closed lid must not inflate the vertical.
    // Image coordinates for both eyes, so two eyes looking the same way agree: x is positive toward the image's right.
    return { x: clamp((iris.x - cx) / half, -1.5, 1.5), y: clamp((iris.y - cy) / half, -1.5, 1.5) };
  };
  const r = one(RIGHT_EYE), l = one(LEFT_EYE);
  if (!r || !l) return null;
  return { x: (r.x + l.x) / 2, y: (r.y + l.y) / 2 };
}

/** The share of the frame's height a face's landmarks span. */
export function faceHeight(lm: Landmark[]): number {
  let lo = Infinity, hi = -Infinity;
  for (const p of lm) {
    if (!ok(p.y)) continue;
    lo = Math.min(lo, p.y);
    hi = Math.max(hi, p.y);
  }
  return hi > lo ? hi - lo : 0;
}

/** Quality gating (FR-23.5): a poor picture yields "not ok", never a guess. The first failing check names the reason. */
export function gate(
  face: Landmark[] | null,
  m: FrameMeasures,
  o: Partial<{ minFaceHeight: number; minLuma: number; backlitRatio: number; minFps: number }> = {},
): PresenceFrame["quality"] {
  const minFaceHeight = o.minFaceHeight ?? SENSOR.minFaceHeight;
  const minLuma = o.minLuma ?? SENSOR.minLuma;
  const backlit = o.backlitRatio ?? SENSOR.backlitRatio;
  const minFps = o.minFps ?? SENSOR.minFps;
  if (!ok(m.fps, m.faceLuma, m.surroundLuma) || m.fps < minFps) return { ok: false, reason: "fps" };
  if (face && faceHeight(face) < minFaceHeight) return { ok: false, reason: "framing" };
  if (m.faceLuma < minLuma || m.surroundLuma > m.faceLuma * backlit) return { ok: false, reason: "lighting" };
  return { ok: true };
}

/**
 * A slowly following baseline, so `headOffset` means "away from where this student usually sits" and not "away from the
 * camera's centre". Clock-injected; the first sample sets it.
 */
export function createBaseline(tauMs: number = SENSOR.baselineTauMs) {
  let b: { x: number; y: number; z: number } | null = null;
  let last = 0;
  return {
    offset(t: number, p: { x: number; y: number; z: number }) {
      if (!b || t - last > SENSOR.reseatMs) { b = { ...p }; last = t; }
      const a = 1 - Math.exp(-Math.max(0, t - last) / tauMs);
      last = Math.max(last, t);
      b.x += (p.x - b.x) * a; b.y += (p.y - b.y) * a; b.z += (p.z - b.z) * a;
      const n = (v: number) => clamp(v / SENSOR.offsetRangeCm, -1, 1) + 0;
      return { x: n(p.x - b.x), y: n(p.y - b.y), z: n(p.z - b.z) };
    },
  };
}

/**
 * One frame. The nearest and largest face is the student (EC-23.7); the others change nothing. No face yields
 * `facePresent: false` with a good picture, which is what "away" is made from.
 */
export function buildFrame(
  t: number,
  result: LandmarkerResult | null,
  measures: FrameMeasures,
  baseline: ReturnType<typeof createBaseline>,
): PresenceFrame {
  const faces = result?.faceLandmarks ?? [];
  const empty = { x: 0, y: 0, z: 0 };
  if (faces.length === 0) {
    return {
      t, facePresent: false, faceCount: 0, headYawDeg: 0, headPitchDeg: 0, headRollDeg: 0,
      headOffset: empty, eyeDir: null, quality: gate(null, measures),
    };
  }
  let pick = 0;
  for (let i = 1; i < faces.length; i++) if (faceHeight(faces[i]) > faceHeight(faces[pick])) pick = i;
  const face = faces[pick];
  const matrix = result?.facialTransformationMatrixes?.[pick]?.data;
  const angles = matrix ? headAngles(matrix) : null;
  const pos = matrix ? headTranslation(matrix) : null;
  const quality = gate(face, measures);
  return {
    t,
    facePresent: true,
    faceCount: faces.length,
    headYawDeg: angles?.yawDeg ?? 0,
    headPitchDeg: angles?.pitchDeg ?? 0,
    headRollDeg: angles?.rollDeg ?? 0,
    headOffset: pos ? baseline.offset(t, pos) : empty,
    // Eye direction is only reported from a picture the gate trusts: a guess from a dark frame is worse than none.
    eyeDir: quality.ok ? eyeDirection(face) : null,
    quality,
  };
}

/** Takes a frame only when the plan's rate says one is due. `fps` 0 means the sensor is off: never due. */
export function createThrottle() {
  let last = -Infinity;
  return {
    due(t: number, fps: number): boolean {
      if (!(fps > 0)) return false;
      if (t - last < 1000 / fps - 1) return false; // 1 ms of slack so a 15 fps timer is not skipped by jitter
      last = t;
      return true;
    },
  };
}

/** The camera's recent frame rate from frame times: a smoothed mean of the gaps. Needs the clock only to be monotonic. */
export function createFpsMeter(smoothing = 0.2) {
  let last: number | null = null;
  let gap: number | null = null;
  return {
    tick(t: number): number {
      if (last !== null && t > last) gap = gap === null ? t - last : gap + (t - last - gap) * smoothing;
      if (last === null || t > last) last = t;
      return gap && gap > 0 ? 1000 / gap : 0;
    },
  };
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The box a face's landmarks span, in the landmarks' own 0 to 1 coordinates. Null when there are no usable points. */
export function faceBox(lm: Landmark[]): Box | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lm) {
    if (!ok(p.x, p.y)) continue;
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

/**
 * Brightness of the face and of the ring around it, from a small RGBA copy of the frame (the worker draws it at about
 * 64 pixels wide, so this is cheap). The ring is the face box grown by half its size on each side, minus the box. With
 * no face, both are the whole picture's. Rec. 709 weights.
 */
export function measureLuma(rgba: ArrayLike<number>, w: number, h: number, box: Box | null): Pick<FrameMeasures, "faceLuma" | "surroundLuma"> {
  let inSum = 0, inN = 0, ringSum = 0, ringN = 0, allSum = 0;
  const gx = box ? (box.x1 - box.x0) / 2 : 0, gy = box ? (box.y1 - box.y0) / 2 : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const l = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
      allSum += l;
      if (!box) continue;
      const u = (x + 0.5) / w, v = (y + 0.5) / h;
      if (u >= box.x0 && u <= box.x1 && v >= box.y0 && v <= box.y1) { inSum += l; inN++; }
      else if (u >= box.x0 - gx && u <= box.x1 + gx && v >= box.y0 - gy && v <= box.y1 + gy) { ringSum += l; ringN++; }
    }
  }
  const all = w * h > 0 ? allSum / (w * h) : 0;
  const face = inN > 0 ? inSum / inN : all;
  return { faceLuma: face, surroundLuma: ringN > 0 ? ringSum / ringN : face };
}
