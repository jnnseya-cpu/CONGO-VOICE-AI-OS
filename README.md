# CONGO VOICE AI OS

**Plateforme Nationale d'Inclusion Numérique Vocale en Santé, Agriculture et Éducation — République Démocratique du Congo.**

A national, voice-first AI infrastructure that lets rural and peri-urban Congolese citizens obtain health guidance, agricultural advice and educational support by speaking naturally in **French, Lingala, Kikongo, Swahili or Tshiluba** — from any phone, without reading, writing, apps or data literacy. Free for citizens; funded by government and NGOs.

It is not a chatbot. It is an operating system with five layers: **channels** (IVR, WhatsApp, USSD/SMS, PWA, assisted console) → **language** (detection, speech-to-text, translation, simplification, text-to-speech, continuous learning from conversations) → **agents** (Language, Health, Agriculture, Education, Risk, Workflow, Reporting, Personalisation, orchestrated deterministically) → **cases & workflow** (escalation to community health workers, extension officers and teachers, SLAs, follow-ups) → **intelligence** (regional trends, outbreak/pest early warning, learning gaps, government and NGO dashboards, ACU cost metering).

## Quick start

```bash
npm install
npm run seed        # demo accounts + 90 multilingual interactions through the real pipeline
npm run dev         # http://localhost:3000
```

No API key is required: the platform runs fully offline with a rules-based provider. Add any of `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_TTS_API_KEY` to `.env` (see `.env.example`) and the AI gateway routes across Claude, Gemini and OpenAI with automatic failover.

Demo accounts (PIN `1234`): `+243900000001` platform admin · `+243900000002` government · `+243900000003` community health worker · `+243900000004` extension officer · `+243900000005` teacher · `+243900000006` NGO. Citizens use **Continuer sans compte**.

```bash
npm run typecheck && npm run lint && npm test   # quality gates (all offline)
npm run build && npm start                       # production build
npm run workflow:run                             # reminders, SLA sweep, blocked cases (cron entry point)
```

## Repository layout

```
src/app/(public)/     Public programme site: programme, services, access, emergency, FAQ, languages,
                      governance, funding, partners, privacy, accessibility, terms, contact
src/app/(app)/        The operating system itself: home, voice consoles, dashboards, workspaces
src/app/api/          Backend entry points: /api/v1 routes and the channel webhooks
src/client/           Frontend components: public site, shell, home, voice console, dashboards
src/shared/           Shared contracts: types, i18n dictionaries (5 languages), formatters, site identity
src/server/            Backend: data, core services, AI, channels, reports
  db/                 Drizzle schema (single source of truth), embedded PGlite / PostgreSQL client, seed, reference data
  core/               auth, RBAC, API handler, audit chain, events, notifications, scheduler, metering, storage, privacy
  ai/                 gateway (Claude · Gemini · OpenAI · Google TTS · offline mock), agents, protocols, knowledge base, safety
  channels/           IVR (Twilio), WhatsApp Cloud API, USSD/SMS (Africa's Talking), sessions, offline sync
  reports/            PDF / XLSX / CSV report engine
content/kb/           Approved knowledge documents (health, agriculture, education) with front matter and citations
drizzle/              Generated SQL migration
docs/                 Master specification, architecture, API, deployment, languages, requirement brief
tests/                Vitest suites (protocol coverage, red-flag recall, workflow, channels, metering, learning loop…)
```

## Public site

The programme has a public, indexable surface separate from the operating system: `/programme` (front door for ministries, donors and press), `/services`, `/acces` (how to reach the service by call, WhatsApp, USSD, SMS or web), `/urgence` (danger signs and what to do, in all five languages), `/aide`, `/langues-nationales`, `/gouvernance`, `/financement`, `/partenaires`, `/confidentialite`, `/accessibilite`, `/conditions` and `/contact`. Set `NEXT_PUBLIC_SITE_URL` so canonical links, the sitemap and the social preview point at the real domain. Public identity, access channels and contact routes live in one file, `src/shared/site.ts`.

## Blog and search

`content/blog/*.md` holds the articles. The engine in `src/server/blog/` renders them, injects a dynamic internal link graph, and scores each article out of 100 against the rubric in `src/server/blog/seo.ts`. `npm run seo:report` prints every score with the checks that lost points, and `tests/blog-seo.test.ts` fails the build if any article drops below 90. Feeds, `llms.txt` for answer engines, per-article social cards and structured data are generated from the same content. What this does and does not guarantee is set out in `docs/SEO.md`.

## Documentation
- `docs/MASTER_SPECIFICATION.md` — the complete developer-ready specification (vision, users, command centres, agents, modules, data model, APIs, security, funding model, roadmap) with the requirement → implementation map.
- `docs/ARCHITECTURE.md` — how a citizen turn flows through the system; provider routing; degraded modes.
- `docs/API.md` — endpoint reference for `/api/v1` and the channel webhooks.
- `docs/DATA_RESIDENCY.md` — every destination citizen data can reach, generated from the declarations the platform enforces. Also produced as Word (`npm run residency:docx`) for legal review.
- `docs/GO_LIVE.md` — the ordered runbook: what ships where, the domain, the migration, constituting the review board, preflight, connecting the channels.
- `docs/DEPLOYMENT.md` — Google Cloud / any Node host, PostgreSQL, storage, telephony and WhatsApp configuration.
- `docs/LAUNCH_READINESS.md` — the go/no-go, what is proven and what is not.
- `docs/SEO.md` — search and answer-engine machinery, the scoring rubric, and the off-site work no codebase can do.
- `docs/LANGUAGES.md` — language coverage, learning loop, quality gates.
- `docs/PROJECT_REQUIREMENTS.md` — the founding brief, preserved.
- `docs/SECURITY.md` — what is actually true of this codebase, what is not, and what only the deployment can decide. Including the weaknesses it still carries.

## How the platform is held

Four mechanisms, because tests alone do not notice a platform getting quietly smaller or quietly weaker.

- **`npm test`** — 2 106 cases across 103 files, all offline. The deterministic safety layer is held to a higher coverage threshold than the rest.
- **`npm run lock:check`** — the inventory lock. Every surface the platform exposes — tables, routes, roles, permissions, agents, scheduler steps, objectives, languages, documents — is recorded in `inventory.lock.json`, and the twelve files of the deterministic safety layer are content-hashed. The suite proves that what exists behaves; this proves it still exists. Declare an intended change with `npm run lock`.
- **`npm run autofix`** — automated repair, bounded so that it cannot repair by weakening. It holds two repairs that cannot change behaviour, reads back the diff it produced, and reverts in full if that diff touches the safety layer or introduces a suppression, a skipped test or a lowered threshold. The type checker, the tests, the migrations and the lock have no automated repair at all.
- **Security review** — a deliberate sweep of the whole system against a threat model, not a diff. The December 2026 review found ten exploitable weaknesses in code that already passed every gate above, closed all ten, and gave each a regression test verified to fail when the fix is reverted. One of the ten was introduced by the review itself and caught by a test rather than by any gate. `docs/SECURITY.md` carries the findings and, as it always has, the statement that no system is impenetrable.

Still outstanding and stated as such: no runtime intrusion detection, and no independent penetration test.

## Product standard
The platform must feel like a national digital-inclusion infrastructure, a voice-first public-service operating system, a live intelligence layer for rural Congo, a decision engine for government, NGOs and communities, and a practical tool for citizens usually excluded from digital systems. Deterministic safety and human accountability govern the AI: red flags, escalation and risk thresholds are code and configuration; models understand, explain and summarise.
