/**
 * The presence sensor, main-thread side (M23 FR-23.1, FR-23.13, spec 6.1 and 10). It hands camera pictures to the
 * worker at the rate the degradation ladder allows, receives `PresenceFrame`s back, and puts them on the bus. A picture
 * goes to the worker and is closed; only the small frame the worker computes ever comes back, and nothing is stored or
 * sent anywhere (FR-23.15).
 *
 * Failure follows the spec's rule that the worst case is today's room: a model that will not load means the sensor is
 * `unavailable` for the session; a worker that crashes or stalls gets one restart, then the same. Pure of the browser:
 * the worker, the camera grab, the clock and the rate-keepers are handed in, so this is tested with fakes. The wiring that
 * hands in the real ones is `liveSensor.ts`.
 */
import type { PresenceFrame } from "./frame";

export type SensorStatus = "idle" | "loading" | "running" | "restarting" | "unavailable";

export type ToWorker =
  | { type: "init"; wasmBase: string; modelUrl: string }
  | { type: "frame"; t: number; fps: number; bitmap: ImageBitmap }
  | { type: "close" };

export type FromWorker =
  | { type: "ready" }
  | { type: "error"; stage: "load" | "detect"; message: string }
  | { type: "frame"; frame: PresenceFrame };

export interface WorkerLike {
  postMessage(message: ToWorker, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: { data: FromWorker }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

export const SENSOR_CLIENT = {
  /** [chosen] A picture sent to the worker that is not answered within this long means the worker is treated as crashed. */
  stallMs: 4000,
  /** Restarts allowed after a crash or stall (spec 10: one attempt, then off). */
  restarts: 1,
} as const;

export interface SensorClientDeps {
  createWorker: () => WorkerLike;
  /** The current camera picture as a bitmap, or null when there is none (no camera, paused, not ready). */
  grab: () => Promise<ImageBitmap | null>;
  /** The speaking head's budget: the sensor's frame rate right now, 0 when it should be off (`resolveFeatures().sensorFps`). */
  fps: () => number;
  now: () => number;
  /** Where frames go. */
  publish: (frame: PresenceFrame) => void;
  /** The throttle from `frame.ts`. */
  rate: { due(t: number, fps: number): boolean };
  /**
   * The camera's own frame rate, for the quality gate: not the rate the sensor samples at, which the ladder lowers on
   * purpose and which would fail the gate's floor by design.
   */
  cameraFps: () => number;
  /** The model and runtime locations: handed in so nothing is fetched before the caller has the student's consent. */
  wasmBase: string;
  modelUrl: string;
  onStatus?: (s: SensorStatus) => void;
}

export function createSensorClient(d: SensorClientDeps) {
  let status: SensorStatus = "idle";
  let worker: WorkerLike | null = null;
  let restartsLeft: number = SENSOR_CLIENT.restarts;
  let inFlight = false;
  let lastHeard = 0;
  let sentAt = 0;
  let generation = 0;

  const set = (s: SensorStatus) => {
    if (s !== status) {
      status = s;
      d.onStatus?.(s);
    }
  };

  function spawn() {
    const mine = ++generation;
    const w = d.createWorker();
    worker = w;
    inFlight = false;
    lastHeard = d.now();
    w.onmessage = (e) => {
      if (mine !== generation) return; // a message from a worker already replaced
      lastHeard = d.now();
      const m = e.data;
      if (m.type === "ready") set("running");
      else if (m.type === "frame") {
        inFlight = false;
        d.publish(m.frame);
      } else if (m.type === "error") {
        if (m.stage === "load") giveUp();
        else {
          inFlight = false; // one failed frame is dropped; a worker that keeps failing stalls and is restarted
        }
      }
    };
    w.onerror = () => {
      if (mine === generation) crashed();
    };
    w.postMessage({ type: "init", wasmBase: d.wasmBase, modelUrl: d.modelUrl });
  }

  function stopWorker() {
    generation++;
    if (worker) {
      try {
        worker.postMessage({ type: "close" });
      } catch {
        /* already gone */
      }
      worker.terminate();
    }
    worker = null;
    inFlight = false;
  }

  function giveUp() {
    stopWorker();
    set("unavailable");
  }

  function crashed() {
    stopWorker();
    if (restartsLeft > 0) {
      restartsLeft--;
      set("restarting");
      spawn();
    } else set("unavailable");
  }

  return {
    status: () => status,
    start() {
      if (status !== "idle") return;
      set("loading");
      restartsLeft = SENSOR_CLIENT.restarts;
      spawn();
    },
    stop() {
      stopWorker();
      set("idle");
    },
    /** Call often (a timer or each animation frame). Sends a picture only when the plan's rate says one is due. */
    async tick(): Promise<void> {
      if (!worker || status === "unavailable" || status === "idle") return;
      const t = d.now();
      if (status !== "running") {
        if (t - lastHeard > SENSOR_CLIENT.stallMs * 3) crashed(); // the model never finished loading
        return;
      }
      // Stalled only when an answer is owed: with the sensor off, or the tab hidden, silence is expected.
      if (inFlight && t - sentAt > SENSOR_CLIENT.stallMs) return crashed();
      const fps = d.fps();
      if (inFlight || !d.rate.due(t, fps)) return;
      inFlight = true;
      sentAt = t;
      const mine = generation;
      let bitmap: ImageBitmap | null = null;
      try {
        bitmap = await d.grab();
      } catch {
        bitmap = null;
      }
      if (mine !== generation || !worker) {
        bitmap?.close();
        return;
      }
      if (!bitmap) {
        inFlight = false;
        return;
      }
      worker.postMessage({ type: "frame", t, fps: d.cameraFps(), bitmap }, [bitmap]);
    },
  };
}

export type SensorClient = ReturnType<typeof createSensorClient>;
