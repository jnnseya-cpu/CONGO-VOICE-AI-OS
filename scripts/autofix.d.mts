/**
 * Types for the automated repair engine.
 *
 * The engine is plain ESM so it runs with no build step, in CI and in a test
 * alike. This file gives it a checked shape, so the tests that assert its
 * refusals are as strictly typed as the rest of the codebase.
 */

export interface ForbiddenRule {
  id: string;
  pattern: RegExp;
  /** True when the rule must be tested against the line with comments removed. */
  inCodeOnly?: boolean;
  why: string;
}

export interface Gate {
  id: string;
  label: string;
  command: string[];
  /** null means a failure of this gate may never be repaired automatically. */
  repair: { command: string[]; describes: string } | null;
  diagnosis: string;
}

export declare const GATES: Gate[];
export declare const FORBIDDEN_IN_ADDED_LINES: ForbiddenRule[];
export declare const UNTOUCHABLE: string[];
export declare const UNTOUCHABLE_PREFIXES: string[];
export declare function forbidden(path: string): boolean;
export declare function stripComments(line: string): string;

/** The one line of a passing gate's output worth keeping (test totals, lock summary). */
export declare function measurement(output: string): string | null;

/** Terminal colour codes removed, so a summary line and an excerpt are both readable. */
export declare function stripAnsi(text: string): string;
