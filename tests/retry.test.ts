/**
 * The outage pattern's retry schedule (src/lib/retry.ts; 24 Dec audit, A44): 2, 10, 30, then every 60 s; one try in
 * flight; paused while the tab is hidden; stops once the service answers.
 *
 *   npm test
 */
import { RETRY_DELAYS_MS, startRetry, type RetryEnv } from "../src/lib/retry.ts";

const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(got)}${ok ? "" : " want " + JSON.stringify(want)}`);
  if (!ok) process.exitCode = 1;
};

function fakeEnv() {
  let now = 0;
  let hidden = false;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  const visible: (() => void)[] = [];
  let id = 0;
  const env: RetryEnv = {
    setTimeout(fn, ms) {
      timers.push({ at: now + ms, fn, id: ++id });
      return id;
    },
    clearTimeout(h) {
      const i = timers.findIndex((t) => t.id === h);
      if (i >= 0) timers.splice(i, 1);
    },
    hidden: () => hidden,
    onVisible(fn) {
      visible.push(fn);
      return () => {
        const i = visible.indexOf(fn);
        if (i >= 0) visible.splice(i, 1);
      };
    },
  };
  return {
    env,
    /** Runs timers due within `ms`, in order. */
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        now = next.at;
        next.fn();
      }
      now = end;
    },
    at: () => now,
    pending: () => timers.length,
    hide(h: boolean) {
      hidden = h;
      if (!h) for (const fn of [...visible]) fn();
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

check("the schedule is 2, 10, 30, 60 s", [...RETRY_DELAYS_MS], [2000, 10000, 30000, 60000]);

// Down, down, then up: tries at 2 s, 12 s, 42 s, and stops.
{
  const f = fakeEnv();
  const tries: number[] = [];
  let answers = [false, false, true];
  startRetry(() => {
    tries.push(f.at());
    return Promise.resolve(answers.shift());
  }, f.env);
  f.advance(2000);
  await settle();
  f.advance(10000);
  await settle();
  f.advance(30000);
  await settle();
  check("tries at 2, 12 and 42 s", tries, [2000, 12000, 42000]);
  f.advance(600000);
  await settle();
  check("stops once the service answered", tries.length, 3);
}

// After 30 s the gap stays at 60 s.
{
  const f = fakeEnv();
  const tries: number[] = [];
  startRetry(() => {
    tries.push(f.at());
    return false;
  }, f.env);
  for (let i = 0; i < 230; i++) {
    f.advance(1000);
    await settle();
  }
  check("tries at 2, 12, 42, 102, 162, 222 s", tries, [2000, 12000, 42000, 102000, 162000, 222000]);
}

// One try in flight: a slow read is never asked again while it is still out.
{
  const f = fakeEnv();
  let calls = 0;
  let release: (v: boolean) => void = () => {};
  const loop = startRetry(() => {
    calls++;
    return new Promise<boolean>((r) => (release = r));
  }, f.env);
  f.advance(2000);
  check("in flight", loop.trying(), true);
  loop.now();
  f.advance(120000);
  check("no second request while one is out", calls, 1);
  release(false);
  await settle();
  check("settled", loop.trying(), false);
}

// A hidden tab asks nothing; coming back tries at once.
{
  const f = fakeEnv();
  let calls = 0;
  startRetry(() => {
    calls++;
    return false;
  }, f.env);
  f.hide(true);
  f.advance(300000);
  await settle();
  check("nothing while hidden", calls, 0);
  f.hide(false);
  await settle();
  check("tries when the tab is back", calls, 1);
}

// "Try again" goes now, and stop() ends everything.
{
  const f = fakeEnv();
  let calls = 0;
  const loop = startRetry(() => {
    calls++;
    return false;
  }, f.env);
  loop.now();
  await settle();
  check("try now", calls, 1);
  loop.stop();
  f.advance(600000);
  await settle();
  check("stopped", [calls, f.pending()], [1, 0]);
}
