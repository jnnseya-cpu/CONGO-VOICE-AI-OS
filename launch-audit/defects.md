# Defects — one record each

Severity: **P0** catastrophic · **P1** critical · **P2** high · **P3** medium ·
**P4** low. Every record below was reproduced, fixed, retested and regression-tested
unless its status says otherwise.

---

## D-01 — A photograph sent under the documented field name is silently discarded

- **Severity** P2 · **Blocker** no · **Area** interactions API, agriculture journey
- **Environment** release candidate, local production build · **Role** any citizen or integrator
- **Preconditions** a multipart `POST /api/v1/interactions` carrying `images[]`, the
  spelling published in `docs/API.md` and in the route's own comment
- **Steps** post `text` + `module=agriculture` + one HEIC under `images[]`
- **Expected** the photograph is analysed, or the request is refused
- **Actual** HTTP 200 with a confident diagnosis — "Mosaïque africaine du manioc
  (48 %)" — produced from the text alone. `attachmentIds` absent. Nothing told
  the caller their photograph had been dropped
- **Frequency** every time · **Evidence** `/tmp` probe output reproduced in
  `tests/interaction-attachments.test.ts`
- **Impact** a farmer, or a ministry system integrating against the documentation,
  is given a crop-disease name and a percentage that did not come from the
  photograph they relied on. It is the platform's own definition of a false
  success
- **Root cause** the handler read `form.getAll("images")`; the documentation and
  the route's doc comment said `images[]`. The client happened to send `images`,
  so it was invisible from inside the product
- **Fix** both spellings accepted; a file under any other field name is refused
  with a message naming the right one; `docs/API.md` and the comment corrected
- **Regression test** `tests/interaction-attachments.test.ts` (4 cases)
- **Retest** PASS — documented field accepted, client field accepted, unknown
  field refused 400, non-image refused 400
- **Residual risk** none known · **Status** FIXED

---

## D-02 — A double tap created two interactions, and for a danger sign two cases

- **Severity** P2 · **Blocker** no · **Area** interactions API, every journey
- **Preconditions** the same question posted twice with one `Idempotency-Key`
- **Expected** one interaction; the second call returns the first answer
- **Actual** two interactions with different ids. The channel route for queued
  offline turns honoured the header; this route — the one the application posts
  to and the one the documentation gives integrators — ignored it
- **Impact** a citizen double-tapping on a slow connection, or any client
  retrying after a timeout, produces two turns. On a danger sign that is two
  critical cases and two people alerted to one child, which is how a queue stops
  being trusted
- **Root cause** `withIdempotency` was never wired into `POST /api/v1/interactions`
- **Fix** the route honours `Idempotency-Key`, keyed per account, with a request
  fingerprint so the same key used for a different question is refused 409
  rather than silently answered with the wrong result
- **Regression test** `tests/interaction-attachments.test.ts` (3 cases) and
  live probe `RS-08`
- **Retest** PASS — one interaction in the database, identical answer returned,
  409 on a conflicting reuse, unkeyed requests unaffected
- **Status** FIXED

---

## D-03 — Every citizen was shown an English slogan as the first line

- **Severity** P3 · **Blocker** no · **Area** citizen shell, i18n
- **Steps** open the home page or the sign-in page at 360 px in any language
- **Expected** the first sentence a citizen reads is in their language
- **Actual** "Your Voice. Our Intelligence. Stronger Congo." — defined once, in
  the French dictionary, in English, and inherited by all five languages
- **Impact** four of the five audiences do not read English, and the platform's
  own rule is that citizen-facing text is French canonical and then localised
- **Fix** the two citizen surfaces render `hero_sub`, which already exists,
  reviewed, in all five languages. The brand line stays in `src/shared/site.ts`
  for metadata and social cards, where an international reader sees it. No
  translation was invented
- **Regression test** `tests/i18n-citizen-copy.test.ts` (3 cases, including that
  the five renderings are distinct)
- **Retest** PASS — live first screen now reads "L'IA au service de la santé…"
- **Residual risk** whether the programme wants a localised slogan at all is a
  branding decision; it is on the human-action list
- **Status** FIXED

---

## D-04 — Every visitor who chose a language spent a request on a guaranteed 401

- **Severity** P4 · **Blocker** no · **Area** client shell
- **Actual** the language provider wrote the choice to the profile for everybody,
  including anonymous visitors, whose write always failed. One wasted request on
  a metered connection and one console error that real error monitoring then has
  to learn to ignore
- **Fix** the profile write happens only when a session exists; the cookie, which
  is the actual persistence, is unchanged
- **Retest** PASS — the novice walkthrough now completes with no page errors at all
- **Status** FIXED

---

## D-05 — The write path could not be load-tested, and the tool crashed rather than saying so

- **Severity** P3 · **Blocker** no · **Area** performance tooling
- **Actual** `scripts/loadtest.mjs` drove every virtual user through one anonymous
  session, so the AI limit (30/min/account) returned 429 for 96–100 % of write
  requests; after a session per user was added, the sign-in limit
  (10/min/address) threw an unhandled error
- **Impact** the platform's write capacity was unmeasured while the report implied
  it had been tested
- **Fix** a session per virtual user, rotated before the per-account ceiling, and
  the rate ceiling reported as "NOT MEASURABLE from one address" with the two
  limits named, instead of an exception
- **Retest** write p95 **177 ms at 1 concurrent** and **788 ms at 5** (target
  4000 ms), 0 % errors; above that the limiter binds, by design
- **Residual risk** a true sustained write figure needs several source addresses
  or a load-test environment with both limits raised. On the human-action list
- **Status** FIXED (tool) · performance of the write path **PARTIAL**

---

## D-06 — The artefact check could fail a sound image, and the deployed image lagged a Node security release

Recorded in the previous cycle and already fixed (commit `96d9b87`): the
standalone checker verified hoisting rather than resolution, and `.nvmrc` pinned
a Node patch level below the 21 October security releases. Both retested.

---

## D-07 — Three ways a key set in the console would not have reached the sender

Found while verifying the administration console's new vendor-credential page
against a running build, rather than against its own tests.

- **Found** `node /tmp/probe-routing.mjs` and a reading of every call site that
  decides whether a channel sends or journalises
- **Reproduced** three separate faults, each of which would have produced the
  same symptom — a credential visibly stored and an escalation still written to
  the log:
  1. **The readiness probe answered before anything hydrated the environment.**
     `readiness()` reads `process.env`; the stored credentials are copied into it
     by `syncCredentials()`, which at that point only the AI gateway called. The
     probe therefore reported "Aucun fournisseur d'alerte configuré" about a
     platform that had one, until something happened to touch the gateway first.
  2. **`env.notifications` was a snapshot taken at import.** `notify()` — the
     path an escalation actually takes — read the operator and the Twilio
     credentials from that frozen object, so a key set from the console could
     never be used by the process that stored it.
  3. **A driver with no credentials cleared the readiness check.** The check read
     `WHATSAPP_PROVIDER`/`VOICE_PROVIDER` alone, while the senders require the
     credentials too. `VOICE_PROVIDER=twilio` with no Twilio account reported a
     working alert channel and failed every call with `twilio_not_configured`.
- **Impact** the whole point of the feature, and the one failure mode this
  platform cannot have: a console that says an escalation channel is wired while
  the escalation goes to a log file
- **Fix** the stored credentials are copied into the environment at the edges —
  every `/api/v1` request, every outbound send, every scheduler sweep, held for a
  minute; `env.notifications` became read-through getters; and the driver and its
  credentials are now resolved by one rule in `src/server/channels/modes.ts`,
  which the senders and the readiness probe both ask
- **Retest** 11 cases in `tests/channel-modes.test.ts` pin the half-wired states,
  3 in `tests/provider-credentials.test.ts` prove an instance that never heard
  about the key still sends through the operator, and live: `escalation_delivery`
  cleared on a running build only once both halves were set, and failed again
  when either was withdrawn
- **Residual risk** propagation to other instances is within a minute, not
  atomic. Stated in the console and in `docs/SECURITY.md` §2
- **Status** FIXED

---

## D-08 — The disaster-recovery drill would have reported a pass while its one real check printed nothing

- **Where** `scripts/dr-drill.sh`
- **Found by** running the drill's verification SQL against a real PostgreSQL
  16.15 and the real migration. GCP is unreachable from here (`gcloud auth list`
  → "No credentialed accounts"), so the restore half cannot run — but the
  verification half is the half that decides pass or fail, and it can.
- **Symptom** the row-count block counted `audit_log`. The table has always been
  `audit_logs`. PostgreSQL answered `ERROR: relation "audit_log" does not exist`.
- **Impact** worse than the typo. The six row counts are one `UNION ALL`
  statement, so one bad name kills all six — and psql without `ON_ERROR_STOP`
  prints the error and **exits 0**, so the script's own guard ("the restore
  completed but the copy could not be read") never fired. The drill went on to
  print a measured RTO and an operator would have recorded a pass, with the one
  check that proves the backup is not a backup of an empty database having
  produced nothing but an error line. The script's own header warns about exactly
  this: "A restore that returns an empty users table is a successful restore of
  nothing." It would have hidden it.
- **Fix** `audit_log` → `audit_logs`, and `\set ON_ERROR_STOP on` at the top of
  the SQL so a future rename stops the drill instead of passing it.
- **Retest** measured on PostgreSQL 16.15 with the real `0000_init.sql` (69
  public tables): before, exit **0** with the counts missing; after, all six
  counts print; with a name deliberately broken again, exit **3** and the
  script's `die` path fires. 11 cases in `tests/ops-scripts.test.ts` now assert
  every relation the drill queries exists in `schema.ts`; both halves of this
  defect were re-introduced one at a time and each failed the suite.
- **Residual risk** the restore itself — creating the instance, restoring the
  backup, the measured RTO — has still never been run. That needs the cloud
  project and stays on the human action list. What is now true is that when it
  is run, a readable copy will be reported as readable and an unreadable one as
  unreadable.
- **Status** FIXED

---

## D-09 — The load balancer was configured with a flag its own backend type forbids

- **Where** `scripts/domain.sh`, with the explanation repeated in
  `scripts/go-live.sh` and `docs/GO_LIVE.md`
- **Symptom** the script passed `--timeout=3600` to a backend service whose only
  backend is a serverless network endpoint group, and the run failed there.
- **Cause** Google's documentation is explicit: the backend service timeout does
  not apply to backends that are serverless NEGs, and modifying it returns
  `Timeout sec is not supported for a backend service with Serverless network
  endpoint groups.` For serverless NEG backends the timeout is fixed at 60
  minutes and is not configurable.
- **Impact** two things, and the second is the one worth keeping. The run failed,
  which was visible. But the script's long comment asserted that this flag "is
  the whole reason a voice turn failed with Failed to fetch" — and that was
  wrong. 60 minutes is 3600 seconds, exactly the number the script was asking
  for, so the value was never ours to set and was already what we wanted. A
  future engineer debugging a timed-out voice turn would have come here and
  raised a number that does nothing.
- **Fix** the flag is gone from both the create and the update path, and all
  three files now say where the real lever is: `REQUEST_TIMEOUT` on the Cloud Run
  service, which `go-live.sh` sets to 3600. Three cases in
  `tests/ops-scripts.test.ts` keep `--timeout` out of the backend service and
  keep `REQUEST_TIMEOUT` on the hop that can be set; the defect was
  re-introduced and failed the suite.
- **Residual risk** not verified against GCP, because this environment has no
  credentials. This follows the documented rule and removes the call that
  produced the error; the first real run of `domain.sh` is still its first real
  test. If a spoken turn ever needs longer than an hour, the load balancer is the
  ceiling and no flag will move it.
- **Status** FIXED, pending a deployed verification

---

## D-10 — The SMS delivery-report webhook accepted a report from anybody

- **Where** `src/app/api/hooks/sms/dlr/route.ts`, with the write it enabled in
  `src/server/channels/sms.ts`
- **Found by** writing the structural invariant "every public webhook
  establishes who is calling it" (`tests/security-invariants.test.ts`) and
  running it against the nine routes under `/api/hooks`. Eight had a mechanism.
  This one had nothing at all.
- **Symptom** the route took any POST from anyone, read `id` and `status`, and
  called `recordDeliveryReport`.
- **Impact** the reachable harm is in what that function writes. An
  unauthenticated caller who knew or guessed a provider message id could set
  `deliveredAt`, flip `status` to failed or back to queued, and store 240
  characters of their own text in `failureReason`. On this platform the
  notification concerned may be the escalation of a danger sign, so the worst
  case is an operational record stating that a health worker was reached when
  nobody was — the platform's own evidence that an escalation landed, falsified
  from outside. The reply made finding a valid id practical: `{ matched: true |
  false }` is an oracle that confirms a guess.
- **Fix** four layers, strongest first. A Twilio-shaped report is verified by
  signature, using the same helper the IVR webhooks use, which fails closed in
  production. Any other provider must present a shared secret in the callback
  URL — Africa's Talking does not sign, but the callback URL is ours to choose —
  and in production an unset secret means no unsigned report is accepted at all.
  The reply is now one constant 200 for accepted, rejected and malformed alike,
  so nothing confirms whether an id exists. The endpoint is rate-limited per
  address, because a secret in a URL can leak into a log. And
  `recordDeliveryReport` now stores the recognised status word rather than the
  caller's string, so a public webhook can no longer put arbitrary text into a
  record an administrator reads.
- **Retest** four cases in `tests/channels-webhooks.test.ts`: a genuine report
  still marks the notification delivered; an unverifiable report in production
  records nothing while answering the same 200; the correct shared secret is
  accepted and a wrong one changes nothing; and the stored `failureReason` is
  the vocabulary word. The invariant that found it is now asserted on every
  hook, and was proved to fire by reverting this route to its old form.
- **Residual risk** the shared secret is only as good as the URL it sits in: it
  is visible to anyone who can read the provider's callback configuration or a
  proxy log that records query strings. That is why the rate limit and the
  constant reply are there as well. The stronger answer is an address allow-list
  for the operator's gateways at the load balancer, which is deployment
  configuration and stays on the human action list with the USSD and inbound-SMS
  endpoints.
- **Status** FIXED

---

## D-11 — A full security review of the whole system, and what it found

A deliberate sweep of all 57,000 lines against a threat model rather than a
diff: authentication, authorisation, injection, cryptography, input validation,
resource bounds, data exposure, webhooks, dependencies. Every finding below was
confirmed against the running code or a real database before being written
down, and every one is closed, with a case in `tests/vulnerabilities.test.ts`
that was proved to fail when the fix is reverted.

**V-02 — a public endpoint could freeze the entire platform.** The most serious
of these. `verifyPin` used `scryptSync`, which at the configured work factor
blocks the Node event loop for **377 ms** and allocates **128 MB** — measured,
not estimated. Sign-in is public and unauthenticated, so roughly three attempts
a second stopped the whole process: no other request served, no timer fired, no
database callback ran. That includes `/urgence` and every danger-sign escalation
already in flight, which makes it the one failure mode this platform cannot
have. Fixed by moving to asynchronous `scrypt` with a semaphore holding
concurrent derivations to two, so memory stays bounded and the queue absorbs an
attack. Measured after: six concurrent verifications, worst event-loop stall
11 ms. The work factor is unchanged and must stay — a PIN is four to twelve
digits, so a leaked hash is only as safe as one derivation is expensive.

**V-05 — the second factor could be inherited from another session.** An MFA
bypass. `mfaVerifiedAt` sat alone in `users.preferences`, making step-up
freshness a property of the *account*: once the real administrator typed a code,
every session naming that account was stepped up for fifteen minutes. An
attacker who learned only the PIN could sign in on their own device and reach
break-glass, the provider keys and the clinical-risk override without ever
holding the second factor. The step-up record now carries the session's `iat`,
which is inside the token's HMAC and cannot be borrowed, and the matched TOTP
counter, so a code seen over a shoulder cannot be replayed inside its
ninety-second window.

**V-01 — the pagination ceiling could be removed by sending nonsense.**
`Math.min(max, Math.max(1, Number(raw)))` is not a clamp: `Number("abc")` is
NaN, every comparison with NaN is false, and both helpers return NaN. The clamp
evaluated to NaN, drizzle emitted `LIMIT NaN`, and PostgreSQL 16 dropped the
clause and returned every row — verified against a real server. `?limit=abc` on
the user directory, the audit log or the case list was one request for the whole
table, and enough of a response to exhaust the instance. Six sites, all now
through one `boundedInt`.

**V-03 — a caller could choose where the server read and wrote.** The resumable
upload id was `z.string().min(8).max(64)` with no format restriction, and the
header form had no validation at all, both interpolated straight into a storage
key. `LocalStorage` then checked containment with `p.startsWith(this.root)`,
which accepts any sibling whose name merely begins with the root's: with a root
of `/srv/data/uploads`, `resumable/../../uploads-exfil/x.part` resolves outside
it and passed — the same class as the `unzipper` advisory sitting in this
project's own dependency tree, "Sibling-Prefix Path Validation Bypass". The GCS
driver validated nothing. Fixed at three levels: the id must be the uuid the
server issues, every key goes through an allowlist of shape in both drivers, and
containment is decided by `path.relative`. Upload keys now carry the owner, so
one account cannot address another's upload at all.

**V-04 — any anonymous visitor could fill the disk, permanently.** The upload
endpoint told every client that an unfinished upload expires in twenty-four
hours and nothing enforced it; the chunk endpoint was `limit: "none"`; and
`interaction:create` is held by the anonymous session a citizen gets without
registering. So unbounded 25 MB uploads could be opened, never completed, and
never cleaned up — on local storage, the same volume the database sits on. Now
swept by the scheduler, capped at ten open uploads and 2,048 chunks each, and
rate-limited. `/api/v1/autosave` had the same shape and is capped at twenty
drafts.

**V-06 — a field role could reach another module's citizen data.**
`ROLE_MODULE_SCOPE` was enforced on `/api/v1/cases` and nowhere else, and
`case:read` is held by all three field roles. A teacher was correctly refused a
health *case* and could fetch the photograph attached to it, the recording of
the mother describing symptoms, the transcript and the conversation — the
attachment being the more sensitive half. Scope is now applied in
`core/scope.ts` to files, interactions, audio and sessions. A non-owner media
read is also audited: reading the directory was recorded as "the cheapest way to
exfiltrate citizen contacts", and downloading a child's photograph was recorded
nowhere.

**V-07 — the privileged account actions did not ask for the second factor.**
Setting a vendor API key required step-up; minting an administrator and
irreversibly erasing an account did not, which is the wrong way round. An
attacker riding a hijacked administrator session does not want the keys — they
want a second administrator with a PIN they chose, which survives the first
account being suspended. Both now step up.

**V-08 — a reflected request id could turn any channel endpoint into a 500.**
`X-Request-Id` was echoed into the response with no length limit and no
character filter. Node refuses CR/LF in a header value, so this was never
response splitting, but it was a public way to force an error; and the logged
trace id was length-bounded without being character-filtered, which is the
newline that forges a log line. Both now accept only id-shaped values.

**V-09 — the review introduced a hole of its own, and a test caught it.** Worth
recording because it is the most instructive thing here. Making `verifyPin`
asynchronous left one call site un-awaited:

    if (!verifyPin(body.pin, account.pinHash)) throw badRequest(…)

`!` accepts any value and a Promise is always truthy, so `!promise` is always
false: the PIN check on self-service account deletion was **silently disabled**,
and `tsc` reported nothing, because the code is perfectly well typed. The
account-boundary suite caught it within minutes. The lesson is not "be careful";
it is that the type checker cannot see this class, so
`@typescript-eslint/no-misused-promises` is now enabled with type-aware parsing.
It was clean across all of `src` on the first run, and it catches the pattern.

**V-10 — nine advisories in the production dependency tree, two high.** CI's own
`npm audit --omit=dev --audit-level=high` was red. `npm audit fix --force`
proposed exceljs@1.7.0 — three major versions back — to fix a Zip Slip this
platform cannot reach, because nothing here ever reads an archive. Instead:
`unzipper` and `glob` pinned to their patched releases through `overrides`, and
Next moved 16.4.3 → 16.4.6 (the advisory covered ≤ 16.4.4). Production tree now
reports **0 vulnerabilities** with no downgrade. The reachability argument is
asserted rather than written down, so it stays true.

**Checked and found sound**, recorded so the next review need not redo it: SQL
injection (drizzle parameterises every `sql` template, including the ILIKE and
`to_tsquery` paths, and a malformed full-text query falls back rather than
erroring); XSS (`jsonLdScript` escapes `<`, `>`, `&` and the line separators;
the one `dangerouslySetInnerHTML` renders repo-authored markdown with no write
API); SSRF on the Twilio recording download (host check uses `url.hostname`, so
the userinfo trick fails, and only Twilio can issue the redirect); the user
serialiser (a whitelist — no `pinHash`, no `mfaSecret`); AES-256-GCM (fresh
12-byte IV per value, tag verified, HKDF domain separation per purpose, no nonce
reuse); `safeNextPath`; the bootstrap endpoint; CORS (none set, same-origin
only); and object ownership on interactions, notifications and sessions.

- **Status** FIXED. 50 cases in `tests/vulnerabilities.test.ts`, each proved to
  fail when its fix is reverted.

---

## D-12 — The trend engine's public-write path, removed rather than defaulted off

Not a defect. Recorded here because it is a deliberate reduction of capability,
and the reasoning should sit where someone looking for the missing machinery
will find it.

The Trend Intelligence specification (§7) permits an approved action to change a
surface the platform owns, and its own release gate leans on that: `seo` and
`owned_placement` were the two available channels here, because the platform
owns its public pages and a change to them is reversible and measurable without
any third party. The machinery was built and tested — applying a patch,
recovering from a crash that committed on one side, detecting an editor's
concurrent edit, rolling back inside a recovery window, and a deterministic
action key so an interrupted write could not become two.

It has been deleted: `src/server/ai/trends/actions.ts`, the live action kinds,
the patchable-field allowlist, the `brief_actions` outbox table, and the
`trends.allow_public_writes` switch. The two channels are now
`refused_by_policy`, beside `lifecycle` and `paid`.

- **Why, given that it worked.** The asymmetry, not a doubt about the code. A
  silent change to a published page is the one way an invisible subsystem
  becomes visible to every citizen at once, `/urgence` among them. Reversible is
  not the same as harmless when the reader is looking for an emergency
  instruction.
- **Why removed rather than switched off.** "Defaulted off" is a configuration a
  later operator can reverse without ever learning why it was off; a switch that
  gates nothing still advertises the capability and invites someone to find it.
  Deleted is a property of the code. The table was dropped rather than left
  empty for the same reason: an unused outbox with a state machine in its column
  comments is an invitation to wire something to it.
- **What replaces the tests.** The write-safety suite tested machinery that no
  longer exists; it now asserts the absence, which is the harder thing to keep
  true because an absence has no behaviour to exercise. Ten cases: no channel
  available, no module executing or rolling back a patch, no live action kind,
  no outbox table, no configuration key, and the old key restored from a runbook
  yielding nothing. The measurement cases that shared the file outlived the
  write path and moved to `tests/trends-measurement.test.ts`.
- **Blast radius.** None in production code: `actions.ts` was imported only by
  two test files, and `brief_actions` was referenced nowhere outside the schema
  — the engine was genuinely inert, so nothing depended on the path. The
  migration was regenerated per CLAUDE.md (68 tables), and `db:check` reports no
  undeclared destructive statement.
- **What this does not change.** The engine remains inert: observation
  ingestion, the scoring job and the orchestrator call site are still unbuilt,
  and `docs/ai-os/18-trend-intelligence.md` §18.7 still lists them. What changed
  is that the one capability on that list which could have reached a citizen
  directly is no longer on it.
- **Status** DONE, by decision of the programme owner.

---

## D-13 — The trend engine stays inert, by decision rather than by omission

Not a defect. Recorded for the same reason as D-12: a reduction of scope that a
later reader would otherwise mistake for unfinished work.

Three pieces would have taken the engine from observing to acting — observation
ingestion, the opportunity scoring job, and the call site wiring
`effectiveBrief()` into the orchestrator's specialist agents. The programme owner
decided not to build them. `docs/ai-os/18-trend-intelligence.md` §18.7 was headed
"What remains" and read as a backlog; it now records the decision, with every row
marked "not built — not planned".

- **Why this is worth a record.** A list of unbuilt items invites the next
  engineer to build them, exactly as a capability switched off invites a later
  operator to switch it on. The same reasoning produced D-12, and the same
  reasoning applies here: an intention that is not written down is
  indistinguishable from an oversight to everyone but whoever remembers it.
- **Which row carries the weight.** The orchestrator call site. It is the step
  where the engine stops observing and starts changing which topic a specialist
  agent attends to on a live citizen turn. On a platform whose health answers are
  decided by versioned decision trees rather than by a model, that is a new input
  to a clinical path — bounded by design (structure never wording, scrubbed on
  the way out, inert by default), and judged not worth adding at all.
- **What would reverse it.** Not an engineering decision: a clinical one. The
  review board, once constituted, deciding in writing that a brief may influence
  retrieval.
- **Why the code stays rather than following the write path into deletion.** The
  scoring, the contract and the resolver are tested and unused, and a later
  clinical decision might legitimately want them. That is the difference from the
  write path, where no clinical decision could have made a silent change to a
  published `/urgence` page acceptable — so that one was deleted and this one is
  not.
- **Corrected while recording this.** The §18.5 conformance table still cited
  `trends-write-safety.test.ts` as proving TI-07 and TI-08 — a crash after the
  surface committed, and an editor changing the target mid-flight. Both were
  genuinely proven until D-12 deleted the machinery and replaced that suite with
  an absence suite, after which the citation was stale and the table claimed
  proof that no longer existed. Both rows now read NOT APPLICABLE and say what
  happened. TI-05 is downgraded to PARTIAL for the same reason: the expiry half
  is still proven, and there is no queued action left to deny.
- **Status** DONE, by decision of the programme owner.

---

## Observations that are not defects

- `/api/v1/auth/me` answers 401 to a first-time visitor. A client discovering
  whether a session exists has to ask, and 401 is the answer; nothing is logged
  server-side and no retry storm follows.
- The brand link on the first screen is 175×34 px, under the 44 px guidance. It
  is the logo, not an action, and every primary action measured 207×58 or larger.
- A health worker can read a case outside their own territory (module-scoped
  only), and any `report:export` holder can download another organisation's
  report. Both are recorded in `docs/SECURITY.md` §7 as decisions the programme
  owns rather than silent omissions.

## Harness artefacts — findings that did not survive verification

Recorded because they show what the evidence rule is for. Five probe "failures"
were my own instrumentation: an anonymous session opened through the wrong
endpoint; a report job read under the wrong response key; a translation helper
called with language descriptors instead of codes; a French-only regex run
against a page that was in Lingala; and Playwright's `.first()` repeatedly
selecting an off-canvas element rather than the one a person can see. Each was
investigated and withdrawn rather than reported.
