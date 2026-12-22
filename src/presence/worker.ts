/**
 * The presence sensor's Web Worker (M23 FR-23.1, spec 6.1): MediaPipe's Face Landmarker, on the student's device, off the
 * main thread. A picture comes in, a `PresenceFrame` goes out. The picture is closed as soon as it has been read, the
 * landmarks never leave this file, and nothing is fetched until `init`, which the page sends only after consent.
 *
 * Messages are `ToWorker` and `FromWorker` in `sensor.ts`. Bundle this file as its own worker entry.
 *
 * **It must run as a classic worker, not a module worker.** MediaPipe (tasks-vision 1.4.0) loads its runtime with
 * `importScripts`; in a module worker that does not exist and `init` fails with "ModuleFactory not set". Checked in a
 * browser: a classic bundle (esbuild, iife) loads and detects, the same code as an ES-module worker does not. The
 * client treats that failure like any load failure: the sensor is `unavailable` and the room is today's room. A
 * fallback through the library's `self.import` hook was tried and did not work, so it is not here.
 */
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";

import { buildFrame, createBaseline, faceBox, faceHeight, measureLuma } from "./frame";
import type { FrameMeasures, LandmarkerResult } from "./frame";
import type { FromWorker, ToWorker } from "./sensor";

const ctx = self as unknown as {
  postMessage(m: FromWorker): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  close(): void;
};

/** The picture is shrunk this far to measure brightness: enough for a mean, cheap enough for every frame. */
const LUMA_W = 64;
const LUMA_H = 48;

let landmarker: FaceLandmarker | null = null;
let baseline = createBaseline();
let lastStamp = 0;
let canvas: OffscreenCanvas | null = null;

async function init(wasmBase: string, modelUrl: string) {
  const fileset = await FilesetResolver.forVisionTasks(wasmBase);
  const options = (delegate: "GPU" | "CPU") => ({
    baseOptions: { modelAssetPath: modelUrl, delegate },
    runningMode: "VIDEO" as const,
    // Two, so that a second face in frame is counted (EC-23.7); the larger one is the student.
    numFaces: 2,
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: true,
  });
  try {
    landmarker = await FaceLandmarker.createFromOptions(fileset, options("GPU"));
  } catch {
    // No usable GPU in the worker: the CPU path is slower and the ladder will shed work if the heads suffer.
    landmarker = await FaceLandmarker.createFromOptions(fileset, options("CPU"));
  }
  baseline = createBaseline();
  lastStamp = 0;
}

function measure(bitmap: ImageBitmap, result: LandmarkerResult, fps: number): FrameMeasures {
  canvas ??= new OffscreenCanvas(LUMA_W, LUMA_H);
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) return { faceLuma: 128, surroundLuma: 128, fps };
  g.drawImage(bitmap, 0, 0, LUMA_W, LUMA_H);
  const px = g.getImageData(0, 0, LUMA_W, LUMA_H).data;
  let pick = result.faceLandmarks[0];
  for (const f of result.faceLandmarks) if (faceHeight(f) > faceHeight(pick)) pick = f;
  return { ...measureLuma(px, LUMA_W, LUMA_H, pick ? faceBox(pick) : null), fps };
}

ctx.onmessage = async (e) => {
  const m = e.data;
  if (m.type === "init") {
    try {
      await init(m.wasmBase, m.modelUrl);
      ctx.postMessage({ type: "ready" });
    } catch (err) {
      ctx.postMessage({ type: "error", stage: "load", message: String(err) });
    }
  } else if (m.type === "frame") {
    try {
      if (!landmarker) return;
      lastStamp = Math.max(lastStamp + 1, m.t); // the landmarker needs strictly rising timestamps
      const result = landmarker.detectForVideo(m.bitmap, lastStamp) as unknown as LandmarkerResult;
      ctx.postMessage({ type: "frame", frame: buildFrame(m.t, result, measure(m.bitmap, result, m.fps), baseline) });
    } catch (err) {
      ctx.postMessage({ type: "error", stage: "detect", message: String(err) });
    } finally {
      m.bitmap.close();
    }
  } else if (m.type === "close") {
    landmarker?.close();
    landmarker = null;
    ctx.close();
  }
};
