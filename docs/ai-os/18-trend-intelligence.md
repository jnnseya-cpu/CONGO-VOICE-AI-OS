# 18 — Trend Intelligence, embedded

The Trend Intelligence build specification (v2.3, 10 November 2026) is
implemented **inside this platform**, not beside it. This document records how
it was mapped, what was changed to fit, and what was deliberately refused.

---

## 18.1 What it does here

A reader spots a change in what citizens are asking about. A strategist checks
whether the platform can serve it — signed protocol, staffed responder, live
alert channel. If it can, one versioned, time-limited **brief** changes what the
existing agents prioritise. The platform measures the result and recommends
continuing, revising or rolling back.

It is a control layer over the twelve agents that already exist. §1 of the
specification: *"Existing agent roles, permission boundaries, product facts and
brand policy remain authoritative."*

**On this platform that sentence has teeth.** A brief may reorder what the
health agent attends to. It may never widen what the health agent is allowed to
say. Danger signs, severity thresholds, escalation and approved protocol text
are untouched by it and are evaluated after it, exactly as they are today.

---

## 18.2 Where it lives

| Path | Responsibility | Spec |
|---|---|---|
| `src/server/ai/trends/scoring.ts` | Log lift, robust z, opportunity and confidence, thresholds, vetoes | §5, §17 |
| `src/server/ai/trends/brief.ts` | The Growth Brief contract and its runtime rules | §6, Appendix A |
| `src/server/ai/trends/channels.ts` | Channel registry, field allowlist, action kinds | §7, §18 |
| `src/server/ai/trends/actions.ts` | Deterministic action keys, execution guards, receipts, rollback | §18 |
| `src/server/ai/trends/measurement.ts` | First-party outcomes, cohort floor, recommendation | §10, §18 |
| `src/server/ai/trends/effective.ts` | **The embedding point** — the one call an agent makes | §4, §14, §16 |

Five tables in `src/server/db/schema.ts`: `trend_observations`,
`trend_opportunities`, `growth_briefs`, `brief_actions`, `brief_outcomes`.

---

## 18.3 The two collisions, and how the specification resolved them

The specification is industry-neutral and commercial by default. Two parts of
it contradict this platform's charter. Neither was dropped; both were resolved
with mechanisms the specification itself provides.

### Collision 1 — the commercial control plane (§19)

The spec packages the product as Managed Starter, Managed Growth and Private
Enterprise, with subscriptions, entitlement states, metering for billing and a
payment-provider adapter.

**This platform is free for every citizen for ever and contains no payment
system.** Adding one would contradict `docs/ai-os/01-vision.md` §1.8 and the
instruction that no payment gateway enters this platform.

**Resolution, from §19 itself:** the *Internal* package — "internal allocation
per platform and environment, usage attributed to installation". That is
precisely this deployment, and the platform's existing ACU ledger
(`core/metering.ts`, with caps and degraded mode) already *is* the metering half
of it. No billing code, no entitlement state machine and no payment adapter
enter the platform. Managed and Private packaging are recorded as not
applicable to this deployment.

### Collision 2 — paid media and lifecycle marketing (§7)

The spec's channel table includes paid search and social, ad budgets, and
lifecycle/CRM direct marketing.

**This platform must never buy media and must never send a marketing message to
a citizen about their own health.** Care reminders already exist, are consented,
capped and quiet-hours aware, and belong to the notifications module.

**Resolution, from Appendix A's runtime rules:** *"The broader channel enum
reserves stable routing values for future adapters and makes no feature
available on its own … Other route values remain unavailable until an adapter
and policy explicitly enable them."*

So all six routing values are registered, and the contract is not forked. Two
are marked `refused_by_policy` with the reason stored beside them:

| Channel | Availability here | Reason |
|---|---|---|
| `seo` | available | The platform owns its public pages; a change is reversible and measurable |
| `owned_placement` | available | Call-to-action copy on the platform's own surfaces, behind a reversible flag |
| `organic_social` | not implemented | Exportable draft only; no publishing adapter, and a public post cannot always be withdrawn |
| `sales_enablement` | not implemented | Reserved for field-worker briefings; no adapter yet |
| `lifecycle` | **refused by policy** | The platform never sends a prospecting message to a citizen about their health |
| `paid` | **refused by policy** | The service is free and the platform has no payment or media-buying system |

A refused channel produces **no draft at all**, because a draft implies an
intention to send. An unimplemented one still produces an exportable draft,
which is what §2 requires.

---

## 18.4 Changes made to fit this platform

Each is a deliberate departure, recorded so it is reviewable.

| Spec | Here | Why |
|---|---|---|
| Readiness means stock and partner coverage | Signed protocol version, staffed responder, live alert channel | The platform has no stock. What it can fail to have is a human at the other end |
| Outcomes are orders, demos, contribution margin | Escalation acknowledged in SLA, follow-up acknowledged, protocol answer delivered, learning session completed, guidance page engaged | The only outcomes this platform can honestly observe |
| Guardrails are refunds and cancellations | A guardrail event is a citizen not reached | A guardrail breach here is harm, not margin |
| Small-cohort suppression threshold unspecified | 30, matching `MIN_OBSERVATIONS` in `core/slo.ts` | One sufficiency rule, so the two cannot drift apart |
| Execution guards: freeze, entitlement, brief, policy, hash, self-approval | Plus **clinical readiness** | No citizen-facing change while the review board lacks quorum |
| Claim text may be resolved from a read model | Resolved only from a protocol version whose status is `approved` or `active` | A claim here is a sentence a clinician signed; a draft or retired version is not |

### What the platform cannot measure, named

`UNOBSERVABLE_OUTCOMES` records clinical outcome, averted harm, yield change
and attainment change. The platform knows a case reached a human. It does not
know whether the child recovered, and a report implying otherwise would be the
most damaging false claim this service could make.

---

## 18.5 Conformance

| Scenario | Status |
|---|---|
| TI-03 — scorer returns 86.25 / 83.5 unrounded | **PROVEN** — `tests/trends-scoring.test.ts` |
| TI-04 — syndication, staleness, context-only | **PROVEN** in the scorer; ingestion-side dedupe is the unique index |
| TI-05 — expired brief denies a queued action | **PARTIAL** — expiry is proven in `trends-effective.test.ts` (a lapsed brief resolves to the baseline, and the cache never outlives it). There is no queued action left to deny |
| TI-06 — model output cannot produce a privileged action | **PROVEN** — the brief is a closed zod object; extra fields are rejected |
| TI-07 — crash after the surface committed | **NOT APPLICABLE** — there is no write to interrupt; the path was deleted (§18.6). Previously proven, by a suite that no longer exists |
| TI-08 — editor changes the target | **NOT APPLICABLE** — nothing writes to a target. Previously proven, by a suite that no longer exists |
| TI-14 — unrelated intent must not merge | PARTIAL — distinct topic and market keys; semantic clustering is not built |
| TI-22 — no credential prompt for an unavailable destination | **PROVEN** — refused channels carry a reason and never prompt |

**Not built, and not planned:** observation ingestion endpoints, the opportunity
scoring job, the brief approval API and the console. §18.7 records that as a
decision rather than a backlog. The outbox worker is not on either list: it was
built, then deleted with the rest of the public-write path (§18.6).

---

## 18.6 It is invisible, and that is enforced

The engine adds **no screen, no menu entry, no notification, no API a user
calls, and nothing a citizen or a worker can perceive as a new feature.** It
runs in the background and its only effect reaches the world through agents
that already existed.

That is a stronger constraint than "no UI", so it is tested rather than
promised — `tests/trends-invisibility.test.ts`, 28 assertions.

### Inert by default

Two switches in `admin_config`, both shipping `false`:

| Key | Off means |
|---|---|
| `trends.enabled` | The engine observes and scores, and changes nothing |
| `trends.influence_agents` | No brief may reorder what an agent attends to |

There were three. `trends.allow_public_writes` governed whether an approved
action could change a published page, and it has been **removed along with the
machinery it governed** — see "The public-write path was deleted" below. A
switch that gates nothing still advertises that the capability exists somewhere
and invites somebody to go looking for it.

One key flipped in isolation turns nothing on: `influence_agents` without the
master switch resolves to `false`.

A configuration value that is not a boolean is treated as off. `"yes"` and `1`
do not switch anything on.

### The public-write path was deleted

The specification's §7 lets an approved action change a surface the platform
owns, and its own release gate leans on exactly that: `seo` and
`owned_placement` were the two channels marked available here, because the
platform owns its public pages and a change to them is reversible and
measurable without any third party.

The programme declined the capability. Not switched off — removed:

| What went | Was |
|---|---|
| `src/server/ai/trends/actions.ts` | `executePatch`, `reconcile`, `rollbackPatch`, the `SurfaceAdapter` interface, the deterministic action key |
| `LIVE_ACTION_KINDS` | `seo_metadata_patch`, `owned_content_patch` |
| `V1_PATCHABLE_FIELDS` / `V1_FORBIDDEN_FIELDS` | the typed allowlist of what a patch could touch |
| `brief_actions` | the outbox table: one row per proposed or applied patch |
| `trends.allow_public_writes` | the switch that gated all of it |
| `seo`, `owned_placement` | now `refused_by_policy`, like `lifecycle` and `paid` |

The reasoning is the asymmetry rather than a doubt about the machinery, which
worked and was tested against a crash that committed on one side and an editor
who changed the page mid-flight. A silent change to a published page is the one
way an invisible subsystem becomes visible to every citizen at once, `/urgence`
among them, and the page somebody reads at three in the morning about a
convulsing child is not a surface to optimise. Reversible is not the same as
harmless when the reader is looking for an emergency instruction.

Held behind a switch, that capability is a configuration a later operator can
reverse without ever learning why it was off. Deleted, it is a property of the
code. `tests/trends-write-safety.test.ts` now asserts the absence — no channel
is available, no module executes or rolls back a patch, no outbox table exists,
and restoring the old configuration key from an old runbook yields nothing.

A draft is the whole output of this engine: a human reads it, and a human
publishes it or does not.

### Structure, not wording

What a brief may change on the citizen path is *which* topic an agent attends
to and *which* knowledge it reaches for. It may not contribute a sentence.

`structuralInfluence()` reduces a resolved brief to a topic pointer and the
topic identifier's own words. `audience`, `intent`, `prohibited_claims` and the
approved claim text are deliberately dropped — they are real and useful to a
human reviewing a brief, and they are prose, and prose on the citizen path is
how a model ends up quoting the machinery.

### Scrubbed on the way out

Rule above can be got wrong by a future change, so there is a second layer.
`scrubBriefTraces()` removes, from any text bound for a citizen, every brief
identifier — brief, topic, experiment, call-to-action, evidence and claim ids —
and the phrases a model reaches for when it decides to be transparent about its
instructions: *« orientation en vigueur »*, *« selon le brief »*, *« score
d'opportunité »*.

It returns cleaned text rather than throwing. A danger-sign reply cannot be
withheld because a trend identifier leaked into it: the leak is removed, the
advice survives, and the removal is reported so it can be audited and fixed. A
leak is a defect, not a routine event.

Identifiers shorter than four characters are not matched, so ordinary French is
untouched.

### Invisible is not unaccountable

Nobody can see this subsystem, so the audit trail is the only record that it
ran. `runTrendSweep()` writes a `trends.sweep` entry whenever it decided
anything, to the same hash-chained log as every other privileged action. An
operator asking what the engine has been doing has exactly one place to look.

### How it runs

From the scheduler, beside reminders, SLA sweeps, retention and the audit
chain. Nobody triggers it and nobody sees it. On a shipped deployment the step
reads one configuration row, finds the switch off and returns — which is
correct behaviour, not a degraded one.

The engine never promotes a topic itself. A reviewable decision is counted and
left for a human, which is why nothing becomes visible without a person having
chosen to make it so.

---

## 18.7 The engine stays inert, by decision

This section was headed "What remains" and read as a backlog. It is not one. The
programme owner decided that the engine stays inert, and the distinction matters
more than it looks: a list of unbuilt items invites the next engineer to build
them, exactly as a capability switched off invites a later operator to switch it
on. Both were decided the same way here, and for the same reason.

| Item | Spec | Status |
|---|---|---|
| `POST /api/v1/trends/observations` and the scoring job | §16, §17 | Not built — not planned |
| Brief proposal, approval and `briefs:effective` over HTTP | §16 | Not built — not planned |
| Operator console: opportunities, briefs, preview and diff, approvals | §8 | Not built — not planned |
| Wiring `effectiveBrief()` into the orchestrator's specialist agents | §4 | Not built — not planned |
| RBAC permissions for brief proposal and approval | §16 | Not built — not planned |
| The outbox worker and queued execution | §6, §18 | **Deleted** — see §18.6 |

### What that leaves running

The domain core, the contract and the resolver are built and tested. The
scheduler sweep runs every cycle and, with `trends.enabled` unset — the shipped
state — reads the configuration, finds the switch off, records nothing and
returns. That is the whole of the engine's behaviour today, and it is the
correct behaviour rather than a degraded one.

### Why the decision, and what would reverse it

The fourth row is the one that matters. Wiring `effectiveBrief()` into the
orchestrator is the step where the engine stops observing and starts changing
which topic a specialist agent attends to on a live citizen turn. Everything
above it is plumbing toward that step.

On a platform whose health answers are decided by versioned decision trees
rather than by a model, an engine that reorders what an agent reaches for is a
new input to a clinical path. It is bounded by design — structure and never
wording, scrubbed on the way out, inert by default — and the programme judged
that the value of that reordering did not justify adding an input to the
clinical path at all.

What would reverse it is not an engineering decision. It is a clinical one: the
review board, once constituted, deciding that a brief may influence retrieval
and saying so in writing. Until then the tables, the scoring and the resolver
stay where they are, tested and unused, because deleting them would discard work
that a later clinical decision might legitimately want — which is a different
case from the write path, where no clinical decision could have made a silent
change to `/urgence` acceptable.
