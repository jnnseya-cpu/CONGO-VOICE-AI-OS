import { eq } from "drizzle-orm";
import { handle } from "@server/core/api";
import { audit } from "@server/core/audit";
import { notFound } from "@server/core/errors";
import { schema } from "@server/db/client";
import { beginEnrolment, mfaRequiredFor, stepUpStatus } from "@server/core/mfa";
import { readPhone } from "@server/core/phone";

/** Current MFA state for the signed-in user. */
export const GET = handle({ auth: true, registered: true }, async ({ db, user }) => {
  const [u] = await db.select({ mfaEnabled: schema.users.mfaEnabled }).from(schema.users).where(eq(schema.users.id, user.userId));
  if (!u) throw notFound();
  return { enabled: u.mfaEnabled, required: mfaRequiredFor(user.role), stepUp: await stepUpStatus(user.userId, user.role, new Date(), user.iat) };
});

/**
 * Start TOTP enrolment (RFC 6238). Returns the shared secret and the otpauth:// URI once;
 * enrolment only completes when a valid code is posted to /auth/mfa/verify.
 */
export const POST = handle({ auth: true, registered: true }, async ({ db, user, ip }) => {
  const [u] = await db.select({ phone: schema.users.phone, name: schema.users.name }).from(schema.users).where(eq(schema.users.id, user.userId));
  if (!u) throw notFound();
  // The label shown inside the authenticator app. Decrypted here and nowhere else.
  const account = readPhone(u.phone) ?? u.name ?? user.userId;
  const { secret, otpauthUri } = await beginEnrolment(user.userId, account);
  await audit({ action: "auth.mfa_enrolment_started", actorUserId: user.userId, actorRole: user.role, entityType: "user", entityId: user.userId, ip });
  return { secret, otpauthUri, digits: 6, periodSeconds: 30, algorithm: "SHA1" };
});
