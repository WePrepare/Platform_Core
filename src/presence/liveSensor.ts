/**
 * The browser wiring for the presence sensor (M23): the real worker, the student's camera, and the real clock handed to
 * `createSensorClient`. Everything with logic is in `frame.ts` and `sensor.ts`, which are tested; this file only connects
 * them to the browser, and it is the part that needs a camera to check.
 *
 * Call it only after the student has said yes on the consent card (FR-23.2): starting it is what fetches the model.
 */
import { createFpsMeter, createThrottle } from "./frame";
import type { PresenceFrame } from "./frame";
import { createSensorClient } from "./sensor";
import type { SensorStatus, WorkerLike } from "./sensor";

export interface LiveSensorOptions {
  /** The camera element the student's tile already opens. Not a new stream: the camera is read once. */
  video: () => HTMLVideoElement | null;
  /** A **classic** worker built from `worker.ts` by the consumer's bundler (see the note in `worker.ts`: a module worker cannot load MediaPipe's runtime). */
  createWorker: () => Worker;
  publish: (frame: PresenceFrame) => void;
  /** `resolveFeatures().sensorFps` from M23: 0 turns the sensor off, and the ladder lowers it. */
  fps: () => number;
  /** Where the MediaPipe runtime (`wasm/`) and the `face_landmarker.task` model are served from. */
  wasmBase: string;
  modelUrl: string;
  /** Milliseconds since the session started (M12's clock). Defaults to the page's own. */
  now?: () => number;
  onStatus?: (s: SensorStatus) => void;
  /** How often to look for a due frame. */
  pollMs?: number;
}

/** [chosen] The picture sent to the worker is no wider than this: the landmarks are normalised, and a smaller picture is faster. */
const SEND_WIDTH = 480;

export function startLiveSensor(o: LiveSensorOptions) {
  const now = o.now ?? (() => performance.now());
  const camera = createFpsMeter();
  let cameraFps = 0;
  let videoCb: number | null = null;
  let watching: HTMLVideoElement | null = null;

  // The camera's own rate, from the frames the video element presents.
  const watch = () => {
    const v = o.video();
    if (v && v !== watching && "requestVideoFrameCallback" in v) {
      watching = v;
      const onFrame = (t: number) => {
        cameraFps = camera.tick(t);
        if (watching === v) videoCb = v.requestVideoFrameCallback(onFrame);
      };
      videoCb = v.requestVideoFrameCallback(onFrame);
    }
  };

  const client = createSensorClient({
    createWorker: () => o.createWorker() as unknown as WorkerLike,
    grab: async () => {
      const v = o.video();
      if (!v || v.readyState < 2 || v.videoWidth === 0) return null;
      const scale = Math.min(1, SEND_WIDTH / v.videoWidth);
      return createImageBitmap(v, { resizeWidth: Math.round(v.videoWidth * scale), resizeHeight: Math.round(v.videoHeight * scale) });
    },
    // A hidden tab pauses the sensor (EC-23.14): nothing is sent, nothing is held.
    fps: () => (typeof document !== "undefined" && document.hidden ? 0 : o.fps()),
    now,
    publish: o.publish,
    rate: createThrottle(),
    cameraFps: () => cameraFps,
    wasmBase: o.wasmBase,
    modelUrl: o.modelUrl,
    onStatus: o.onStatus,
  });

  client.start();
  const timer = setInterval(() => {
    watch();
    void client.tick();
  }, o.pollMs ?? 33);

  return {
    status: client.status,
    stop() {
      clearInterval(timer);
      if (watching && videoCb !== null) watching.cancelVideoFrameCallback(videoCb);
      watching = null;
      client.stop();
    },
  };
}
