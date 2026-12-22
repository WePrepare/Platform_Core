# Platform_Core

Shared foundation for the [AI Interviewer](https://github.com/WePrepare)
platform. Every module repo depends on this — one definition of what a sourced
fact looks like, how the database is wired, and what happens when an upstream
module isn't running.

**This exists so nineteen repos cannot drift apart.** If each module owned a
copy of `Provenance.tsx`, the copies would diverge and "every fact shows its
source" would quietly stop being true in whichever module fell behind — while
that module's own tests kept passing. Versioning it makes divergence a
deliberate, visible act.

---

## Install

Pin a tag. Never track `main` from a module repo — that is how you get
surprise breakage on a Tuesday.

**Frontend**

```json
{
  "dependencies": {
    "@ai/core": "github:WePrepare/Platform_Core#v0.1.0"
  }
}
```

**Backend**

```bash
pip install "ai-core @ git+https://github.com/WePrepare/Platform_Core@v0.1.0#subdirectory=python"
```

Upgrading is deliberate: bump the tag, run your module's tests, commit the
bump. Your module keeps working on the old version until you choose to move.

---

### Signed identity (`ai_core.signed_identity`)

The shell strips every identity header a browser sends and forwards the signed-in person as
`X-Identity: v1.<payload>.<mac>` (HMAC-SHA256 with `IDENTITY_SECRET`, valid for 60 seconds).
A module calls `install_from_env()` once at startup; from then on `X-Role` and `X-Candidate-Id`
name nobody, and every guard believes only a header that verifies.

| Variable | |
|---|---|
| `IDENTITY_SECRET` | the shell's value, 32+ characters. Unset: nothing changes (laptop dev trust stays) |
| `AI_REQUIRE_SIGNED_IDENTITY=1` | a deployment: refuse to start without `IDENTITY_SECRET` instead of falling back to dev trust |

## What's in it

### Frontend — `@ai/core`

| Export | What it's for |
|---|---|
| `SourceChip` | Any fact. Opens the full source list with dates. |
| `VerificationBadge` | Confirmed / community-reported / reports-disagree |
| `CommunityTray` | Single-source facts. **Never render these inline.** |
| `ContestedFact` | Two versions side by side with counts |
| `StaleBadge` | Old data — shown with its age, never silently |
| `CompanySaysVsStudentsReport` | Official claims beside lived experience |
| `DependencyAlert` | Page banner: what's switched off and which module it needs |
| `DegradedSection` | Inline replacement for a section that couldn't be built |
| `DependencyTable` | Developer view of upstream health |
| `MasteryBar` | The five mastery states. **Cannot render a number for a state that has none.** |
| `NotYetTested` | The collapsed count for untested concepts — never a row of empty bars |
| `Icon` | The icon set: stroke glyphs listed in `ICON_NAMES`, `currentColor`, no emoji anywhere |
| `Card` `Button` `EmptyState` `Spinner` `ErrorNote` | Shared states, for a module that has not grown its own |
| `answerBand` `ANSWER_BAND_LABEL` | **"How did I do?" in words** (v0.13.0): Strong / Partly there / Not yet, from the key points an answer covered — never a number per answer |
| `api` `relativeDays` `MODULES` | Fetch wrapper, formatting, module registry |
| `PageHeader` `HowItWorks` | **One way a screen introduces itself** (v0.13.0): eyebrow, title, one line of subtitle, actions; the reasoning folded into "How this works" |
| `Skeleton` `SkeletonRows` `SkeletonCards` | Loading in the shape of what is coming, with the label a screen reader needs (v0.13.0) |
| `useInterviewerVoice` `pickVoice` `speakable` | **The interviewer's voice** (v0.14.0): each line read aloud in the persona's `voice_id`, a sentence at a time, queued, stoppable, with a mouth for the face. M11's code, here because M06 and M11 both speak; `npm test` pins the voice choice. **v0.15.0:** each spoken line is measured (landed, first audio, ended or stopped and why, how much was heard) and posted to M11's latency ledger when the room passes `sessionId`; `stop(reason)`, `mark("answer_sent" \| "first_token")`. **v0.16.0:** speaks in M11's server voice — the Chatterbox voice cast for the interviewer (`personaId`) — when M11 says it is ready, decided once per room; the browser's voice otherwise, or if a sentence fails. `api.postBlob`. **v0.17.0:** a panel's line — `speak([{ text, personaId, voiceId, id }, …], key)` — says each part in its own speaker's voice, M11's or the browser's; `speakingPart` names the part being heard; a title's full stop ("Dr. Raghavan") no longer ends a sentence, and is said "Doctor". **v0.17.1:** sentences are asked of M11 in speaking order, each when the one before is made — M11 makes one at a time, and asking for all at once let a line's last sentence be made before its first. **v0.18.0:** barge-in — `useListening` (the mic with echo cancellation; `vad.ts`, spec §6.5's rule: 12 dB over a moving noise floor for 250 ms, a higher bar while the interviewer speaks, flat noise learned as the room; `npm test`) and `bargeIn(startedAt, { contest })` stops everything still to be heard and records `speech_started_at`; **v0.18.1:** a contested stop says so (`contested`), so M11 keeps it out of the barge-in budget. **v0.19.0:** `useListening({ keepAudio })` keeps the last minutes at 16 kHz and `audioBetween(from, to)` cuts a WAV (`encodeWav`, tested); `transcribeOnServer(blob, question)` / `serverAsrAvailable()` for M11's recogniser; `api.postAudio`. **v0.20.0:** `useTurnTaking` — a spoken turn start to finish: `endpoint.ts` (spec §6.2's adaptive silence from the speaker's own pauses, §6.3's "not finished" extension, 2.5 s cap; pure, `npm test`), M11's turn model (`turnFinishedOnServer`), one transcription per turn. **v0.20.1:** `mark("answer_sent", speechEndedAt)` — a spoken answer records where speech ended, AC-11.1's clock. **v0.21.0:** `bargeIn(at, { onCut })` says where the student came in — the part being heard and how far through it (`cutAt`, `partRanges`; FR-11.9). **v0.22.0:** the mic check and echo — `roomFrom`, `savedNoiseFloor`/`saveNoiseFloor` (the listener starts from the measured floor; `floorDb()`), `heardBack`, `isEcho` (`micCheck.ts`, tested). **v0.23.0:** timing and keeping — `speak(line, key, { notBefore })` with `silence.ts` (a person's 300–900 ms gap from patience; Final Boss's held silences), a part's `pauseAfterMs` (note-taking), `backchannel()` on its own channel, `firstClause` (a clause-sized first chunk), `useTurnTaking`'s `onPause`, `flush()` and each turn's `audio`; `kept.ts` (answers kept with consent); `api.getBlob` |
| `useSession` `signIn` `isStaff` | **Who is signed in, once per page** (v0.12.0). Writes the identity headers `api` sends; replaces each module's own `candidate.ts` id and M15's `?staff=1` flag |

`Layout`, `ModulePlaceholder` and `NavItem` were removed in 0.7.0. **A module
owns its own frame.** `Layout` claimed a shared one and was imported by nothing;
the only module with a UI had already replaced it and disagreed with it on every
value. What makes the platform one product is the vocabulary underneath the
frame — the provenance components, the mastery bar, the icon set and the tokens
— not a shared header.

```tsx
import { DependencyAlert, SourceChip, Icon } from "@ai/core";
import "@ai/core/styles.css";
```

### Design tokens

`styles.css` owns the palettes, **including dark mode**, so a module inherits
them rather than re-picking them. Beyond the verification and mastery states:
`--color-on-brand` (the label on a brand fill — never `text-white`),
`--color-surface-raised`, `--color-scrim`, a six-hue **categorical** palette
(identity, never quality), a five-step **sequential** ramp (magnitude), five
**transient session state** colours, and an **evaluator-agreement** hue.

Those last four exist because ten of the nineteen §8 specifications reach for a
colour that has no token, and the nearest thing to hand is always the
verification palette. If a failing test, a rejected candidate and a recording
indicator all render in `contested` red, then `contested` stops meaning "reports
disagree" and the platform's one real UI contract is gone.

A module may override any token — its stylesheet is imported after this one. It
must not define dark mode from scratch.

### Backend — `ai_core`

| Module | What it's for |
|---|---|
| `ai_core.config` | Settings; `DATABASE_URL` defaults to SQLite |
| `ai_core.db` | Engine, `create_all()`, `get_session()` dependency |
| `ai_core.modules_meta` | The 19-module registry, ports, spec paths |
| `ai_core.dependencies` | Upstream probing and graceful degradation |
| `ai_core.evidence` | `EvidenceRef` + resolution — Rule 3, as a type |
| `ai_core.concepts` | `Concept`, `ConceptEdge`, `normalise_alias` — the graph's shape |
| `ai_core.mastery` | The five states, decay, hysteresis. One definition, published. |
| `ai_core.timeutil` | One UTC clock. SQLite hands back naive datetimes; this is the fix. |
| `ai_core.schema_repair` | Additive `ALTER TABLE` on startup, so a pull never costs a dev their `dev.db` |
| `ai_core.models` | **The model roster.** Every LLM id the platform calls, named once |
| `ai_core.identity` | **Who is asking.** `Principal`, `may_see`, and a fail-closed default |
| `ai_core.guard` | **The check, enforced.** `candidate_guard()` on a router — it reads the student from the path, an owned id, or (v0.11.0) the query; `identity_headers()` to forward a student when calling another module (v0.10.0); `require_role(...)` for staff routes that name nobody (v0.12.0) |
| `ai_core.testing` | `assert_refuses_strangers(client, app)` — finds every candidate-scoped route from the OpenAPI document, path or (v0.11.0) query, and asks it as nobody and as somebody else (v0.10.0). `assert_staff_only` and `assert_service_only` find the gated routes the same way (v0.12.0) |
| `ai_core.service` | **One module calling another.** `require_service`, `headers()`, `is_service()` — the shared secret, from `SERVICE_SECRET` or else a machine secret every module on one host reads, so a fresh clone is closed and still works (v0.12.0) |
| `ai_core.student_keys` | **Whose key pays.** A student's own Groq key, fetched from M04 and used only while the code is working for them: `ActingStudentMiddleware` for requests, `acting_for(student)` for jobs. `Provider.keys()` then returns their key. `STUDENT_KEYS` = `prefer` (default), `required` or `off` (v0.47.0) |
| `ai_core.outbox` | **"And a worker drains it", once.** Transactional outbox rows, claim-before-send, backoff, a per-pass circuit breaker, visible stuck rows, and a kickable `Sweeper` (v0.10.0) |

---

## The outbox (v0.10.0)

Every module that owes another module something writes a row with the work
and delivers it afterwards. Writing the row was never the problem; the worker
was — M13 promised one in a docstring and shipped none, so the platform's core
loop only closed when somebody drained it by hand. A module now declares what
it owes and nothing about how:

```python
from ai_core.outbox import Channel, OutboxRow, Sweeper, post_json

class CoverageOutbox(OutboxRow, table=True):          # the delivery columns
    __tablename__ = "m13_coverage_outbox"
    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    payload: dict = Field(default_factory=dict, sa_column=Column(JSON))

coverage = Channel(name="m02.coverage", model=CoverageOutbox,
                   send=lambda rows: post_json(url_for(rows[0]), rows[0].payload))

sweeper = Sweeper("M13", lambda: Session(engine), [observations, coverage])
# in the lifespan:   with sweeper.running(): yield
# after a write:     sweeper.kick()          — out in ms, the interval is the safety net
# on /v1/outbox:     outbox.summary(db, CoverageOutbox)  — stuck rows listed, with reasons
```

What a send can come to, and what happens to the row:

| Outcome | When | Row |
|---|---|---|
| `sent` | 2xx | done |
| `void` | nothing was owed after all | done, reason kept |
| `reject` | other 4xx | `rejected` — needs a person; `requeue()` after the fix |
| `retry` | 5xx, 408, 429 | backs off; `held` after `max_failures` |
| `unreachable` | refused, timed out, 502/503/504 | backs off, **never counted** — an outage is not the row's fault |

One unreachable send stops that channel's pass (the rest would find the same
closed door), and the first send that gets through afterwards re-arms every
row still waiting out a backoff set during the outage.

---

## The two contracts added at v0.3.0

Both come from M04 §5, and both are here for the same reason `Provenance.tsx`
is: more than one module speaks them, and a second interpretation is how the
promise breaks.

**`EvidenceRef` — why a number is what it is.** M13 produces them, M04 stores
them, M19 projects over them, M16 renders them. Resolution is the part that
matters: the artifact must still exist, its checksum must match what was
recorded at write time, and a quoted span must really be at those offsets.

```python
from ai_core.evidence import EvidenceRef, resolve

result = resolve(ref, store)
result.state       # resolved | tombstoned | unresolvable
result.storable    # tombstoned counts: retention deleting a recording must
                   # not erase a student's history (M04 EC-4.9)
```

**The five mastery states — "not tested" is not zero.** Rendered by M04, M05,
M15, M16 and M19.

```python
from ai_core.mastery import evaluate

view = evaluate(theta=1.2, se=0.3, n_direct=5, last_evidence_at=then)
view.state         # not_tested | emerging | weak | adequate | strong
view.mastery_p     # None when there is nothing to claim — NEVER 0.0
view.stale         # decayed, but the bar is held open by hysteresis
```

Decay widens the error bar and never lowers the estimate: a student must never
appear to get worse by doing nothing.

---

## The model roster (v0.8.0)

Nineteen modules will each want a route to a model. If each hardcodes an id, a
deprecation updates one module and leaves eighteen calling a dead name — and
each reports it as a different kind of outage.

**A module names a tier. This package says which model that is today.**

```python
from ai_core.models import resolve

route = resolve("generation")          # or "extraction" | "classification" | "guard"
if not route:
    log.info("generation off: %s", route.unusable)   # never raises
else:
    route.model, route.provider.base_url, route.keys, route.profile.json_schema
```

Change one line in `_TIER_MODEL` and every module moves with it. Override
without an edit: `AI_MODEL_GENERATION` platform-wide, or a per-job env name a
module passes as `job_env` when one call needs something different.

`RETIRED` is the half people skip. M15 named `llama-3.1-8b-instant` for two of
its three jobs; that model 404s on the platform's account, so both calls failed
on every run and the only record of the name was one module's `keys.txt`. An id
in `RETIRED` is refused with the reason it was retired, instead of reaching a
provider and coming back as a 404 that reads like a bad key.

```bash
python -c "from ai_core.models import verify; print(*verify(), sep='
')"
```

`verify()` is the only function here that opens a socket, and nothing in the
suite calls it. It lists each provider's models and reports whether the roster's
ids are actually served — the command that would have caught the M15 drift the
day it happened.

**Send `ai_core.models.USER_AGENT` on every request.** Groq is behind
Cloudflare, and a default `Python-urllib/3.x` is answered with HTTP 403 and body
`error code: 1010` — a browser-signature ban that reads exactly like a rejected
API key. Two modules have now lost time to it.

---

## The degradation contract

The platform has three rules (see any module's spec). This package encodes the
second one at the service layer:

> **A missing dependency narrows the SCOPE of what we show, never the quality,
> and never silently.**

A module must not crash because an upstream is down. It drops the feature that
needed it, names the missing module, and renders everything else.

```python
from ai_core.dependencies import DependencyRegistry

deps = DependencyRegistry.from_manifest("module.json")

theta = fetch_theta(candidate_id) if deps.is_available("M04") else None
page.degraded = deps.degraded()      # -> the UI banner
```

```tsx
<DependencyAlert degraded={page.degraded} />
```

Declare dependencies in your module's `module.json`:

```json
{
  "module": "M15",
  "depends_on": [
    {
      "module": "M04",
      "name": "Skill Graph & MNEMOS Memory",
      "reason": "candidate theta per topic",
      "on_missing": "Your preparation — needs M04 to compare you against this drive's bar",
      "base_url": "http://127.0.0.1:8104",
      "required": false
    }
  ]
}
```

`on_missing` is shown to a student. Write it as a sentence they can act on, not
as an error code.

**Keep `required: false` unless the module genuinely cannot do its job without
the upstream.** Marking a dependency required turns someone else's outage into
your outage.

Point at a running instance without editing the manifest:

```bash
M04_BASE_URL=http://127.0.0.1:8104
```

---

## Development

```bash
npm install && npm run typecheck

cd python
python -m venv .venv
.venv/Scripts/python -m pip install -e ".[dev]"
.venv/Scripts/python -m pytest -q
.venv/Scripts/python -m ruff check .
```

## Platform TODO

Cross-cutting work that belongs to no single module lives in
[PLATFORM_TODO.md](PLATFORM_TODO.md). The top item is that the platform has no
identity: every module takes `candidate_id` from the caller and returns that
student's data to whoever asked.

## Releasing

Changing this package changes every module. Three rules:

1. **Additive changes only within a minor version.** Renaming or removing an
   export breaks nineteen repos at once.
2. **Tag every release.** Module repos pin tags; an untagged change is
   unreachable and an unpinned one is a future outage.
3. **Move all four version declarations in the same commit.**

   ```
   package.json              "version"
   src/index.ts              CORE_VERSION
   python/pyproject.toml     version
   python/ai_core/__init__.py __version__
   ```

   This has now been got wrong twice, the same way both times: the TypeScript
   half moves and the Python half does not, and it stays wrong for two releases
   because nothing looks. `python/tests/test_version_parity.py` reads all four
   as files and fails if they disagree — it reads `__version__` from source
   rather than importing it, because this package is installed into each
   module's virtualenv as a copy and `import ai_core` inside this checkout can
   resolve to a snapshot from a different release.

```bash
git tag v0.2.0 && git push origin v0.2.0
```

Then bump the tag in each module repo when that team is ready — not before.

## Licence

MIT. See [LICENSE](LICENSE).
