/**
 * The interviewer reads each line aloud, in the browser (2026-10-05) — the
 * interim output half of FR-6.10, as `speech.ts` is the input half.
 *
 * M11 owns voice. Until it exists, the browser's own speech synthesis speaks
 * each line of record in the voice the persona file names (`voice-core.ts`
 * chooses it), one sentence at a time. What M11 will do better, and this does
 * not try to: streaming the first clause before the line is finished, cutting
 * off within 350 ms when the student starts talking, and lip-sync from the
 * audio itself. This stops the moment the mic opens, which is the part of
 * barge-in a browser can do.
 *
 * New lines QUEUE behind the one being said — an acknowledgement and the next
 * question often arrive a moment apart, and the second must not cut the first
 * off mid-word. Only a repeat, a replay or a stop interrupts.
 *
 * The student can turn it off, and the choice is kept for this browser. A
 * screen-reader user hears the room's live region as well, so the off switch
 * is one press away rather than in a settings page.
 *
 * M11's, in core because more than one module speaks — see `core.ts`. The
 * `m06.voice` preference key is kept from when this lived in M06, so nobody's
 * off switch is lost in the move.
 *
 * ── The ledger (v0.15.0) ────────────────────────────────────────────────────
 * Every line spoken is also measured (`ledger.ts`): when it landed, when its
 * audio began, when it ended or was stopped and why, how much was heard. Pass
 * the room's `sessionId` and each finished line is posted to M11; the room
 * calls `mark("answer_sent")` and `mark("first_token")` so the next line
 * carries the two times only the room knows. Without a session id nothing is
 * posted and the hook behaves exactly as before.
 *
 * ── The server voice (v0.16.0) ──────────────────────────────────────────────
 * Where M11 is running, lines are spoken in the Chatterbox voice M11 casts for
 * the interviewer (`server.ts`), not the browser's. The room asks once whether
 * that voice is ready and keeps the answer for the interview — a voice never
 * changes mid-conversation, except to the browser's if a sentence fails twice
 * (for the rest of that line only, since 2026-11-22: the next line asks M11
 * again — serverRetry.ts), so a failure costs realism and never sound. Sentences are asked for in speaking
 * order, each as soon as the one before it is made (v0.17.1): M11 makes one
 * at a time, so asking for all at once only let them race — a panel's
 * opening was heard to wait five seconds for its first sentence while M11
 * made the last one first. The first plays while the next is being made.
 *
 * ── A panel (v0.17.0) ───────────────────────────────────────────────────────
 * M06's panel says some lines in more than one voice: at a hand-over the
 * interviewer leaving names the one arriving, who then asks; at the start
 * everyone says hello. `speak` takes such a line as parts, each naming its
 * speaker, and every sentence is said in its own speaker's voice — M11's cast
 * voice for them, or the browser voice their `voice_id` picks. The ledger
 * still records the line as one line. `speakingPart` names the part being
 * heard, so the room can light the right face.
 *
 * ── Barge-in (v0.18.0) ──────────────────────────────────────────────────────
 * When the student starts speaking over the interviewer (`useListening`
 * hears it), `bargeIn` stops the line: the sentence playing, the sentences
 * queued behind it and the ones still being asked of M11 — a stop that only
 * silenced the speaker would have the interviewer resume mid-sentence (spec
 * Trap 3). The ledger records when the student began, so the stop is
 * measured from their first word. Final Boss may contest it (§6.5): the
 * interviewer keeps going for 1.5 s before yielding, once a round — the room
 * decides when.
 *
 * ── Timing (v0.23.0) ────────────────────────────────────────────────────────
 * `speak(line, key, { notBefore })` holds the first sound until the room's
 * calibrated gap has passed (`silence.ts`, FR-11.10) — never sooner than a
 * person would answer, and sometimes a deliberate silence. A part's
 * `pauseAfterMs` is a silence inside the line — the note-taking pause
 * (FR-11.12). `backchannel(text, who)` says a soft "mm-hm" on a separate
 * channel while the student talks (FR-11.11): not a line, not on the ledger,
 * never queued behind the interviewer, and only with M11's voice.
 *
 * ── The track (v0.29.0) ─────────────────────────────────────────────────────
 * The user, after a mock: "gaps in speech, awkward pauses, sometimes if the
 * text is too long". Every server sentence was its own `<audio>`, started when
 * the one before it ended — a decode and a start at every join, on top of the
 * silence each clip carries. Now they are one track (`player.ts`): each clip
 * trimmed to its sound and scheduled on one clock, after the pause a person
 * leaves there (`track.ts`: ~0.3 s at a full stop, ~0.1 s at a comma, ~0.22 s
 * when the speaker changes), the next line straight after the last. A long
 * line whose rest M11 is still making holds its first word a moment instead
 * of stalling mid-sentence (`holdFor`, from how fast this machine has been
 * making speech). The face reads the track's own clock.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api } from "../lib/api";
import {
  cutAt,
  parseVoiceId,
  partRanges,
  pickVoice,
  browserRate,
  sentencesOf,
  type PartRange,
  type Sentence,
  type SpokenPart,
} from "./core";
import { jawOnly, weightsAt, type Expression, type FaceFrames } from "./face";
import { SpeechPlayer, type Scheduled } from "./player";
import { retryOnce } from "./serverRetry";
import { BEAT_S, beatsAt, lipsFor, mouthAt, type Lips } from "./lips";
import { Rate, endsSentence, holdFor, pauseBetween, sentenceEnd, trimBounds } from "./track";
import {
  dropOnServer,
  faceOnServer,
  forgetServerVoiceState,
  planOnServer,
  serverVoiceState,
  speakOnServer,
  type PlanPriority,
  type ServerVoiceState,
  type SpokenSentence,
} from "./server";
import {
  NO_AUDIO_AFTER_MS,
  NO_MARKS,
  chunkOffsets,
  heardThrough,
  lineId,
  newLine,
  nowMs,
  timingsPath,
  unheardAfterMs,
  type LineTiming,
  type RoomMarks,
  type StopReason,
} from "./ledger";

/** Best-effort and silent: the ledger measures the product, and a student's
 *  interview never waits on it or hears about it. M11 down drops the record. */
function postTiming(sessionId: string, line: LineTiming): void {
  void api.post(timingsPath(sessionId), line).catch(() => undefined);
}

const PREFERENCE_KEY = "m06.voice";

function readPreference(): boolean {
  try {
    return localStorage.getItem(PREFERENCE_KEY) !== "off";
  } catch {
    return true;
  }
}

/**
 * Have M11 make a line before it is said (v0.27.1): the panel's opening,
 * while the student reads the plan — the first words were made only once
 * Start was pressed, seconds after the text appeared. The same sentences the
 * room will ask for (`sentencesOf`), so they are waiting in M11's cache.
 * Only when the voice is on and M11's voice is ready; best-effort.
 *
 * v0.29.0: `priority` `"next"` or `"warm"` for a line the room only expects
 * to say — the next question while the student answers, or a stock phrase.
 * M11 makes it only while nothing is being said, and a line being said is
 * never kept waiting by it.
 */
export async function prepareLine(
  lineId: string,
  parts: readonly SpokenPart[],
  priority: PlanPriority = "live",
): Promise<void> {
  if (!readPreference() || parts.length === 0) return;
  // M11 loads its voice for 20 s to a few minutes after it starts. The plan
  // page asks once; giving up on "loading" meant nothing was made ahead in a
  // mock begun soon after launch (2026-10-11). So it waits, a while.
  if ((await serverVoiceStateWhenLoaded(PREPARE_WAIT_MS)) !== "ready") return;
  const { sentences } = sentencesOf(parts, { personaId: null, voiceId: null });
  await planOnServer(
    lineId,
    sentences.map((s) => ({ text: s.text, personaId: s.personaId, voiceId: s.voiceId })),
    priority,
  );
}

/**
 * Several lines made ahead, a piece of each in turn (2026-10-11): the
 * questions the room may ask next, any one of which will be. Made line by
 * line, the first candidate was finished while the others had not started,
 * and when an alternative was asked its second piece kept the student
 * waiting 4–6 s. In turns, whichever is asked has its first piece ready, and
 * the rest are made (promoted to live) while that one is heard.
 */
export async function prepareLines(
  lines: readonly { id: string; parts: readonly SpokenPart[] }[],
  priority: PlanPriority = "next",
): Promise<void> {
  if (!readPreference() || lines.length === 0) return;
  if ((await serverVoiceStateWhenLoaded(PREPARE_WAIT_MS)) !== "ready") return;
  const cut = lines.map((line) => ({
    id: line.id,
    sentences: sentencesOf(line.parts, { personaId: null, voiceId: null }).sentences,
  }));
  const longest = Math.max(...cut.map((line) => line.sentences.length));
  for (let k = 0; k < longest; k++) {
    for (const line of cut) {
      const s = line.sentences[k];
      if (s) await planOnServer(line.id, [{ text: s.text, personaId: s.personaId, voiceId: s.voiceId }], priority);
    }
  }
}

/** How long making a line ahead waits for M11 to finish loading. */
const PREPARE_WAIT_MS = 180_000;
/** How long the room's first line waits for it — a call connecting. */
const FIRST_LINE_WAIT_MS = 15_000;

/** M11's voice state, waiting up to `ms` while it says "loading". */
async function serverVoiceStateWhenLoaded(ms: number): Promise<ServerVoiceState> {
  let state = await serverVoiceState();
  for (let waited = 0; state === "loading" && waited < ms; waited += 1500) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    forgetServerVoiceState();
    state = await serverVoiceState();
  }
  return state;
}

function writePreference(on: boolean) {
  try {
    localStorage.setItem(PREFERENCE_KEY, on ? "on" : "off");
  } catch {
    /* still applies for this visit */
  }
}

const synth: SpeechSynthesis | null =
  typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;

export const VOICE_SUPPORTED = synth !== null;

/** What the hook hands a room: speak, repeat, stop, the off switch, the mouth. */
export type InterviewerVoice = ReturnType<typeof useInterviewerVoice>;

export interface InterviewerVoiceOptions {
  /** The interview being spoken in. With it, each line is posted to M11's
   *  latency ledger; without it, nothing is. */
  sessionId?: string | null;
  /** Who is speaking (an M06 persona id): M11 speaks in the voice cast for
   *  them. Without it, M11 matches the `voiceId` instead. */
  personaId?: string | null;
  /** Use M11's voice when it is ready (the default), or only the browser's. */
  server?: boolean;
}

type Tier = "server" | "browser";

/** What `speak` takes: a line one interviewer says, or a panel's parts. */
export type SpokenLine = string | readonly SpokenPart[];

/** A sentence ready to say: who says it, and in the browser, with what. */
type Ready = Sentence & { voice: SpeechSynthesisVoice | null; lang: string; rate: number };

/** §6.5: a contested barge-in yields after this long. */
const CONTEST_MS = 1_500;

/** The browser's voices end a sentence dead: a little more air than M11's own voices need. */
const BROWSER_BREATH_S = 0.12;

/** A stopped line whose browser never reports the stop is closed anyway. */
const STOP_UNREPORTED_AFTER_MS = 1_000;

type OpenLine = LineTiming & { timer: number | null; parts: PartRange[] };

/** A server line's clip on the track: where it sits in its line. */
interface ClipMeta {
  line: OpenLine;
  /** Characters of the line before it, and its own. */
  start: number;
  length: number;
  partId: string | null;
  key: string;
  gen: number;
  /** Its lip sync, once fetched. */
  face: FaceFrames | null;
  last: boolean;
}

/** Characters a second a voice speaks before it has been heard here. */
const PACE = 14;
/** Seconds of speech M11 makes a second, before this page has measured it:
 *  a laptop CPU's (research/listening/threads.md). */
const MAKING = 1.1;

/** Where a student came in over a line (FR-11.9), for the room to record. */
export interface BargeInCut {
  /** The room's key for the line: its last turn id. */
  key: string;
  /** The part being heard (the id the room gave it), or null. */
  partId: string | null;
  /** How far through that part the student had heard, 0–1. */
  heard: number;
}

export function useInterviewerVoice(
  voiceId: string | null | undefined,
  options: InterviewerVoiceOptions = {},
) {
  const [enabled, setEnabledState] = useState(readPreference);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => synth?.getVoices() ?? []);
  /** Which line is being said — a turn id, or "idle" / "repeat". */
  const [speakingKey, setSpeakingKey] = useState<string | null>(null);
  /** Which part of a panel's line is being heard — the room's part id. */
  const [speakingPart, setSpeakingPart] = useState<string | null>(null);
  /** The browser refused to speak before the student had clicked anything on
   *  this page (a reload mid-interview). One click says the line again. */
  const [blocked, setBlocked] = useState(false);
  const last = useRef<{ line: SpokenLine; key: string } | null>(null);
  /** Bumped by every interruption; a stale utterance's events are ignored. */
  const generation = useRef(0);
  /** Utterances queued and not yet finished, across lines. */
  const outstanding = useRef(0);
  /** The browser's sentences not said yet, and whether one is being said or followed by its pause. */
  const browserQueue = useRef<{ personaId: string | null; say: () => void }[]>([]);
  const browserBusy = useRef(false);
  /** The browser's sentence being said, as mouth shapes, and where in it the voice last reported being. */
  const mouthing = useRef<{ lips: Lips; from: number; until: number; at: number; beat: number } | null>(null);
  // When the latest word began, and whether this voice reports words at all;
  // the face reads these every frame (see `mouth`), so no React state changes
  // per word.
  const activity = useRef({ wordAt: 0, reportsWords: false });
  /** Lines spoken and not yet recorded. */
  const open = useRef(new Set<OpenLine>());
  /** What the room has marked since the last line, for the next one. */
  const marks = useRef<RoomMarks>(NO_MARKS);
  const sessionId = useRef(options.sessionId ?? null);
  sessionId.current = options.sessionId ?? null;
  const who = useRef({ personaId: options.personaId ?? null, voiceId: voiceId ?? null });
  who.current = { personaId: options.personaId ?? null, voiceId: voiceId ?? null };
  const useServer = options.server !== false;
  /** Which voice this room speaks in — decided at its first line, then kept. */
  const tier = useRef<Tier | null>(null);
  /** The browser's voice was chosen only because M11 was still loading. */
  const upgradable = useRef(false);
  const [tierShown, setTierShown] = useState<Tier | null>(null);
  const [serverVoiceName, setServerVoiceName] = useState<string | null>(null);
  /** The server voice's track (v0.29.0): every clip of every line on one
   *  clock — what a stop silences, and what the face reads its time from. */
  const player = useRef<SpeechPlayer<ClipMeta> | null>(null);
  const track = useCallback(() => (player.current ??= new SpeechPlayer<ClipMeta>()), []);
  /** The last piece put on the track: the pause before the next line. */
  const lastPiece = useRef<{ text: string; personaId: string | null; manner: string | undefined } | null>(null);
  /** How fast M11 makes speech here, and each voice speaks: `holdFor`'s guesses. */
  const making = useRef(new Rate(MAKING));
  const pace = useRef(new Map<string, Rate>());
  /** Requests for sentences not yet played, cancelled by a stop. */
  const requests = useRef(new Set<AbortController>());
  /** Server lines play one after another, never over each other. */
  const chain = useRef<Promise<void>>(Promise.resolve());
  /** A backchannel playing on its own channel (FR-11.11). */
  const aside = useRef<HTMLAudioElement | null>(null);
  /** Sentences are asked of M11 one after another, in speaking order. */
  const asking = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!synth) return;
    const load = () => setVoices(synth.getVoices());
    load();
    synth.addEventListener("voiceschanged", load);
    return () => synth.removeEventListener("voiceschanged", load);
  }, []);

  const spec = useMemo(() => parseVoiceId(voiceId), [voiceId]);
  const voice = useMemo(() => pickVoice(voices, spec), [voices, spec]);

  /** Record a line, once, and send it to the ledger if there is a session. */
  const close = useCallback((line: OpenLine) => {
    if (!open.current.delete(line)) return;
    if (line.timer !== null) window.clearTimeout(line.timer);
    const { timer: _timer, parts: _parts, ...record } = line;
    if (sessionId.current) postTiming(sessionId.current, record);
  }, []);

  /** Stop speaking. The reason goes on every line it cuts short. */
  const stop = useCallback(
    (reason: StopReason = "end") => {
      const at = nowMs();
      const heard = player.current?.current();
      if (heard) {
        // Heard as far as the track got through its sentence.
        const meta = heard.clip.meta;
        meta.line.heard_chars = meta.start + Math.round(meta.length * player.current!.heard(heard.clip));
      }
      player.current?.stop();
      lastPiece.current = null;
      for (const request of requests.current) request.abort();
      requests.current.clear();
      chain.current = Promise.resolve();
      asking.current = Promise.resolve();
      // M11 is making these lines' sentences ahead (v0.26.0): stop it.
      dropOnServer([...open.current].filter((line) => line.tier === "server").map((line) => line.id));
      aside.current?.pause();
      aside.current = null;
      for (const line of [...open.current]) {
        if (line.stop_requested_at === null) {
          line.stop_requested_at = at;
          line.stop_reason = reason;
        }
        if (line.first_audio_at === null) {
          // Nothing of it was playing: stopped the moment it was asked.
          line.stopped_at = at;
          close(line);
        } else if (line.tier === "server") {
          // The track fades out in 25 ms; there is no event to wait for.
          line.stopped_at = nowMs();
          close(line);
        } else if (line.timer === null) {
          line.timer = window.setTimeout(() => close(line), STOP_UNREPORTED_AFTER_MS);
        }
      }
      generation.current += 1;
      outstanding.current = 0;
      browserQueue.current = [];
      browserBusy.current = false;
      mouthing.current = null;
      synth?.cancel();
      setSpeakingKey(null);
      setSpeakingPart(null);
    },
    [close],
  );

  /** The browser's next sentence, if the last one has finished. */
  const sayNext = useCallback(() => {
    const next = browserQueue.current.shift();
    browserBusy.current = next !== undefined;
    next?.say();
  }, []);

  /**
   * A line in the browser's own voice, a sentence per utterance, each in the voice its speaker's `voice_id`
   * picks. One at a time, with the pause a person would leave after each (`pauseBetween`, as M11's voices
   * have): queued in the browser they ran on without a breath, and one interviewer spoke on the heels of
   * another (a listener on the live site, 25 Dec: "very rushed"). The line is one line throughout: between its
   * sentences the interviewer is still speaking, so the room doesn't open the microphone in a pause.
   */
  const playInBrowser = useCallback(
    (line: OpenLine, chunks: Ready[], offsets: number[], gen: number, key: string) => {
      if (!synth) return;
      let wordsReported = false;
      let beat = BEAT_S / (chunks[0]?.rate ?? 1);
      chunks.forEach((chunk, index) => {
        const utterance = new SpeechSynthesisUtterance(chunk.text);
        if (chunk.voice) utterance.voice = chunk.voice;
        utterance.lang = chunk.lang;
        utterance.rate = chunk.rate;
        const lips = lipsFor(chunk.text);
        let over = false;
        let watchdog = 0;
        const finished = () => {
          window.clearTimeout(watchdog);
          if (over || gen !== generation.current) return;
          over = true;
          outstanding.current = Math.max(0, outstanding.current - 1);
          if (outstanding.current === 0) {
            browserBusy.current = false;
            mouthing.current = null;
            setSpeakingKey(null);
            setSpeakingPart(null);
            return;
          }
          // Silent until the next sentence: the mouth rests.
          activity.current = { wordAt: 0, reportsWords: true };
          mouthing.current = null;
          const next = browserQueue.current[0];
          const pause = pauseBetween(chunk.text, {
            sameSpeaker: !next || next.personaId === (chunk.personaId ?? null),
            manner: parseVoiceId(chunk.voiceId).manner,
            pauseAfterMs: chunk.pauseAfterMs,
          });
          window.setTimeout(() => {
            if (gen === generation.current) sayNext();
          }, (pause + BROWSER_BREATH_S) * 1000);
        };
        // The ledger's half of each event runs before the generation check:
        // a line cut short is still a line, and its stop is what is measured.
        const ended = () => {
          if (line.stop_requested_at !== null) {
            line.stopped_at ??= nowMs();
            close(line);
          } else if (index === chunks.length - 1) {
            line.ended_at = nowMs();
            line.heard_chars = line.line_chars;
            close(line);
          }
        };
        utterance.onstart = () => {
          if (line.first_audio_at === null && line.stop_requested_at === null) {
            line.first_audio_at = nowMs();
            if (line.timer !== null) window.clearTimeout(line.timer);
            line.timer = null;
          }
          if (gen !== generation.current) return;
          activity.current = { wordAt: performance.now(), reportsWords: wordsReported };
          mouthing.current = { lips, from: 0, until: wordsReported ? beatsAt(lips, 0).until : lips.beats, at: performance.now(), beat };
          setBlocked(false);
          setSpeakingKey(key);
          setSpeakingPart(chunk.partId);
        };
        utterance.onboundary = (event) => {
          if (event.name && event.name !== "word") return;
          if (line.stop_requested_at === null) {
            line.heard_chars = heardThrough(offsets[index] ?? 0, event.charIndex, event.charLength);
          }
          if (gen !== generation.current) return;
          wordsReported = true;
          // This voice's own pace, from the time its last word took.
          const word = beatsAt(lips, event.charIndex);
          const was = mouthing.current;
          if (was?.lips === lips && word.from > was.from) {
            const took = (performance.now() - was.at) / 1000 / (word.from - was.from);
            beat = Math.min(0.16, Math.max(0.045, beat + (took - beat) * 0.3));
          }
          mouthing.current = { lips, ...word, at: performance.now(), beat };
          activity.current = { wordAt: performance.now(), reportsWords: true };
        };
        utterance.onend = () => {
          ended();
          finished();
        };
        utterance.onerror = (event) => {
          if (event.error === "not-allowed") {
            line.blocked = true;
            close(line);
          } else if (event.error === "interrupted" || event.error === "canceled") {
            ended();
          } else {
            line.error = event.error;
            close(line);
          }
          if (gen !== generation.current) return;
          if (event.error === "not-allowed") setBlocked(true);
          finished();
        };
        outstanding.current += 1;
        browserQueue.current.push({
          personaId: chunk.personaId ?? null,
          say: () => {
            synth.speak(utterance);
            // A browser that loses an utterance never says so. The next sentence waits for this one, so an
            // utterance long overdue, with the browser silent, counts as over.
            const check = () => {
              if (over || gen !== generation.current) return;
              if (synth.speaking || synth.pending) watchdog = window.setTimeout(check, 2_000);
              else {
                ended();
                finished();
              }
            };
            watchdog = window.setTimeout(check, 5_000 + chunk.text.length * 150);
          },
        });
      });
      if (!browserBusy.current) sayNext();
    },
    [close, sayNext],
  );

  /** A clip on the track began to sound: the line's first audio, and whose
   *  face is speaking. */
  const started = useCallback((clip: Scheduled<ClipMeta>) => {
    if (clip.over) return;
    const { line, gen, key, partId } = clip.meta;
    if (line.first_audio_at === null && line.stop_requested_at === null) {
      line.first_audio_at = nowMs();
      if (line.timer !== null) window.clearTimeout(line.timer);
      line.timer = null;
    }
    if (gen !== generation.current) return;
    activity.current = { wordAt: 0, reportsWords: false };
    setBlocked(false);
    setSpeakingKey(key);
    setSpeakingPart(partId);
  }, []);

  /** A clip finished. The line's last: the line is heard; and when nothing
   *  else is on the track, nobody is speaking. */
  const ended = useCallback(
    (clip: Scheduled<ClipMeta>) => {
      const { line, gen, start, length, last } = clip.meta;
      line.heard_chars = start + length;
      if (last && line.stop_requested_at === null) {
        line.ended_at = nowMs();
        line.heard_chars = line.line_chars;
        close(line);
      }
      if (gen === generation.current && !(player.current?.busy() ?? false)) {
        setSpeakingKey(null);
        setSpeakingPart(null);
      }
    },
    [close],
  );

  /** A line in M11's voice: every sentence asked for now, each in the voice
   *  cast for its speaker, and each put on the track as it arrives (v0.29.0)
   *  — trimmed to its sound, after the pause a person would leave there. */
  const playOnServer = useCallback(
    (line: OpenLine, chunks: Ready[], offsets: number[], gen: number, key: string, notBefore: number) => {
      line.tier = "server";
      const request = new AbortController();
      requests.current.add(request);
      const asked = nowMs();
      // The whole line, now: M11 makes its sentences side by side (v0.26.0),
      // and says which it has already made (a pre-made line is instant).
      const made = planOnServer(
        line.id,
        chunks.map((chunk) => ({ text: chunk.text, personaId: chunk.personaId, voiceId: chunk.voiceId })),
      );
      // Which pieces M11 has handed over: a sentence's first word waits for
      // the rest of it by these (2026-10-10).
      const arrived = chunks.map(() => false);
      // In speaking order, each asked for when the one before it is made.
      const clips = chunks.map((chunk, n) => {
        const made = asking.current
          .then(() => {
            if (request.signal.aborted) throw new DOMException("stopped", "AbortError");
            return speakOnServer(
              chunk.text,
              { personaId: chunk.personaId, voiceId: chunk.voiceId },
              request.signal,
              line.id,
            );
          })
          .then((clip) => {
            arrived[n] = true;
            // Ask for its lip sync now, while the sentences before it play.
            if (clip.face) void faceOnServer(clip.face);
            return clip;
          });
        asking.current = made.then(
          () => undefined,
          () => undefined,
        );
        return made;
      });
      for (const clip of clips) clip.catch(() => undefined);
      chain.current = chain.current.then(async () => {
        const p = track();
        let newSeconds = 0; // speech M11 had to make for this line
        let lastNewAt = 0;
        for (let i = 0; i < chunks.length; i++) {
          if (gen !== generation.current) return;
          let clip: SpokenSentence;
          try {
            clip = await clips[i]!;
          } catch (err) {
            if (gen !== generation.current) return; // a stop cancelled it
            // One failed sentence is that sentence's failure (2026-11-22,
            // serverRetry.ts): asked for once more, and only if M11 fails
            // again does the rest of THIS line go to the browser's voice. Until
            // then one failure kept the browser's voice for the whole room.
            const chunk = chunks[i]!;
            const again = await retryOnce(
              () => speakOnServer(chunk.text, { personaId: chunk.personaId, voiceId: chunk.voiceId }, request.signal, line.id),
              request.signal,
            );
            if (gen !== generation.current) return;
            if (again) {
              arrived[i] = true;
              if (again.face) void faceOnServer(again.face);
              clip = again;
            } else {
              line.error = `server: ${err instanceof Error ? err.message : "failed"}`.slice(0, 100);
              tier.current = "browser";
              setTierShown("browser");
              forgetServerVoiceState();
              // The next line asks M11 again, as after a slow start.
              upgradable.current = true;
              line.tier = "browser";
              playInBrowser(line, chunks.slice(i), offsets.slice(i), gen, key);
              return;
            }
          }
          URL.revokeObjectURL(clip.url);
          if (gen !== generation.current) return;
          let buffer: AudioBuffer;
          try {
            if (i === 0 && !(await p.running())) {
              // A page not yet clicked may not play sound: the room offers
              // its "click to hear", and the click starts the track.
              line.blocked = true;
              if (gen === generation.current) setBlocked(true);
              close(line);
              return;
            }
            buffer = await p.decode(await clip.blob.arrayBuffer());
          } catch {
            line.error = "audio: could not play";
            close(line);
            return;
          }
          if (gen !== generation.current) return;
          const chunk = chunks[i]!;
          const bounds = trimBounds(buffer.getChannelData(0), buffer.sampleRate);
          const seconds = bounds.end - bounds.start;
          let voicePace = pace.current.get(clip.voice);
          if (!voicePace) pace.current.set(clip.voice, (voicePace = new Rate(PACE)));
          voicePace.update(chunk.text.length / Math.max(0.3, seconds));
          if (!clip.cached) {
            newSeconds += buffer.duration;
            lastNewAt = nowMs();
          }
          const manner = parseVoiceId(chunk.voiceId).manner;
          let earliest = 0;
          let gap: number;
          if (i === 0) {
            line.voice_name = clip.voice;
            setServerVoiceName(clip.voice);
            // FR-11.10: never sooner than a person would answer. And when the
            // rest of a long line is still being made, its first word waits
            // a moment rather than the line stalling mid-sentence.
            const ready = await made;
            const rest = chunks.slice(1).map((c, j) => ({
              seconds: ready?.[j + 1] || arrived[j + 1] ? 0 : c.text.length / voicePace!.get(),
              pauseAfter: pauseBetween(c.text, { manner }),
            }));
            const hold = holdFor([{ seconds, pauseAfter: pauseBetween(chunk.text, { manner }) }, ...rest], making.current.get());
            earliest = p.inMs(Math.max(notBefore - nowMs(), hold * 1000));
            const before = lastPiece.current;
            gap = before
              ? pauseBetween(before.text, { sameSpeaker: before.personaId === chunk.personaId, manner: before.manner })
              : 0;
          } else {
            const prev = chunks[i - 1]!;
            gap = pauseBetween(prev.text, {
              sameSpeaker: prev.personaId === chunk.personaId,
              manner: parseVoiceId(prev.voiceId).manner,
              // FR-11.12: a note-taking pause inside the line.
              pauseAfterMs: prev.pauseAfterMs,
            });
            // A new sentence (or speaker) whose later pieces are still being
            // made waits here, before its first word, rather than stopping
            // halfway through (2026-10-10): a pause between sentences is a
            // person's; one inside a sentence is a machine's.
            const end = sentenceEnd(chunks, i);
            if ((endsSentence(prev.text) || prev.personaId !== chunk.personaId) && end > i) {
              const pieces = [
                { seconds, pauseAfter: pauseBetween(chunk.text, { manner }) },
                ...chunks.slice(i + 1, end + 1).map((c, j) => ({
                  seconds: arrived[i + 1 + j] ? 0 : c.text.length / voicePace.get(),
                  pauseAfter: pauseBetween(c.text, { manner }),
                })),
              ];
              earliest = p.inMs(holdFor(pieces, making.current.get()) * 1000);
            }
          }
          const meta: ClipMeta = {
            line,
            start: offsets[i] ?? 0,
            length: chunk.text.length,
            partId: chunk.partId,
            key,
            gen,
            face: null,
            last: i === chunks.length - 1,
          };
          if (clip.face) {
            void faceOnServer(clip.face).then((frames) => {
              meta.face = frames;
            });
          }
          const scheduled: Scheduled<ClipMeta> = p.schedule(buffer, bounds, gap, meta, {
            earliest,
            onEnded: () => ended(scheduled),
          });
          lastPiece.current = { text: chunk.text, personaId: chunk.personaId, manner };
          window.setTimeout(() => started(scheduled), p.msUntil(scheduled.startAt));
        }
        if (newSeconds > 0 && lastNewAt > asked) making.current.update(newSeconds / ((lastNewAt - asked) / 1000));
        requests.current.delete(request);
      });
    },
    [close, ended, playInBrowser, started, track],
  );

  const enqueue = useCallback(
    (said: SpokenLine, key: string, landedAt: number, carried: RoomMarks, notBefore = 0) => {
      const gen = generation.current;
      const { line: spoken, sentences } = sentencesOf(said, who.current);
      if (sentences.length === 0) return;
      // The browser's voice for each speaker, chosen once per line.
      const picked = new Map<string, { voice: SpeechSynthesisVoice | null; lang: string; rate: number }>();
      const chunks: Ready[] = sentences.map((sentence) => {
        const id = sentence.voiceId ?? "";
        let choice = picked.get(id);
        if (!choice) {
          const wanted = parseVoiceId(sentence.voiceId);
          const found = pickVoice(voices, wanted);
          choice = { voice: found, lang: found?.lang ?? wanted.locale, rate: browserRate(wanted.manner, found) };
          picked.set(id, choice);
        }
        return { ...sentence, ...choice };
      });
      const offsets = chunkOffsets(
        spoken,
        chunks.map((chunk) => chunk.text),
      );
      const line: OpenLine = {
        ...newLine({
          id: lineId(),
          key,
          voiceName: chunks[0]!.voice?.name ?? null,
          rate: chunks[0]!.rate,
          lineChars: spoken.length,
          landedAt,
          marks: carried,
        }),
        timer: null,
        parts: partRanges(chunks, offsets),
      };
      open.current.add(line);
      const unheard = () => {
        const left = line.landed_at + unheardAfterMs(line) - nowMs();
        if (left > 0 && line.first_audio_at === null) line.timer = window.setTimeout(unheard, left);
        else close(line);
      };
      line.timer = window.setTimeout(unheard, NO_AUDIO_AFTER_MS);
      const go = (t: Tier) => {
        if (t === "server") return playOnServer(line, chunks, offsets, gen, key, notBefore);
        const wait = notBefore - nowMs();
        if (wait <= 0) return playInBrowser(line, chunks, offsets, gen, key);
        window.setTimeout(() => {
          if (gen === generation.current) playInBrowser(line, chunks, offsets, gen, key);
        }, wait);
      };
      if (tier.current) {
        // Started in the browser's voice only because M11 was still loading:
        // its own voices from the first line after it is ready (2026-10-11).
        if (tier.current === "browser" && upgradable.current) {
          void serverVoiceState().then((state) => {
            if (state === "ready" && upgradable.current) {
              upgradable.current = false;
              tier.current = "server";
              setTierShown("server");
            }
            if (gen === generation.current) go(tier.current!);
          });
          return;
        }
        go(tier.current);
        return;
      }
      // The room's first line decides its voice. M11 still loading: a call's
      // moment to connect, then the browser's voice until M11 is ready.
      const decided: Promise<Tier> = useServer
        ? serverVoiceStateWhenLoaded(FIRST_LINE_WAIT_MS).then((state) => {
            if (state === "loading") upgradable.current = true;
            return state === "ready" ? "server" : "browser";
          })
        : Promise.resolve("browser");
      void decided.then((t) => {
        tier.current ??= t;
        setTierShown(tier.current);
        if (gen === generation.current) go(tier.current);
      });
    },
    [close, playInBrowser, playOnServer, useServer, voices],
  );

  /** Interrupt whatever is being said and say this instead. */
  const sayNow = useCallback(
    (said: SpokenLine, key: string, reason: StopReason) => {
      const landedAt = nowMs();
      stop(reason);
      const gen = generation.current;
      // Chrome drops an utterance queued in the same tick as a cancel.
      window.setTimeout(() => {
        if (gen === generation.current) enqueue(said, key, landedAt, NO_MARKS);
      }, 40);
    },
    [enqueue, stop],
  );

  /** Whether the interviewer can be heard right now — the listener raises
   *  its bar while they can (Trap 5). Cheap enough to read every frame. */
  const isSpeaking = useCallback(
    () => (player.current?.busy() ?? false) || aside.current !== null || browserBusy.current || (synth?.speaking ?? false),
    [],
  );

  /**
   * FR-11.11: a soft backchannel ("mm-hm") while the student talks, on its
   * own channel — never queued behind a line, never on the ledger, quieter
   * than the interviewer's voice, and only in M11's voice (the browser's
   * would queue behind the line). Dropped when it would arrive late: an
   * "mm-hm" a second after the pause it answers is a non sequitur.
   */
  const backchannel = useCallback(
    (text: string, who: { personaId?: string | null; voiceId?: string | null }) => {
      if (!enabled || tier.current !== "server" || aside.current || player.current?.busy()) return;
      const asked = nowMs();
      void speakOnServer(text, who)
        .then((clip) => {
          if (nowMs() - asked > 900 || aside.current || player.current?.busy()) {
            URL.revokeObjectURL(clip.url);
            return;
          }
          const audio = new Audio(clip.url);
          audio.volume = 0.45;
          aside.current = audio;
          const done = () => {
            if (aside.current === audio) aside.current = null;
            URL.revokeObjectURL(clip.url);
          };
          audio.onended = done;
          audio.onerror = done;
          audio.play().catch(done);
        })
        .catch(() => undefined);
    },
    [enabled],
  );

  /**
   * The student began speaking over the interviewer at `startedAt` (spec
   * §6.5). Stops every line still to be heard — playing, queued, or being
   * made — and records when the student began. With `contest`, the
   * interviewer finishes up to 1.5 s more first. False when nothing was being
   * said, so the room knows it was a turn, not an interruption.
   */
  const bargeIn = useCallback(
    (startedAt: number, opts: { contest?: boolean; onCut?: (cut: BargeInCut) => void } = {}) => {
      const unheard = [...open.current].filter((line) => line.stop_requested_at === null && line.ended_at === null);
      if (unheard.length === 0) return false;
      for (const line of unheard) {
        line.speech_started_at ??= startedAt;
        if (opts.contest) line.contested = true;
      }
      // FR-11.9: where the student came in — the line that was being heard,
      // and how far into it (`stop` sets how much was heard).
      const cut = () => {
        stop("barge_in");
        const heardLine = unheard.find((line) => line.first_audio_at !== null) ?? unheard[0]!;
        opts.onCut?.({ key: heardLine.key, ...cutAt(heardLine.parts, heardLine.heard_chars ?? 0) });
      };
      if (!opts.contest) {
        cut();
        return true;
      }
      window.setTimeout(() => {
        // Yield — unless the line ended by itself meanwhile.
        if (unheard.some((line) => open.current.has(line) && line.ended_at === null)) cut();
      }, CONTEST_MS);
      return true;
    },
    [stop],
  );

  /** A new line of the interview, said after anything still being said.
   *  Remembered even when the voice is off, so turning it on says it. It
   *  carries the room's marks: this is the line that answers them. */
  const speak = useCallback(
    (said: SpokenLine, key: string, opts: { notBefore?: number } = {}) => {
      last.current = { line: said, key };
      const carried = marks.current;
      marks.current = NO_MARKS;
      if (enabled) enqueue(said, key, nowMs(), carried, opts.notBefore ?? 0);
    },
    [enabled, enqueue],
  );

  /** A line the student asked for again ("Repeat the question"). */
  const repeat = useCallback(
    (said: SpokenLine, key: string) => {
      last.current = { line: said, key };
      if (enabled) sayNow(said, key, "repeat");
    },
    [enabled, sayNow],
  );

  const replay = useCallback(() => {
    if (last.current) sayNow(last.current.line, last.current.key, "repeat");
  }, [sayNow]);

  const setEnabled = useCallback(
    (on: boolean) => {
      setEnabledState(on);
      writePreference(on);
      if (!on) stop("off");
      // Turned on mid-question: say the question, which is what it is for.
      else if (last.current) sayNow(last.current.line, last.current.key, "off");
    },
    [sayNow, stop],
  );

  /**
   * What only the room knows, for the next line it speaks: the student's
   * answer was sent (the spec's end of speech, while recognition is the
   * browser's), and the interviewer's first token streamed back.
   */
  const mark = useCallback((what: "answer_sent" | "first_token", speechEndedAt?: number | null) => {
    const at = nowMs();
    if (what === "answer_sent") {
      // A spoken answer says where its speech ended (v0.20.1); a typed one
      // has no such moment.
      marks.current = { answer_sent_at: at, first_token_at: null, speech_ended_at: speechEndedAt ?? null };
    } else if (marks.current.answer_sent_at !== null && marks.current.first_token_at === null) {
      marks.current = { ...marks.current, first_token_at: at };
    }
  }, []);

  // Leaving the room silences it — a tick later, and only if the room is
  // really gone. React's StrictMode runs this cleanup between its two mounts
  // in development, and cancelling at once dropped the opening question the
  // millisecond it was queued: on a first start the student heard nothing
  // until their first answer (found 2026-10-05, a speak/cancel trace).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.setTimeout(() => {
        if (mounted.current) return;
        player.current?.stop();
        for (const request of requests.current) request.abort();
        dropOnServer([...open.current].filter((line) => line.tier === "server").map((line) => line.id));
        const at = nowMs();
        for (const line of [...open.current]) {
          line.stop_requested_at ??= at;
          line.stop_reason ??= "leave";
          line.stopped_at ??= at;
          close(line);
        }
        synth?.cancel();
      }, 0);
    };
  }, [close]);

  /**
   * How open the mouth is, 0 to 1, for this frame. Opens on each word and
   * closes over ~220 ms; a voice that reports no word boundaries gets a
   * gentle loop instead, so the face still talks while it speaks.
   */
  const mouth = useCallback((now: number) => {
    const { wordAt, reportsWords } = activity.current;
    if (reportsWords) {
      const flutter = 0.65 + 0.35 * Math.abs(Math.sin(now / 85));
      return Math.max(0, 1 - (now - wordAt) / 220) * flutter;
    }
    return 0.25 + 0.4 * Math.abs(Math.sin(now / 120));
  }, []);

  /**
   * The face for this frame (v0.27.0): the 52 ARKit blendshapes of the
   * sentence being heard, at its audio's own time — M11's lip sync, made
   * from that audio. Before its frames arrive, and in the browser's own
   * voice, the jaw follows the words (`jawOnly`). Null when nobody speaks.
   */
  const expression = useCallback(
    (now: number = performance.now()): Expression | null => {
      const heard = player.current?.current();
      if (heard) {
        const face = heard.clip.meta.face;
        return face ? weightsAt(face, heard.position) : jawOnly(mouth(now));
      }
      // The browser's own voice: no audio to sync to, so the lips follow the words it reports (lips.ts).
      const said = mouthing.current;
      if (outstanding.current > 0 && said) {
        return mouthAt(said.lips, Math.min(said.until, said.from + (now - said.at) / 1000 / said.beat));
      }
      if (outstanding.current > 0) return jawOnly(mouth(now));
      return null;
    },
    [mouth],
  );

  return {
    supported: VOICE_SUPPORTED,
    enabled,
    setEnabled,
    speakingKey,
    /** The part of a panel's line being heard (the id the room gave it). */
    speakingPart,
    blocked,
    speak,
    repeat,
    stop,
    replay,
    mark,
    mouth,
    expression,
    /** The student began speaking over the interviewer (v0.18.0). */
    bargeIn,
    /** A soft "mm-hm" on its own channel while the student talks (v0.23.0). */
    backchannel,
    /** Whether the interviewer can be heard right now. */
    isSpeaking,
    /** The voice speaking: M11's cast voice key, or the browser voice's name. */
    voiceName: tierShown === "server" ? serverVoiceName : (voice?.name ?? null),
    /** Which voice this room speaks in, once its first line has decided it. */
    tier: tierShown,
  };
}
