/**
 * The face's frames, read by the audio's clock (src/voice/face.ts), pinned.
 *
 *   npm test        (Node 22+ runs TypeScript directly)
 */
import assert from "node:assert/strict";

import {
  ARKIT_NAMES,
  FACE_LOOKAHEAD_S,
  REST,
  blinker,
  blinkShape,
  faceDriver,
  headPose,
  jawOnly,
  settle,
  shiftedCamera,
  DEPTH_MAX_CM,
  weightsAt,
  type FaceFrames,
} from "../src/voice/face.ts";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const close = (actual: number | undefined, expected: number, message?: string) =>
  assert.ok(Math.abs((actual ?? NaN) - expected) < 1e-9, `${message ?? ""} ${actual} != ${expected}`);

const face: FaceFrames = {
  fps: 30,
  names: ["jawOpen", "mouthClose"],
  frames: Array.from({ length: 60 }, (_, i) => [i / 100, 1 - i / 100]),
};

test("the frame is the one for the audio's time, a frame ahead", () => {
  close(weightsAt(face, 1.0).jawOpen, 31 / 100, "1.0 s plus one frame of lookahead is frame 31");
  close(weightsAt(face, 1.0, 0).jawOpen, 30 / 100);
  assert.ok(FACE_LOOKAHEAD_S > 0 && FACE_LOOKAHEAD_S < 0.1);
});

test("between two frames, the face is between them", () => {
  close(weightsAt(face, 1.0 + 0.5 / 30, 0).jawOpen, 0.305);
  close(weightsAt(face, 1.0 + 0.25 / 30, 0).mouthClose, 1 - 0.3025);
});

test("before the start and past the end, the nearest frame", () => {
  assert.equal(weightsAt(face, -1).jawOpen, 0);
  close(weightsAt(face, 99).jawOpen, 59 / 100, "a sentence ends at rest");
});

test("every name gets its value", () => {
  assert.deepEqual(Object.keys(weightsAt(face, 0.5)).sort(), ["jawOpen", "mouthClose"]);
  assert.deepEqual(weightsAt({ fps: 30, names: ["jawOpen"], frames: [] }, 1), {});
});

test("with no frames the jaw follows how open the mouth is, within range", () => {
  assert.equal(jawOnly(0).jawOpen, 0);
  assert.ok(jawOnly(1).jawOpen! > jawOnly(0.5).jawOpen!);
  assert.equal(jawOnly(5).jawOpen, jawOnly(1).jawOpen, "never past fully open");
  for (const v of Object.values(jawOnly(1))) assert.ok(v >= 0 && v <= 1);
});

test("rest is all 52 ARKit channels at zero", () => {
  assert.equal(ARKIT_NAMES.length, 52);
  assert.equal(new Set(ARKIT_NAMES).size, 52);
  assert.deepEqual(Object.keys(REST).sort(), [...ARKIT_NAMES].sort());
  assert.ok(Object.values(REST).every((v) => v === 0));
});

test("a face settles to rest the way it was open, and gets there", () => {
  const open = { jawOpen: 0.4, mouthFunnel: 0.2 };
  const after = settle(open, 0.05);
  assert.ok(after.jawOpen! < 0.4 && after.jawOpen! > 0);
  close(after.jawOpen! / after.mouthFunnel!, 2, "every channel by the same share");
  assert.equal(settle(open, 1).jawOpen, 0, "shut within a second");
  assert.deepEqual(settle(open, 0), open, "no time, no change");
});

test("a blink falls fast, lifts slower, and never quite to fully shut", () => {
  assert.equal(blinkShape(-1), 0);
  assert.equal(blinkShape(400), 0);
  const peak = Math.max(...Array.from({ length: 261 }, (_, ms) => blinkShape(ms)));
  close(peak, 0.95);
  assert.ok(blinkShape(40) > blinkShape(80 + 90) - 0.2, "half shut at 40 ms on the way down");
  // Half-way down takes less time than half-way back up.
  const down = Array.from({ length: 261 }, (_, ms) => ms).find((ms) => blinkShape(ms) >= 0.475)!;
  const up = Array.from({ length: 261 }, (_, ms) => ms).reverse().find((ms) => blinkShape(ms) >= 0.475)! - 80;
  assert.ok(down < up, `${down} ms down vs ${up} ms up`);
});

test("faces blink about sixteen times a minute, each its own way", () => {
  const count = (seed: string) => {
    const lids = blinker(seed);
    let blinks = 0;
    let shut = false;
    for (let ms = 0; ms < 600_000; ms += 10) {
      const now = lids(ms / 1000) > 0.5;
      if (now && !shut) blinks += 1;
      shut = now;
    }
    return blinks / 10;
  };
  const a = count("professor");
  const b = count("bar_raiser");
  assert.ok(a >= 12 && a <= 22, `professor blinks ${a} a minute`);
  assert.ok(b >= 12 && b <= 22, `bar_raiser blinks ${b} a minute`);
  const first = blinker("professor");
  const again = blinker("professor");
  const other = blinker("bar_raiser");
  let same = true;
  let differs = false;
  for (let ms = 0; ms < 60_000; ms += 10) {
    if (first(ms / 1000) !== again(ms / 1000)) same = false;
    if (blinker("professor")(ms / 1000) !== other(ms / 1000)) differs = true;
  }
  assert.ok(same, "one face blinks the same way twice");
  assert.ok(differs, "two faces do not blink together");
});

test("the head moves only while speaking or listening, and only a little", () => {
  assert.equal(headPose(3, 0.2, 0.1, 0, 0, 1), null, "idle: the clip alone");
  const limit = (5 * Math.PI) / 180;
  for (let s = 0; s < 30; s += 0.05) {
    for (const [open, usual] of [[0, 0], [0.4, 0], [0.2, 0.2], [1, 0]]) {
      for (const pose of [headPose(s, open!, usual!, 1, 0, 2), headPose(s, open!, usual!, 0, 1, 2)]) {
        for (const angle of pose!.head) assert.ok(Math.abs(angle) <= limit, `${angle} at ${s}s`);
      }
    }
  }
  const plain = headPose(2, 0.1, 0.1, 1, 0, 0)!.head[0];
  const stressed = headPose(2, 0.25, 0.1, 1, 0, 0)!.head[0];
  assert.ok(stressed > plain, "a stressed word nods the chin down");
});

test("every frame names all 52 channels, speech passes through untouched", () => {
  const driver = faceDriver("professor");
  const speech = { jawOpen: 0.3, mouthFunnel: 0.12 };
  const frame = driver.frame(10, speech, false);
  assert.deepEqual(Object.keys(frame).sort(), [...ARKIT_NAMES].sort());
  assert.equal(frame.jawOpen, 0.3, "the lip sync is the audio's: no easing");
  assert.equal(frame.mouthFunnel, 0.12);
  assert.equal(frame.mouthSmileLeft, 0);
});

test("a speaker cut off mid-word closes their mouth (it used to stay open)", () => {
  const driver = faceDriver("professor");
  let now = 100;
  for (let i = 0; i < 30; i++, now += 1 / 60) driver.frame(now, { jawOpen: 0.5, mouthLowerDownLeft: 0.4 }, false);
  const cut = driver.frame(now, null, false);
  assert.ok(cut.jawOpen! > 0.3, "eased, not snapped, the frame it stops");
  for (let i = 0; i < 24; i++) driver.frame((now += 1 / 60), null, false);
  const later = driver.frame((now += 1 / 60), null, false);
  assert.ok(later.jawOpen! < 0.01, `shut within ~0.4 s: ${later.jawOpen}`);
  assert.ok(later.mouthLowerDownLeft! < 0.01);
});

test("the head eases in when speech starts and out when it stops", () => {
  const driver = faceDriver("professor");
  let now = 0;
  driver.frame(now, null, false);
  assert.equal(driver.pose(), null, "idle: the clip alone");
  driver.frame((now += 1 / 60), { jawOpen: 0.2 }, false);
  const first = driver.pose()!.head.map(Math.abs);
  assert.ok(first.every((angle) => angle < (0.3 * Math.PI) / 180), "no snap on the first frame");
  for (let i = 0; i < 120; i++) driver.frame((now += 1 / 60), { jawOpen: 0.2 }, false);
  assert.notEqual(driver.pose(), null);
  for (let i = 0; i < 600; i++) driver.frame((now += 1 / 60), null, false);
  assert.equal(driver.pose(), null, "back to the clip alone once quiet");
});

test("listening, the head nods now and then", () => {
  const driver = faceDriver("professor");
  let now = 0;
  let deepest = 0;
  for (let i = 0; i < 60 * 12; i++) {
    driver.frame((now += 1 / 60), null, true);
    deepest = Math.max(deepest, driver.pose()?.head[0] ?? 0);
  }
  assert.ok(deepest > (1.5 * Math.PI) / 180, `a nod of ${(deepest * 180) / Math.PI} degrees`);
});

test("faces blink while they speak too", () => {
  const driver = faceDriver("professor");
  let now = 0;
  let shut = 0;
  for (let i = 0; i < 60 * 12; i++) {
    const frame = driver.frame((now += 1 / 60), { jawOpen: 0.2, eyeBlinkLeft: 0, eyeBlinkRight: 0 }, false);
    shut = Math.max(shut, frame.eyeBlinkLeft!);
    assert.equal(frame.eyeBlinkLeft, frame.eyeBlinkRight, "both eyes together");
  }
  assert.ok(shut > 0.9);
});

test("thinking, the head glances down and aside, and comes back to speak", () => {
  const driver = faceDriver("professor");
  let now = 0;
  let frame = driver.frame(now, null, false, true);
  for (let i = 0; i < 120; i++) frame = driver.frame((now += 1 / 60), null, false, true);
  const [down, aside] = driver.pose()!.head;
  assert.ok(down! > (1.5 * Math.PI) / 180 && aside! > (2 * Math.PI) / 180, `${down} ${aside}`);
  assert.ok(frame.eyeLookDownLeft! > 0.15, "the eyes go with it");
  for (let i = 0; i < 90; i++) frame = driver.frame((now += 1 / 60), { jawOpen: 0.2 }, false, true);
  assert.ok(frame.eyeLookDownLeft! < 0.02, "speaking, they look back");
  const limit = (5 * Math.PI) / 180;
  for (const angle of driver.pose()!.head) assert.ok(Math.abs(angle) <= limit + 1e-12);
});

test("every turn of the head stays within five degrees, whatever overlaps", () => {
  const limit = (5 * Math.PI) / 180;
  for (let s = 0; s < 20; s += 0.1) {
    for (const angle of headPose(s, 1, 0, 1, 1, 0.3, 1)!.head) assert.ok(Math.abs(angle) <= limit + 1e-12);
  }
});

// v0.44.0: a face can be told where to look (M23 panel gaze).
const DEG = Math.PI / 180;
/** Runs a driver at 30 frames a second from `from` to `to` seconds. */
function look(driver: ReturnType<typeof faceDriver>, from: number, to: number, gaze: { x: number; y: number } | null) {
  let frame: Record<string, number> = {};
  for (let s = from; s <= to; s += 1 / 30) frame = driver.frame(s, null, false, false, gaze);
  return frame;
}

test("told to look to screen right, the eyes and the head turn there", () => {
  const driver = faceDriver("a");
  const frame = look(driver, 0, 0.7, { x: 1, y: 0 });
  assert.ok(frame.eyeLookOutLeft! > 0.3 && frame.eyeLookInRight! > 0.3, "the head's own left is the screen's right");
  assert.equal(frame.eyeLookInLeft, 0);
  assert.equal(frame.eyeLookOutRight, 0);
  look(driver, 0.7, 3, { x: 1, y: 0 });
  const yaw = driver.pose()!.head[1] / DEG;
  assert.ok(yaw > 10 && yaw <= 14.001, `a clear turn, never past fourteen degrees: ${yaw}`);
});

test("screen left mirrors it, and below tips the eyes and chin down", () => {
  const driver = faceDriver("a");
  const frame = look(driver, 0, 3, { x: -1, y: 1 });
  assert.ok(frame.eyeLookInLeft! > 0.3 && frame.eyeLookOutRight! > 0.3);
  assert.ok(frame.eyeLookDownLeft! > 0.2);
  assert.ok(driver.pose()!.head[1] < -10 * DEG);
  assert.ok(driver.pose()!.head[0] > 3 * DEG);
});

test("the eyes lead and the head follows", () => {
  const driver = faceDriver("a");
  const frame = look(driver, 0, 0.15, { x: 1, y: 0 });
  const eyes = frame.eyeLookOutLeft! / 0.5;
  const head = driver.pose()!.head[1] / (14 * DEG);
  assert.ok(eyes > head * 2, `eyes ${eyes}, head ${head}`);
});

test("released, the face comes back and the idle clip has the head again", () => {
  const driver = faceDriver("a");
  look(driver, 0, 2, { x: 1, y: 0 });
  const frame = look(driver, 2, 7, null);
  assert.ok(frame.eyeLookOutLeft! < 0.001);
  assert.equal(driver.pose(), null);
});

test("a gaze outside the range is held to it", () => {
  const driver = faceDriver("a");
  const frame = look(driver, 0, 3, { x: 40, y: -40 });
  assert.ok(frame.eyeLookOutLeft! <= 0.5 + 1e-9);
  assert.ok(driver.pose()!.head[1] <= 14 * DEG + 1e-9);
});

// v0.45.0: the room directs nods, brows and the view (M23).
type Cues = { nod?: boolean; attentive?: number };
/** A listening head run at 30 frames a second; `cues` may change with the time. Returns the pitch at each frame. */
function listen(driver: ReturnType<typeof faceDriver>, from: number, to: number, cues: (s: number) => Cues, speech: Record<string, number> | null = null) {
  const pitch: number[] = [];
  let frame: Record<string, number> = {};
  for (let s = from; s <= to + 1e-9; s += 1 / 30) {
    frame = driver.frame(s, speech, true, false, null, cues(s));
    pitch.push((driver.pose()?.head[0] ?? 0) / DEG);
  }
  return { pitch, frame };
}

test("given a nod source, the head no longer nods on its own clock while it listens", () => {
  const own = listen(faceDriver("a"), 0, 11, () => ({}));
  assert.ok(Math.max(...own.pitch) > 1.5, "without a source it still nods every five and a half seconds");
  const directed = listen(faceDriver("a"), 0, 11, () => ({ nod: false }));
  assert.ok(Math.max(...directed.pitch.map(Math.abs)) < 0.01, "with a source that says no, it does not");
});

test("a nod starts when nod turns true: down about three and a half degrees, mid-nod, and back", () => {
  const driver = faceDriver("a");
  listen(driver, 0, 3, () => ({ nod: false }));
  const { pitch } = listen(driver, 3 + 1 / 30, 4.5, (s) => ({ nod: s >= 3.2 && s < 3.5 }));
  const peak = Math.max(...pitch);
  assert.ok(peak > 3.2 && peak <= 3.5 + 1e-6, `peak ${peak}`);
  const at = (s: number) => pitch[Math.round((s - 3 - 1 / 30) * 30)];
  assert.ok(at(3.2 + 0.275) > 3, "deepest about half way through");
  assert.ok(Math.abs(at(4.2)) < 0.01, "back up afterwards");
});

test("a nod held true is one nod, and the next change to true is another", () => {
  const driver = faceDriver("a");
  const first = listen(driver, 0, 2, (s) => ({ nod: s >= 0.5 }));
  const tail = first.pitch.slice(Math.round(1.3 * 30));
  assert.ok(tail.every((p) => Math.abs(p) < 0.01), "one nod, not a nod every frame");
  listen(driver, 2 + 1 / 30, 2.5, () => ({ nod: false }));
  const again = listen(driver, 2.5 + 1 / 30, 3.3, () => ({ nod: true }));
  assert.ok(Math.max(...again.pitch) > 3, "a second nod");
});

test("attentive lifts a listener's brows, and nothing at 0, not given, or while speaking", () => {
  const full = listen(faceDriver("a"), 0, 4, () => ({ attentive: 1 })).frame;
  assert.ok(full.browInnerUp! > 0.2 && full.browInnerUp! <= 0.22 + 1e-9, `${full.browInnerUp}`);
  assert.ok(full.browOuterUpLeft! > 0.07 && full.browOuterUpLeft! <= 0.08 + 1e-9);
  assert.ok(listen(faceDriver("a"), 0, 4, () => ({ attentive: 0 })).frame.browInnerUp! < 1e-9);
  assert.ok(listen(faceDriver("a"), 0, 4, () => ({})).frame.browInnerUp! < 1e-9);
  const heard = listen(faceDriver("a"), 0, 4, () => ({ attentive: 1 }), { jawOpen: 0.3 }).frame;
  assert.ok(heard.browInnerUp! < 0.01, "a speaker's brows are the speech's own");
  assert.ok(listen(faceDriver("a"), 0, 4, () => ({ attentive: 9 })).frame.browInnerUp! <= 0.22 + 1e-9, "held to 1");
  assert.ok(listen(faceDriver("a"), 0, 4, () => ({ attentive: NaN })).frame.browInnerUp! < 1e-9);
});

test("the brows ease in rather than snap", () => {
  const driver = faceDriver("a");
  const early = listen(driver, 0, 0.1, () => ({ attentive: 1 })).frame.browInnerUp!;
  assert.ok(early > 0 && early < 0.1, `${early}`);
});

test("the depth camera: shifted opposite ways on each axis, held to three centimetres, and untouched when not asked", () => {
  const base = [0, 1.708, 0.46] as const;
  assert.deepEqual(shiftedCamera(base, null), [0, 1.708, 0.46]);
  const a = shiftedCamera(base, { x: 2, y: 0 });
  close(a[0], 0.02); close(a[1], 1.708); close(a[2], 0.46);
  const b = shiftedCamera(base, { x: 0, y: 2 });
  close(b[1], 1.708 - 0.02, "positive y is down");
  const far = shiftedCamera(base, { x: 99, y: -99 });
  close(far[0], DEPTH_MAX_CM / 100); close(far[1], 1.708 + DEPTH_MAX_CM / 100);
  assert.deepEqual(shiftedCamera(base, { x: NaN, y: Infinity }), [0, 1.708, 0.46]);
  assert.deepEqual([...base], [0, 1.708, 0.46], "the base is not changed");
});


console.log(`\n${passed} passed`);
