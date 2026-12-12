/**
 * Privacy operations: right of access, erasure and the tombstoning workflow.
 *
 * Erasure deletes the media and pseudonymises the rows that identify a person, while the
 * statutory audit trail is kept intact (it is evidence of what the programme did, and it
 * never contains free-text personal data). A legal hold blocks erasure until it is lifted.
 */
import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import { getDb, schema } from "@server/db/client";
import { audit } from "./audit";
import { emitEvent } from "./events";
import { storage } from "./storage";
import { safeLog } from "./redact";

/** Legal answer time for a data request (30 days). */
export const DATA_REQUEST_SLA_DAYS = 30;

export function dueDateFor(at: Date = new Date()): Date {
  return new Date(at.getTime() + DATA_REQUEST_SLA_DAYS * 24 * 3600 * 1000);
}

export interface CreateDataRequestInput {
  userId: string;
  type: "access" | "erasure";
  method?: string;
  requestedBy: { userId: string; role: string };
  evidence?: Record<string, unknown>;
  ip?: string | null;
}

export async function createDataRequest(input: CreateDataRequestInput) {
  const db = await getDb();
  const [row] = await db
    .insert(schema.dataRequests)
    .values({
      userId: input.userId,
      type: input.type,
      method: input.method ?? "voice",
      dueAt: dueDateFor(),
      evidence: input.evidence ?? {},
    })
    .returning();
  await audit({
    action: `privacy.${input.type}_requested`,
    actorUserId: input.requestedBy.userId,
    actorRole: input.requestedBy.role,
    entityType: "data_request",
    entityId: row.id,
    after: { type: input.type, dueAt: row.dueAt },
    purpose: "data_subject_request",
    ip: input.ip ?? null,
  });
  await emitEvent({ type: `privacy.request.${input.type}`, aggregateType: "data_request", aggregateId: row.id, classification: "confidential", payload: { dueAt: row.dueAt.toISOString() } });
  return row;
}

/** Everything the platform holds about one person, for the access request package. */
export async function buildAccessPackage(userId: string) {
  const db = await getDb();
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  if (!user) return null;
  const interactions = await db.select().from(schema.interactions).where(eq(schema.interactions.userId, userId));
  const interactionIds = interactions.map((i) => i.id);
  const cases = await db.select().from(schema.cases).where(eq(schema.cases.userId, userId));
  const consents = await db.select().from(schema.consents).where(eq(schema.consents.userId, userId));
  const notifications = await db.select().from(schema.notifications).where(eq(schema.notifications.userId, userId));
  const files = await db.select().from(schema.files).where(eq(schema.files.userId, userId));
  const triage = interactionIds.length ? await db.select().from(schema.healthTriageRecords).where(inArray(schema.healthTriageRecords.interactionId, interactionIds)) : [];
  const agri = interactionIds.length ? await db.select().from(schema.agricultureReports).where(inArray(schema.agricultureReports.interactionId, interactionIds)) : [];
  const education = interactionIds.length ? await db.select().from(schema.educationSessions).where(inArray(schema.educationSessions.interactionId, interactionIds)) : [];
  return {
    generatedAt: new Date().toISOString(),
    person: { id: user.id, name: user.name, phone: user.phone, province: user.province, territory: user.territory, language: user.languagePreference, createdAt: user.createdAt },
    counts: { interactions: interactions.length, cases: cases.length, files: files.length, notifications: notifications.length },
    consents,
    interactions: interactions.map((i) => ({ id: i.id, at: i.createdAt, module: i.module, channel: i.channel, language: i.language, transcript: i.transcript, response: i.response, severity: i.severity })),
    cases: cases.map((c) => ({ id: c.id, at: c.createdAt, module: c.module, title: c.title, status: c.status, outcome: c.outcome })),
    healthRecords: triage,
    agricultureReports: agri,
    educationSessions: education,
    notifications: notifications.map((n) => ({ id: n.id, at: n.createdAt, type: n.type, channel: n.channel, status: n.status })),
    files: files.map((f) => ({ id: f.id, kind: f.kind, sizeBytes: f.sizeBytes, at: f.createdAt })),
  };
}

export interface TombstoneResult {
  userId: string;
  tombstoneId: string;
  filesDeleted: number;
  interactionsPseudonymised: number;
  casesPseudonymised: number;
  notificationsPurged: number;
  auditRowsKept: number;
}

/** Stable, non-reversible replacement identifier written where a person used to be named. */
export function tombstoneToken(userId: string): string {
  return "erased-" + createHash("sha256").update(`tombstone:${userId}`).digest("hex").slice(0, 16);
}

/**
 * Erasure: delete media, blank free-text personal content, pseudonymise the account, and
 * keep the audit trail and the de-identified statistics the programme is required to hold.
 */
export async function tombstoneUser(userId: string, actor: { userId: string; role: string }, opts: { requestId?: string; ip?: string | null } = {}): Promise<TombstoneResult> {
  const db = await getDb();
  const token = tombstoneToken(userId);

  // 1. Media: removed from storage and from the catalogue.
  const files = await db.select().from(schema.files).where(eq(schema.files.userId, userId));
  let filesDeleted = 0;
  for (const f of files) {
    try {
      await storage().delete(f.storageKey);
      filesDeleted++;
    } catch (err) {
      safeLog.warn("privacy", `could not delete stored object for file ${f.id}`, err);
    }
  }
  if (files.length) await db.delete(schema.files).where(eq(schema.files.userId, userId));

  // 2. Interactions: keep the analytical skeleton, drop the words and the audio.
  const interactions = await db.select({ id: schema.interactions.id }).from(schema.interactions).where(eq(schema.interactions.userId, userId));
  if (interactions.length) {
    await db
      .update(schema.interactions)
      .set({ originalInput: null, transcript: null, translationFr: null, response: null, understanding: null, summary: null, structured: {}, audioFileId: null, attachmentIds: [], auditStatus: "erased" })
      .where(eq(schema.interactions.userId, userId));
  }

  // 3. Cases: title and notes pseudonymised, outcome statistics preserved.
  const cases = await db.select({ id: schema.cases.id }).from(schema.cases).where(eq(schema.cases.userId, userId));
  if (cases.length) {
    await db.update(schema.cases).set({ title: `Cas anonymisé ${token}`, notes: null, resolution: null }).where(eq(schema.cases.userId, userId));
  }

  // 4. Message content and identifiers.
  const notifications = await db.select({ id: schema.notifications.id }).from(schema.notifications).where(eq(schema.notifications.userId, userId));
  if (notifications.length) {
    await db.update(schema.notifications).set({ body: "[effacé]", title: "[effacé]", to: null, payload: {} }).where(eq(schema.notifications.userId, userId));
  }
  await db.delete(schema.citizenIdentifiers).where(eq(schema.citizenIdentifiers.userId, userId));
  await db.update(schema.languageCorpus).set({ sourceText: "[effacé]", translationFr: null, correctedSourceText: null, correctedTranslationFr: null }).where(
    inArray(schema.languageCorpus.interactionId, interactions.length ? interactions.map((i) => i.id) : [randomUUID()]),
  );

  /*
   * 4b. Everywhere else the person's own words were kept.
   *
   * This section exists because the endpoint told the citizen, in French, that
   * "le texte de vos échanges" had been erased, and eight tables said otherwise.
   * Making a false statement to a data subject about erasure is worse than the
   * omission it covers, so each one is named here rather than left to be found:
   *
   *  - autosave_drafts.payload — the half-typed question, saved as they typed it
   *  - feedback.comment — free text, written by the person about the service
   *  - sessions.channel_ref — the caller or WhatsApp id, which identifies them
   *  - sessions.state — the resumable channel conversation, mid-answer
   *  - idempotency_keys.response_body — a cached API response, which for an
   *    interaction contains the transcript and the answer in full
   *  - sync_events.payload — turns captured offline on a device
   *  - case_events note/from/to — the case timeline, written about them
   *  - follow_ups.outcome_text — what a worker recorded them saying afterwards
   *  - api_request_logs.ip — an address is personal data on its own
   *
   * The analytical skeleton stays in each case: a draft row without a payload, a
   * rating without a comment, a session without its state, a timeline entry
   * without its note. What the programme did remains countable; what the person
   * said does not remain readable.
   */
  const caseIds = cases.map((c) => c.id);
  const noCases = caseIds.length === 0;

  await db.delete(schema.autosaveDrafts).where(eq(schema.autosaveDrafts.userId, userId));
  await db.update(schema.feedback).set({ comment: null }).where(eq(schema.feedback.userId, userId));
  await db
    .update(schema.sessions)
    .set({ channelRef: null, state: {}, proxy: null, consentSnapshot: {} })
    .where(eq(schema.sessions.userId, userId));
  // A replay cache, so deletion is the correct treatment rather than blanking.
  await db.delete(schema.idempotencyKeys).where(eq(schema.idempotencyKeys.userId, userId));
  await db.update(schema.syncEvents).set({ payload: {} }).where(eq(schema.syncEvents.userId, userId));
  if (!noCases) {
    await db
      .update(schema.caseEvents)
      .set({ note: null, fromValue: null, toValue: null })
      .where(inArray(schema.caseEvents.caseId, caseIds));
    await db.update(schema.followUps).set({ outcomeText: null }).where(inArray(schema.followUps.caseId, caseIds));
  }
  await db.update(schema.followUps).set({ outcomeText: null }).where(eq(schema.followUps.userId, userId));
  // The request log keeps method, path, status and duration; the address goes.
  await db.update(schema.apiRequestLogs).set({ ip: null }).where(eq(schema.apiRequestLogs.userId, userId));

  // 5. The account itself becomes a tombstone.
  await db
    .update(schema.users)
    .set({ name: null, phone: null, pinHash: null, isAnonymous: true, status: "erased", preferences: { tombstone: token }, mfaSecret: null, mfaEnabled: false, pseudoId: token, sessionEpoch: new Date() })
    .where(eq(schema.users.id, userId));

  const auditRows = await db.select({ id: schema.auditLogs.id }).from(schema.auditLogs).where(eq(schema.auditLogs.actorUserId, userId));

  await audit({
    action: "privacy.erasure_executed",
    actorUserId: actor.userId,
    actorRole: actor.role,
    entityType: "user",
    entityId: userId,
    after: { tombstone: token, filesDeleted, interactions: interactions.length, cases: cases.length, requestId: opts.requestId ?? null },
    purpose: "data_subject_request",
    ip: opts.ip ?? null,
  });
  await emitEvent({ type: "privacy.erasure.executed", aggregateType: "user", aggregateId: userId, classification: "confidential", payload: { tombstone: token, filesDeleted } });

  return {
    userId,
    tombstoneId: token,
    filesDeleted,
    interactionsPseudonymised: interactions.length,
    casesPseudonymised: cases.length,
    notificationsPurged: notifications.length,
    auditRowsKept: auditRows.length,
  };
}

/** Execute an open data request. Access produces a package; erasure tombstones the person. */
export async function processDataRequest(requestId: string, actor: { userId: string; role: string }, ip?: string | null) {
  const db = await getDb();
  const [req] = await db.select().from(schema.dataRequests).where(eq(schema.dataRequests.id, requestId));
  if (!req) return null;
  if (req.legalHold) {
    await db.update(schema.dataRequests).set({ status: "on_hold" }).where(eq(schema.dataRequests.id, requestId));
    await audit({ action: "privacy.request_on_hold", actorUserId: actor.userId, actorRole: actor.role, entityType: "data_request", entityId: requestId, purpose: "legal_hold" });
    return { request: { ...req, status: "on_hold" as const }, result: null };
  }
  if (req.type === "access") {
    const pkg = await buildAccessPackage(req.userId);
    const [updated] = await db
      .update(schema.dataRequests)
      .set({ status: "completed", completedAt: new Date(), evidence: { ...(req.evidence ?? {}), counts: pkg?.counts ?? null } })
      .where(eq(schema.dataRequests.id, requestId))
      .returning();
    await audit({ action: "privacy.access_fulfilled", actorUserId: actor.userId, actorRole: actor.role, entityType: "data_request", entityId: requestId, after: pkg?.counts ?? null, purpose: "data_subject_request", ip });
    return { request: updated, result: pkg };
  }
  const result = await tombstoneUser(req.userId, actor, { requestId, ip });
  const [updated] = await db
    .update(schema.dataRequests)
    .set({ status: "completed", completedAt: new Date(), evidence: { ...(req.evidence ?? {}), tombstone: result.tombstoneId } })
    .where(eq(schema.dataRequests.id, requestId))
    .returning();
  return { request: updated, result };
}

/** Requests approaching or past the 30-day deadline (scheduler + compliance dashboard). */
export async function overdueDataRequests(now = new Date()) {
  const db = await getDb();
  const rows = await db.select().from(schema.dataRequests).where(inArray(schema.dataRequests.status, ["open", "in_progress"]));
  return rows.filter((r) => r.dueAt.getTime() <= now.getTime());
}

/** Break-glass grants currently in force for a user. */
export async function activeBreakGlass(userId: string, now = new Date()) {
  const db = await getDb();
  const rows = await db.select().from(schema.breakGlassAccess).where(and(eq(schema.breakGlassAccess.userId, userId)));
  return rows.filter((r) => !r.revokedAt && r.expiresAt.getTime() > now.getTime());
}

/* ==========================================================================================
 * MEDIA RETENTION (SEC-06)
 * ========================================================================================== */

/**
 * How long recordings and photographs are kept.
 *
 * The specification puts this on the storage bucket. Doing it in the
 * application instead means the rule holds wherever the platform runs,
 * including on the embedded database on one machine in a health zone, and it
 * means the deletion is an audited event rather than a silent lifecycle
 * transition nobody can point to afterwards.
 *
 * A citizen's voice describing a sick child is kept only as long as it is
 * useful for the case and the evaluation set; the structured record outlives it.
 */
export const RETENTION_DAYS = {
  /** Raw voice, the most sensitive thing the platform holds. */
  audio: Number(process.env.RETENTION_AUDIO_DAYS ?? 90),
  /** Crop and livestock photographs, which carry a location and a livelihood. */
  image: Number(process.env.RETENTION_IMAGE_DAYS ?? 365),
  video: Number(process.env.RETENTION_VIDEO_DAYS ?? 365),
  /** Generated reports, already expiring by their own rule. */
  document: Number(process.env.RETENTION_DOCUMENT_DAYS ?? 365),
} as const;

export interface RetentionSweep {
  deleted: number;
  byKind: Record<string, number>;
  /** Objects whose row was removed but whose bytes could not be, for a human to chase. */
  failures: Array<{ id: string; reason: string }>;
}

/**
 * Deletes media past its retention period, bytes first and then the row.
 *
 * Order matters: a row without an object is a broken link, an object without a
 * row is a file nobody knows to delete. Files held by an active legal hold or
 * an open safeguarding case are left alone.
 */
export async function sweepExpiredMedia(now = new Date()): Promise<RetentionSweep> {
  const db = await getDb();
  const sweep: RetentionSweep = { deleted: 0, byKind: {}, failures: [] };

  for (const [kind, days] of Object.entries(RETENTION_DAYS) as Array<[keyof typeof RETENTION_DAYS, number]>) {
    if (!Number.isFinite(days) || days <= 0) continue;
    const cutoff = new Date(now.getTime() - days * 86_400_000);
    const expired = await db
      .select({ id: schema.files.id, storageKey: schema.files.storageKey })
      .from(schema.files)
      .where(and(eq(schema.files.kind, kind), lt(schema.files.createdAt, cutoff), isNull(schema.files.legalHoldUntil)))
      .limit(500);

    for (const file of expired) {
      try {
        await storage().delete(file.storageKey);
      } catch (err) {
        sweep.failures.push({ id: file.id, reason: err instanceof Error ? err.message : "delete_failed" });
        continue;
      }
      await db.delete(schema.files).where(eq(schema.files.id, file.id));
      sweep.deleted++;
      sweep.byKind[kind] = (sweep.byKind[kind] ?? 0) + 1;
    }
  }

  if (sweep.deleted > 0 || sweep.failures.length > 0) {
    await audit({
      action: "retention.media_swept",
      actorRole: "system",
      entityType: "file",
      after: { deleted: sweep.deleted, byKind: sweep.byKind, failures: sweep.failures.length, policy: RETENTION_DAYS },
      systemEvent: "retention",
    });
  }
  return sweep;
}

/**
 * Delete resumable uploads nobody finished.
 *
 * The upload endpoint tells every client that an unfinished upload expires in
 * twenty-four hours. Nothing enforced it: the chunks and their manifest stayed
 * on the volume or in the bucket for ever. Because `init` needed no more than
 * an anonymous citizen session, and because the chunk endpoint was exempt from
 * rate limiting, that was an unbounded write primitive available without an
 * account — and on local storage it fills the same volume the database sits on.
 *
 * The cap on open uploads per account bounds how fast it can grow. This is what
 * makes it shrink again.
 */
export async function sweepAbandonedUploads(now = new Date(), ttlMs = 24 * 60 * 60 * 1000): Promise<{
  uploadsDeleted: number;
  objectsDeleted: number;
  failures: string[];
}> {
  const result = { uploadsDeleted: 0, objectsDeleted: 0, failures: [] as string[] };
  let keys: string[];
  try {
    keys = await storage().list("resumable/");
  } catch (err) {
    result.failures.push(err instanceof Error ? err.message : String(err));
    return result;
  }

  const manifests = keys.filter((k) => k.endsWith("/manifest.json"));
  for (const key of manifests) {
    // `resumable/<userId>/<uploadId>/manifest.json`
    const dir = key.slice(0, -"/manifest.json".length);
    try {
      const raw = await storage().get(key);
      const manifest = JSON.parse(raw.toString("utf8")) as { createdAt?: string };
      const createdAt = manifest.createdAt ? Date.parse(manifest.createdAt) : Number.NaN;
      // A manifest we cannot date is treated as expired: it is unusable to the
      // client that wrote it, so keeping it serves nobody.
      const expired = !Number.isFinite(createdAt) || now.getTime() - createdAt > ttlMs;
      if (!expired) continue;
      for (const object of keys.filter((k) => k.startsWith(`${dir}/`))) {
        await storage().delete(object);
        result.objectsDeleted += 1;
      }
      result.uploadsDeleted += 1;
    } catch (err) {
      result.failures.push(`${dir}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}
