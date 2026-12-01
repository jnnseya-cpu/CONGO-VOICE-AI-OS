import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  FORBIDDEN_IN_ADDED_LINES,
  GATES,
  UNTOUCHABLE,
  UNTOUCHABLE_PREFIXES,
  forbidden,
  measurement,
  stripAnsi,
  stripComments,
} from "../scripts/autofix.mjs";
import { GUARDED_FILES } from "../scripts/inventory.mjs";

/**
 * An automated fixer is the most dangerous tool in a repository.
 *
 * The cheapest way to make any gate pass is to weaken it, and every weakening
 * looks like a fix in a green pipeline: `any` silences the type checker, a
 * disable comment silences a lint rule, `.skip` silences a test, `npm run lock`
 * silences the drift the lock exists to report. On this platform the rule being
 * silenced may be the one that escalates a convulsing child.
 *
 * So the engine's refusals are the feature, not the repairs. These tests assert
 * them directly rather than trusting the engine's own comments: which gates may
 * never be repaired, which files may never be touched, and which added lines
 * cause a repair to be reverted in full.
 *
 * The standing rule this encodes, in the user's words: "Do not suppress
 * TypeScript, ESLint or build errors merely to force deployment. Do not use
 * any, @ts-ignore, disabled validation or equivalent shortcuts." And: "Never
 * convert BLOCKED or NOT TESTED into PASS."
 */

describe("the gates a repair may never touch", () => {
  const byId = new Map(GATES.map((g) => [g.id, g]));

  it.each([
    ["typecheck", "the only automated repair would be `any` or a suppression"],
    ["test", "a failing test is a defect or a wrong expectation; both need a person"],
    ["lock", "a fixer that declares its own drift turns the lock into a formality"],
    ["db", "a migration unsafe against a live database is a design decision"],
  ])("%s has no automated repair, because %s", (id) => {
    const gate = byId.get(id);
    expect(gate, `the ${id} gate must exist`).toBeDefined();
    expect(gate!.repair, `${id} must not be automatically repairable`).toBeNull();
  });

  it("offers exactly two repairs, both incapable of changing behaviour", () => {
    const repairable = GATES.filter((g) => g.repair !== null).map((g) => g.id);
    // Widening this list is a deliberate act. If a third repair is ever added,
    // this test is where somebody has to argue for it.
    expect(repairable.sort()).toEqual(["audit", "lint"]);
  });

  it("never takes a major version bump to clear an advisory", () => {
    // `npm audit fix --force` crosses semver ranges. That is a behaviour change
    // wearing a security fix's clothes, and it belongs in a reviewed pull
    // request rather than in an automated one.
    for (const gate of GATES) {
      if (gate.repair === null) continue;
      expect(gate.repair.command, `${gate.id} must not use --force`).not.toContain("--force");
    }
  });

  it("gives every unrepairable gate a diagnosis a person can act on", () => {
    for (const gate of GATES) {
      if (gate.repair !== null) continue;
      expect(gate.diagnosis.length, `${gate.id} needs a diagnosis`).toBeGreaterThan(80);
    }
  });
});

describe("the files a repair may never touch", () => {
  it("refuses every file in the deterministic safety layer", () => {
    // These are the twelve files the inventory lock content-hashes: risk
    // scoring, danger-sign routing, the protocol engine, RBAC, MFA, residency,
    // channel modes. An automated edit here is the one that could change what
    // the platform does in an emergency.
    expect(GUARDED_FILES.length).toBeGreaterThanOrEqual(12);
    for (const file of GUARDED_FILES) {
      expect(forbidden(file), `${file} must be untouchable`).toBe(true);
    }
  });

  it.each([
    ["src/server/db/schema.ts", "the single source of truth for every table"],
    ["inventory.lock.json", "the declaration that nothing changed silently"],
    ["package.json", "a dependency range is a decision; the lockfile is the repair"],
    ["drizzle/0000_init.sql", "a generated migration against a live database"],
    [".github/workflows/ci.yml", "the gate itself"],
    ["docs/SECURITY.md", "a security claim is not something a script may edit"],
    ["launch-audit/defects.md", "the audit record"],
  ])("refuses %s — %s", (path) => {
    expect(forbidden(path)).toBe(true);
  });

  it("does not refuse the ordinary code it is meant to format", () => {
    for (const path of [
      "src/server/ai/agents/health.ts",
      "src/client/components/shell/Nav.tsx",
      "tests/core.test.ts",
      "package-lock.json",
    ]) {
      expect(forbidden(path), `${path} should be repairable`).toBe(false);
    }
  });

  it("guards by prefix as well as by name, so a new file in a guarded tree is covered", () => {
    expect(UNTOUCHABLE_PREFIXES).toContain("drizzle/");
    expect(UNTOUCHABLE_PREFIXES).toContain(".github/workflows/");
    expect(forbidden("drizzle/0001_something_new.sql")).toBe(true);
    expect(forbidden(".github/workflows/a-new-one.yml")).toBe(true);
  });

  it("keeps the untouchable list and the lock's guarded list in step", () => {
    // If the lock starts guarding a new file, the fixer must inherit it.
    for (const file of GUARDED_FILES) expect(UNTOUCHABLE).toContain(file);
  });
});

describe("the diff a repair may never produce", () => {
  // Mirrors the engine: a suppression is itself a comment, so those rules read
  // the whole line, while the `any` rule reads only what is outside one.
  const matches = (line: string): string[] =>
    FORBIDDEN_IN_ADDED_LINES.filter((rule) =>
      rule.pattern.test(rule.inCodeOnly === true ? stripComments(line) : line),
    ).map((rule) => rule.id);

  it.each([
    ["a type escape hatch", "const row: any = await db.select();", "any"],
    ["a cast to any", "return (payload as any).value;", "any"],
    ["a generic any", "const cache = new Map<string, any>();", "any"],
    ["an any array", "const rows: any[] = [];", "any"],
    ["a type-checker suppression", "// @ts-ignore", "ts-ignore"],
    ["an expected-error suppression", "// @ts-expect-error wrong shape", "ts-expect-error"],
    ["a lint suppression", "/* eslint-disable @typescript-eslint/no-explicit-any */", "eslint-disable"],
    ["a skipped test", "it.skip('escalates a danger sign', async () => {", "skipped-test"],
    ["a skipped suite", "describe.skip('danger signs', () => {", "skipped-test"],
    ["an xit", "xit('still escalates', () => {});", "skipped-test"],
    ["a focused test", "it.only('this one', () => {});", "focused-test"],
    ["a disabled build check", "  typescript: { ignoreBuildErrors: true },", "disabled-check"],
    ["a disabled lint build", "  eslint: { ignoreDuringBuilds: true },", "disabled-check"],
    ["a bypassed hook", "git commit --no-verify -m 'fix'", "disabled-check"],
  ])("reverts a repair that adds %s", (_label, line, expected) => {
    expect(matches(line), `"${line}" should trip ${expected}`).toContain(expected);
  });

  it.each([
    "import { readFileSync } from 'node:fs';",
    "const severity = scoreDangerSigns(signs);",
    "export function escalate(caseId: string): Promise<void> {",
    "  // Escalate if any danger sign is present",
    // Real lines from this repository. A pattern that reads prose as a type
    // annotation reverts honest repairs, so these are regression cases.
    "   * Deliberately strict: any real signal at all \u2014 a danger sign, a protocol",
    " *   same as any path that does not exist. An attacker learns nothing.",
    "const company = organisations.find((o) => o.id === id);",
    "it('escalates a danger sign', async () => {",
    '    "lint-staged": "^15.2.0",',
  ])("leaves ordinary code alone: %s", (line) => {
    expect(matches(line)).toEqual([]);
  });

  it("states why each refusal exists, so a reverted repair explains itself", () => {
    for (const rule of FORBIDDEN_IN_ADDED_LINES) {
      expect(rule.why.length, `${rule.id} needs a reason`).toBeGreaterThan(10);
    }
  });
});

describe("a passing gate still says how much passed", () => {
  it("carries the suite totals into the report", () => {
    /*
     * "Tests passed" cannot distinguish a full suite from a suite that silently
     * stopped collecting files — which is the failure the inventory lock exists
     * to catch, and the engine should not be blind to it either.
     */
    expect(measurement("  Test Files  102 passed (102)\n       Tests  2050 passed (2050)")).toBe(
      "2050 tests in 102 files",
    );
  });

  it("carries the inventory summary too", () => {
    expect(measurement("inventory unchanged \u2014 69 tables, 128 routes")).toBe("69 tables, 128 routes");
  });

  it("says nothing when there is nothing to say", () => {
    expect(measurement("Build succeeded")).toBeNull();
  });

  it("reads the totals through the colour codes the runner emits", () => {
    /*
     * The real reason the first clean run reported "Tests | passed" with no
     * count on a suite of two thousand. `CI=1` makes vitest force colour on and
     * `FORCE_COLOR=0` does not override it, so the summary arrives wrapped in
     * escape sequences and the literal text is not a substring at all.
     */
    const coloured =
      "\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m102 passed\u001b[39m\u001b[22m\u001b[90m (102)\u001b[39m\n" +
      "\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m2050 passed\u001b[39m\u001b[22m\u001b[90m (2050)\u001b[39m";
    expect(measurement(coloured), "unstripped output must not parse by accident").toBeNull();
    expect(measurement(stripAnsi(coloured))).toBe("2050 tests in 102 files");
  });

  it("strips the codes before an excerpt reaches a GitHub issue", () => {
    // The same defect made every quoted failure unreadable in the tracking
    // issue, which is the one place a person goes to read it.
    expect(stripAnsi("\u001b[31mFAIL\u001b[39m tests/thing.test.ts")).toBe("FAIL tests/thing.test.ts");
    const engine = readFileSync(new URL("../scripts/autofix.mjs", import.meta.url), "utf8");
    expect(engine).toMatch(/output: stripAnsi\(stdout\)/);
    expect(engine).toMatch(/output: stripAnsi\(output\)/);
  });

  it("states the commit and whether the tree was dirty", () => {
    // The engine's own first run was started mid-edit, so its lock gate
    // reported a drift the test gate no longer saw. A report that can be
    // internally inconsistent has to say so.
    const engine = readFileSync(new URL("../scripts/autofix.mjs", import.meta.url), "utf8");
    expect(engine).toContain("treeCleanAtStart");
    expect(engine).toContain("gates may have seen different trees");
  });
});

describe("the automation around the engine", () => {
  const text = (): string => readFileSync(new URL("../.github/workflows/autofix.yml", import.meta.url), "utf8");

  /**
   * Just the triggers.
   *
   * Scanning the whole file was the first version of this test, and it failed:
   * the workflow explains in a comment *why* it does not use
   * `pull_request_target`, and the comment tripped the assertion. Deleting the
   * explanation to satisfy a test would have been the wrong repair — the
   * explanation is the most useful thing in the file.
   */
  const triggers = (): string => {
    const content = text();
    const start = content.indexOf("\non:");
    expect(start, "the workflow must declare triggers").toBeGreaterThan(-1);
    const rest = content.slice(start + 1);
    // Up to the next top-level key.
    const end = rest.search(/\n(?=[a-z])/g) === -1 ? rest.length : rest.indexOf("\npermissions:");
    return rest.slice(0, end === -1 ? rest.length : end);
  };

  it("never runs on an untrusted pull request with write access", () => {
    /*
     * This is the hole that turns a helpful fixer into a supply-chain
     * compromise: `pull_request_target` runs the *base* workflow with the
     * *fork's* code and the repository's secrets, so anyone who can open a pull
     * request can run commands with write permissions. The engine is triggered
     * on a schedule and by hand only.
     */
    expect(triggers()).not.toContain("pull_request_target");
    expect(triggers()).not.toContain("workflow_run");
    expect(triggers()).not.toContain("pull_request");
    // And it must fire on something, or it is decoration.
    expect(triggers()).toMatch(/schedule:/);
  });

  it("opens a pull request rather than pushing to the default branch", () => {
    const content = text();
    expect(triggers()).toMatch(/schedule:|workflow_dispatch:/);
    // A repair is a proposal. Nothing reaches the default branch unreviewed.
    expect(content).not.toMatch(/--auto\b|auto_merge|automerge/);
  });

  it("asks for no more permission than it uses", () => {
    const content = text();
    expect(content).toContain("permissions:");
    expect(content).not.toMatch(/permissions:\s*write-all/);
  });
});
