/**
 * When a read failed because a service isn't answering, try it again on its own (24 Dec audit, A44).
 *
 * The agreed rules (Appendix D, A44): retry visible reads at 2, 10, 30 and then every 60 s; one request in flight at
 * a time; pause while the tab is hidden and go again when it comes back; never repeat a write (only reads are handed
 * to this). The student can always try now; a manual try restarts the schedule.
 *
 * Timers and visibility are injected so the schedule is tested without waiting (tests/retry.test.ts).
 */

/** Milliseconds before each automatic try; the last repeats. */
export const RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 60_000] as const;

export interface RetryEnv {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** True while the page is hidden (a background tab). */
  hidden(): boolean;
  /** Calls `fn` when the page becomes visible again; returns the unsubscribe. */
  onVisible(fn: () => void): () => void;
}

export interface RetryLoop {
  /** Try now (the "Try again" button). Restarts the schedule. */
  now(): void;
  /** Stop for good (the read worked, or the component went away). */
  stop(): void;
  /** True while a try is in flight. */
  trying(): boolean;
}

export function browserRetryEnv(): RetryEnv {
  return {
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (h) => window.clearTimeout(h as number),
    hidden: () => document.visibilityState === "hidden",
    onVisible(fn) {
      const on = () => {
        if (document.visibilityState === "visible") fn();
      };
      document.addEventListener("visibilitychange", on);
      return () => document.removeEventListener("visibilitychange", on);
    },
  };
}

/**
 * Start retrying `read`. It resolves (or returns) truthy when the service answered: the loop then stops. It may
 * throw or resolve falsy to mean "still down". `onChange` hears every change of `trying()`.
 */
export function startRetry(read: () => unknown, env: RetryEnv, onChange: () => void = () => {}): RetryLoop {
  let attempt = 0;
  let timer: unknown = null;
  let inFlight = false;
  let stopped = false;
  let unwatch: (() => void) | null = null;

  const clear = () => {
    if (timer !== null) env.clearTimeout(timer);
    timer = null;
    unwatch?.();
    unwatch = null;
  };

  const schedule = () => {
    if (stopped) return;
    clear();
    const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
    timer = env.setTimeout(fire, delay);
  };

  const fire = () => {
    timer = null;
    if (stopped || inFlight) return;
    if (env.hidden()) {
      // Paused: a hidden tab asks nothing, and the try happens when the student comes back.
      unwatch = env.onVisible(() => {
        unwatch?.();
        unwatch = null;
        fire();
      });
      return;
    }
    inFlight = true;
    onChange();
    let result: unknown;
    try {
      result = read();
    } catch {
      result = false;
    }
    Promise.resolve(result).then(
      (ok) => settle(Boolean(ok)),
      () => settle(false),
    );
  };

  const settle = (ok: boolean) => {
    inFlight = false;
    attempt += 1;
    if (ok) stopped = true;
    onChange();
    if (!ok) schedule();
  };

  schedule();

  return {
    now() {
      if (stopped || inFlight) return;
      attempt = 0;
      clear();
      fire();
    },
    stop() {
      stopped = true;
      clear();
    },
    trying: () => inFlight,
  };
}
