# Platform TODO

Cross-cutting work that belongs to **no single module**. If an item can be
closed inside one repo, it belongs in that repo's `plan_in_depth/*_TODO.md`
instead — this file is for the things that are wrong in nineteen places at once,
and that therefore nobody currently owns.

Legend: ✅ done · 🟡 partly done · ⬜ not started

---

## 1. 🟡 There is no identity. Every module serves every student's data to anyone.

> **The contract landed in v0.9.0** (`ai_core.identity`). Nothing ENFORCES it
> yet — that is the rollout below, and until a module takes the dependency its
> data is still open. A contract nobody calls is not a fix.

**Priority: highest.** Nothing else on this list can be correct until this is.

### What is true today

There is no login, no session, and no authorisation check anywhere. Every module
takes `candidate_id` as a **parameter supplied by the caller**, and returns that
candidate's data to whoever asked. Changing a UUID in a URL is the whole attack.

M01 makes this visible on purpose — its `AppShell` has a "candidate" control you
can type any id into, with a comment explaining that hardcoding one id or
generating a fresh one per load would each hide a different bug. That was the
right call for development and it is a live data-exposure hole the moment a
second real student exists.

The same shape is in every module that stores anything per student:

| Module | What leaks |
|---|---|
| M01 | Resumes, claims, red flags, **and the contact block** — name, email, phone |
| M04 | The whole skill graph and mastery history |
| M13 | Every score, with the verbatim answers they were computed from |
| M19 | The evidence ledger — by design, the record of everything |

M01's `GET /v1/resumes/{id}/contact` is the sharpest edge. It has its own route
and its own audit tag *specifically* so "who saw this student's phone number" is
answerable — and today the answer is "anyone who guessed a UUID".

### The related half: nobody can log in at all

A new student cannot arrive and get their own workspace. There is no signup, no
"my resumes", no way for the product to know it is the same person on Tuesday.
Every module's "already ingested" list is scoped to whatever id happens to be in
localStorage. The feature and the hole are the same missing piece.

### What it needs

This is a **contract** before it is an implementation, which is why it is here
and not in a module. `ai_core` already owns the shapes nineteen repos must agree
on — `EvidenceRef`, `DependencyStatus`, the mastery states. Identity is the same
kind of thing: if each module invents its own notion of "who is asking", they
will disagree, and the disagreement will be a leak rather than a bug.

- ✅ **A `Principal` contract in `ai_core`** — `identity.py`, v0.9.0. Four
      roles, closed on purpose: a role one module invents is a role the other
      eighteen cannot refuse.
- ✅ **One call.** `may_see(principal, candidate_id) -> Decision`. A check that
      takes three lines and a comment is one somebody omits on the sixteenth
      endpoint, and the sixteenth endpoint is the one that leaks.
- ✅ **Fail closed.** No principal → `Access.none` with a reason. `bool(decision)`
      is true only for `full`, so `if may_see(...)` cannot pass a placement
      officer into a screen that renders a name.
- ✅ **The auth MECHANISM is a seam, not a decision.** `Resolver` is a protocol.
      How a student proves who they are — college SSO, a cookie, a signed token
      — is a product decision nobody has made, and inventing one here would be
      wrong for nineteen modules at once or block all of them until it is right.
      A dev resolver reads a header and is refused outside `AI_AUTH_MODE=dev`.

**The rollout, which is the part that actually closes the hole:**

- 🟡 **Each module takes the dependency and calls `may_see` on every
      candidate-scoped route.** Nineteen repos; the contract means each is a
      small change rather than a design. **v0.10.0 made it one line:**
      `dependencies=[Depends(candidate_guard(owners))]` on the router
      (`ai_core.guard`) — M01, M02 and M06 had each written the same twenty
      lines by hand, and the copies had started to differ on `session_id`.

      **✅ Every built module, 2026-10-02** (v0.11.0): M01, M02, M04, M05,
      M06, M13 and M15 take `candidate_guard` on the router and run
      `assert_refuses_strangers` in their own suites. M01, M02 and M06
      dropped their hand-written copies.
- ✅ **Staff routes check a role** (v0.12.0, `require_role`). A route that names
      no student — a review queue, an ops log — was let through by the guard
      above, so M13's dispute queue and M15's `/admin/*` answered anyone.
- ✅ **Module-to-module calls prove themselves** (v0.12.0, `ai_core.service`).
      One secret, read one way; with nothing configured, a machine secret every
      module on the host shares, so nothing is open on a fresh clone.
- 🟡 **Login and signup in `Platform_Shell`**, with the session available to
      every mounted module UI, replacing each module's local candidate control.
      **v0.12.0 ships the session half:** `getSession()` / `useSession()` /
      `signIn()` in `@ai/core`, read by every module, and a DEV sign-in screen
      in the shell (pick a role). The provider half below is still open.
      Specified below — it is the half of this item with no owner and no
      design, and every module that ships before it is another call site to
      change afterwards.
- ⬜ **`candidate_id` stops being a URL parameter** for student-facing reads.
      "My resumes" means the caller's, derived from the session — never from a
      value the caller typed.
- ✅ **A test every module can import** that asserts a candidate-scoped endpoint
      refuses an unauthenticated request. A shared check, because nineteen
      hand-written ones is nineteen chances to forget. **v0.10.0:**
      `ai_core.testing.assert_refuses_strangers(client, app)`. It takes no route
      list — it reads the app's OpenAPI paths, so the route added next month is
      checked by the test written today — and asks each route as nobody and as
      another student. It fails if it finds nothing to check.

### The login screen, specified

The bullet above has been on this list as one line since v0.9.0, and one line is
why nobody has built it: "add login" is a decision, not a task. This is the
decision, so the next person can start.

**What it is for.** Not security first — *identity*. A student must be able to
close the laptop on Tuesday and come back on Thursday to their own resumes,
their own skill graph, their own report history. Today "their own" means
whatever UUID is in localStorage, which is not a person, does not survive a
different browser, and is shared by anyone who types it.

**Where it lives.** `Platform_Shell`, on `:5173`, because it owns the origin and
mounts every module's route tree. A login screen inside a module would be the
nineteenth copy of the thing this file exists to prevent.

**What it must do, and nothing more:**

- ⬜ **Sign in, sign up, sign out** against `ai_core.identity`'s `Resolver`
      protocol. The MECHANISM stays a seam (v0.9.0's reasoning holds): a
      provider is a product decision nobody has made, and choosing one here
      would be wrong for nineteen modules at once. The master plan §19 already
      recommends Clerk for Phase 1 with our own `user` table and
      `auth_provider_id` stored rather than the provider's whole identity, and
      OIDC for college Google Workspace SSO in Phase 3. Take that, keep it
      swappable, do not build password hashing.
- ✅ **One session, read by every mounted module.** (v0.12.0) The shell already forces one
      React instance and one token set; the session belongs beside them. A
      module asks the shell who is asking — it does not read a cookie itself.
- ⬜ **`candidate_id` stops being a URL parameter for student-facing reads**
      (already on the list above; this is the screen that makes it possible).
      "My resumes" means the caller's.
- ⬜ **Delete each module's local candidate control.** M01's `CandidateControl`
      is the reference case: honest about being the dev shape, refused outside
      `AI_AUTH_MODE=dev`, and one call in `candidate.ts` away from a real
      session. It is what every other module should look like until this lands,
      and what none of them should look like after.
- ⬜ **A placement-officer role that cannot become a student role.** The four
      roles in `identity.py` are closed on purpose. The screen must not invent a
      fifth by letting an officer "view as" a student — §15 decision 4 is
      unresolved and a UI affordance would decide it silently.

**What it must NOT do:**

- ⛔ **No profile page, no avatar, no settings.** Every one of those is a place
      to leak something, and none is needed to answer "who is asking".
- ⛔ **No email verification flow in Phase 1** unless the provider gives it
      free. It is a week of work protecting an account with a resume in it,
      during a pilot where the participants are known by name.

**The test that proves it:** the shared refusal check already on this list —
an unauthenticated request to any candidate-scoped endpoint returns 403 with a
reason. Written once, imported by nineteen repos, because nineteen hand-written
ones is nineteen chances to forget.

### What already exists to build on

M01's `retention.py` has the *authorisation* half in miniature: `ShareGrant` and
`disclosure_for(...)` already answer "may this viewer see this student's claims"
and already fail closed to `aggregate_only`. It says so in its own docstring —
*"There is no auth in this platform yet, so this ANSWERS the question rather
than enforcing it."*  It is the right decision function waiting for a caller
that knows who is asking. Generalise it; do not rewrite it.

### Why it is not just "add auth later"

Two reasons it gets worse with time:

1. Every module built before this ships takes `candidate_id` from the caller,
   and each one becomes a call site to find and change.
2. §15 decision 4 — whether a placement officer may see an individual student's
   risky claims — cannot be *enforced* by anyone, only answered. The ethics
   sign-off and the placement cell's policy both land on a system that cannot
   act on either.

---

## 2. ⬜ The model-key loader is written six times — eight by 2026-10-26.

M01 (`llm.py`), M02 (`llm.py`), M04, M06, M13 and M15 (`keys.py`) each read
`keys.txt` / `.env` with their own copy of the same twenty lines. The copies
had already drifted: M02 and M06 read the shared `keys.txt` beside the repos
and `AI_KEYS_FILE`, and the other four did not — so on a fresh demo machine,
where that shared file is the only one, M13 found no model and scored
nothing. All six read the same places since 2026-10-03, each pinned by a test,
and `Platform_Shell/start.bat` reports where each module will find its key.

**What it needs:** `ai_core.keys.load_keys(__file__)` with those roots, and
the six copies deleted on each module's next bump — the same move as
`ai_core.service` made for the service secret.

**Still open, 2026-10-26:** M11 (`keys.py`, `app.py`) has its own copy now, and
`ai_core.models` reads the same file for its providers — eight readers of one
file. Unchanged otherwise.

---

## 3. 🟡 Timestamps leave every module without their zone.

SQLite hands a `DATETIME` back naive, and every module serialises what it read,
so the wire carries `"2026-10-22T19:51:04.954538"` — no `Z`, no offset.
`ai_core.timeutil` says *"isoformat, for anything that crosses a wire"*;
response models do not call it. A browser reads a timestamp with no zone as
**local** time, 5½ hours early in India: an interview at 1:21 a.m. on the 23rd
was the 22nd on the student's streak (Today, the rail's streak chip, "this
week"), and any date shown for a time after 6:30 p.m. UTC moved back a day.
Found by the 2026-10-26 bug sweep: M06's `/v1/interviews/by-candidate/…` emits
exactly that string.

- ✅ **Readers, v0.41.0:** `instant()` reads a zoneless timestamp as UTC (a date
  alone as that local day); `relativeDays` and `shortDate` read through it, and
  `relativeDays` counts calendar days. The shell's streak arithmetic, My
  answers, History and Settings use it (`ed9c41a` / `e51c0e2`).
- ⬜ **Writers:** every response model's datetimes should leave aware — one
  annotated type in `ai_core.timeutil` (`AfterValidator(as_utc)`), adopted on
  each module's next bump — so a reader that is not ours gets it right too.
