# Security posture

What is actually true of this codebase, what is not, and what only the
deployment can decide. Nothing here is aspirational: every claim below is
enforced in code and covered by a test, or it is listed as a gap.

## 1. On "end-to-end encryption" and "impenetrable"

Neither is achievable here, and saying otherwise would be a lie a citizen
could be harmed by. Two specific reasons:

**End-to-end encryption, in its real meaning, is incompatible with what this
platform does.** End-to-end means the server cannot read the content. This
platform must read the content: a deterministic rule has to see the words
"convulse" and "ne tète plus" to grade a call as severity 4, open a case and
alert a human. A voice triage service that could not read the transcript
could not triage. The honest description is *encrypted in transit, encrypted
at rest, and readable only by the service and the people whose role permits
it* — which is what is implemented.

**No system is impenetrable**, and a platform that told its operators
otherwise would stop them from preparing for the day it is breached. What a
system can be is expensive to attack, quick to detect an attack, and able to
limit what one compromise reaches. Those are the properties pursued below.

The December 2026 review is the evidence for saying it rather than a hedge.
A deliberate sweep of the whole system found ten exploitable weaknesses in code
that had already passed a type checker, a linter, 2,056 tests, CodeQL, gitleaks,
Trivy and a dependency audit — including a public endpoint that could stop the
platform answering at all, and a way past multi-factor authentication for an
attacker holding only a PIN. All ten are closed and each has a test that was
proved to fail when its fix is reverted. The number worth remembering is not
ten; it is that one of the ten was introduced *by that review* and caught by a
test rather than by any of the gates, which is what the next review will also
find. Independent penetration testing has still never been done.

## 2. Encryption

| Layer | What protects it |
|---|---|
| In transit, citizen to platform | TLS, terminated by the host. `upgrade-insecure-requests` and HSTS are set in production |
| In transit, platform to AI provider | TLS to the provider's API. Transcripts leave the country here — see §6 |
| Recordings, photos, generated reports | AES-256-GCM in `core/crypto.ts`, applied by the storage layer so no caller can forget |
| Second-factor seeds | AES-256-GCM, per-purpose key |
| Phone numbers | AES-256-GCM, with a keyed blind index for lookup (`core/phone.ts`) |
| Vendor credentials set from the console | AES-256-GCM under its own purpose (`core/credentials.ts`) — see the paragraph below, which states what that does and does not buy |
| Everything else in the database | Whole-disk encryption by the database host |

Keys derive from one root, `DATA_ENCRYPTION_KEY`, through HKDF with a purpose
label, so a key that protects recordings cannot read second-factor seeds.
**Losing the root key makes every stored recording unreadable.** It belongs in
a secret manager with versioning, not in an environment file.

### Vendor credentials in the database

A platform administrator can set the AI, SMS, voice and WhatsApp credentials
from `/admin`, because wiring an alert channel — the thing standing between an
escalation and a person — otherwise needed the cloud console, the CLI and a
redeploy. That convenience moves a secret, so the trade is written down rather
than discovered:

- **It widens the blast radius.** A key in Secret Manager is mounted by the
  container and never touches the database. A key stored here is readable by
  anyone who can read the database *and* holds the data key. That is the same
  boundary as a citizen's recording, and it is wider than it was.
- **What narrows it.** The value is encrypted under its own purpose, so the key
  that reads credentials cannot read recordings. It is never returned by any
  route — the console shows the last four characters and nothing else. Writing
  one requires `platform_admin`, a second factor verified in the last fifteen
  minutes, and leaves an audit entry carrying the last four characters, never the
  value. The deployment's own variable applies again the moment the stored one is
  withdrawn.
- **What cannot be set this way, deliberately.** `DATA_ENCRYPTION_KEY` (it
  encrypts this very table), `SESSION_SECRET` (it authenticates the
  administrator making the change), `CRON_SECRET`, `BOOTSTRAP_TOKEN`,
  `ADMIN_RECOVERY_TOKEN`, `OIDC_CLIENT_SECRET`, `DATABASE_URL` and
  `DATABASE_CA_CERT`. Each protects the console itself; an administrator who
  could rewrite them from inside a session could lock everyone out or leave
  himself a permanent way back in. They are changed in the deployment, by someone
  with the cloud project.
- **Propagation is not atomic.** Every reader in the platform — the AI gateway,
  the SMS client, the WhatsApp client, the outbound call, the readiness probe —
  reads the process environment, so the stored value is copied into it at the
  edges: on each `/api/v1` request, before each outbound send, and at the start
  of each scheduler sweep. That read is held for a minute, so the instance that
  served the write is current immediately and any other instance is current
  within a minute or at its next sweep, whichever comes first. The one-minute
  window is the honest figure: it is not a cluster-wide switch and is not
  described as one in the console.

Secret Manager remains the right home for a production deployment's keys. The
console exists so that a pilot can be wired, and corrected, by the people running
it.

Rotation is not a drop-in. Phone numbers are found through a keyed digest
derived from the same root, so a new key means every existing digest stops
matching: citizens cannot sign in and alerts cannot find a destination. The
platform does not crash — an unreadable number fails that delivery and is
counted on the readiness probe — but the rotation is only complete once every
stored value has been re-encrypted and re-indexed under the new key. Plan it as
a migration with both keys available, never as a config change.

## 3. Identity and access

- Sessions are HMAC-signed tokens. Tampering with any claim, including the
  issue time, invalidates the signature.
- Because a signed token cannot be deleted, every account carries a session
  epoch. Signing out, erasure, suspension or a role that no longer matches
  the token withdraws it on the next request, everywhere it was copied.
- A PIN is short by necessity, so guesses are counted, not characters:
  five failures locks for fifteen minutes and each further burst doubles
  that to a day. The count is kept per account **and** per address. The
  account counter is the one that matters, because it cannot be sidestepped
  by changing a header.
- Common PINs are refused outright. The work factor is recorded inside each
  hash, so it can be raised without locking anyone out; old hashes upgrade on
  the owner's next sign-in.
- Six-digit second-factor codes are throttled on the same counter. A million
  combinations falls to an attacker who is allowed to keep trying.
- Roles and permissions live in `core/rbac.ts`. No route checks a role inline.

## 4. The request perimeter

- Every `/api/v1` route goes through `handle()`, which authenticates, checks
  the permission, counts the request against a shared limit, verifies the
  session has not been withdrawn, caps the body, and logs the outcome.
- Rate limits are counted in PostgreSQL, so the limit is the limit no matter
  how many instances are running. The in-process window stays as a cheap
  first line, and a database failure falls back to it rather than taking the
  platform down.
- The client address is read from the trusted end of `X-Forwarded-For`.
  **This assumes the platform sits behind exactly one proxy that appends the
  real address.** Exposed directly to the internet, the header is
  attacker-controlled and per-address limits become advisory. Account-level
  lockout is unaffected.
- A content security policy allows only this origin for script, style, font,
  image, connection, frame and form targets. Framing is denied. API responses
  carry `no-store` and vary on credentials.
- **The provider webhooks under `/api/hooks` do not go through `handle()`**, and
  cannot: they answer a telephony or messaging gateway in that gateway's own
  format, not in the API envelope. What guards them instead:
  - Telephony and WhatsApp verify the provider's signature, and **refuse an
    unverifiable request in production**. Outside production, with no token
    configured, they accept — the platform has to run with no vendor keys. A
    deployment that has the webhook wired at the provider and the token missing
    here is therefore refused rather than trusted.
  - A Twilio recording is downloaded only from Twilio's own API host. The
    download carries the account's credentials, so the host is a credential
    boundary and is checked rather than assumed.
  - USSD and inbound SMS cannot be signed — the operator's format has no
    signature — so each is rate-limited per phone number, counted under a keyed
    digest of the number. The limit is far above human speed and well below the
    rate at which an unlimited public endpoint would spend the programme's
    budget on model calls and outbound messages.
  - The **delivery-report** endpoint is verified by signature where the provider
    signs and by a shared secret in the callback URL where it does not, and
    refuses an unverifiable report in production. It had neither until
    2026-12-01; see §7 and `launch-audit/defects.md` D-10 for what that allowed.
- **The content security policy carries one weakness on purpose, and it is
  `script-src 'unsafe-inline'`.** The framework inlines its bootstrap scripts,
  and removing the directive means threading a per-request nonce through the App
  Router's streamed rendering. Until that is done, an injected inline script
  would execute. What stands behind it: `unsafe-eval` is absent, so a string
  cannot become code; `object-src 'none'` and `base-uri 'self'` close the two
  classic rewrite paths; `frame-ancestors 'none'` denies framing; and
  `form-action 'self'` means an injected form cannot post a citizen's answers
  to somebody else's host. `tests/security-invariants.test.ts` asserts each of
  those, and asserts this paragraph still exists — a weakness that is written
  down is a weakness somebody can decide about.

## 5. What is recorded

Every write carries actor, role, language, module, location and timestamp.
The audit log is hash-chained and verified daily by the scheduler; a break
raises an acknowledged alert to platform administrators. Reading the user
directory is itself audited, because it is the cheapest way to walk off with
citizen phone numbers.

## 6. Decisions the programme still has to make

These are not code gaps. They are choices only the programme owner can make,
and each has a real cost either way.

1. **Transcripts leave the country** when a hosted model answers. The offline
   provider keeps everything local but answers far less well. Running a
   national instance removes the trade-off at the cost of hosting it.
2. **Inline script is still allowed** by the policy. Removing the allowance
   needs a per-request nonce, which forces all 158 prerendered pages to be
   rendered on demand. That is a performance decision, not a default.
3. **Retention periods** are set in code and swept daily — ninety days for
   audio, a year for images, video and generated documents, each overridable by
   the deployment — and every purge is audited, with an alert when bytes resist
   deletion. What the programme still owns is whether those are the right
   numbers under Congolese law and the ministry's own records policy, which is a
   legal determination rather than a default.
4. **Independent penetration testing** has not been done. Nothing in this
   document substitutes for it.

## 7. Known gaps, stated plainly

- ~~Phone numbers are stored in clear text.~~ **Closed.** `users.phone` holds
  ciphertext and every lookup goes through the keyed blind index on
  `phone_index` (`core/phone.ts`). The lockout counter was the last place a
  number sat in clear — its row key was `phone:+243…`, which made
  `auth_attempts` a readable list of who had recently used the service — and it
  now keys on the same kind of digest. A facility's number in
  `service_directory` is institutional contact data and stays readable on
  purpose.
- **A field role can read a case outside its own territory.** Case reads are
  scoped by module — a health worker sees health, an agronomist agriculture —
  and routing uses territory, but a read is not territory-scoped. Supervision
  across provinces may be exactly what the programme wants; it should be a
  decision rather than an omission, and until it is decided the exposure is
  every case in one module rather than one territory's.
- **A finished report can be downloaded by any holder of `report:export`**,
  including a partner organisation downloading a report another organisation
  asked for. The content is aggregated and small-count suppressed, and every
  download is audited, so this is a tenancy gap rather than a disclosure of
  personal data.
- **The USSD and inbound-SMS webhooks are unauthenticated by the operator's
  design.** They are now rate-limited per number (§4), which bounds abuse but
  does not establish who is calling. The remaining mitigation is an address
  allow-list for the operator's gateways at the load balancer, which is
  deployment configuration rather than code.
- ~~The SMS delivery-report webhook accepted a report from anybody.~~
  **Closed.** It was the one public endpoint with no provenance check at all,
  and `recordDeliveryReport` let whoever reached it set a notification's
  `deliveredAt`, flip its status, or store 240 characters of their own text in
  `failureReason`. The notification in question may be the escalation of a
  danger sign, so the reachable harm was a record saying a health worker had
  been reached when nobody had. Its `{ matched }` reply was also an oracle for
  finding a valid provider message id by guessing. It now verifies a Twilio
  signature or a shared secret in the callback URL, fails closed in production,
  answers one constant 200 to everybody, rate-limits per address, and stores
  only the recognised status word. Recorded as D-10; four cases in
  `tests/channels-webhooks.test.ts` pin it.
- ~~A public endpoint could freeze the platform.~~ **Closed.** `verifyPin` ran
  `scryptSync` on the event loop: 377 ms of blocking and 128 MB per call,
  measured, on an unauthenticated endpoint — about three attempts a second to
  stop every request including `/urgence`. Now asynchronous with bounded
  concurrency; measured after, the worst event-loop stall under six concurrent
  verifications is 11 ms. See D-11 / V-02.
- ~~The second factor could be inherited from another session.~~ **Closed.**
  Step-up freshness lived on the account, so an attacker holding only the PIN
  rode on the real administrator's code. It is now bound to the session's signed
  issue time, and a TOTP code is spent once. See D-11 / V-05.
- ~~A field role could read another module's citizen media.~~ **Closed.** Module
  scope was enforced on cases and nowhere else, so a teacher could fetch the
  photograph attached to a health interaction. See `core/scope.ts` and
  D-11 / V-06.
- ~~The pagination ceiling could be removed with `?limit=abc`.~~ **Closed.** The
  clamp evaluated to NaN and the database returned every row. See D-11 / V-01.
- **No intrusion detection.** Failed sign-ins and refused permissions are
  logged and countable, but nothing watches them in real time. This is now the
  largest remaining gap in this document, and the December 2026 review did not
  close it: everything that review added is a control or an assertion, not a
  detection. A platform that cannot see an attack in progress is relying on
  somebody reading a table afterwards. The structural
  half of this is now continuously asserted instead —
  `tests/security-invariants.test.ts` fails the build if a route loses its
  wrapper, a webhook loses its provenance check, a privileged write loses its
  step-up, a suppression appears in server code, or the policy gains
  `unsafe-eval` — but assertion at build time is not detection at run time, and
  the gap is real.
- **No secret rotation procedure** is written down for the session secret or
  the data key.
- **Four moderate advisories** remain in `@esbuild-kit`, reached only through
  `drizzle-kit`, a development dependency. The production dependency tree
  reports none.

## 8. The automated repair engine, and why it is the smallest tool here

`scripts/autofix.mjs` runs the same gates CI runs, repairs what can be repaired
without weakening anything, and files what cannot. It is treated as a security
component rather than a convenience, for two reasons.

**An automated fixer is the cheapest route to a weakened platform.** Every gate
can be made to pass by removing it: `any` silences the type checker, a disable
comment silences a lint rule, `.skip` silences a test, `npm run lock` silences
the drift the lock exists to report. Each looks like a fix in a green pipeline.
So the engine holds a two-item allowlist of repairs that cannot change
behaviour — `eslint --fix`, and `npm audit fix` without `--force` — and after
running one it **reads back the diff it produced** and reverts the whole thing
if the diff touches a guarded file or adds a suppression, a skipped test or a
disabled check. The guarantee does not rest on eslint behaving or on npm picking
a safe version; it rests on inspecting the result. The type checker, the tests,
the migration check and the inventory lock have no automated repair at all: a
failure in any of them is a defect, and a defect needs a person.

**A workflow with write access that runs code from a pull request is a
supply-chain compromise.** `pull_request_target` executes the base workflow
against a fork's code with the repository's secrets and write token, which means
anyone who can open a pull request can run commands as the repository;
`workflow_run` has the same shape. `.github/workflows/autofix.yml` uses neither,
fires only on a schedule and by hand, and holds `contents: write`,
`pull-requests: write` and `issues: write` — enough to propose, not enough to
merge. Every repair arrives as a pull request for a human to read.
`tests/autofix.test.ts` asserts all of it, including the absence of those two
triggers.

What it does not do: find security defects. It runs the gates. The scanning is
CodeQL, gitleaks, Trivy and `npm audit` in `.github/workflows/security.yml`, and
the structural invariants in `tests/security-invariants.test.ts`. None of them
replaces the penetration test that §6 still lists as not done.

## 9. Verifying a deployment

`node scripts/smoke.mjs https://host` drives a running server the way a
citizen, a health worker and an attacker each would: it checks the probes and
headers, takes an anonymous session through an ordinary question and a danger
sign, confirms the danger sign was graded critical by rule and reached a
worker's queue, confirms a worker cannot read administration, signs out and
proves the token stops working, and finally locks an account and shows the
lock holds from a different address. It exits non-zero on any failure.
