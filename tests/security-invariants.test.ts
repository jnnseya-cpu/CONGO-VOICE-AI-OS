import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MFA_REQUIRED_ROLES, STEP_UP_WINDOW_MINUTES } from "@server/core/mfa";

import { stripComments } from "../scripts/autofix.mjs";

/**
 * The security properties this platform is supposed to have, asserted rather than claimed.
 *
 * The rest of the suite proves that the security machinery *works*: that a PIN
 * hash carries its work factor, that a tampered ciphertext is refused, that a
 * lockout counter does not store the number it counts. What none of it notices
 * is a property quietly ceasing to hold — a new route that forgets `handle()`,
 * a webhook added without a signature check, an `any` that creeps into the
 * server, `unsafe-eval` appended to the policy, a step-up dropped from a
 * privileged write. Each of those leaves every existing test green.
 *
 * So this file asserts the shape of the thing. It is deliberately structural
 * and offline: no network, no credentials, no deployed service. It cannot tell
 * you the platform is secure — nothing can, and this is the file where that is
 * worth saying plainly. What it can do is make a specific list of weakenings
 * impossible to introduce quietly, and keep the automated fixer in
 * scripts/autofix.mjs from being able to repair anything by removing one.
 *
 * What it does not cover, and what no amount of it would replace: an
 * independent penetration test, which is programme work and is recorded as
 * outstanding in docs/REQUIREMENTS.md and launch-audit/human-actions.md.
 */

const root = new URL("..", import.meta.url).pathname;
const read = (relative: string): string => readFileSync(join(root, relative), "utf8");

function filesUnder(dir: string, match: RegExp): string[] {
  const out: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      if (statSync(full).isDirectory()) visit(full);
      else if (match.test(full)) out.push(full);
    }
  };
  visit(join(root, dir));
  return out;
}

const relative = (absolute: string): string => absolute.slice(root.length);

/* ── Every door is a door somebody checked ────────────────────────────────── */

describe("every API route passes through the wrapper that authorises it", () => {
  /**
   * The three exemptions, each with the control that stands in for `handle()`.
   *
   * This list is the point of the test. An exemption is fine; an undocumented
   * one is how a route ends up public by accident.
   */
  const EXEMPT: Record<string, { why: string; control: RegExp }> = {
    "src/app/api/v1/workflow/run/route.ts": {
      why: "the scheduler calls it with its own identity token or CRON_SECRET, not a session",
      control: /x-cron-secret|CRON_SECRET|authorization/,
    },
    "src/app/api/v1/system/ready/route.ts": {
      why: "a platform readiness probe, which must answer before any session exists",
      control: /status: "(ready|not_ready)"/,
    },
    "src/app/api/v1/system/health/route.ts": {
      why: "the health probe, for the same reason",
      control: /readiness|checks/,
    },
  };

  it("leaves no /api/v1 route unwrapped and undeclared", () => {
    const unwrapped = filesUnder("src/app/api/v1", /route\.ts$/)
      .filter((file) => !/handle[<(]/.test(readFileSync(file, "utf8")))
      .map(relative);
    const undeclared = unwrapped.filter((file) => !(file in EXEMPT));
    expect(
      undeclared,
      "a route that does not go through handle() has no auth, no RBAC, no rate limit and no audit: " +
        undeclared.join(", "),
    ).toEqual([]);
  });

  it("keeps a compensating control on each exempt route", () => {
    for (const [file, { why, control }] of Object.entries(EXEMPT)) {
      const source = read(file);
      expect(control.test(source), `${file} is exempt because ${why} — that control is now missing`).toBe(true);
    }
  });

  it("does not let the exemption list grow unnoticed", () => {
    // Three. Adding a fourth is a decision somebody has to come here to make.
    expect(Object.keys(EXEMPT)).toHaveLength(3);
  });
});

describe("every public webhook establishes who is calling it", () => {
  /**
   * Provider webhooks are unauthenticated by nature: a telephony operator posts
   * form fields and holds no session. What each one must do instead is prove the
   * request came from the provider — by signature where the provider signs, by a
   * shared secret in the callback URL where it does not, or by an expiring token
   * for a URL the provider was handed.
   *
   * The delivery-report endpoint is why this test exists. It had none of the
   * three, and `recordDeliveryReport` let an unauthenticated caller mark a
   * notification delivered — on this platform, possibly the escalation of a
   * danger sign. Recorded as a defect in launch-audit/defects.md.
   */
  /**
   * The mechanisms that count, and what each is worth.
   *
   * The first draft of this test looked for `validateTwilioSignature` and
   * reported the four IVR routes as naked. They were not: they call
   * `readTwilioRequest`, which validates and returns a verdict, and each one
   * refuses on it. The lesson is in the second half of each entry — a
   * mechanism's presence is not the property; enforcing its answer is.
   */
  const MECHANISMS: Array<{ id: string; present: RegExp; enforced: RegExp }> = [
    { id: "twilio signature", present: /readTwilioRequest|validateTwilioSignature/, enforced: /if \(!valid\)|!validateTwilioSignature|: sharedSecretAccepted/ },
    { id: "meta app-secret signature", present: /verifySignature/, enforced: /if \(!verifySignature|!verifySignature\(/ },
    { id: "expiring media token", present: /verifyMediaToken/, enforced: /if \(!verifyMediaToken/ },
    { id: "shared callback secret", present: /SMS_DLR_TOKEN/, enforced: /if \(!verified\)/ },
    { id: "per-number rate limit", present: /inboundChannelAllowed/, enforced: /await inboundChannelAllowed/ },
  ];

  it("checks provenance on every hook, and acts on the answer", () => {
    const naked: string[] = [];
    const unenforced: string[] = [];
    for (const file of filesUnder("src/app/api/hooks", /route\.ts$/)) {
      const source = readFileSync(file, "utf8");
      const found = MECHANISMS.filter((m) => m.present.test(source));
      if (found.length === 0) {
        naked.push(relative(file));
        continue;
      }
      // At least one of the mechanisms present must have its verdict acted on.
      if (!found.some((m) => m.enforced.test(source))) {
        unenforced.push(`${relative(file)} (${found.map((m) => m.id).join(", ")})`);
      }
    }
    expect(naked, `public webhook with nothing establishing the caller: ${naked.join(", ")}`).toEqual([]);
    expect(
      unenforced,
      `webhook that checks provenance and then ignores the answer: ${unenforced.join(", ")}`,
    ).toEqual([]);
  });

  it("verifies the delivery report cryptographically or by secret, never not at all", () => {
    const dlr = read("src/app/api/hooks/sms/dlr/route.ts");
    expect(dlr).toContain("validateTwilioSignature");
    expect(dlr).toContain("SMS_DLR_TOKEN");
    // Fails closed in production when no secret is configured.
    expect(dlr).toMatch(/NODE_ENV !== "production"/);
  });

  it("gives the delivery report no oracle to answer with", () => {
    /*
     * The old response was `{ matched: true | false }`, which told an
     * unauthenticated caller whether a guessed provider message id existed —
     * precisely the feedback needed to find one by trying.
     */
    const dlr = read("src/app/api/hooks/sms/dlr/route.ts");
    expect(dlr).not.toMatch(/Response\.json\(\{\s*matched/);
    expect(dlr).toContain("Constant, regardless of whether anything matched");
  });

  it("stores the provider's recognised status word rather than its string", () => {
    const sms = read("src/server/channels/sms.ts");
    // 240 characters of a public caller's text has no business in an
    // operational record an administrator reads.
    expect(sms).not.toMatch(/failureReason: failed \? status\.slice/);
    expect(sms).toMatch(/failureReason: failed \? normalised : null/);
  });
});

/* ── The shortcuts that are forbidden, measured ──────────────────────────── */

describe("no gate is suppressed anywhere in the platform", () => {
  const sourceFiles = filesUnder("src", /\.(ts|tsx)$/);

  it("contains no type-checker suppression at all", () => {
    const offenders = sourceFiles
      .filter((file) => /@ts-ignore|@ts-expect-error/.test(readFileSync(file, "utf8")))
      .map(relative);
    expect(offenders, `CLAUDE.md forbids these: ${offenders.join(", ")}`).toEqual([]);
  });

  it("contains no `any` in a type position", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        // Comments are stripped first: this repository really contains
        // "Deliberately strict: any real signal at all", and a pattern that
        // reads prose as a type annotation is a pattern nobody keeps.
        const code = stripComments(line);
        if (/(:\s*any\b|\bas\s+any\b|<\s*any\s*>|,\s*any\s*[>,]|\bany\s*\[\s*\])/.test(code)) {
          offenders.push(`${relative(file)}:${index + 1}`);
        }
      });
    }
    expect(offenders, `CLAUDE.md: no \`any\`. Found: ${offenders.join(", ")}`).toEqual([]);
  });

  it("suppresses no lint rule anywhere in server code", () => {
    // The client has a few, each with a written reason, for framework rules
    // about images and effects. The server — where authorisation, crypto and
    // the safety rules live — has none, and must keep having none.
    const offenders = filesUnder("src/server", /\.(ts|tsx)$/)
      .filter((file) => /eslint-disable/.test(readFileSync(file, "utf8")))
      .map(relative);
    expect(offenders).toEqual([]);
  });

  it("never disables a build-time check in the framework config", () => {
    const config = read("next.config.ts");
    expect(config).not.toMatch(/ignoreBuildErrors:\s*true/);
    expect(config).not.toMatch(/ignoreDuringBuilds:\s*true/);
  });

  it("writes no environment value into a log", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles) {
      const text = readFileSync(file, "utf8");
      if (/console\.[a-z]+\([^)]*process\.env/.test(text)) offenders.push(relative(file));
    }
    expect(offenders, `a logged secret is a leaked secret: ${offenders.join(", ")}`).toEqual([]);
  });
});

/* ── The headers that stand between a browser and an injected script ─────── */

describe("the response headers hold the line they are supposed to", () => {
  const config = read("next.config.ts");

  it("permits no script evaluation from a string", () => {
    // `unsafe-eval` turns every injection into code execution. There is no
    // version of this platform that needs it.
    expect(config).not.toContain("unsafe-eval");
  });

  it.each([
    ["object-src 'none'", "plugins are a code-execution path nothing here uses"],
    ["frame-ancestors 'none'", "nothing may frame a page that answers health questions"],
    ["base-uri 'self'", "an injected <base> rewrites every relative URL on the page"],
    ["form-action 'self'", "an injected form must not be able to post a citizen's answers elsewhere"],
    ["default-src 'self'", "the floor under everything not named explicitly"],
  ])("keeps %s, because %s", (directive) => {
    expect(config).toContain(directive);
  });

  it.each([
    ["X-Content-Type-Options", "nosniff"],
    ["X-Frame-Options", "DENY"],
    ["Referrer-Policy", "strict-origin-when-cross-origin"],
    ["Cross-Origin-Opener-Policy", "same-origin"],
    ["Cross-Origin-Resource-Policy", "same-origin"],
  ])("sends %s: %s", (header, value) => {
    expect(config).toContain(header);
    expect(config).toContain(value);
  });

  it("sends HSTS in production, with a long life and subdomains", () => {
    expect(config).toMatch(/Strict-Transport-Security[^\n]*max-age=63072000[^\n]*includeSubDomains/);
  });

  it("switches off the payment API in the permissions policy", () => {
    // The programme's decision was that no payment gateway exists in this
    // platform. A browser feature nothing uses is a browser feature to deny.
    expect(config).toMatch(/payment=\(\)/);
  });

  it("documents the one weakness it does carry", () => {
    /*
     * `script-src 'unsafe-inline'` is present, and this test says so rather
     * than pretending otherwise. The framework inlines bootstrap scripts, and
     * removing it needs per-request nonces threaded through the App Router.
     * It is the honest residual weakness in this policy, and the security
     * document names it so nobody discovers it in an audit instead.
     */
    expect(config).toContain("unsafe-inline");
    expect(read("docs/SECURITY.md")).toContain("unsafe-inline");
  });
});

/* ── The privileged actions that need a second factor ────────────────────── */

describe("a privileged write asks for the second factor again", () => {
  const STEP_UP_ROUTES = [
    ["src/app/api/v1/admin/providers/route.ts", "sets the vendor API keys"],
    ["src/app/api/v1/admin/break-glass/route.ts", "grants emergency access"],
    ["src/app/api/v1/cases/[id]/risk-overrides/route.ts", "overrides a computed clinical risk"],
    ["src/app/api/v1/data-requests/[id]/route.ts", "acts on a citizen's data rights"],
  ] as const;

  it.each(STEP_UP_ROUTES)("%s re-verifies, because it %s", (file) => {
    /*
     * Comments stripped first, and that is not pedantry.
     *
     * The first version of this assertion read `toContain("requireStepUp(")`
     * against the whole file. Commenting the call out — `// await
     * requireStepUp(user);` — left the string in place and the test passed,
     * which was discovered by deliberately introducing exactly that change.
     * A guard that does not fire is worse than no guard, because it is also a
     * claim that something is checked.
     */
    const code = read(file)
      .split("\n")
      .map((line) => stripComments(line))
      .join("\n");
    expect(code, "the step-up call must be live code, not a commented-out line").toMatch(
      /await\s+requireStepUp\(/,
    );
  });

  it("requires MFA of both administrator roles", () => {
    expect(MFA_REQUIRED_ROLES).toContain("gov_admin");
    expect(MFA_REQUIRED_ROLES).toContain("platform_admin");
  });

  it("keeps the step-up window short enough to mean something", () => {
    // Long enough to do a piece of work, short enough that a walked-away
    // session is not a standing authorisation.
    expect(STEP_UP_WINDOW_MINUTES).toBeLessThanOrEqual(15);
    expect(STEP_UP_WINDOW_MINUTES).toBeGreaterThan(0);
  });
});

/* ── What this file cannot do ────────────────────────────────────────────── */

describe("the limits of what is asserted here", () => {
  it("says in the security document that none of this makes the platform impenetrable", () => {
    /*
     * This assertion exists because the claim is the danger. A platform whose
     * documentation says it cannot be broken into is a platform that has
     * stopped watching, and the first person to prove it wrong will not be us.
     *
     * The document has to carry the honest version: what is defended, what is
     * known to be weak, and what has never been tested by anybody independent.
     */
    const security = read("docs/SECURITY.md");
    expect(security).toMatch(/no system is impenetrable/i);
    expect(security).toMatch(/penetration test/i);
    // And it must not have acquired the opposite claim.
    expect(security).not.toMatch(/\b(unhackable|hacker[- ]proof|impenetrable to hackers)\b/i);
  });
});
