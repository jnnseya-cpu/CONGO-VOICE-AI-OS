import { eq } from "drizzle-orm";
import { handle } from "@server/core/api";
import { audit } from "@server/core/audit";
import { forbidden, notFound } from "@server/core/errors";
import { hasPermission } from "@server/core/rbac";
import { assertModuleVisible } from "@server/core/scope";
import { storage } from "@server/core/storage";
import { schema } from "@server/db/client";

/** Streams a stored file to its owner or to officers/admins. */
export const GET = handle<{ id: string }>({ auth: true }, async ({ db, user, params, ip }) => {
  const [f] = await db.select().from(schema.files).where(eq(schema.files.id, params.id));
  if (!f) throw notFound();
  if (f.userId !== user.userId && !hasPermission(user.role, "case:read")) throw forbidden();

  if (f.userId !== user.userId) {
    /*
     * Two things a non-owner read now does that it did not.
     *
     * The module check: `case:read` is held by the three field roles, and this
     * route applied no scope at all, so a teacher could fetch the photograph
     * attached to a health interaction — the attachment being more sensitive
     * than the case they were correctly refused. Scope comes from the linked
     * interaction, since a file carries no module of its own.
     *
     * The audit entry: reading the user directory was recorded as "the cheapest
     * way to exfiltrate citizen contacts", and downloading a citizen's
     * photograph or voice recording was recorded nowhere. The sibling audio
     * route already audits; this one now matches it.
     */
    if (f.interactionId) {
      const [interaction] = await db
        .select({ module: schema.interactions.module })
        .from(schema.interactions)
        .where(eq(schema.interactions.id, f.interactionId));
      if (interaction) assertModuleVisible(user.role, interaction.module);
    }
    await audit({
      action: "file.read",
      actorUserId: user.userId,
      actorRole: user.role,
      entityType: "file",
      entityId: f.id,
      after: { kind: f.kind, mimeType: f.mimeType, ownerUserId: f.userId },
      purpose: "case_handling",
      ip,
    });
  }
  const data = await storage().get(f.storageKey);
  /**
   * A document is downloaded, not rendered.
   *
   * Images and audio are the point of this platform and are displayed inline. A
   * PDF is the one allowlisted type that opens a viewer inside the reader's
   * browser, and the reader is usually a health worker opening somebody else's
   * attachment, so it is sent as a download instead. The filename is fixed rather
   * than echoed: an attacker-supplied name in this header is its own problem.
   */
  const inline = f.mimeType.startsWith("image/") || f.mimeType.startsWith("audio/") || f.mimeType.startsWith("video/");
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": f.mimeType,
      "Content-Length": String(data.length),
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": inline ? "inline" : `attachment; filename="piece-jointe-${f.id}"`,
    },
  });
});
