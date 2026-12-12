/**
 * TOTP multi-factor authentication (RFC 6238 / RFC 4226) for privileged roles.
 *
 * Implemented on node:crypto alone — no new dependency, works offline, and the shared
 * secret never leaves the server. Administrators and supervisors must enrol; step-up
 * verification is additionally required for high-risk actions (severity overrides,
 * identifiable exports, break-glass).
 */
import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@server/db/client";
import { decryptIfEncrypted, encryptValue } from "./crypto";
import { forbidden } from "./errors";
import type { Role } from "@server/db/schema";
import type { Session } from "./auth";

export const MFA_REQUIRED_ROLES: Role[] = ["gov_admin", "platform_admin"];
export const STEP_UP_WINDOW_MINUTES = 15;
const PERIOD = 30;
const DIGITS = 6;
/** One step of clock drift either side. */
const WINDOW = 1;

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/, "").replace(/\s+/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error("Invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateSecret(bytes = 20): string {
  return base32Encode(randomBytes(bytes));
}

/** HOTP (RFC 4226) for a given counter. Counters are unsigned by definition. */
export function hotp(secret: string, counter: number): string {
  if (!Number.isFinite(counter) || counter < 0) throw new RangeError("HOTP counter must be a non-negative integer");
  const key = base32Decode(secret);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const digest = createHmac("sha1", key).update(buf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code = ((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) | ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff);
  return String(code % 10 ** DIGITS).padStart(DIGITS, "0");
}

export function totp(secret: string, at: Date = new Date()): string {
  return hotp(secret, Math.floor(at.getTime() / 1000 / PERIOD));
}

/**
 * Which counter a code matched, or null.
 *
 * The counter is returned rather than a boolean so the caller can record what
 * was spent: a code inside the ±1 step window is otherwise replayable for about
 * ninety seconds. See StepUpRecord.
 */
export function matchTotpCounter(secret: string, token: string, at: Date = new Date()): number | null {
  const candidate = (token ?? "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(candidate)) return null;
  const counter = Math.floor(at.getTime() / 1000 / PERIOD);
  for (let drift = -WINDOW; drift <= WINDOW; drift++) {
    if (counter + drift < 0) continue;
    const expected = hotp(secret, counter + drift);
    const a = Buffer.from(expected);
    const b = Buffer.from(candidate);
    if (a.length === b.length && timingSafeEqual(a, b)) return counter + drift;
  }
  return null;
}

/** Constant-time verification with ±1 step of tolerance. */
export function verifyTotp(secret: string, token: string, at: Date = new Date()): boolean {
  return matchTotpCounter(secret, token, at) !== null;
}

/** otpauth:// URI for authenticator applications (rendered as a QR code by the console). */
export function otpauthUri(secret: string, account: string, issuer = "CONGO VOICE AI OS"): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${PERIOD}`;
}

export function mfaRequiredFor(role: Role): boolean {
  return MFA_REQUIRED_ROLES.includes(role);
}

/** Start enrolment: the secret is stored but MFA stays disabled until a code is verified. */
export async function beginEnrolment(userId: string, account: string) {
  const db = await getDb();
  const secret = generateSecret();
  // The seed is a standing second factor: a database dump containing it in the
  // clear would let an attacker generate valid codes for every enrolled account.
  await db.update(schema.users).set({ mfaSecret: encryptValue(secret, "mfa"), mfaEnabled: false }).where(eq(schema.users.id, userId));
  return { secret, otpauthUri: otpauthUri(secret, account) };
}

export interface MfaVerification {
  ok: boolean;
  enabled: boolean;
  verifiedAt: string | null;
  reason?: string;
}

/**
 * Which session a step-up belongs to, and which code already paid for it.
 *
 * Both halves of this record close a hole.
 *
 * **`sessionIat` — a verification belongs to one session, not to the account.**
 * `mfaVerifiedAt` used to sit on its own in `users.preferences`, which made the
 * freshness a property of the *account*: once the real administrator had typed
 * a code, every session naming that account was stepped up for fifteen minutes.
 * An attacker who learned only the PIN — four to twelve digits, phishable,
 * shoulder-surfable — could sign in on their own device and walk straight into
 * break-glass, the provider keys and the clinical-risk override without ever
 * holding the second factor. That is not a weak second factor; it is no second
 * factor at all, for exactly as long as the legitimate admin is working.
 *
 * The session token's `iat` is inside the HMAC, so it cannot be forged or
 * borrowed by a session that was not issued at that moment. Tying the
 * verification to it means the attacker's own session has to produce its own
 * code.
 *
 * **`counter` — a code is spent once.** TOTP accepts a ±1 step window, so a
 * code stays valid for about ninety seconds. Without recording what was
 * consumed, a code seen once could be presented again inside that window.
 * Storing the counter it matched makes the second attempt fail.
 */
interface StepUpRecord {
  at: string;
  sessionIat: number;
  counter: number;
}

function readStepUp(preferences: unknown): StepUpRecord | null {
  const prefs = (preferences ?? {}) as Record<string, unknown>;
  const raw = prefs.mfaStepUp;
  if (raw === null || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.at !== "string" || typeof record.sessionIat !== "number" || typeof record.counter !== "number") {
    return null;
  }
  return { at: record.at, sessionIat: record.sessionIat, counter: record.counter };
}

/** Verify a code: completes enrolment the first time, and serves as step-up afterwards. */
export async function verifyCode(
  userId: string,
  token: string,
  at: Date = new Date(),
  sessionIat?: number,
): Promise<MfaVerification> {
  const db = await getDb();
  const [u] = await db.select({ mfaSecret: schema.users.mfaSecret, mfaEnabled: schema.users.mfaEnabled, preferences: schema.users.preferences }).from(schema.users).where(eq(schema.users.id, userId));
  if (!u?.mfaSecret) return { ok: false, enabled: false, verifiedAt: null, reason: "not_enrolled" };
  // Seeds enrolled before encryption was introduced are still plain text; they
  // are read as they are and re-encrypted the next time enrolment is run.
  const secret = decryptIfEncrypted(u.mfaSecret, "mfa");
  if (!secret) return { ok: false, enabled: u.mfaEnabled, verifiedAt: null, reason: "invalid_code" };

  const matched = matchTotpCounter(secret, token, at);
  if (matched === null) return { ok: false, enabled: u.mfaEnabled, verifiedAt: null, reason: "invalid_code" };

  // A code already spent is not a code. Replaying one inside its ninety-second
  // window must not buy a second step-up.
  const previous = readStepUp(u.preferences);
  if (previous !== null && previous.counter >= matched) {
    return { ok: false, enabled: u.mfaEnabled, verifiedAt: null, reason: "code_already_used" };
  }

  const record: StepUpRecord = { at: at.toISOString(), sessionIat: sessionIat ?? 0, counter: matched };
  const prefs = { ...(u.preferences ?? {}), mfaStepUp: record };
  await db.update(schema.users).set({ mfaEnabled: true, preferences: prefs }).where(eq(schema.users.id, userId));
  return { ok: true, enabled: true, verifiedAt: at.toISOString() };
}

export interface StepUpStatus {
  satisfied: boolean;
  required: boolean;
  /** "other_session": a code was entered, but for a different session than this one. */
  reason: "ok" | "not_required" | "not_enrolled" | "expired" | "other_session" | "code_already_used";
  verifiedAt: string | null;
}

export async function stepUpStatus(
  userId: string,
  role: Role,
  at: Date = new Date(),
  sessionIat?: number,
): Promise<StepUpStatus> {
  const db = await getDb();
  const [u] = await db.select({ mfaEnabled: schema.users.mfaEnabled, preferences: schema.users.preferences }).from(schema.users).where(eq(schema.users.id, userId));
  const required = mfaRequiredFor(role);
  if (!u?.mfaEnabled) return { satisfied: !required, required, reason: required ? "not_enrolled" : "not_required", verifiedAt: null };

  const record = readStepUp(u.preferences);
  if (record === null) return { satisfied: false, required: true, reason: "expired", verifiedAt: null };

  const fresh = at.getTime() - new Date(record.at).getTime() <= STEP_UP_WINDOW_MINUTES * 60_000;
  /*
   * The verification has to be this session's own.
   *
   * Without this comparison the freshness belonged to the account, so a second
   * session — an attacker holding only the PIN — rode on the real
   * administrator's code. `iat` is covered by the token's HMAC, so a session
   * cannot claim an issue time it was not given.
   *
   * A caller that passes no `sessionIat` is asking the account-wide question,
   * which only the profile screen does when it reports whether MFA is on. It
   * never grants a privileged action: `requireStepUp` always passes the
   * session's own value.
   */
  const sameSession = sessionIat === undefined || record.sessionIat === sessionIat;
  const satisfied = fresh && sameSession;
  return {
    satisfied,
    required: true,
    reason: satisfied ? "ok" : fresh ? "other_session" : "expired",
    verifiedAt: record.at,
  };
}

/**
 * Guard for high-risk actions. Throws 403 when a recent second factor is missing.
 * Roles that are not required to enrol pass through, so a CHW can still work offline.
 */
export async function requireStepUp(session: Session, at: Date = new Date()): Promise<StepUpStatus> {
  // The session's own issue time, always: this is the call that decides whether
  // a privileged action proceeds, and it must not accept another session's code.
  const status = await stepUpStatus(session.userId, session.role, at, session.iat);
  if (!status.satisfied) {
    throw forbidden(
      status.reason === "not_enrolled"
        ? "Double authentification requise : activez-la dans votre profil."
        : "Vérification de sécurité requise : saisissez votre code à 6 chiffres.",
    );
  }
  return status;
}
