/**
 * A mouth from the words, for a voice whose audio we cannot hear (2026-12-25).
 *
 * M11's lip sync (wav2arkit) is made from M11's own audio. Where M11 has no voices the browser speaks, and a
 * browser never gives a page that audio: the face had only a jaw going up and down (`jawOnly`), and on the live
 * site it was rightly called out as not lip-synced. The words are known, though, and so (from most voices) is
 * the moment each begins. So: each word's spelling becomes the mouth shapes of its sounds (lips shut on
 * m, b, p; rounded on w, "oo"; the lower lip under the teeth on f, v), played from the moment the voice reports
 * the word, at the pace this voice has been keeping. A voice that reports no words runs from the sentence's start.
 *
 * Spelling is not sound, so this is close, not exact; M11's frames are always preferred when there are any.
 * Pure functions, tested without a browser.
 */
import type { Expression } from "./face";

const both = (name: string, value: number): Expression => ({ [`${name}Left`]: value, [`${name}Right`]: value });

/** The mouth of each group of sounds that look alike, in ARKit's channels. */
const SHAPES = {
  // m b p: the lips meet.
  lips: { jawOpen: 0, ...both("mouthPress", 0.3), mouthRollLower: 0.15, mouthRollUpper: 0.1 },
  // f v
  teeth: { jawOpen: 0.06, mouthRollLower: 0.4, ...both("mouthUpperUp", 0.18) },
  // t d n l th
  tongue: { jawOpen: 0.13, ...both("mouthLowerDown", 0.2), ...both("mouthUpperUp", 0.08) },
  // s z
  hiss: { jawOpen: 0.05, ...both("mouthStretch", 0.18), ...both("mouthLowerDown", 0.18) },
  // sh ch j
  hush: { jawOpen: 0.09, mouthFunnel: 0.42, mouthPucker: 0.15, ...both("mouthLowerDown", 0.1) },
  // k g h
  back: { jawOpen: 0.18, ...both("mouthLowerDown", 0.14) },
  // r
  arr: { jawOpen: 0.13, mouthPucker: 0.25, mouthFunnel: 0.15 },
  // w, "oo"
  round: { jawOpen: 0.11, mouthPucker: 0.6, mouthFunnel: 0.2 },
  // "ah"
  open: { jawOpen: 0.42, ...both("mouthLowerDown", 0.3), ...both("mouthUpperUp", 0.12) },
  // "eh"
  mid: { jawOpen: 0.26, ...both("mouthLowerDown", 0.24), ...both("mouthStretch", 0.14), ...both("mouthUpperUp", 0.08) },
  // "ee"
  wide: { jawOpen: 0.13, ...both("mouthStretch", 0.28), ...both("mouthSmile", 0.2), ...both("mouthLowerDown", 0.16) },
  // "oh"
  oh: { jawOpen: 0.3, mouthFunnel: 0.4, mouthPucker: 0.2 },
} as const satisfies Record<string, Expression>;

export type Sound = keyof typeof SHAPES;

/** Letters to sounds, longest first. An empty list is a silent spelling. */
const SPELLINGS: [string, Sound[]][] = [
  ["tion", ["hush", "mid", "tongue"]], ["sion", ["hush", "mid", "tongue"]],
  ["igh", ["open", "wide"]], ["tch", ["hush"]], ["eau", ["oh"]],
  ["th", ["tongue"]], ["sh", ["hush"]], ["ch", ["hush"]], ["ph", ["teeth"]], ["wh", ["round"]],
  ["ck", ["back"]], ["ng", ["back"]], ["qu", ["back", "round"]], ["gh", []], ["kn", ["tongue"]], ["wr", ["arr"]],
  ["oo", ["round"]], ["ew", ["round"]], ["ou", ["open", "round"]], ["ow", ["open", "round"]], ["oi", ["oh", "wide"]],
  ["oy", ["oh", "wide"]], ["oa", ["oh"]], ["au", ["oh"]], ["aw", ["oh"]], ["ee", ["wide"]], ["ea", ["wide"]],
  ["ie", ["wide"]], ["ai", ["mid", "wide"]], ["ay", ["mid", "wide"]], ["ey", ["wide"]],
  ["a", ["open"]], ["e", ["mid"]], ["i", ["wide"]], ["o", ["oh"]], ["u", ["round"]], ["y", ["wide"]],
  ["b", ["lips"]], ["p", ["lips"]], ["m", ["lips"]], ["f", ["teeth"]], ["v", ["teeth"]],
  ["t", ["tongue"]], ["d", ["tongue"]], ["n", ["tongue"]], ["l", ["tongue"]],
  ["s", ["hiss"]], ["z", ["hiss"]], ["x", ["back", "hiss"]], ["j", ["hush"]],
  ["k", ["back"]], ["g", ["back"]], ["h", ["back"]], ["c", ["back"]], ["q", ["back"]], ["r", ["arr"]], ["w", ["round"]],
];

const DIGITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const VOWELS = new Set<Sound>(["round", "open", "mid", "wide", "oh"]);

/** A word's sounds, from its spelling. */
export function soundsOf(word: string): Sound[] {
  let rest = word
    .toLowerCase()
    .replace(/[0-9]/g, (d) => DIGITS[Number(d)]!)
    .replace(/[^a-z]/g, "")
    .replace(/([b-df-hj-np-tv-z])\1/g, "$1");
  // "code", "table": the last e is not said.
  if (rest.length > 3 && /[^aeiou]e$/.test(rest)) rest = rest.slice(0, -1);
  rest = rest.replace(/c(?=[eiy])/g, "s");
  const out: Sound[] = [];
  while (rest) {
    const hit = SPELLINGS.find(([letters]) => rest.startsWith(letters));
    if (!hit) {
      rest = rest.slice(1);
      continue;
    }
    out.push(...hit[1]);
    rest = rest.slice(hit[0].length);
  }
  return out;
}

/** A sentence's mouth, laid out in beats (a consonant is about one, a vowel longer). */
export interface Lips {
  sounds: { sound: Sound | null; start: number; length: number }[];
  /** Where each word begins: in the text, and in beats. */
  words: { at: number; start: number }[];
  beats: number;
}

export function lipsFor(text: string): Lips {
  const lips: Lips = { sounds: [], words: [], beats: 0 };
  const add = (sound: Sound | null, length: number) => {
    lips.sounds.push({ sound, start: lips.beats, length });
    lips.beats += length;
  };
  for (const match of text.matchAll(/[^\s]+/g)) {
    lips.words.push({ at: match.index, start: lips.beats });
    for (const sound of soundsOf(match[0])) add(sound, VOWELS.has(sound) ? 1.3 : 0.85);
    // A comma or a stop inside the line: the lips come to rest.
    add(null, /[,;:.!?]["')\]]*$/.test(match[0]) ? 2.5 : 0.25);
  }
  return lips;
}

/** Where the word at `charIndex` begins and the one after it, in beats. */
export function beatsAt(lips: Lips, charIndex: number): { from: number; until: number } {
  let i = 0;
  while (i + 1 < lips.words.length && lips.words[i + 1]!.at <= charIndex) i++;
  return { from: lips.words[i]?.start ?? 0, until: lips.words[i + 1]?.start ?? lips.beats };
}

/** The mouth at a moment, in beats: each sound's shape is reached at its middle, moving on to the next. */
export function mouthAt(lips: Lips, beat: number): Expression {
  const middle = (i: number) => lips.sounds[i]!.start + lips.sounds[i]!.length / 2;
  const count = lips.sounds.length;
  const shape = (i: number): Expression => (i < 0 || i >= count ? {} : SHAPES[lips.sounds[i]!.sound!] ?? {});
  let next = 0;
  while (next < count && middle(next) <= beat) next++;
  const a = shape(next - 1);
  const b = shape(next);
  const begin = next > 0 ? middle(next - 1) : 0;
  const end = next < count ? middle(next) : lips.beats;
  const x = end > begin ? Math.max(0, Math.min(1, (beat - begin) / (end - begin))) : 1;
  const along = x * x * (3 - 2 * x);
  const out: Expression = {};
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    out[name] = (a[name] ?? 0) + ((b[name] ?? 0) - (a[name] ?? 0)) * along;
  }
  return out;
}

/** Seconds a beat takes at a voice's ordinary pace; the room learns the voice's own from its word reports. */
export const BEAT_S = 0.08;
