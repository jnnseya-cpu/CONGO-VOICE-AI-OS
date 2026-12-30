import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BRIEF_CHANNELS, CHANNEL_REGISTRY, planChannels } from "@server/ai/trends/channels";
import { INERT_STATE, TRENDS_CONFIG, TRENDS_DEFAULTS, resolveState } from "@server/ai/trends/invisibility";
import { schema } from "@server/db/client";

/**
 * The platform cannot write to a page a citizen reads. Not "does not" — cannot.
 *
 * This file used to test how a write to a published page was applied, how it
 * recovered from a crash that committed on one side, how it detected an editor's
 * concurrent edit, and how it rolled back. All of that worked, and all of it has
 * been deleted: the programme chose to remove the capability rather than keep it
 * behind a switch that defaulted to off.
 *
 * The reasoning is worth keeping where the code was. A silent change to a
 * published page is the one way an invisible subsystem becomes visible to every
 * citizen at once, `/urgence` among them, and the page somebody reaches at three
 * in the morning about a convulsing child is not a surface to optimise. Switched
 * off, that capability is a configuration a later operator can reverse without
 * ever learning why it was off. Deleted, it is a fact about the code.
 *
 * So these tests assert an absence, which is the harder thing to keep true. An
 * absence has no behaviour to exercise: it can only be checked by looking for
 * the machinery and failing when it reappears.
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

describe("no channel that publishes is available", () => {
  it("refuses every channel that would reach a citizen", () => {
    /*
     * `seo` and `owned_placement` were the two available channels, and the two
     * the specification's own release gate leaned on, precisely because the
     * platform owns those pages and a change to them is reversible. Reversible
     * is not the same as harmless when the reader is looking for an emergency
     * instruction.
     */
    for (const channel of ["seo", "owned_placement", "lifecycle", "paid"] as const) {
      const entry = CHANNEL_REGISTRY.find((c) => c.channel === channel);
      expect(entry, `${channel} must be registered`).toBeDefined();
      expect(entry!.availability, `${channel} must be refused by policy`).toBe("refused_by_policy");
    }
  });

  it("leaves no channel marked available at all", () => {
    const available = CHANNEL_REGISTRY.filter((c) => c.availability === "available").map((c) => c.channel);
    expect(
      available,
      `a channel marked available can execute: ${available.join(", ")}`,
    ).toEqual([]);
  });

  it("keeps every channel of the contract registered, refused rather than absent", () => {
    // A channel that is present and refused states a policy. One that is simply
    // missing from the registry states nothing, and a brief naming it would
    // fall through a gap rather than be refused.
    for (const channel of BRIEF_CHANNELS) {
      expect(CHANNEL_REGISTRY.some((c) => c.channel === channel), `${channel} unregistered`).toBe(true);
    }
  });

  it("produces no draft for a refused channel, because a draft implies an intention to send", () => {
    const plan = planChannels(["seo", "owned_placement", "paid", "organic_social"]);
    expect(plan.live).toEqual([]);
    expect(plan.draftOnly).toEqual(["organic_social"]);
    expect(plan.refused.map((r) => r.channel).sort()).toEqual(["owned_placement", "paid", "seo"]);
  });
});

describe("the machinery that applied a change is gone", () => {
  it("has no module that executes, reconciles or rolls back a patch", () => {
    const offenders = filesUnder("src/server/ai/trends", /\.ts$/).filter((file) =>
      /executePatch|rollbackPatch|applyPatch|SurfaceAdapter/.test(readFileSync(file, "utf8")),
    );
    expect(
      offenders.map((f) => f.slice(root.length)),
      "the public-write path was deleted; this is it coming back",
    ).toEqual([]);
  });

  it("declares no live action kind", () => {
    /*
     * Comments stripped first. The file explains what was removed and names the
     * removed constants in doing so, which is the most useful paragraph in it —
     * the third time in this codebase that a rule reading prose as code would
     * have been satisfied by deleting an explanation.
     */
    const code = read("src/server/ai/trends/channels.ts")
      .split("\n")
      .map((line) => line.replace(/\/\*.*?\*\//g, " ").replace(/\/\/.*$/, " ").replace(/^\s*\*.*$/, " "))
      .join("\n");
    // Live kinds were `seo_metadata_patch` and `owned_content_patch`. A draft is
    // the whole output of this engine now.
    expect(code).not.toMatch(/LIVE_ACTION_KINDS/);
    expect(code).not.toMatch(/seo_metadata_patch|owned_content_patch/);
    expect(code).toContain("DRAFT_ACTION_KINDS");
  });

  it("keeps no outbox table for writes that can no longer happen", () => {
    // An unused table with a state machine in its column comments is an
    // invitation: the next reader finds a well-built outbox and wires to it.
    expect("briefActions" in schema, "brief_actions must be dropped, not left empty").toBe(false);
    expect(read("src/server/db/schema.ts")).not.toMatch(/pgTable\(\s*\n?\s*"brief_actions"/);
  });
});

describe("the switch is gone with the capability", () => {
  it("no longer offers a public-write configuration key", () => {
    /*
     * A switch that gates nothing is worse than no switch: it advertises that
     * the capability exists somewhere and invites somebody to find it.
     */
    expect(Object.keys(TRENDS_CONFIG)).toEqual(["enabled", "influenceAgents"]);
    expect(Object.values(TRENDS_CONFIG)).not.toContain("trends.allow_public_writes");
    expect(Object.keys(TRENDS_DEFAULTS)).not.toContain("trends.allow_public_writes");
  });

  it("carries no public-write field in the runtime state", () => {
    expect(INERT_STATE).toEqual({ enabled: false, influenceAgents: false });
    const enabled = resolveState({ [TRENDS_CONFIG.enabled]: true, [TRENDS_CONFIG.influenceAgents]: true });
    expect(enabled).toEqual({ enabled: true, influenceAgents: true });
    expect("allowPublicWrites" in enabled).toBe(false);
  });

  it("cannot be re-enabled by setting the old key", () => {
    // Somebody restoring the key from an old runbook must get nothing, not a
    // dormant capability.
    const state = resolveState({ [TRENDS_CONFIG.enabled]: true, "trends.allow_public_writes": true });
    expect(state).toEqual({ enabled: true, influenceAgents: false });
  });
});
