import { describe, expect, it } from "vitest";

import {
  MIN_COHORT,
  OutcomeLedger,
  UNOBSERVABLE_OUTCOMES,
  recommend,
  reportCaveatFr,
} from "@server/ai/trends/measurement";

/**
 * What the engine is allowed to claim about its own effect.
 *
 * These cases used to live in tests/trends-write-safety.test.ts, beside the
 * tests for applying a change to a published page. That machinery has been
 * deleted — the programme removed the public-write capability rather than
 * leaving it switched off — but measurement outlived it, because the honesty
 * rules it encodes are about reporting, not writing: a rate that is withheld
 * below the cohort floor, a duplicate that cannot inflate a denominator, a
 * result labelled observational every single time it is shown, and the list of
 * outcomes this platform cannot observe at all so that nobody reports them.
 */

describe("measurement says what it cannot know", () => {
  it("returns no rate at all below the cohort floor", () => {
    const ledger = new OutcomeLedger();
    for (let i = 0; i < 5; i += 1) {
      ledger.record({
        outcomeRef: `e${i}`,
        kind: "eligible",
        name: "interaction_eligible",
        occurredAt: new Date(),
      });
    }
    const report = ledger.report({ conversionName: "escalation_acknowledged" });
    expect(report.rate).toBeNull();
    expect(report.sampleStatusFr).toContain("Preuve insuffisante");
    expect(recommend(report)).toBe("continue_observing");
  });

  it("uses the same sufficiency floor as the service objectives", () => {
    // One rule, so the two cannot drift apart.
    expect(MIN_COHORT).toBe(30);
  });

  it("rejects a duplicate outcome rather than inflating the denominator", () => {
    const ledger = new OutcomeLedger();
    const event = {
      outcomeRef: "o1",
      kind: "conversion" as const,
      name: "escalation_acknowledged",
      occurredAt: new Date(),
    };
    expect(ledger.record(event)).toBe(true);
    expect(ledger.record(event)).toBe(false);
    expect(ledger.size).toBe(1);
  });

  it("labels an uncontrolled result observational every time it is shown", () => {
    const ledger = new OutcomeLedger();
    for (let i = 0; i < 40; i += 1) {
      ledger.record({
        outcomeRef: `e${i}`,
        kind: "eligible",
        name: "interaction_eligible",
        occurredAt: new Date(),
      });
    }
    for (let i = 0; i < 6; i += 1) {
      ledger.record({
        outcomeRef: `c${i}`,
        kind: "conversion",
        name: "escalation_acknowledged",
        occurredAt: new Date(),
      });
    }
    const report = ledger.report({ conversionName: "escalation_acknowledged" });
    expect(report.rate).toBeCloseTo(0.15, 10);
    expect(report.observational).toBe(true);
    expect(reportCaveatFr(report)).toContain("observationnel");
  });

  it("recommends a rollback on any guardrail breach, whatever the rate", () => {
    const ledger = new OutcomeLedger();
    for (let i = 0; i < 40; i += 1) {
      ledger.record({
        outcomeRef: `e${i}`,
        kind: "eligible",
        name: "interaction_eligible",
        occurredAt: new Date(),
      });
    }
    ledger.record({
      outcomeRef: "g1",
      kind: "guardrail",
      name: "escalade_non_aboutie",
      occurredAt: new Date(),
    });
    expect(recommend(ledger.report({ conversionName: "escalation_acknowledged" }))).toBe(
      "roll_back",
    );
  });

  it("names what the platform cannot observe, so nobody reports it", () => {
    expect(Object.keys(UNOBSERVABLE_OUTCOMES)).toContain("clinical_outcome");
    expect(UNOBSERVABLE_OUTCOMES.clinical_outcome).toContain("ne l'observe pas");
  });
});
