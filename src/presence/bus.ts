/**
 * The in-memory presence bus (M23 FR-23.15). One typed channel from the sensor to whoever reads it: the estimator
 * and director now, M12 later. It holds the latest value in memory and nothing else: no storage, no network, no
 * logging of what passes through. A page has one bus, so the camera is read once however many modules listen.
 *
 * A subscriber that throws is isolated: the others still get the value and the sensor never sees the error.
 */
export interface Bus<T> {
  /** Delivers `value` to every subscriber, then remembers it as the latest. */
  publish(value: T): void;
  /** Returns the way to unsubscribe. A new subscriber is not sent the old value; ask `latest()`. */
  subscribe(fn: (value: T) => void): () => void;
  latest(): T | null;
  /** Forget the latest value and every subscriber: the session is over. */
  clear(): void;
}

export function createBus<T>(): Bus<T> {
  const subs = new Set<(value: T) => void>();
  let last: T | null = null;
  return {
    publish(value) {
      last = value;
      for (const fn of [...subs]) {
        try {
          fn(value);
        } catch {
          // A broken listener must not stop the others or the sensor.
        }
      }
    },
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    latest: () => last,
    clear() {
      subs.clear();
      last = null;
    },
  };
}
