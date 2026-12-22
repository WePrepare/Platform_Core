/**
 * The presence sensor's pure half (src/presence), pinned.
 *
 *   npm test        (Node 22+ runs TypeScript directly)
 */
import assert from "node:assert/strict";

import { createBus } from "../src/presence/bus.ts";
import {
  buildFrame,
  createBaseline,
  createFpsMeter,
  createThrottle,
  eyeDirection,
  faceBox,
  faceHeight,
  measureLuma,
  gate,
  headAngles,
  headTranslation,
  SENSOR,
  type Landmark,
  type LandmarkerResult,
} from "../src/presence/frame.ts";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}
const close = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${a} != ${b}`);

const RAD = Math.PI / 180;
/** Column-major 4x4 for Ry(yaw) * Rx(pitch) * Rz(roll), built independently of headAngles, with a translation. */
function matrix(yaw: number, pitch: number, roll: number, t = [0, 0, 0]): number[] {
  const mul = (a: number[][], b: number[][]) => a.map((row) => b[0].map((_, j) => row.reduce((sum, v, k) => sum + v * b[k][j], 0)));
  const [cy, sy, cp, sp, cr, sr] = [Math.cos(yaw * RAD), Math.sin(yaw * RAD), Math.cos(pitch * RAD), Math.sin(pitch * RAD), Math.cos(roll * RAD), Math.sin(roll * RAD)];
  const Ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
  const Rx = [[1, 0, 0], [0, cp, -sp], [0, sp, cp]];
  const Rz = [[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]];
  const R = mul(mul(Ry, Rx), Rz);
  const out = new Array(16).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out[j * 4 + i] = R[i][j];
  out[12] = t[0]; out[13] = t[1]; out[14] = t[2]; out[15] = 1;
  return out;
}

/** A face of 478 landmarks: a box from y 0.2 to 0.2+height, eyes placed, irises centred unless moved. */
function face(height = 0.4, iris = { dx: 0, dy: 0 }): Landmark[] {
  const lm: Landmark[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.2 }));
  lm[10] = { x: 0.5, y: 0.2 };
  lm[152] = { x: 0.5, y: 0.2 + height };
  // The subject's right eye is on the image's left; the corners are 0.1 apart. Eyes sit inside the face box.
  const ey = 0.2 + height * 0.4;
  lm[33] = { x: 0.35, y: ey }; lm[133] = { x: 0.45, y: ey }; lm[159] = { x: 0.4, y: ey - 0.01 }; lm[145] = { x: 0.4, y: ey + 0.01 };
  lm[263] = { x: 0.65, y: ey }; lm[362] = { x: 0.55, y: ey }; lm[386] = { x: 0.6, y: ey - 0.01 }; lm[374] = { x: 0.6, y: ey + 0.01 };
  lm[468] = { x: 0.4 + iris.dx, y: ey + iris.dy };
  lm[473] = { x: 0.6 + iris.dx, y: ey + iris.dy };
  return lm;
}

const good = { faceLuma: 120, surroundLuma: 130, fps: 15 };

test("head angles round-trip through a matrix built independently", () => {
  for (const [y, p, r] of [[0, 0, 0], [20, 0, 0], [-35, 10, 5], [10, -25, -15], [60, 30, 20]]) {
    const a = headAngles(matrix(y, p, r))!;
    close(a.yawDeg, y); close(a.pitchDeg, p); close(a.rollDeg, r);
  }
});

test("a short or non-finite matrix gives no angles and no translation", () => {
  assert.equal(headAngles([1, 2, 3]), null);
  assert.equal(headAngles(new Array(16).fill(NaN)), null);
  assert.equal(headTranslation([1]), null);
  assert.deepEqual(headTranslation(matrix(0, 0, 0, [1, 2, 3])), { x: 1, y: 2, z: 3 });
});

test("eyes: centred is zero; both irises to the image's right is positive, not cancelled", () => {
  const c = eyeDirection(face())!;
  close(c.x, 0); close(c.y, 0);
  const r = eyeDirection(face(0.4, { dx: 0.02, dy: 0 }))!;
  close(r.x, 0.4); close(r.y, 0);
  const d = eyeDirection(face(0.4, { dx: 0, dy: 0.03 }))!;
  close(d.x, 0); close(d.y, 0.6);
});

test("eyes: no iris landmarks, or a collapsed eye, gives null, never a number from nothing", () => {
  assert.equal(eyeDirection(face().slice(0, 468)), null);
  const flat = face();
  flat[33] = { x: 0.4, y: 0.4 }; flat[133] = { x: 0.4, y: 0.4 };
  assert.equal(eyeDirection(flat), null);
});

test("gate: fps, framing and lighting each fail with their own reason, in that order; a good picture passes", () => {
  assert.deepEqual(gate(face(), good), { ok: true });
  assert.deepEqual(gate(face(), { ...good, fps: SENSOR.minFps - 1 }), { ok: false, reason: "fps" });
  assert.deepEqual(gate(face(0.05), good), { ok: false, reason: "framing" });
  assert.deepEqual(gate(face(), { ...good, faceLuma: 20 }), { ok: false, reason: "lighting" });
  assert.deepEqual(gate(face(), { ...good, faceLuma: 80, surroundLuma: 240 }), { ok: false, reason: "lighting" });
  assert.deepEqual(gate(face(0.05), { ...good, fps: 2 }), { ok: false, reason: "fps" });
  assert.deepEqual(gate(face(), { ...good, fps: NaN }), { ok: false, reason: "fps" });
  assert.deepEqual(gate(face(), good, { minFaceHeight: 0.5 }), { ok: false, reason: "framing" });
});

test("a frame with no face is away material: not present, a good picture, nothing else filled in", () => {
  const f = buildFrame(1000, { faceLandmarks: [] }, good, createBaseline());
  assert.equal(f.facePresent, false);
  assert.equal(f.faceCount, 0);
  assert.equal(f.eyeDir, null);
  assert.deepEqual(f.quality, { ok: true });
  assert.equal(buildFrame(0, null, good, createBaseline()).facePresent, false);
});

test("with two faces the larger one is the student, and the count says two (EC-23.7)", () => {
  const small = face(0.2), big = face(0.5, { dx: 0.02, dy: 0 });
  const r: LandmarkerResult = {
    faceLandmarks: [small, big],
    facialTransformationMatrixes: [{ data: matrix(5, 0, 0) }, { data: matrix(30, 0, 0) }],
  };
  const f = buildFrame(0, r, good, createBaseline());
  assert.equal(f.faceCount, 2);
  close(f.headYawDeg, 30);
  close(f.eyeDir!.x, 0.4);
  close(faceHeight(big), 0.5);
});

test("a poor picture reports not ok and withholds the eye direction", () => {
  const r: LandmarkerResult = { faceLandmarks: [face()], facialTransformationMatrixes: [{ data: matrix(0, 0, 0) }] };
  const f = buildFrame(0, r, { ...good, faceLuma: 10 }, createBaseline());
  assert.equal(f.quality.ok, false);
  assert.equal(f.eyeDir, null);
  assert.equal(f.facePresent, true);
});

test("head offset is relative to where the student sits, and the baseline follows slowly", () => {
  const b = createBaseline();
  assert.deepEqual(b.offset(0, { x: 5, y: 5, z: 50 }), { x: 0, y: 0, z: 0 });
  const lean = b.offset(100, { x: 5 + 15, y: 5, z: 50 });
  assert.ok(lean.x > 0.45 && lean.x <= 0.5, `${lean.x}`);
  assert.equal(lean.y, 0);
  let o = lean;
  for (let t = 200; t <= 200000; t += 1000) o = b.offset(t, { x: 20, y: 5, z: 50 });
  assert.ok(Math.abs(o.x) < 0.01, "after a long while the new seat is the resting place");
  assert.equal(createBaseline().offset(0, { x: 0, y: 0, z: 0 }).x, 0);
  const far = createBaseline();
  far.offset(0, { x: 0, y: 0, z: 0 });
  assert.equal(far.offset(1, { x: 500, y: -500, z: 0 }).x, 1);
});

test("after the face has been gone a while, the baseline is set afresh where it returns", () => {
  const b = createBaseline();
  b.offset(0, { x: 0, y: 0, z: 0 });
  assert.equal(b.offset(1000, { x: 40, y: 0, z: 0 }).x, 1);                    // a quick lean is still an offset
  assert.deepEqual(b.offset(1000 + SENSOR.reseatMs + 1, { x: 40, y: 0, z: 0 }), { x: 0, y: 0, z: 0 }); // sat back down elsewhere
});

test("throttle: a plan's rate is kept, jitter is tolerated, and fps 0 is never", () => {
  const th = createThrottle();
  const taken: number[] = [];
  for (let t = 0; t <= 1000; t += 5) if (th.due(t, 15)) taken.push(t);
  assert.ok(taken.length >= 15 && taken.length <= 16, `${taken.length}`);
  const off = createThrottle();
  assert.equal(off.due(0, 0), false);
  assert.equal(off.due(5000, 0), false);
  assert.equal(off.due(5000, NaN), false);
  const j = createThrottle();
  assert.equal(j.due(0, 15), true);
  assert.equal(j.due(66, 15), true);
});

test("fps meter reads a steady camera, and ignores a repeated or backward clock", () => {
  const m = createFpsMeter();
  let fps = 0;
  for (let t = 0; t <= 2000; t += 50) fps = m.tick(t);
  close(fps, 20, 1e-6);
  assert.equal(m.tick(2000), fps);
  assert.equal(m.tick(1000), fps);
  assert.equal(createFpsMeter().tick(0), 0);
});

test("bus: delivers, remembers the latest, unsubscribes, isolates a throwing listener, clears", () => {
  const bus = createBus<number>();
  const a: number[] = [], b: number[] = [];
  const offA = bus.subscribe((v) => a.push(v));
  bus.subscribe(() => { throw new Error("boom"); });
  bus.subscribe((v) => b.push(v));
  bus.publish(1);
  bus.publish(2);
  assert.deepEqual(a, [1, 2]);
  assert.deepEqual(b, [1, 2]);
  assert.equal(bus.latest(), 2);
  offA();
  bus.publish(3);
  assert.deepEqual(a, [1, 2]);
  assert.deepEqual(b, [1, 2, 3]);
  const late: number[] = [];
  bus.subscribe((v) => late.push(v));
  assert.deepEqual(late, []);
  bus.clear();
  assert.equal(bus.latest(), null);
  bus.publish(4);
  assert.deepEqual(b, [1, 2, 3]);
});

test("face box spans the landmarks, and is null with none", () => {
  const b = faceBox(face(0.4))!;
  close(b.y0, 0.2); close(b.y1, 0.6); assert.ok(b.x1 > b.x0);
  assert.equal(faceBox([]), null);
  assert.equal(faceBox([{ x: NaN, y: 0 }]), null);
});

test("luma: a bright face on a dark surround, a backlit face, and a picture with no face", () => {
  const W = 20, H = 20;
  const img = (inside: number, ring: number, far: number) => {
    const d = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W, v = (y + 0.5) / H;
      const g = u >= 0.4 && u <= 0.6 && v >= 0.4 && v <= 0.6 ? inside : u >= 0.3 && u <= 0.7 && v >= 0.3 && v <= 0.7 ? ring : far;
      const i = (y * W + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = g; d[i + 3] = 255;
    }
    return d;
  };
  const box = { x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6 };
  const a = measureLuma(img(200, 40, 10), W, H, box);
  close(a.faceLuma, 200, 0.5); close(a.surroundLuma, 40, 0.5);
  const b = measureLuma(img(60, 240, 240), W, H, box);
  assert.ok(b.surroundLuma > b.faceLuma * SENSOR.backlitRatio);
  assert.deepEqual(gate(face(), { fps: 15, ...b }), { ok: false, reason: "lighting" });
  const none = measureLuma(img(90, 90, 90), W, H, null);
  close(none.faceLuma, 90, 0.5); close(none.surroundLuma, 90, 0.5);
  assert.deepEqual(measureLuma(new Uint8ClampedArray(0), 0, 0, null), { faceLuma: 0, surroundLuma: 0 });
});

console.log(`\n${passed} passed`);
