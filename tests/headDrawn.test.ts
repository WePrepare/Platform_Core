/**
 * When a talking head replaces its photo (src/components/headDrawn.ts), pinned.
 *
 *   npm test        (Node 22+ runs TypeScript directly)
 */
import assert from "node:assert/strict";

import { untilDrawn } from "../src/components/headDrawn.ts";

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

await test("a head is not shown before its splats are drawn", async () => {
  const viewer = { splatRenderReady: false };
  let shown = false;
  const waiting = untilDrawn({ viewer }, () => false, 5_000, 5).then(() => {
    shown = true;
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(shown, false, "still sorting: the photo stays");
  viewer.splatRenderReady = true;
  await waiting;
  assert.equal(shown, true);
});

await test("a renderer that does not say is shown at once", async () => {
  await untilDrawn({}, () => false, 5_000, 5);
  await untilDrawn({ viewer: {} }, () => false, 5_000, 5);
});

await test("a head that never draws is shown after the wait, as before", async () => {
  const started = Date.now();
  await untilDrawn({ viewer: { splatRenderReady: false } }, () => false, 30, 5);
  assert.ok(Date.now() - started >= 30);
});

await test("a tile torn down stops waiting", async () => {
  await untilDrawn({ viewer: { splatRenderReady: false } }, () => true, 5_000, 5);
});

console.log(`${passed} passed`);
