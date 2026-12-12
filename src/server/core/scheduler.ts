/**
 * Scheduler — the platform's heartbeat.
 *
 * One entry point, `runScheduler()`, executed by cron (POST /api/v1/workflow/run or
 * `npm run workflow:run`). It fires everything that is due and returns a summary:
 *
 *   1. due reminders (vaccination, antenatal, planting, revision, case follow-up)
 *   2. notifications deferred by quiet hours
 *   3. SLA breach sweep and blocked cases
 *   4. scheduled report definitions and expired report cleanup
 *   5. daily audit-chain integrity check
 *   6. ACU cap alerts
 *   7. data requests approaching their 30-day deadline
 *
 * Every step is independent: one failure never stops the others.
 */
import "server-only";
import { and, desc, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { getDb, schema } from "@server/db/client";
import { audit, verifyAuditChain } from "./audit";
import { syncCredentials } from "./credentials";
import { emitEvent } from "./events";
import { hasReminderConsent, notifyRole, notifyTemplate, sendDueNotifications } from "./notifications";
import { checkAcuCaps } from "./metering";
import { overdueDataRequests, sweepAbandonedUploads, sweepExpiredMedia } from "./privacy";
import { dailyReviewSample } from "@server/ai/agents/learning";
import { runTrendSweep } from "@server/ai/trends/sweep";
import { downgradedLanguages } from "@server/ai/language/gates";
import { canariesDue } from "./flags";
import { sloReport } from "./slo";
import { pruneIdentifierClaims } from "./identifiers";
import { pruneAuthAttempts } from "./lockout";
import { pruneRateLimitCounters } from "./rate-limit";
import { safeLog } from "./redact";
import { detectBlockedCases, detectSlaBreaches } from "@server/ai/agents/workflow";
import { expireReports, runDueReportDefinitions } from "@server/reports";
import {
  EXAM_LABELS,
  ancDueDates,
  nextSowWindow,
  revisionNudges,
  vaccinationDueDates,
} from "@server/db/reference/calendars";
import type { LanguageCode } from "@server/db/schema";

export type ScheduleKind = "vaccination" | "anc" | "planting" | "revision" | "follow_up" | "sla" | "report";

/** Reminder kinds that require the citizen to have granted the "reminders" purpose. */
const CITIZEN_REMINDERS: ScheduleKind[] = ["vaccination", "anc", "planting", "revision", "follow_up"];

const TEMPLATE_FOR_KIND: Record<ScheduleKind, string> = {
  vaccination: "reminder.vaccination",
  anc: "reminder.anc",
  planting: "reminder.planting",
  revision: "reminder.revision",
  follow_up: "followup.due",
  sla: "case.sla_breach",
  report: "report.ready",
};

/* ------------------------------------------------------------------------------------------
 * Creating schedules
 * ---------------------------------------------------------------------------------------- */

export interface ScheduleReminderInput {
  userId: string;
  kind: ScheduleKind;
  scheduledFor: Date;
  language?: LanguageCode;
  channel?: "in_app" | "sms" | "whatsapp" | "email";
  caseId?: string | null;
  payload?: Record<string, unknown>;
}

export async function scheduleReminder(input: ScheduleReminderInput) {
  const db = await getDb();
  const [row] = await db
    .insert(schema.schedules)
    .values({
      userId: input.userId,
      caseId: input.caseId ?? null,
      kind: input.kind,
      channel: input.channel ?? "sms",
      language: input.language ?? "fr",
      scheduledFor: input.scheduledFor,
      payload: input.payload ?? {},
    })
    .returning();
  return row;
}

/** DRC EPI calendar: one reminder per remaining dose for a child of known date of birth. */
export async function scheduleVaccinationReminders(
  userId: string,
  dateOfBirth: Date,
  opts: { childLabel?: string; language?: LanguageCode; channel?: "sms" | "whatsapp" | "in_app"; now?: Date } = {},
) {
  const now = opts.now ?? new Date();
  const created = [];
  for (const due of vaccinationDueDates(dateOfBirth, now)) {
    created.push(
      await scheduleReminder({
        userId,
        kind: "vaccination",
        scheduledFor: due.remindAt,
        language: opts.language,
        channel: opts.channel ?? "sms",
        payload: {
          doseKey: due.dose.key,
          vaccine: due.dose.label,
          antigens: due.dose.antigens,
          dueDate: due.dueAt.toISOString().slice(0, 10),
          childLabel: opts.childLabel ?? "Votre enfant",
        },
      }),
    );
  }
  await emitEvent({ type: "reminder.vaccination.scheduled", aggregateType: "user", aggregateId: userId, classification: "confidential", payload: { doses: created.length } });
  return created;
}

/** Antenatal contacts from the last menstrual period. Sensitive: lock-screen safe wording. */
export async function scheduleAncReminders(userId: string, lastMenstrualPeriod: Date, opts: { language?: LanguageCode; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const created = [];
  for (const c of ancDueDates(lastMenstrualPeriod, now)) {
    created.push(
      await scheduleReminder({
        userId,
        kind: "anc",
        scheduledFor: c.remindAt,
        language: opts.language,
        payload: { contact: c.contact.key, label: c.contact.label, dueDate: c.dueAt.toISOString().slice(0, 10) },
      }),
    );
  }
  await emitEvent({ type: "reminder.anc.scheduled", aggregateType: "user", aggregateId: userId, classification: "sensitive", payload: { contacts: created.length } });
  return created;
}

export async function schedulePlantingReminders(userId: string, province: string, crops: string[], opts: { language?: LanguageCode; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const created = [];
  for (const crop of crops) {
    const next = nextSowWindow(province, crop, now);
    if (!next) continue;
    created.push(
      await scheduleReminder({
        userId,
        kind: "planting",
        scheduledFor: next.remindAt,
        language: opts.language,
        payload: { crop, province, dueDate: next.opensAt.toISOString().slice(0, 10), window: next.label },
      }),
    );
  }
  return created;
}

export async function scheduleRevisionReminders(
  userId: string,
  examDate: Date,
  opts: { exam?: string; subject?: string; language?: LanguageCode; now?: Date } = {},
) {
  const now = opts.now ?? new Date();
  const created = [];
  for (const n of revisionNudges(examDate, now)) {
    created.push(
      await scheduleReminder({
        userId,
        kind: "revision",
        scheduledFor: n.remindAt,
        language: opts.language,
        payload: { daysLeft: n.daysLeft, exam: EXAM_LABELS[opts.exam ?? "none"] ?? opts.exam ?? "vos évaluations", subject: opts.subject ?? "vos matières principales" },
      }),
    );
  }
  return created;
}

/** Cancel pending reminders — used when consent is revoked or a citizen opts out. */
export async function cancelReminders(userId: string, kinds: ScheduleKind[] = CITIZEN_REMINDERS) {
  const db = await getDb();
  const cancelled = await db
    .update(schema.schedules)
    .set({ status: "cancelled" })
    .where(and(eq(schema.schedules.userId, userId), eq(schema.schedules.status, "scheduled"), inArray(schema.schedules.kind, kinds)))
    .returning();
  if (cancelled.length) {
    await emitEvent({ type: "reminder.cancelled", aggregateType: "user", aggregateId: userId, payload: { count: cancelled.length, kinds } });
  }
  return cancelled;
}

/* ------------------------------------------------------------------------------------------
 * Firing due schedules
 * ---------------------------------------------------------------------------------------- */

export interface FireResult {
  fired: number;
  cancelled: number;
  failed: number;
}

/**
 * Send every schedule that has come due. Consent is re-checked at send time, not at
 * scheduling time: a citizen who revoked consent yesterday receives nothing today.
 */
export async function fireDueSchedules(now = new Date(), limit = 200): Promise<FireResult> {
  const db = await getDb();
  const due = await db
    .select()
    .from(schema.schedules)
    .where(and(eq(schema.schedules.status, "scheduled"), lte(schema.schedules.scheduledFor, now)))
    .limit(limit);

  let fired = 0;
  let cancelled = 0;
  let failed = 0;
  for (const s of due) {
    const kind = s.kind as ScheduleKind;
    try {
      if (!s.userId) {
        await db.update(schema.schedules).set({ status: "cancelled", firedAt: now }).where(eq(schema.schedules.id, s.id));
        cancelled++;
        continue;
      }
      if (CITIZEN_REMINDERS.includes(kind) && !(await hasReminderConsent(s.userId))) {
        await db.update(schema.schedules).set({ status: "cancelled", firedAt: now }).where(eq(schema.schedules.id, s.id));
        await emitEvent({ type: "reminder.suppressed", aggregateType: "schedule", aggregateId: s.id, payload: { reason: "no_consent", kind } });
        cancelled++;
        continue;
      }
      const result = await notifyTemplate({
        key: TEMPLATE_FOR_KIND[kind] ?? "broadcast.generic",
        userId: s.userId,
        channel: s.channel,
        type: kind === "follow_up" ? "follow_up" : "reminder",
        language: s.language,
        vars: { ...(s.payload ?? {}), caseRef: s.caseId ? s.caseId.slice(0, 8).toUpperCase() : "" },
        payload: { scheduleId: s.id, kind, caseId: s.caseId },
        caseId: s.caseId,
        sensitive: kind === "anc",
        dedupeKey: `schedule:${s.id}`,
        fallbackTitle: "Rappel",
        fallbackBody: "Vous avez un rappel du programme CONGO VOICE AI OS.",
      });
      const delivered = result.status === "sent" || result.deferred === true;
      await db
        .update(schema.schedules)
        .set({ status: delivered ? "sent" : "failed", firedAt: now, payload: { ...(s.payload ?? {}), notificationId: result.id, suppressed: result.suppressed ?? null } })
        .where(eq(schema.schedules.id, s.id));
      if (delivered) fired++;
      else failed++;
    } catch (err) {
      safeLog.error("scheduler", `schedule ${s.id} failed`, err);
      await db.update(schema.schedules).set({ status: "failed", firedAt: now }).where(eq(schema.schedules.id, s.id));
      failed++;
    }
  }
  return { fired, cancelled, failed };
}

/* ------------------------------------------------------------------------------------------
 * The run
 * ---------------------------------------------------------------------------------------- */

export interface SchedulerReport {
  startedAt: string;
  durationMs: number;
  reminders: FireResult;
  deferredNotificationsSent: number;
  slaBreaches: number;
  blockedCases: number;
  reportsGenerated: number;
  reportsExpired: number;
  auditChain: { date: string; ok: boolean; checked: number; brokenAt: unknown } | null;
  acuAlerts: number;
  overdueDataRequests: number;
  securityCountersPruned: number;
  mediaDeleted: number;
  /** Resumable uploads nobody finished, removed after their advertised expiry. */
  abandonedUploadsDeleted: number;
  canariesDue: number;
  sloBreaches: number;
  qualityReviewSampled: number;
  languagesDowngraded: number;
  /** Inert unless the trend engine is switched on; see ai/trends/sweep.ts. */
  trendBriefsExpired: number;
  errors: Array<{ step: string; message: string }>;
}

async function step<T>(name: string, errors: SchedulerReport["errors"], fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    safeLog.error("scheduler", `${name} failed`, err);
    errors.push({ step: name, message });
    return fallback;
  }
}

export async function runScheduler(now = new Date()): Promise<SchedulerReport> {
  const started = Date.now();
  const errors: SchedulerReport["errors"] = [];

  /*
   * Reminders and SLA alerts go out from here, so this run must use the
   * credentials the console currently holds and not the ones this instance
   * booted with. Forced, because the sweep is the documented way an instance
   * that serves no traffic picks up a key set elsewhere.
   */
  await syncCredentials(true).catch(() => undefined);

  const reminders = await step("reminders", errors, () => fireDueSchedules(now), { fired: 0, cancelled: 0, failed: 0 });
  const deferred = await step("deferred_notifications", errors, () => sendDueNotifications(now), []);
  const breaches = await step("sla_sweep", errors, () => detectSlaBreaches(now), []);
  const blocked = await step("blocked_cases", errors, () => detectBlockedCases(now), []);
  const reports = await step("scheduled_reports", errors, () => runDueReportDefinitions(now), []);
  const expired = await step("expire_reports", errors, () => expireReports(now), 0);
  const acuAlerts = await step("acu_caps", errors, () => checkAcuCaps(now), []);
  const overdue = await step("data_requests", errors, () => overdueDataRequests(now), []);

  /*
   * The trend engine's only moving part.
   *
   * Inert unless `trends.enabled` is set, which it is not by default, so on a
   * shipped deployment this step reads one configuration row and returns. It
   * is here rather than on a request path because the engine must be invisible:
   * nobody triggers it and nobody sees it.
   */
  const trends = await step("trends", errors, () => runTrendSweep(now), {
    ran: false,
    reasonFr: "Balayage non exécuté.",
    scored: 0,
    briefsExpired: 0,
    awaitingReview: 0,
  });

  /**
   * NFR-O-02. A target nobody measures is a target nobody meets. The
   * objectives are computed from what is already recorded, and a breach is an
   * alert rather than a line on a dashboard somebody opens on Monday.
   */
  const slo = await step("slo", errors, () => sloReport({ from: new Date(now.getTime() - 3600_000), to: now }), { measurements: [], breaching: [], unmeasured: [] });
  if (slo.breaching.length > 0) {
    await notifyRole("platform_admin", {
      type: "alert",
      channel: "in_app",
      title: `${slo.breaching.length} objectif(s) de service non tenu(s)`,
      body: slo.breaching
        .map((m) => `${m.objective.title} : ${Math.round(m.value ?? 0)}${m.objective.unit === "ms" ? " ms" : " %"} contre ${m.objective.target} (${m.objective.requirement})`)
        .join(" | ")
        .slice(0, 900),
      payload: { breaching: slo.breaching },
      requiresAck: true,
      dedupeKey: `slo:${now.toISOString().slice(0, 13)}`,
    });
  }

  /**
   * SEC-06. A citizen's voice describing a sick child is kept only as long as
   * it is useful. Deleting it here rather than through a bucket lifecycle rule
   * means the rule holds wherever the platform runs, and the deletion is an
   * audited event rather than something nobody can point to afterwards.
   */
  const retention = await step("media_retention", errors, () => sweepExpiredMedia(now), { deleted: 0, byKind: {}, failures: [] });
  /*
   * The upload endpoint promises a twenty-four hour expiry; this is what keeps
   * the promise. Without it, abandoned chunks accumulated for ever and any
   * anonymous session could fill the volume. See sweepAbandonedUploads.
   */
  const abandoned = await step("abandoned_uploads", errors, () => sweepAbandonedUploads(now), {
    uploadsDeleted: 0,
    objectsDeleted: 0,
    failures: [],
  });
  if (retention.failures.length > 0) {
    await notifyRole("platform_admin", {
      type: "alert",
      channel: "in_app",
      title: `${retention.failures.length} objet(s) non supprimé(s) à l'échéance de conservation`,
      body: "Des fichiers arrivés à échéance n'ont pas pu être supprimés du stockage. La règle de conservation n'est pas tenue tant qu'ils restent.",
      payload: { failures: retention.failures.slice(0, 20) },
      requiresAck: true,
      dedupeKey: `retention-failures:${now.toISOString().slice(0, 10)}`,
    });
  }

  /**
   * AI-16. Confidence is recorded on every turn, but a number nobody reads
   * changes nothing. The turns the platform was least sure of go in front of a
   * person each day, which is also how the evaluation set grows into something
   * worth measuring against.
   */
  const review = await step("low_confidence_review", errors, () => dailyReviewSample(now), { day: "", items: [], lowConfidenceTotal: 0, target: 0 });
  if (review.items.length > 0) {
    await notifyRole("platform_admin", {
      type: "reminder",
      channel: "in_app",
      title: `Revue qualité du ${review.day} : ${review.items.length} échanges à relire`,
      body: `${review.lowConfidenceTotal} échange(s) à faible confiance ce jour-là. L'échantillon retenu est trié du moins sûr au plus sûr.`,
      payload: { day: review.day, sampled: review.items.length, lowConfidenceTotal: review.lowConfidenceTotal, target: review.target },
      dedupeKey: `quality-review:${review.day}`,
    });
  }

  /**
   * AI-17. A staged rollout that has served its window is reported, never
   * widened automatically: deciding that nothing bad happened rests on case
   * reviews and override rates that nothing in this process can see.
   */
  const canaries = await step("canaries", errors, () => canariesDue(now), []);
  if (canaries.length > 0) {
    await notifyRole("platform_admin", {
      type: "reminder",
      channel: "in_app",
      title: `${canaries.length} déploiement(s) progressif(s) arrivés à échéance`,
      body: canaries.map((c) => `${c.key} : ${c.rolloutPercent} % depuis ${c.elapsedDays} jour(s)`).join(" | ").slice(0, 900),
      payload: { canaries },
      dedupeKey: `canaries:${now.toISOString().slice(0, 10)}`,
    });
  }

  /**
   * AI-18. A language whose measured quality has fallen below the gates is
   * already answering from scripts; this makes sure someone knows it did.
   */
  const downgraded = await step("language_gates", errors, () => downgradedLanguages(), []);
  if (downgraded.length > 0) {
    await notifyRole("platform_admin", {
      type: "alert",
      channel: "in_app",
      title: `${downgraded.length} couple(s) langue/module en mode scripté`,
      body: downgraded.map((d) => `${d.language}/${d.module} : ${d.failedGates.join(" · ")}`).join(" | ").slice(0, 900),
      payload: { downgraded },
      requiresAck: true,
      dedupeKey: `language-gates:${now.toISOString().slice(0, 10)}`,
    });
  }

  // Security counters are unbounded otherwise: one row per address that ever
  // mistyped a PIN, one per rate-limit bucket that ever filled.
  const pruned = await step(
    "prune_security_counters",
    errors,
    async () => {
      const db = await getDb();
      const attempts = await pruneAuthAttempts(db, 86_400_000, now.getTime());
      const buckets = await pruneRateLimitCounters(db, 3_600_000, now.getTime());
      // A spent confirmation code is not evidence of anything.
      const claims = await pruneIdentifierClaims(now);
      return attempts + buckets + claims;
    },
    0,
  );

  // Daily integrity check of yesterday's audit chain (a closed day cannot change any more).
  const yesterday = new Date(now.getTime() - 24 * 3600 * 1000);
  const chain = await step("audit_chain", errors, () => verifyAuditChain(yesterday), null);
  if (chain && !chain.ok) {
    await notifyRole("platform_admin", {
      type: "alert",
      channel: "in_app",
      title: "Intégrité du journal d'audit compromise",
      body: `La chaîne du ${chain.date} ne se vérifie plus (${chain.brokenAt?.reason ?? "rupture"} à l'entrée ${chain.brokenAt?.index ?? "?"}). Une investigation est requise.`,
      payload: { date: chain.date, brokenAt: chain.brokenAt },
      emergency: true,
      requiresAck: true,
    });
    await audit({ action: "audit.chain_broken", actorRole: "system", entityType: "audit_chain", entityId: chain.date, after: chain.brokenAt, systemEvent: "scheduler" });
    await emitEvent({ type: "audit.chain.broken", aggregateType: "audit_chain", aggregateId: chain.date, classification: "restricted", payload: { brokenAt: chain.brokenAt } });
  }

  if (overdue.length) {
    await notifyRole("platform_admin", {
      type: "alert",
      channel: "in_app",
      title: "Demandes d'accès ou d'effacement en retard",
      body: `${overdue.length} demande(s) dépassent le délai légal de 30 jours.`,
      payload: { ids: overdue.map((r) => r.id) },
      requiresAck: true,
      dedupeKey: `data-requests-overdue:${now.toISOString().slice(0, 10)}`,
    });
  }

  const report: SchedulerReport = {
    startedAt: now.toISOString(),
    durationMs: Date.now() - started,
    reminders,
    deferredNotificationsSent: deferred.length,
    slaBreaches: breaches.length,
    blockedCases: blocked.length,
    reportsGenerated: reports.length,
    reportsExpired: expired,
    auditChain: chain,
    acuAlerts: acuAlerts.length,
    overdueDataRequests: overdue.length,
    securityCountersPruned: pruned,
    mediaDeleted: retention.deleted,
    abandonedUploadsDeleted: abandoned.uploadsDeleted,
    canariesDue: canaries.length,
    sloBreaches: slo.breaching.length,
    qualityReviewSampled: review.items.length,
    languagesDowngraded: downgraded.length,
    trendBriefsExpired: trends.briefsExpired,
    errors,
  };
  await emitEvent({ type: "scheduler.run.completed", aggregateType: "scheduler", aggregateId: now.toISOString().slice(0, 10), payload: { ...report, errors: errors.length } });
  return report;
}

/** Upcoming schedules for a citizen (reminders screen). */
export async function upcomingReminders(userId: string, limit = 20) {
  const db = await getDb();
  return db
    .select()
    .from(schema.schedules)
    .where(and(eq(schema.schedules.userId, userId), eq(schema.schedules.status, "scheduled"), isNotNull(schema.schedules.scheduledFor)))
    .orderBy(schema.schedules.scheduledFor)
    .limit(limit);
}

/* ── Is it actually running? ───────────────────────────────────────────────── */

/**
 * How long the maintenance job may be silent before the platform says so.
 *
 * It is scheduled every five minutes. Three-quarters of an hour of silence is
 * not a slow run, it is a job that is not arriving — which is what happened
 * when the scheduler's identity token was not understood and every call was
 * refused. Reminders, SLA sweeps, retention deletions and the daily audit-chain
 * verification all stop, and nothing else in the platform notices.
 */
export const SCHEDULER_STALE_AFTER_MS = 45 * 60 * 1000;

/** When the maintenance job last completed, from its own audit record. */
export async function lastSchedulerRun(): Promise<Date | null> {
  try {
    const db = await getDb();
    const [row] = await db
      .select({ at: schema.auditLogs.createdAt })
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.action, "scheduler.run"))
      .orderBy(desc(schema.auditLogs.createdAt))
      .limit(1);
    return row?.at ?? null;
  } catch (err) {
    console.error("[scheduler] last-run lookup failed", err);
    return null;
  }
}

export interface SchedulerHealth {
  lastRunAt: Date | null;
  staleMs: number | null;
  ok: boolean;
}

/**
 * Never having run is not reported as stale: a deployment minutes old has not
 * had a first run yet, and crying wolf during every rollout teaches people to
 * ignore the signal. `startedAt` is when this process came up.
 */
export async function schedulerHealth(startedAt: number, now: number = Date.now()): Promise<SchedulerHealth> {
  const lastRunAt = await lastSchedulerRun();
  if (!lastRunAt) {
    return { lastRunAt: null, staleMs: null, ok: now - startedAt < SCHEDULER_STALE_AFTER_MS };
  }
  const staleMs = now - lastRunAt.getTime();
  return { lastRunAt, staleMs, ok: staleMs < SCHEDULER_STALE_AFTER_MS };
}
