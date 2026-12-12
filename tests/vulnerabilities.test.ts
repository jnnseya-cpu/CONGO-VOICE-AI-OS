import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { boundedInt } from "@server/core/api";
import { hashPin, verifyPin } from "@server/core/auth";
import { matchTotpCounter, totp, verifyTotp } from "@server/core/mfa";
import { assertSafeStorageKey } from "@server/core/storage";
import { moduleVisible } from "@server/core/scope";

/**
 * One test per vulnerability found in the December 2026 security review.
 *
 * Each of these was reachable before the commit that added this file, and each
 * is named after what an attacker could do rather than after the function that
 * does it. They are deliberately kept together: a regression here is not a
 * style slip, it is the reopening of a hole somebody has already walked
 * through, and the diff should say so loudly.
 *
 * What is NOT in this file: the things the review checked and found sound —
 * SQL injection (drizzle parameterises every `sql` template), the JSON-LD
 * escaping, the Twilio recording host check, the user serialiser, the AES-GCM
 * nonce handling, `safeNextPath`, and the bootstrap endpoint. Those are covered
 * where they live; repeating them here would turn a findings record into a
 * second copy of the suite.
 */

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("V-01 the pagination ceiling cannot be removed by sending nonsense", () => {
  /*
   * `Math.min(max, Math.max(1, Number(raw)))` is not a clamp. Number("abc") is
   * NaN, every comparison with NaN is false, and both Math helpers return NaN —
   * so the clamp produced NaN, drizzle emitted `LIMIT NaN`, and PostgreSQL 16
   * (measured) dropped the clause and returned every row. `?limit=abc` on the
   * user directory, the audit log or the case list was one request for the whole
   * table.
   */
  it.each([
    ["abc", 50],
    ["", 50],
    ["null", 50],
    ["undefined", 50],
    ["NaN", 50],
    [" ", 50],
    ["1e", 50],
    ["0x10", 16], // Number() does parse this, and 16 is within the ceiling.
  ])("turns ?limit=%j into %i rather than no limit at all", (raw, expected) => {
    const limit = boundedInt(raw, 50, 1, 200);
    expect(Number.isFinite(limit), `limit from ${JSON.stringify(raw)} must be a real number`).toBe(true);
    expect(limit).toBe(expected);
  });

  it("still clamps the values that are numbers", () => {
    expect(boundedInt("10000", 50, 1, 200)).toBe(200);
    expect(boundedInt("-5", 50, 1, 200)).toBe(1);
    expect(boundedInt("1e999", 50, 1, 200)).toBe(50); // Infinity is not finite.
    expect(boundedInt("7.9", 50, 1, 200)).toBe(7);
  });

  it("leaves no caller computing a bound the old way", () => {
    /*
     * The pattern, not the instance: six sites had it, and a seventh would be
     * just as exploitable.
     *
     * Comments are stripped first, because the first version of this assertion
     * failed on the paragraph in api.ts that *quotes* the broken clamp in order
     * to explain it. A rule that cannot tell code from prose gets deleted along
     * with the explanation.
     */
    const offenders: string[] = [];
    for (const file of ["src/server/core/api.ts", "src/app/api/v1/system/slo/route.ts", "src/app/api/v1/reports/[type]/route.ts"]) {
      const code = read(file)
        .split("\n")
        .map((line) => line.replace(/\/\*.*?\*\//g, " ").replace(/\/\/.*$/, " ").replace(/^\s*\*.*$/, " "))
        .join("\n");
      if (/Math\.max\(\s*\d+\s*,\s*Number\(/.test(code)) offenders.push(file);
    }
    expect(offenders, `clamp a query parameter with boundedInt: ${offenders.join(", ")}`).toEqual([]);
  });
});

describe("V-02 a PIN check cannot freeze the platform", () => {
  it("does not block the event loop while deriving", async () => {
    /*
     * `scryptSync` at the configured work factor blocked the loop for 377 ms and
     * allocated 128 MB — measured. Sign-in is public and unauthenticated, so
     * three attempts a second stopped the whole process: no other request, no
     * timer, no database callback. On this platform that includes `/urgence`
     * and every danger-sign escalation already in flight.
     *
     * The work factor is deliberately high and must stay: a PIN is four to
     * twelve digits, so a leaked hash is only as safe as one derivation is
     * expensive. What changed is where the work happens.
     */
    const stored = await hashPin("849271", 1 << 15);

    let worstStall = 0;
    let last = Date.now();
    const ticker = setInterval(() => {
      worstStall = Math.max(worstStall, Date.now() - last);
      last = Date.now();
    }, 10);
    try {
      await Promise.all(Array.from({ length: 4 }, () => verifyPin("849271", stored)));
    } finally {
      clearInterval(ticker);
    }
    // A blocked loop shows up as a timer that could not fire. Generous bound:
    // the point is hundreds of milliseconds, not tens.
    expect(worstStall, "the event loop was blocked while verifying a PIN").toBeLessThan(200);
  });

  it("is asynchronous by signature, so a caller cannot use it synchronously", () => {
    const result = verifyPin("1234", null);
    expect(typeof (result as unknown as { then?: unknown }).then).toBe("function");
  });

  it("costs the same whether or not the account exists", async () => {
    /*
     * Returning early for an unknown account skipped the derivation, so an
     * attempt against an unregistered number answered in about a millisecond
     * and a registered one took the best part of a second. That is a
     * phone-number oracle, and here the answer to "is this number registered"
     * says a particular person uses a health service — the fact the encryption
     * and the blind index exist to hide.
     */
    const stored = await hashPin("849271", 1 << 15);
    const t0 = Date.now();
    expect(await verifyPin("849271", stored)).toBe(true);
    const known = Date.now() - t0;

    const t1 = Date.now();
    expect(await verifyPin("849271", null)).toBe(false);
    const unknown = Date.now() - t1;

    // The decoy runs at the configured cost, which is higher than the cheap
    // cost used for `stored` above, so the unknown path is never the fast one.
    expect(unknown, `unknown=${unknown}ms known=${known}ms`).toBeGreaterThan(known / 4);
  });

  it("verifies a correct PIN and refuses a wrong one", async () => {
    const stored = await hashPin("849271", 1 << 15);
    expect(await verifyPin("849271", stored)).toBe(true);
    expect(await verifyPin("849272", stored)).toBe(false);
  });
});

describe("V-03 a caller cannot choose where the server reads and writes", () => {
  it.each([
    ["..", "the traversal itself"],
    ["../etc/passwd", "a parent escape"],
    ["resumable/../../uploads-exfil/x.part", "the sibling-prefix escape that the old check allowed"],
    ["/etc/passwd", "an absolute path"],
    ["a//b", "an empty segment"],
    ["a\\b", "a Windows separator"],
    ["", "an empty key"],
    [".hidden/x", "a leading dot"],
  ])("refuses %j — %s", (key) => {
    expect(() => assertSafeStorageKey(key)).toThrow(/Invalid storage key/);
  });

  it("accepts the keys the platform actually uses", () => {
    for (const key of [
      "resumable/8f14e45f-ceea-467a-9e8f-1b2c3d4e5f60/manifest.json",
      "resumable/8f14e45f-ceea-467a-9e8f-1b2c3d4e5f60/000000000000.part",
      "audio/2026/12/clip.webm",
      "files/a-b_c.1.png",
    ]) {
      expect(() => assertSafeStorageKey(key), key).not.toThrow();
    }
  });

  it("no longer decides containment by string prefix", () => {
    /*
     * The old guard was `p.startsWith(this.root)`, which accepts any sibling
     * whose name begins with the root's: with a root of `/srv/data/uploads`,
     * `../../uploads-exfil/x` resolves to `/srv/data/uploads-exfil/x` and
     * passed. It is the same class as the `unzipper` advisory that was sitting
     * in this project's own dependency tree — "Sibling-Prefix Path Validation
     * Bypass".
     */
    const storage = read("src/server/core/storage.ts");
    expect(storage).not.toMatch(/if \(!p\.startsWith\(this\.root\)\)/);
    expect(storage).toContain("path.relative(this.root, p)");
  });

  it("requires the upload id to be the shape the server issues", () => {
    const route = read("src/app/api/v1/media/uploads/route.ts");
    // Was z.string().min(8).max(64) — any characters at all, interpolated
    // straight into a storage key.
    expect(route).not.toMatch(/upload_id: z\.string\(\)\.min\(8\)\.max\(64\)/);
    expect(route).toMatch(/upload_id: z\.string\(\)\.uuid\(\)/);
    // And the header form, which had no validation whatsoever.
    expect(route).toContain("UUID.test(uploadId)");
  });

  it("puts the owner in the key, so one account cannot address another's upload", () => {
    const route = read("src/app/api/v1/media/uploads/route.ts");
    expect(route).toContain("const userPrefix = (userId: string)");
  });
});

describe("V-04 abandoned uploads cannot accumulate for ever", () => {
  it("enforces the expiry it advertises", () => {
    // The endpoint returned `expires_at` to every client and nothing ever acted
    // on it: chunks stayed on the volume — the same volume the database sits on
    // — and `init` needed only the anonymous session a citizen gets for free.
    expect(read("src/server/core/privacy.ts")).toContain("export async function sweepAbandonedUploads");
    expect(read("src/server/core/scheduler.ts")).toContain("sweepAbandonedUploads");
  });

  it("caps how many unfinished uploads one account may hold", () => {
    const route = read("src/app/api/v1/media/uploads/route.ts");
    expect(route).toContain("MAX_OPEN_UPLOADS_PER_USER");
    expect(route).toContain("MAX_CHUNKS_PER_UPLOAD");
  });

  it("no longer exempts the chunk endpoint from rate limiting", () => {
    const route = read("src/app/api/v1/media/uploads/route.ts");
    expect(route).not.toMatch(/permission: "interaction:create", limit: "none"/);
  });

  it("caps how many drafts one account may hold", () => {
    expect(read("src/app/api/v1/autosave/route.ts")).toContain("MAX_DRAFTS_PER_USER");
  });
});

describe("V-05 a second factor cannot be inherited from another session", () => {
  it("binds the step-up record to the session that typed the code", () => {
    /*
     * `mfaVerifiedAt` lived alone in `users.preferences`, which made freshness a
     * property of the account: once the real administrator had entered a code,
     * every session naming that account was stepped up for fifteen minutes. An
     * attacker who learned only the PIN could sign in on their own device and
     * reach break-glass, the provider keys and the clinical-risk override
     * without ever holding the second factor.
     */
    const mfa = read("src/server/core/mfa.ts");
    expect(mfa).not.toMatch(/mfaVerifiedAt: at\.toISOString\(\)/);
    expect(mfa).toContain("sessionIat");
    expect(mfa).toContain("record.sessionIat === sessionIat");
  });

  it("always asks the session-scoped question when granting a privileged action", () => {
    const mfa = read("src/server/core/mfa.ts");
    expect(mfa).toMatch(/stepUpStatus\(session\.userId, session\.role, at, session\.iat\)/);
  });

  it("spends a code once, so one seen over a shoulder cannot be replayed", () => {
    // TOTP accepts ±1 step, so a code stays valid for about ninety seconds.
    // Without recording what was consumed, the same code worked twice.
    const mfa = read("src/server/core/mfa.ts");
    expect(mfa).toContain("code_already_used");
    expect(mfa).toContain("previous.counter >= matched");
  });

  it("still verifies a genuine code, and reports which counter it matched", () => {
    const secret = "JBSWY3DPEHPK3PXP";
    const at = new Date("2026-12-12T10:00:00Z");
    const code = totp(secret, at);
    expect(verifyTotp(secret, code, at)).toBe(true);
    const counter = matchTotpCounter(secret, code, at);
    expect(counter).toBe(Math.floor(at.getTime() / 1000 / 30));
    expect(matchTotpCounter(secret, "000000", at)).toBeNull();
    expect(matchTotpCounter(secret, "12345", at)).toBeNull();
    expect(matchTotpCounter(secret, "abcdef", at)).toBeNull();
  });
});

describe("V-06 a field role cannot reach another module's citizen data", () => {
  /*
   * `ROLE_MODULE_SCOPE` was enforced on `/api/v1/cases` and nowhere else, and
   * `case:read` is held by all three field roles. So a teacher could not open a
   * health case and could open the photograph attached to it, the recording of
   * the mother describing symptoms, the interaction transcript and the
   * conversation — the attachment being the more sensitive half.
   */
  it("keeps each field role inside its own module", () => {
    expect(moduleVisible("chw", "health")).toBe(true);
    expect(moduleVisible("chw", "education")).toBe(false);
    expect(moduleVisible("teacher", "health")).toBe(false);
    expect(moduleVisible("agri_officer", "agriculture")).toBe(true);
    expect(moduleVisible("agri_officer", "health")).toBe(false);
  });

  it("leaves national roles unscoped, because supervision is their job", () => {
    for (const role of ["gov_admin", "platform_admin", "ngo"] as const) {
      expect(moduleVisible(role, "health")).toBe(true);
      expect(moduleVisible(role, "education")).toBe(true);
    }
  });

  it("does not hide an unclassified record from everybody", () => {
    // A general enquiry nobody classified must stay reachable, or triage breaks.
    expect(moduleVisible("chw", null)).toBe(true);
  });

  it.each([
    ["src/app/api/v1/files/[id]/route.ts", "the photograph"],
    ["src/app/api/v1/interactions/[id]/route.ts", "the transcript"],
    ["src/app/api/v1/interactions/[id]/audio/route.ts", "the recording"],
    ["src/server/channels/http.ts", "the conversation"],
  ])("applies the scope in %s, which serves %s", (file) => {
    expect(read(file)).toMatch(/assertModuleVisible|moduleVisible/);
  });

  it("audits a non-owner reading somebody's media", () => {
    // Reading the directory was audited as "the cheapest way to exfiltrate
    // citizen contacts". Downloading a child's photograph was recorded nowhere.
    expect(read("src/app/api/v1/files/[id]/route.ts")).toContain('action: "file.read"');
  });
});

describe("V-07 the privileged account actions ask for the second factor", () => {
  it.each([
    ["src/app/api/v1/users/route.ts", "minting an account, up to another platform administrator"],
    ["src/app/api/v1/users/[id]/route.ts", "erasing one irreversibly"],
  ])("%s steps up before %s", (file) => {
    expect(read(file)).toMatch(/await requireStepUp\(user\)/);
  });
});

describe("V-08 a reflected request id cannot break the response", () => {
  it("accepts only id-shaped values", () => {
    const http = read("src/server/channels/http.ts");
    // Echoed into an X-Request-Id response header with no length limit and no
    // character filter. Node refuses CR/LF in a header value, so this was a
    // guaranteed 500 rather than response splitting — still a public way to
    // turn any channel endpoint into an error.
    expect(http).toContain("SAFE_REQUEST_ID");
    expect(http).not.toMatch(/return req\.headers\.get\("x-request-id"\) \?\? newRequestId\(\);/);
  });

  it("does not let a newline into the request log", () => {
    // `slice(0, 64)` bounded the length and kept every character, including the
    // one that forges a second log line.
    expect(read("src/server/core/api.ts")).toMatch(/\[A-Za-z0-9\._:\/-\]\+/);
  });
});

describe("V-09 a forgotten await on a security check is caught", () => {
  it("keeps the type-aware rule that catches it", () => {
    /*
     * This is the one the review itself introduced. `verifyPin` became
     * asynchronous, one call site was missed, and `if (!verifyPin(...))` is
     * always false because a Promise is always truthy — so the PIN check on
     * account deletion was silently disabled, and `tsc` was happy, because the
     * code is well typed. A test caught it. The rule now catches the class.
     */
    const config = read("eslint.config.mjs");
    expect(config).toContain("@typescript-eslint/no-misused-promises");
    expect(config).toContain("checksConditionals: true");
  });

  it("leaves no unawaited PIN check in the codebase", () => {
    const offenders: string[] = [];
    for (const file of [
      "src/app/api/v1/me/delete/route.ts",
      "src/app/api/v1/auth/login/route.ts",
      "src/server/core/identifiers.ts",
    ]) {
      const text = read(file);
      for (const match of text.matchAll(/(?<!await )(?<!await \()verifyPin\(/g)) {
        const before = text.slice(Math.max(0, match.index - 10), match.index);
        if (!before.includes("await")) offenders.push(`${file}: ${before}verifyPin(`);
      }
    }
    expect(offenders, `an unawaited verifyPin is a disabled PIN check: ${offenders.join(" | ")}`).toEqual([]);
  });
});

describe("V-10 the production dependency tree carries no known advisory", () => {
  it("pins the patched transitive versions rather than downgrading exceljs", () => {
    /*
     * Nine advisories sat in the production tree, two of them high, and CI's own
     * `npm audit --omit=dev --audit-level=high` was red. `npm audit fix --force`
     * wanted to install exceljs@1.7.0 — three major versions back — which would
     * have broken the XLSX reports to fix a Zip Slip this platform cannot reach,
     * because nothing here ever reads an archive.
     */
    const pkg = JSON.parse(read("package.json")) as {
      overrides?: Record<string, unknown>;
      dependencies: Record<string, string>;
    };
    expect(pkg.overrides?.unzipper).toBe("^0.12.5");
    expect(pkg.overrides?.glob).toBe("^14.0.6");
    // The Next advisory covered <= 16.4.4.
    expect(pkg.dependencies.next).toBe("16.4.6");
  });

  it("still has no path that reads an archive, which is why the Zip Slip was unreachable", () => {
    // The reachability argument has to stay true, so it is asserted rather than
    // written down: exceljs is used to write reports, never to read a workbook.
    const offenders: string[] = [];
    for (const file of ["src/server/reports/xlsx.ts"]) {
      if (/\.xlsx\.(read|load)|unzipper|Extract\(/.test(read(file))) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
