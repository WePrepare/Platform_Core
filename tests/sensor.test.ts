/**
 * The presence sensor's main-thread client (src/presence/sensor.ts), pinned with a fake worker and camera.
 *
 *   npm test        (Node 22+ runs TypeScript directly)
 */
import assert from "node:assert/strict";

import { createThrottle, type PresenceFrame } from "../src/presence/frame.ts";
import { createSensorClient, SENSOR_CLIENT, type FromWorker, type SensorStatus, type ToWorker, type WorkerLike } from "../src/presence/sensor.ts";

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

class FakeWorker implements WorkerLike {
  sent: ToWorker[] = [];
  terminated = false;
  onmessage: WorkerLike["onmessage"] = null;
  onerror: WorkerLike["onerror"] = null;
  postMessage(m: ToWorker) { this.sent.push(m); }
  terminate() { this.terminated = true; }
  say(m: FromWorker) { this.onmessage?.({ data: m }); }
  of(type: ToWorker["type"]) { return this.sent.filter((m) => m.type === type); }
}

const frame = (t: number): PresenceFrame => ({
  t, facePresent: true, faceCount: 1, headYawDeg: 0, headPitchDeg: 0, headRollDeg: 0,
  headOffset: { x: 0, y: 0, z: 0 }, eyeDir: null, quality: { ok: true },
});

function rig(over: { fps?: () => number; grab?: () => Promise<ImageBitmap | null> } = {}) {
  let t = 0;
  const workers: FakeWorker[] = [];
  const published: PresenceFrame[] = [];
  const statuses: SensorStatus[] = [];
  const closed: number[] = [];
  const bitmap = () => ({ close: () => closed.push(t) }) as unknown as ImageBitmap;
  const client = createSensorClient({
    createWorker: () => { const w = new FakeWorker(); workers.push(w); return w; },
    grab: over.grab ?? (async () => bitmap()),
    fps: over.fps ?? (() => 15),
    now: () => t,
    publish: (f) => published.push(f),
    rate: createThrottle(),
    cameraFps: () => 30,
    wasmBase: "/wasm",
    modelUrl: "/model.task",
    onStatus: (s) => statuses.push(s),
  });
  return { client, workers, published, statuses, closed, at: (ms: number) => { t = ms; }, last: () => workers[workers.length - 1] };
}

await test("start spawns one worker, asks it to load the given model, and runs when it is ready", () => {
  const r = rig();
  r.client.start();
  r.client.start();
  assert.equal(r.workers.length, 1);
  assert.deepEqual(r.last().sent[0], { type: "init", wasmBase: "/wasm", modelUrl: "/model.task" });
  assert.equal(r.client.status(), "loading");
  r.last().say({ type: "ready" });
  assert.equal(r.client.status(), "running");
});

await test("nothing is sent before the worker is ready", async () => {
  const r = rig();
  r.client.start();
  await r.client.tick();
  assert.equal(r.last().of("frame").length, 0);
});

await test("a picture goes out at the plan's rate, one at a time, with the camera's own rate, and the frame comes back to the bus", async () => {
  const r = rig();
  r.client.start();
  r.last().say({ type: "ready" });
  r.at(100);
  await r.client.tick();
  const sent = r.last().of("frame");
  assert.equal(sent.length, 1);
  assert.equal((sent[0] as Extract<ToWorker, { type: "frame" }>).fps, 30);
  r.at(300);
  await r.client.tick();
  assert.equal(r.last().of("frame").length, 1, "still waiting for the first answer");
  r.last().say({ type: "frame", frame: frame(100) });
  assert.equal(r.published.length, 1);
  r.at(400);
  await r.client.tick();
  assert.equal(r.last().of("frame").length, 2);
});

await test("a rate of 0 sends nothing, and silence is not a stall", async () => {
  const r = rig({ fps: () => 0 });
  r.client.start();
  r.last().say({ type: "ready" });
  for (let t = 0; t < 60000; t += 1000) { r.at(t); await r.client.tick(); }
  assert.equal(r.last().of("frame").length, 0);
  assert.equal(r.client.status(), "running");
  assert.equal(r.workers.length, 1);
});

await test("a model that will not load makes the sensor unavailable, with no restart", () => {
  const r = rig();
  r.client.start();
  r.last().say({ type: "error", stage: "load", message: "no" });
  assert.equal(r.client.status(), "unavailable");
  assert.equal(r.workers.length, 1);
  assert.equal(r.last().terminated, true);
});

await test("a crash gets one restart; a second crash is unavailable for good", async () => {
  const r = rig();
  r.client.start();
  r.last().say({ type: "ready" });
  r.last().onerror?.({});
  assert.equal(r.client.status(), "restarting");
  assert.equal(r.workers.length, 2);
  assert.equal(r.workers[0].terminated, true);
  r.last().say({ type: "ready" });
  assert.equal(r.client.status(), "running");
  r.last().onerror?.({});
  assert.equal(r.client.status(), "unavailable");
  assert.equal(r.workers.length, 2);
  r.at(10000);
  await r.client.tick();
  assert.equal(r.last().of("frame").length, 0);
});

await test("an unanswered picture past the stall limit is a crash; a late answer from the old worker is ignored", async () => {
  const r = rig();
  r.client.start();
  const old = r.last();
  old.say({ type: "ready" });
  r.at(100);
  await r.client.tick();
  r.at(100 + SENSOR_CLIENT.stallMs + 1);
  await r.client.tick();
  assert.equal(r.client.status(), "restarting");
  assert.equal(r.workers.length, 2);
  old.say({ type: "frame", frame: frame(1) });
  assert.equal(r.published.length, 0);
});

await test("a failed frame is dropped and the next one is tried", async () => {
  const r = rig();
  r.client.start();
  r.last().say({ type: "ready" });
  r.at(100);
  await r.client.tick();
  r.last().say({ type: "error", stage: "detect", message: "x" });
  assert.equal(r.client.status(), "running");
  r.at(300);
  await r.client.tick();
  assert.equal(r.last().of("frame").length, 2);
});

await test("no camera picture: nothing sent and the next tick tries again", async () => {
  let have = false;
  const r = rig({ grab: async () => (have ? ({ close() {} } as unknown as ImageBitmap) : null) });
  r.client.start();
  r.last().say({ type: "ready" });
  r.at(100);
  await r.client.tick();
  assert.equal(r.last().of("frame").length, 0);
  have = true;
  r.at(300);
  await r.client.tick();
  assert.equal(r.last().of("frame").length, 1);
});

await test("stopping while a picture is being grabbed closes that picture instead of sending it", async () => {
  let release!: (b: ImageBitmap) => void;
  const r = rig({ grab: () => new Promise((res) => { release = res; }) });
  r.client.start();
  r.last().say({ type: "ready" });
  r.at(100);
  const ticking = r.client.tick();
  r.client.stop();
  release({ close: () => r.closed.push(-1) } as unknown as ImageBitmap);
  await ticking;
  assert.deepEqual(r.closed, [-1]);
  assert.equal(r.workers[0].of("frame").length, 0);
});

await test("stop tells the worker to close, ends it, and goes idle; it can be started again", () => {
  const r = rig();
  r.client.start();
  r.last().say({ type: "ready" });
  r.client.stop();
  assert.equal(r.workers[0].of("close").length, 1);
  assert.equal(r.workers[0].terminated, true);
  assert.equal(r.client.status(), "idle");
  r.client.start();
  assert.equal(r.workers.length, 2);
  assert.deepEqual(r.statuses, ["loading", "running", "idle", "loading"]);
});

console.log(`\n${passed} passed`);
