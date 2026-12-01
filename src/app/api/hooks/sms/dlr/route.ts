/**
 * SMS delivery reports. The provider posts the message id and its final status; the
 * matching notification row gets `deliveredAt` so "sent" and "delivered" stay distinct.
 *
 * ── Why this endpoint is guarded, and what it was before ───────────────────
 *
 * This route used to accept any POST from anyone. That is a worse hole than it
 * looks, because of what `recordDeliveryReport` is allowed to write. An
 * unauthenticated caller who knew or guessed a provider message id could:
 *
 *   • mark a notification delivered that was never delivered — and on this
 *     platform the notification in question may be the escalation of a danger
 *     sign, so the record would say a health worker was reached when nobody
 *     was;
 *   • flip a sent notification to failed, or back to queued;
 *   • store a string of their choosing in `failureReason`.
 *
 * And the old response, `{ matched: true | false }`, was an oracle: it told a
 * caller whether a guessed message id existed, which is exactly the feedback
 * needed to find one by trying.
 *
 * Three changes, in order of strength:
 *
 *  1. **A Twilio-shaped report is verified cryptographically.** The signature
 *     helper is the same one the IVR webhooks use, and it fails closed in
 *     production when the auth token is absent.
 *  2. **Any other provider must present a shared secret.** Africa's Talking has
 *     no request signature, but the callback URL is ours to choose, so the
 *     secret travels in it. In production, no secret configured means no report
 *     is accepted — an unverifiable write to the delivery record is worth less
 *     than no write at all. Outside production an absent secret is accepted,
 *     because the platform is required to run with no vendor keys at all.
 *  3. **The reply is constant.** Every caller gets the same 200, so nothing here
 *     confirms whether an id exists. Providers retry on non-2xx, so answering
 *     200 to a rejected report is also the behaviour that stops a rejected
 *     caller from being told anything by the retry pattern either.
 *
 * Rate-limited per address on top, because a secret in a URL is a secret that
 * can leak into a log, and a leaked secret should still not buy an unlimited
 * number of writes.
 */
import { clientIp } from "@server/core/api";
import { checkSharedRateLimit } from "@server/core/rate-limit";
import { getDb } from "@server/db/client";
import { safeLog } from "@server/core/redact";
import { recordDeliveryReport } from "@server/channels/sms";
import { validateTwilioSignature } from "@server/channels/twilio";
import { absoluteUrl } from "@server/channels/media";

export const dynamic = "force-dynamic";

/** Reports accepted per address per minute. A provider sends one per message. */
const DLR_PER_MINUTE = Number(process.env.SMS_DLR_MAX_PER_MINUTE ?? 120);

/** The same constant answer for an accepted report, a rejected one and a malformed one. */
const ACK = (): Response => new Response("OK", { status: 200, headers: { "Cache-Control": "no-store" } });

function timingSafeMatch(a: string, b: string): boolean {
  // Compared without an early exit, so the endpoint does not leak the secret a
  // character at a time.
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function sharedSecretAccepted(req: Request): boolean {
  const expected = process.env.SMS_DLR_TOKEN;
  if (!expected) {
    // Fails closed in production, exactly as the Twilio helper does: a public
    // path that writes to the delivery record must not accept the unverifiable.
    return process.env.NODE_ENV !== "production";
  }
  const presented =
    new URL(req.url).searchParams.get("token") ?? req.headers.get("x-dlr-token") ?? "";
  return presented !== "" && timingSafeMatch(expected, presented);
}

export async function POST(req: Request): Promise<Response> {
  const address = clientIp(req) ?? "unknown";
  try {
    const db = await getDb();
    const { allowed } = await checkSharedRateLimit(db, `dlr:${address}`, DLR_PER_MINUTE, 60);
    if (!allowed) return ACK();
  } catch {
    // A counter that cannot be read must not stop a genuine delivery report
    // from being recorded; the verification below still has to pass.
  }

  const contentType = req.headers.get("content-type") ?? "";
  const raw = await req.text();

  let get: (key: string) => string | null;
  const formParams: Record<string, string> = {};
  if (contentType.includes("application/json")) {
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return ACK();
    }
    get = (key) => (typeof body[key] === "string" ? (body[key] as string) : null);
  } else {
    const form = new URLSearchParams(raw);
    for (const [k, v] of form) formParams[k] = v;
    get = (key) => form.get(key);
  }

  /*
   * Twilio reports carry MessageSid and a signature over the exact URL and the
   * sorted form body. Anything else is treated as the unsigned kind and has to
   * present the shared secret.
   */
  const twilioShaped = get("MessageSid") !== null || req.headers.get("x-twilio-signature") !== null;
  const verified = twilioShaped
    ? validateTwilioSignature(
        absoluteUrl(req, "/api/hooks/sms/dlr"),
        formParams,
        req.headers.get("x-twilio-signature"),
      )
    : sharedSecretAccepted(req);

  if (!verified) {
    // Logged without the body: a rejected report is interesting, and its
    // contents are the caller's, not ours.
    safeLog.warn("sms", "delivery report rejected: provenance not verified", { address, twilioShaped });
    return ACK();
  }

  const id = get("id") ?? get("MessageSid") ?? get("messageId");
  const status = get("status") ?? get("MessageStatus") ?? "";
  if (!id || !status) return ACK();

  await recordDeliveryReport(id, status).catch((err) => {
    safeLog.error("sms", "delivery report could not be recorded", err);
    return false;
  });

  // Constant, regardless of whether anything matched. See the note above.
  return ACK();
}
