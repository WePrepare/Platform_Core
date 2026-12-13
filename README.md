# Platform_Core

Shared foundation for the [AI Interviewer](https://github.com/MNEMOS-PREP) platform. Every module repo depends on it: one definition of what a sourced fact looks like, how the database is wired, and what happens when an upstream module isn't running.

It exists so nineteen repos can't drift apart. If each module owned a copy of `Provenance.tsx`, "every fact shows its source" would quietly stop being true in whichever module fell behind, while its own tests kept passing. Versioning makes divergence a deliberate, visible act.

## Install

Pin a tag. Never track `main` from a module repo.

```json
"@ai/core": "github:MNEMOS-PREP/Platform_Core#v0.1.0"
```

```bat
pip install "ai-core @ git+https://github.com/MNEMOS-PREP/Platform_Core@v0.1.0#subdirectory=python"
```

To upgrade, bump the tag, run your module's tests and commit the bump. Your module keeps working on the old version until you move.

## Frontend: `@ai/core`

```tsx
import { DependencyAlert, SourceChip, Icon } from "@ai/core";
import "@ai/core/styles.css";
```

| Export | Purpose |
|---|---|
| `SourceChip` | Any fact. Opens the full source list with dates |
| `VerificationBadge` | Confirmed, community-reported, or reports-disagree |
| `CommunityTray` | Single-source facts. Never render these inline |
| `ContestedFact` | Two versions side by side with counts |
| `StaleBadge` | Old data, shown with its age |
| `CompanySaysVsStudentsReport` | Official claims beside lived experience |
| `DependencyAlert`, `DegradedSection`, `DependencyTable` | Page banner, inline replacement for a section that couldn't be built, and developer view of upstream health |
| `MasteryBar` | The five mastery states. Can't render a number for a state that has none |
| `NotYetTested` | The collapsed count for untested concepts |
| `Icon` | Stroke glyphs (`ICON_NAMES`), `currentColor`, no emoji |
| `Card`, `Button`, `EmptyState`, `Spinner`, `ErrorNote` | Shared states for modules that haven't grown their own |
| `answerBand`, `ANSWER_BAND_LABEL` | "How did I do?" in words: Strong, Partly there or Not yet. Never a number per answer |
| `PageHeader`, `HowItWorks` | One way for a screen to introduce itself |
| `Skeleton`, `SkeletonRows`, `SkeletonCards` | Loading in the shape of what is coming |
| `api`, `relativeDays`, `MODULES` | Fetch wrapper, formatting, module registry |
| `useSession`, `signIn`, `isStaff` | Who is signed in, once per page |
| Voice hooks (`useInterviewerVoice`, `useListening`, `useTurnTaking`, `pickVoice`, `speakable`) | The interviewer's voice, barge-in and spoken turn-taking. M11's code, kept here because M06 and M11 both speak. See `src/voice/` and its tests for the details of each release |

`Layout`, `ModulePlaceholder` and `NavItem` were removed in 0.7.0. A module owns its own frame. What makes the platform one product is the vocabulary underneath it: the provenance components, the mastery bar, the icon set and the tokens.

### Design tokens

`styles.css` owns the palettes, including dark mode, so a module inherits them. Beyond the verification and mastery states it provides `--color-on-brand` (never `text-white`), `--color-surface-raised`, `--color-scrim`, a six-hue categorical palette (identity, never quality), a five-step sequential ramp (magnitude), five transient session-state colours and an evaluator-agreement hue. They exist so a failing test or recording indicator never borrows the verification palette and dilutes what `contested` red means. A module may override any token, but must not define dark mode from scratch.

## Backend: `ai_core`

| Module | Purpose |
|---|---|
| `config` | Settings. `DATABASE_URL` defaults to SQLite |
| `db` | Engine, `create_all()`, `get_session()` dependency |
| `modules_meta` | The module registry, ports and spec paths |
| `dependencies` | Upstream probing and graceful degradation |
| `evidence` | `EvidenceRef` and its resolution |
| `concepts` | `Concept`, `ConceptEdge`, `normalise_alias` |
| `mastery` | The five states, decay and hysteresis |
| `timeutil` | One UTC clock (SQLite returns naive datetimes) |
| `schema_repair` | Additive `ALTER TABLE` on startup, so a pull never costs a dev their `dev.db` |
| `models` | The model roster: every LLM id the platform calls, named once |
| `identity` | `Principal`, `may_see`, and a fail-closed default |
| `guard` | `candidate_guard()` on a router (reads the student from the path, an owned id or the query), `identity_headers()` to forward a student, and `require_role(...)` |
| `testing` | `assert_refuses_strangers`, `assert_staff_only` and `assert_service_only`, which find gated routes from the OpenAPI document |
| `service` | `require_service`, `headers()`, `is_service()`: the shared secret from `SERVICE_SECRET`, or a machine secret every module on one host reads |
| `outbox` | Transactional outbox rows, claim-before-send, backoff, a per-pass circuit breaker, visible stuck rows and a kickable `Sweeper` |

## The outbox

A module that owes another module something writes a row and delivers it afterwards. A module declares what it owes and nothing about how:

```python
from ai_core.outbox import Channel, OutboxRow, Sweeper, post_json

class CoverageOutbox(OutboxRow, table=True):
    __tablename__ = "m13_coverage_outbox"
    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    payload: dict = Field(default_factory=dict, sa_column=Column(JSON))

coverage = Channel(name="m02.coverage", model=CoverageOutbox,
                   send=lambda rows: post_json(url_for(rows[0]), rows[0].payload))
sweeper = Sweeper("M13", lambda: Session(engine), [coverage])
```

Run `with sweeper.running(): yield` in the lifespan and call `sweeper.kick()` after a write. Use `outbox.summary(db, CoverageOutbox)` on `/v1/outbox` to list stuck rows with reasons.

| Outcome | When | Row |
|---|---|---|
| `sent` | 2xx | Done |
| `void` | Nothing was owed after all | Done, reason kept |
| `reject` | Other 4xx | `rejected`. Needs a person, then `requeue()` |
| `retry` | 5xx, 408, 429 | Backs off, `held` after `max_failures` |
| `unreachable` | Refused, timed out, 502, 503, 504 | Backs off and is never counted, because an outage isn't the row's fault |

One unreachable send stops that channel's pass, and the first send that gets through afterwards re-arms every row still waiting out a backoff.

## Two contracts from M04

More than one module speaks both, so a second interpretation is how the promise breaks.

**`EvidenceRef`** says why a number is what it is. M13 produces them, M04 stores them, M19 projects over them and M16 renders them. Resolution checks that the artifact still exists, its checksum matches and a quoted span is really at those offsets. A tombstoned ref is still storable, so retention deleting a recording doesn't erase a student's history.

```python
result = resolve(ref, store)
result.state       # resolved | tombstoned | unresolvable
```

**The five mastery states.** "Not tested" is not zero.

```python
view = evaluate(theta=1.2, se=0.3, n_direct=5, last_evidence_at=then)
view.state         # not_tested | emerging | weak | adequate | strong
view.mastery_p     # None when there is nothing to claim, never 0.0
```

Decay widens the error bar and never lowers the estimate.

## The model roster

A module names a tier, and this package says which model that is today.

```python
from ai_core.models import resolve

route = resolve("generation")      # or "extraction" | "classification" | "guard"
if not route:
    log.info("generation off: %s", route.unusable)    # never raises
```

Change one line in `_TIER_MODEL` and every module moves with it. Override platform-wide with `AI_MODEL_GENERATION`, or per job with a `job_env` name. An id in `RETIRED` is refused with the reason it was retired, instead of reaching a provider and coming back as a 404 that reads like a bad key. `verify()` is the only function that opens a socket: it lists each provider's models and reports whether the roster's ids are really served.

Send `ai_core.models.USER_AGENT` on every request. Groq sits behind Cloudflare, which answers a default `Python-urllib/3.x` with HTTP 403 (`error code: 1010`), and that reads exactly like a rejected key.

## The degradation contract

> A missing dependency narrows the scope of what we show, never the quality, and never silently.

A module must not crash because an upstream is down. It drops the feature that needed it, names the missing module and renders everything else.

```python
deps = DependencyRegistry.from_manifest("module.json")
theta = fetch_theta(candidate_id) if deps.is_available("M04") else None
page.degraded = deps.degraded()
```

Declare dependencies in `module.json`:

```json
{
  "module": "M15",
  "depends_on": [{
    "module": "M04",
    "name": "Skill Graph & MNEMOS Memory",
    "reason": "candidate theta per topic",
    "on_missing": "Your preparation: needs M04 to compare you against this drive's bar",
    "base_url": "http://127.0.0.1:8104",
    "required": false
  }]
}
```

`on_missing` is shown to a student, so write it as a sentence they can act on. Keep `required: false` unless the module genuinely can't do its job without the upstream, because a required dependency turns someone else's outage into yours. To point at a running instance without editing the manifest, set `M04_BASE_URL`.

## Develop

```bat
npm install && npm run typecheck
cd python
python -m pip install -e ".[dev]"
python -m pytest -q
```

Cross-cutting work that belongs to no single module is in [PLATFORM_TODO.md](PLATFORM_TODO.md).

## Releasing

Changing this package changes every module.

1. Additive changes only within a minor version.
2. Tag every release. Module repos pin tags.
3. Move all four version declarations in the same commit: `package.json`, `src/index.ts` (`CORE_VERSION`), `python/pyproject.toml` and `python/ai_core/__init__.py`. `python/tests/test_version_parity.py` fails if they disagree.

Then bump the tag in each module repo when that team is ready, not before.

## Licence

MIT. See [LICENSE](LICENSE).
