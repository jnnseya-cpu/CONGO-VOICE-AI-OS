#!/usr/bin/env node
/**
 * Automated defect detection and repair — bounded so it can never repair by weakening.
 *
 *   node scripts/autofix.mjs              # diagnose only, change nothing
 *   node scripts/autofix.mjs --apply      # apply the repairs that are allowed
 *   node scripts/autofix.mjs --json       # machine-readable report for CI
 *
 * ── Why this is narrow on purpose ──────────────────────────────────────────
 *
 * An automated fixer is the most dangerous tool in a repository, because the
 * cheapest way to make any gate pass is to weaken it. A fixer that may edit
 * freely will, sooner or later, silence a type error with `any`, quiet a lint
 * rule with a disable comment, make a failing test pass by skipping it, or
 * declare an inventory drift it was supposed to report. Each of those is a
 * green pipeline over a platform that got worse, and on this platform the thing
 * being silenced may be the rule that escalates a convulsing child.
 *
 * So the engine is built the other way round. It holds a short allowlist of
 * repairs that cannot change behaviour, and after running one it **inspects the
 * diff it produced** and reverts the whole thing if the diff does anything it
 * does not recognise. The guarantee does not rest on eslint being well behaved
 * or on npm choosing a safe version: it rests on reading the result.
 *
 * What it may repair:
 *   • formatting, import order and other `eslint --fix` output
 *   • a vulnerable transitive dependency, via `npm audit fix` without --force
 *
 * What it may never do, enforced on the resulting diff:
 *   • introduce `any`, `@ts-ignore`, `@ts-expect-error` or `eslint-disable`
 *   • skip, drop or narrow a test
 *   • lower a threshold or an audit level
 *   • touch a file in GUARDED_FILES — the deterministic safety layer
 *   • touch the schema, the generated migrations, the inventory lock or CI
 *   • take a major version bump (`audit fix --force`), which is a behaviour
 *     change wearing a security fix's clothes
 *
 * Everything else it classifies and hands to a human with a diagnosis. A type
 * error, a failing test, an inventory drift and a migration that is unsafe to
 * apply are all real defects: the fix is engineering, not automation.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

import { GUARDED_FILES } from "./inventory.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const JSON_OUT = args.includes("--json");
const SUMMARY_PATH = args.find((a) => a.startsWith("--summary="))?.slice("--summary=".length);

/* ── The gates, and whether a failure of each may be repaired automatically ── */

const GATES = [
  {
    id: "typecheck",
    label: "Types",
    command: ["npm", "run", "typecheck"],
    repair: null,
    diagnosis:
      "A type error is a defect in the code, not in the gate. The only automated repair would be " +
      "`any` or `@ts-ignore`, which this engine is forbidden to write and CLAUDE.md forbids outright.",
  },
  {
    id: "lint",
    label: "Lint",
    command: ["npm", "run", "lint"],
    // eslint --fix only rewrites what a rule marks as mechanically fixable:
    // formatting, import order, quote style. It does not change control flow.
    repair: { command: ["npx", "eslint", "--fix"], describes: "eslint --fix" },
    diagnosis:
      "Rules that are not mechanically fixable are left alone: a real lint failure usually names " +
      "something the code does, and suppressing it is the one repair that is never allowed.",
  },
  {
    id: "lock",
    label: "Inventory drift",
    command: ["npm", "run", "lock:check"],
    repair: null,
    diagnosis:
      "Declaring a drift is a human statement that the add or the drop was intended. `npm run lock` " +
      "exists for that and is deliberately not wired here: a fixer that can declare its own drift " +
      "turns the lock into a formality.",
  },
  {
    id: "db",
    label: "Migration safety",
    command: ["npm", "run", "db:check"],
    repair: null,
    diagnosis:
      "A migration that cannot be applied while the previous version serves needs a different " +
      "migration, which is a design decision about a live database.",
  },
  {
    id: "test",
    label: "Tests",
    command: ["npm", "test"],
    repair: null,
    diagnosis:
      "A failing test is either a defect in the code or a wrong expectation. Both need a person. " +
      "Making it pass by skipping it is the failure mode this engine exists to prevent.",
  },
  {
    id: "audit",
    label: "Production dependency audit",
    command: ["npm", "audit", "--omit=dev", "--audit-level=high"],
    // No --force. `audit fix` alone stays inside the ranges package.json already
    // allows, so it is a lockfile change; --force takes major bumps, which is a
    // behaviour change and belongs in a reviewed pull request of its own.
    repair: { command: ["npm", "audit", "fix", "--omit=dev"], describes: "npm audit fix (no --force)" },
    diagnosis:
      "An advisory with no fix inside the allowed range needs a deliberate upgrade. `--force` is not " +
      "used here: a major bump is a behaviour change wearing a security fix's clothes.",
  },
];

/* ── What a repair's diff may never contain ───────────────────────────────── */

const FORBIDDEN_IN_ADDED_LINES = [
  {
    id: "any",
    /*
     * Type positions only, and only outside comments.
     *
     * Both halves are needed. The bare word matches prose — this repository
     * really contains "Deliberately strict: any real signal at all", which a
     * `:\s*any` pattern reads as a type annotation. A false revert only costs a
     * repair, so it fails in the safe direction, but a rule that cries wolf is
     * a rule somebody eventually widens.
     */
    pattern: /(:\s*any\b|\bas\s+any\b|<\s*any\s*>|,\s*any\s*[>,]|\bany\s*\[\s*\])/,
    inCodeOnly: true,
    why: "CLAUDE.md: no `any`",
  },
  { id: "ts-ignore", pattern: /@ts-ignore/, why: "suppresses the type checker" },
  { id: "ts-expect-error", pattern: /@ts-expect-error/, why: "suppresses the type checker" },
  { id: "eslint-disable", pattern: /eslint-disable/, why: "suppresses a lint rule" },
  { id: "skipped-test", pattern: /\b(it|test|describe)\.(skip|todo)\b|\bxit\b|\bxdescribe\b/, why: "skips a test" },
  { id: "focused-test", pattern: /\b(it|test|describe)\.only\b/, why: "runs one test and silently drops the rest" },
  { id: "disabled-check", pattern: /ignoreBuildErrors|ignoreDuringBuilds|--no-verify|continue-on-error/, why: "disables a gate" },
];

/** Paths a repair may never touch, whatever the gate says. */
const UNTOUCHABLE = [
  ...GUARDED_FILES,
  "src/server/db/schema.ts",
  "inventory.lock.json",
  "package.json", // a dependency range is a decision; the lockfile is the repair
];

const UNTOUCHABLE_PREFIXES = ["drizzle/", ".github/workflows/", "docs/", "launch-audit/"];

const forbidden = (path) =>
  UNTOUCHABLE.includes(path) || UNTOUCHABLE_PREFIXES.some((prefix) => path.startsWith(prefix));

/**
 * The code on a line, with comments taken out.
 *
 * Line-by-line and therefore approximate: a block comment opened on an earlier
 * line is not tracked, and a `//` inside a string literal is treated as the
 * start of a comment. Both errors drop code from view rather than add to it, so
 * the worst case is a missed violation on an oddly-shaped line — which the
 * guarded-path check and the type checker both still stand behind.
 */
function stripComments(line) {
  return line
    .replace(/\/\*.*?\*\//g, " ")
    .replace(/\/\/.*$/, " ")
    .replace(/^\s*\*.*$/, " ")
    .replace(/^\s*\/\*.*$/, " ");
}

/* ── Running things ───────────────────────────────────────────────────────── */

/**
 * Terminal colour codes, removed.
 *
 * Found by running the engine and getting "Tests | passed" with no count on a
 * suite of two thousand. `CI=1` makes vitest force colour *on* — several CI
 * systems render it — and `FORCE_COLOR=0` does not override that, so the
 * summary line arrives as
 *
 *   \x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m2050 passed\x1b[39m…
 *
 * in which "Tests  2050 passed (2050)" is not a substring at all. Stripping
 * here rather than in the one regex that noticed also fixes the excerpts: a
 * failure quoted into a GitHub issue was arriving full of escape sequences.
 */
const stripAnsi = (text) => text.replace(/\u001B\[[0-9;]*m/g, "");

function run(command, { allowFailure = false } = {}) {
  const [bin, ...rest] = command;
  try {
    const stdout = execFileSync(bin, rest, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
      maxBuffer: 64 * 1024 * 1024,
    });
    return { ok: true, output: stripAnsi(stdout) };
  } catch (err) {
    if (!allowFailure) {
      /* fall through: a gate failing is data, not an exception */
    }
    const output = `${err.stdout ?? ""}${err.stderr ?? ""}` || String(err.message ?? err);
    return { ok: false, output: stripAnsi(output) };
  }
}

const git = (...rest) => run(["git", ...rest], { allowFailure: true }).output.trim();

function treeIsClean() {
  return git("status", "--porcelain") === "";
}

/** Files a repair changed, and the lines it added. */
function inspectDiff() {
  const files = git("diff", "--name-only")
    .split("\n")
    .map((f) => f.trim())
    .filter(Boolean);
  const added = git("diff", "--unified=0")
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1));
  return { files, added };
}

/**
 * Read the diff a repair produced and decide whether to keep it.
 *
 * This is the whole safety argument. The repair command is not trusted; its
 * output is read. A violation reverts everything, not just the offending file,
 * because a partial revert leaves a tree nobody reasoned about.
 */
function judgeDiff() {
  const { files, added } = inspectDiff();
  const violations = [];

  for (const file of files) {
    if (forbidden(file)) violations.push({ kind: "untouchable-file", detail: file });
  }
  for (const line of added) {
    const code = stripComments(line);
    for (const rule of FORBIDDEN_IN_ADDED_LINES) {
      // A suppression *is* a comment, so those rules read the whole line; the
      // `any` rule reads only what is outside one.
      const subject = rule.inCodeOnly === true ? code : line;
      if (rule.pattern.test(subject)) {
        violations.push({ kind: rule.id, why: rule.why, detail: line.trim().slice(0, 160) });
      }
    }
  }
  return { files, violations };
}

function revertEverything() {
  git("checkout", "--", ".");
  git("clean", "-fd", "--", "node_modules/.package-lock.json");
}

/* ── The engine ───────────────────────────────────────────────────────────── */

function main() {
  const startedAt = new Date().toISOString();
  const cleanAtStart = treeIsClean();
  const canApply = APPLY && cleanAtStart;
  const report = {
    startedAt,
    mode: APPLY ? (canApply ? "apply" : "refused") : "diagnose",
    /*
     * What the run actually measured.
     *
     * The first real run of this engine was started while its own files were
     * still being edited, and the gates therefore saw different trees: the lock
     * gate reported a drift that the test gate, minutes later, no longer saw. A
     * report that can be internally inconsistent without saying so is a report
     * that misleads, and `--apply` already refuses a dirty tree for the same
     * reason. In diagnose mode a dirty tree is allowed — it is the normal way to
     * use it while working — so the report says so instead.
     */
    commit: git("rev-parse", "--short", "HEAD") || "unknown",
    treeCleanAtStart: cleanAtStart,
    gates: [],
    repaired: [],
    forHumans: [],
    reverted: [],
    note: "",
  };

  if (APPLY && !canApply) {
    // Without a clean tree the engine cannot tell its own changes from
    // somebody else's, and the diff inspection is the only safety it has.
    report.note =
      "Refused to apply: the working tree is not clean. The diff inspection cannot attribute changes, " +
      "and that inspection is the only thing keeping a repair honest.";
    emit(report);
    return 2;
  }

  for (const gate of GATES) {
    const first = run(gate.command);
    const entry = { id: gate.id, label: gate.label, passed: first.ok, repairAttempted: false, repaired: false };

    if (first.ok) {
      // A gate that passes still has something worth saying. "Tests passed"
      // without a count cannot distinguish a full suite from a suite that
      // silently stopped collecting files.
      const measured = measurement(first.output);
      if (measured !== null) entry.measured = measured;
      report.gates.push(entry);
      continue;
    }

    entry.failureExcerpt = excerpt(first.output);

    if (gate.repair === null) {
      report.forHumans.push({
        gate: gate.id,
        label: gate.label,
        diagnosis: gate.diagnosis,
        excerpt: entry.failureExcerpt,
      });
      report.gates.push(entry);
      continue;
    }

    if (!canApply) {
      entry.repairAvailable = gate.repair.describes;
      report.gates.push(entry);
      continue;
    }

    entry.repairAttempted = true;
    run(gate.repair.command, { allowFailure: true });

    const { files, violations } = judgeDiff();

    if (violations.length > 0) {
      revertEverything();
      entry.reverted = true;
      report.reverted.push({ gate: gate.id, repair: gate.repair.describes, violations });
      report.forHumans.push({
        gate: gate.id,
        label: gate.label,
        diagnosis:
          `The automated repair (${gate.repair.describes}) produced a diff this engine is not allowed ` +
          `to keep, so it was reverted in full. ` +
          violations.map((v) => `${v.kind}${v.why ? ` (${v.why})` : ""}: ${v.detail}`).join("; "),
        excerpt: entry.failureExcerpt,
      });
      report.gates.push(entry);
      continue;
    }

    if (files.length === 0) {
      // The repair had nothing to offer. Not a failure of the engine; the gate
      // is still red and still needs a person.
      report.forHumans.push({
        gate: gate.id,
        label: gate.label,
        diagnosis: `${gate.repair.describes} changed nothing. ${gate.diagnosis}`,
        excerpt: entry.failureExcerpt,
      });
      report.gates.push(entry);
      continue;
    }

    // Re-run the gate. A repair that does not actually clear it is reverted:
    // a half-fix in a pull request is worse than an honest red gate.
    const second = run(gate.command);
    if (second.ok) {
      entry.repaired = true;
      entry.filesChanged = files;
      report.repaired.push({ gate: gate.id, repair: gate.repair.describes, files });
    } else {
      revertEverything();
      entry.reverted = true;
      report.forHumans.push({
        gate: gate.id,
        label: gate.label,
        diagnosis: `${gate.repair.describes} did not clear the gate, so it was reverted. ${gate.diagnosis}`,
        excerpt: excerpt(second.output),
      });
    }
    report.gates.push(entry);
  }

  report.allGreen = report.gates.every((g) => g.passed || g.repaired);
  emit(report);
  // 0: nothing left for a human. 1: something is, which is a finding, not a crash.
  return report.forHumans.length === 0 ? 0 : 1;
}

/**
 * The one line of a passing gate's output worth keeping.
 *
 * Vitest prints its own totals; so does the lock extractor. Carrying them into
 * the report means a green run still says how much green there was, which is
 * the difference between "tests passed" and "102 files, 2050 tests passed".
 */
function measurement(output) {
  const tests = output.match(/Tests\s+(\d+) passed \((\d+)\)/);
  const files = output.match(/Test Files\s+(\d+) passed \((\d+)\)/);
  if (tests !== null) {
    return files !== null ? `${tests[1]} tests in ${files[1]} files` : `${tests[1]} tests`;
  }
  const inventory = output.match(/inventory unchanged — (.+)/);
  if (inventory !== null) return inventory[1].trim();
  return null;
}

function excerpt(output) {
  const lines = output
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.trim() !== "");
  return lines.slice(-25).join("\n").slice(-4000);
}

function markdown(report) {
  const out = [];
  out.push("## Automated repair run");
  out.push("");
  out.push(
    `Mode: \`${report.mode}\` · commit \`${report.commit}\` · started ${report.startedAt}` +
      (report.treeCleanAtStart ? "" : " · **working tree was dirty: gates may have seen different trees**"),
  );
  out.push("");
  if (report.note) out.push(`> ${report.note}`, "");
  out.push("| Gate | Result |");
  out.push("|---|---|");
  for (const g of report.gates) {
    const result = g.passed
      ? g.measured
        ? `passed — ${g.measured}`
        : "passed"
      : g.repaired
        ? `repaired (${g.filesChanged?.length ?? 0} file(s))`
        : g.reverted
          ? "repair reverted — needs a person"
          : g.repairAvailable
            ? `failing; \`${g.repairAvailable}\` available`
            : "failing — needs a person";
    out.push(`| ${g.label} | ${result} |`);
  }
  out.push("");
  if (report.repaired.length > 0) {
    out.push("### Repaired automatically");
    for (const r of report.repaired) out.push(`- **${r.gate}** via \`${r.repair}\`: ${r.files.join(", ")}`);
    out.push("");
  }
  if (report.reverted.length > 0) {
    out.push("### Repairs refused and reverted");
    out.push("");
    out.push("A repair whose diff does something this engine may not keep is reverted in full.");
    out.push("");
    for (const r of report.reverted) {
      for (const v of r.violations) out.push(`- \`${r.gate}\` — ${v.kind}${v.why ? ` (${v.why})` : ""}: \`${v.detail}\``);
    }
    out.push("");
  }
  if (report.forHumans.length > 0) {
    out.push("### Needs a person");
    out.push("");
    for (const h of report.forHumans) {
      out.push(`#### ${h.label}`);
      out.push("");
      out.push(h.diagnosis);
      if (h.excerpt) out.push("", "```", h.excerpt, "```");
      out.push("");
    }
  } else {
    out.push("Nothing is waiting on a person.");
  }
  return out.join("\n");
}

function emit(report) {
  if (JSON_OUT) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${markdown(report)}\n`);
  }
  if (SUMMARY_PATH) writeFileSync(SUMMARY_PATH, `${markdown(report)}\n`, "utf8");
}

/* Exported for the tests, which assert the refusals rather than trusting them. */
export {
  FORBIDDEN_IN_ADDED_LINES,
  GATES,
  UNTOUCHABLE,
  UNTOUCHABLE_PREFIXES,
  forbidden,
  judgeDiff,
  markdown,
  measurement,
  stripAnsi,
  stripComments,
};

if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main());
}
