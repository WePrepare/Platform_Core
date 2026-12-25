/**
 * The interviewer's voice, chosen and spoken (src/voice/core.ts), pinned.
 *
 *   npm test        (Node 22+ runs TypeScript directly)
 *
 * The voice lists below are what the browsers actually report: Edge's online
 * neural voices, Windows' own (which Chrome lists too), Chrome's Google voices.
 */
import assert from "node:assert/strict";

import {
  kindOf,
  parseVoiceId,
  pickVoice,
  cutAt,
  partRanges,
  browserRate,
  rateFor,
  sentencesOf,
  speakable,
  splitSentences,
  type VoiceLike,
} from "../src/voice/core.ts";

const v = (name: string, lang: string, localService = false): VoiceLike => ({ name, lang, localService });

const EDGE = [
  v("Microsoft Neerja Online (Natural) - English (India)", "en-IN"),
  v("Microsoft Prabhat Online (Natural) - English (India)", "en-IN"),
  v("Microsoft Aria Online (Natural) - English (United States)", "en-US"),
  v("Microsoft Heera - English (India)", "en-IN", true),
  v("Microsoft Ravi - English (India)", "en-IN", true),
  v("Microsoft स्वरा Online (Natural) - Hindi (India)", "hi-IN"),
];
const CHROME_WINDOWS = [
  v("Microsoft Ravi - English (India)", "en-IN", true),
  v("Microsoft David - English (United States)", "en-US", true),
  v("Google US English", "en-US"),
  v("Google UK English Female", "en-GB"),
  v("Google UK English Male", "en-GB"),
];

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test("a persona's voice_id is read, and a malformed one falls back to Indian English", () => {
  assert.deepEqual(parseVoiceId("en-IN-female-warm"), { locale: "en-IN", kind: "female", manner: "warm" });
  assert.deepEqual(parseVoiceId("a nice voice"), { locale: "en-IN", kind: "", manner: "neutral" });
  assert.deepEqual(parseVoiceId(undefined).locale, "en-IN");
});

test("in Edge each persona gets the neural Indian-English voice of their kind", () => {
  assert.match(pickVoice(EDGE, parseVoiceId("en-IN-female-warm"))!.name, /Neerja/);
  assert.match(pickVoice(EDGE, parseVoiceId("en-IN-male-brisk"))!.name, /Prabhat/);
});

test("the Hindi voice is never chosen to read English", () => {
  const hindiOnly = [v("Microsoft स्वरा Online (Natural) - Hindi (India)", "hi-IN")];
  assert.equal(pickVoice(hindiOnly, parseVoiceId("en-IN-female-neutral")), null);
});

test("without a neural voice the Windows Indian-English voices are used", () => {
  const local = EDGE.filter((voice) => voice.localService);
  assert.match(pickVoice(local, parseVoiceId("en-IN-female-neutral"))!.name, /Heera/);
  assert.match(pickVoice(local, parseVoiceId("en-IN-male-measured"))!.name, /Ravi/);
});

test("in Chrome a woman's persona keeps a woman's voice over an Indian accent", () => {
  // No female en-IN voice in this list: Priya reads as Priya in a British
  // woman's voice, and would not in an Indian man's.
  assert.match(pickVoice(CHROME_WINDOWS, parseVoiceId("en-IN-female-neutral"))!.name, /UK English Female/);
  assert.match(pickVoice(CHROME_WINDOWS, parseVoiceId("en-IN-male-casual"))!.name, /Ravi/);
});

test("a voice's kind comes from its name or the known-voices table, else nothing", () => {
  assert.equal(kindOf(v("Google UK English Male", "en-GB")), "male");
  assert.equal(kindOf(v("Microsoft Neerja Online (Natural) - English (India)", "en-IN")), "female");
  assert.equal(kindOf(v("Some New Voice", "en-IN")), null);
});

test("the choice is the same on every load", () => {
  const shuffled = [...EDGE].reverse();
  assert.equal(
    pickVoice(shuffled, parseVoiceId("en-IN-male-neutral"))!.name,
    pickVoice(EDGE, parseVoiceId("en-IN-male-neutral"))!.name,
  );
});

test("manner is pace: brisk is quicker than measured, and unknown is normal", () => {
  assert.ok(rateFor("brisk") > rateFor("neutral"));
  assert.ok(rateFor("measured") < rateFor("neutral"));
  assert.equal(rateFor("operatic"), 1);
});

test("a browser voice is slowed, an old system voice most, and manner still shows", () => {
  const neerja = v("Microsoft Neerja Online (Natural) - English (India)", "en-IN");
  const ravi = v("Microsoft Ravi - English (India)", "en-IN");
  assert.ok(browserRate("neutral", neerja) < 1);
  assert.ok(browserRate("neutral", ravi) < browserRate("neutral", neerja));
  assert.ok(browserRate("brisk", ravi) > browserRate("measured", ravi));
  assert.ok(browserRate("measured", ravi) > 0.75);
});

test("code and links are on screen, not read out", () => {
  const said = speakable("Here is the stub:\n```python\ndef f(x):\n    return x\n```\nSee https://example.com/q1 first.");
  assert.ok(!said.includes("def f"), said);
  assert.match(said, /code is on your screen/);
  assert.match(said, /link on your screen/);
});

test("complexity, languages and abbreviations are said the way people say them", () => {
  // Big-O as M11's probe found every voice says it (2026-10-12).
  assert.equal(speakable("Can you do it in O(n log n)?"), "Can you do it in order N log N?");
  assert.match(speakable("Is O(n^2) acceptable?"), /order N squared/);
  assert.match(speakable("Have you used C++ or C#?"), /C plus plus or C sharp/);
  assert.match(speakable("A hash map, e.g. a dict"), /for example/);
  // 2026-10-11: a PascalCase name is said as its words.
  assert.equal(speakable("Use the `HashMap` class"), "Use the Hash Map class");
});

test("long text is split into sentences short enough to speak whole", () => {
  const long = `${"word ".repeat(120)}end. Next one?`;
  const parts = splitSentences(long, 220);
  assert.ok(parts.length >= 3, String(parts.length));
  assert.ok(parts.every((p) => p.length <= 220));
  assert.equal(parts.at(-1), "Next one?");
  assert.deepEqual(splitSentences("Tell me about yourself. Take your time."), [
    "Tell me about yourself.",
    "Take your time.",
  ]);
  // A title's full stop is not the end of a sentence.
  assert.deepEqual(splitSentences("Okay. Dr. Raghavan, over to you."), ["Okay.", "Dr. Raghavan, over to you."]);
  assert.equal(speakable("Dr. Raghavan, over to you."), "Doctor Raghavan, over to you.");
});

test("a panel's line is said part by part, each sentence by its own speaker", () => {
  const room = { personaId: "methodical_engineer", voiceId: "en-IN-female-neutral" };
  const { line, sentences } = sentencesOf(
    [
      { text: "Okay, let's leave that there. Dr. Raghavan, over to you.", id: "t1:0" },
      {
        text: "Thanks, Priya. Walk me through the classifier.",
        personaId: "professor",
        voiceId: "en-IN-male-measured",
        id: "t1:1",
      },
    ],
    room,
  );
  assert.equal(
    line,
    "Okay, let's leave that there. Doctor Raghavan, over to you. Thanks, Priya. Walk me through the classifier.",
  );
  assert.deepEqual(
    sentences.map((s) => [s.personaId, s.partId]),
    [
      ["methodical_engineer", "t1:0"],
      ["methodical_engineer", "t1:0"],
      ["professor", "t1:1"],
      ["professor", "t1:1"],
    ],
  );
  assert.equal(sentences[2]!.voiceId, "en-IN-male-measured");
  // A plain string is one part, said by the room's own interviewer.
  const plain = sentencesOf("Next question. What is a heap?", room);
  assert.deepEqual(
    plain.sentences.map((s) => s.personaId),
    ["methodical_engineer", "methodical_engineer"],
  );
  assert.equal(plain.sentences[0]!.partId, null);
  // Nothing to say is skipped, not an empty sentence.
  assert.deepEqual(
    sentencesOf([{ text: "  " }, { text: "Hi." }], room).sentences.map((s) => s.text),
    ["Hi."],
  );
});

test("where the student came in over a panel's line (FR-11.9)", () => {
  // "Okay. Over to you." (part 0, chars 0-18) then "Thanks. What is a heap?" (part 1, 19-41)
  const sentences = [
    { text: "Okay.", partId: "t:0" },
    { text: "Over to you.", partId: "t:0" },
    { text: "Thanks.", partId: "t:1" },
    { text: "What is a heap?", partId: "t:1" },
  ];
  const ranges = partRanges(sentences, [0, 6, 19, 27]);
  assert.deepEqual(ranges, [
    { id: "t:0", start: 0, end: 18 },
    { id: "t:1", start: 19, end: 42 },
  ]);
  assert.deepEqual(cutAt(ranges, 9), { partId: "t:0", heard: 0.5 });
  const second = cutAt(ranges, 30);
  assert.equal(second.partId, "t:1");
  assert.ok(Math.abs(second.heard - 11 / 23) < 1e-9);
  assert.deepEqual(cutAt(ranges, 99), { partId: "t:1", heard: 1 }, "past the end: all heard");
  assert.deepEqual(cutAt([], 5), { partId: null, heard: 0 });
});


test("identifiers are said as a person reads them (2026-10-11)", () => {
  // The user's demo: `emp_id` was heard as "Benite", `dept_id` as "deputy".
  assert.equal(
    speakable(
      "Given a table Employees(emp_id, name, dept_id, salary) and a table Departments(dept_id, dept_name), write the query.",
    ),
    "Given a table Employees, with employee ID, name, dept ID and salary, and a table Departments, with dept ID and dept name, write the query.",
  );
  assert.equal(speakable("Use COUNT(*) here."), "Use count star here.");
  assert.equal(speakable("It takes log_b n steps."), "It takes log base B of N steps.");
  assert.equal(speakable("Sort by order_date, then created_at."), "Sort by order date, then created at.");
  assert.equal(speakable("The `HybridVehicle` class"), "The Hybrid Vehicle class");
  assert.equal(speakable("The AS_PATH attribute"), "The AS PATH attribute");
  // A short part is said as the longer word only when the question has one.
  assert.equal(speakable("Each emp_id is unique."), "Each emp ID is unique.");
  // Ordinary words and O-notation are left alone.
  assert.equal(speakable("Why is lookup O(1) in a hash map?"), "Why is lookup order one in a hash map?");
  assert.equal(speakable("HAVING COUNT(*) > 10"), "HAVING count star greater than 10");
  assert.equal(speakable("Compare f(n) with n^{log_b a}."), "Compare F of N with n to the power log base B of A.");
  assert.equal(speakable("Columns OrderID and ProductID"), "Columns Order ID and Product ID");
  assert.equal(speakable("> A quoted line"), "A quoted line");
});

console.log(`\n${passed} passed`);
