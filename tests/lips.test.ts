/** A mouth from the words, for the browser's own voice (src/voice/lips.ts). `npm test` */
import assert from "node:assert/strict";

import { ARKIT_NAMES } from "../src/voice/face.ts";
import { beatsAt, lipsFor, mouthAt, soundsOf } from "../src/voice/lips.ts";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test("spelling becomes the sounds a face shows", () => {
  assert.deepEqual(soundsOf("map"), ["lips", "open", "lips"]);
  assert.deepEqual(soundsOf("food"), ["teeth", "round", "tongue"]);
  assert.deepEqual(soundsOf("Code,"), ["back", "oh", "tongue"]);
  assert.deepEqual(soundsOf("2"), soundsOf("two"));
  assert.deepEqual(soundsOf("—"), []);
});

test("the lips meet on m, open on the vowel, and round on oo", () => {
  const map = lipsFor("map");
  assert.equal(mouthAt(map, 0.425).jawOpen, 0);
  assert.ok(mouthAt(map, 1.5).jawOpen! > 0.4);
  const food = lipsFor("food");
  assert.ok(mouthAt(food, 1.5).mouthPucker! > 0.55);
});

test("a word's report puts the mouth at that word", () => {
  const lips = lipsFor("Why not both?");
  assert.equal(beatsAt(lips, 0).from, 0);
  assert.equal(beatsAt(lips, 4).from, lips.words[1]!.start);
  assert.equal(beatsAt(lips, 8).until, lips.beats);
});

test("the end of a line, and a line with nothing to say, are a mouth at rest", () => {
  const lips = lipsFor("Stop.");
  assert.equal(mouthAt(lips, lips.beats + 5).jawOpen ?? 0, 0);
  assert.deepEqual(mouthAt(lipsFor(""), 1), {});
  assert.deepEqual(beatsAt(lipsFor(""), 0), { from: 0, until: 0 });
});

test("every channel is one the face has, between 0 and 1, and none jumps between frames", () => {
  const lips = lipsFor("Walk me through how you'd choose between JSONB columns and a separate table, step by step.");
  let before = mouthAt(lips, 0);
  for (let beat = 0; beat < lips.beats; beat += 1 / 60 / 0.08) {
    const now = mouthAt(lips, beat);
    for (const [name, value] of Object.entries(now)) {
      assert.ok((ARKIT_NAMES as readonly string[]).includes(name), name);
      assert.ok(value >= 0 && value <= 1);
      assert.ok(Math.abs(value - (before[name] ?? 0)) < 0.35, `${name} jumps at ${beat}`);
    }
    before = now;
  }
});

console.log(`\n${passed} passed`);
