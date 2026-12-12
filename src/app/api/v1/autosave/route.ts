import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { handle } from "@server/core/api";
import { schema } from "@server/db/client";

const Body = z.object({
  clientKey: z.string().min(1).max(120),
  module: z.enum(["health", "agriculture", "education", "general"]).default("general"),
  language: z.enum(["fr", "ln", "kg", "sw", "lua"]).optional(),
  payload: z.record(z.string(), z.unknown()),
});

/**
 * How many drafts one account may keep.
 *
 * A draft is created per `clientKey`, the caller chooses the key, and this route
 * is exempt from rate limiting because the client saves continuously while
 * somebody types. Those three together meant any account — including the
 * anonymous session a citizen gets for free — could create unbounded rows of up
 * to the JSON body limit each, for ever.
 *
 * Twenty is far more than a person has half-finished forms, and the oldest is
 * dropped rather than the write refused: losing the stalest draft is better
 * than refusing to save what somebody is typing now.
 */
const MAX_DRAFTS_PER_USER = 20;

/** Upsert a draft (text typed, recording state, selections…). Called continuously by the client. */
export const PUT = handle({ permission: "autosave:write", limit: "none" }, async ({ db, user, json }) => {
  const body = await json(Body);
  const [existing] = await db.select().from(schema.autosaveDrafts).where(and(eq(schema.autosaveDrafts.userId, user.userId), eq(schema.autosaveDrafts.clientKey, body.clientKey)));
  if (existing) {
    const [row] = await db.update(schema.autosaveDrafts).set({ payload: body.payload, module: body.module, language: body.language ?? existing.language, version: existing.version + 1, updatedAt: new Date() }).where(eq(schema.autosaveDrafts.id, existing.id)).returning();
    return { draft: row };
  }
  const mine = await db
    .select({ id: schema.autosaveDrafts.id })
    .from(schema.autosaveDrafts)
    .where(eq(schema.autosaveDrafts.userId, user.userId))
    .orderBy(desc(schema.autosaveDrafts.updatedAt));
  if (mine.length >= MAX_DRAFTS_PER_USER) {
    const surplus = mine.slice(MAX_DRAFTS_PER_USER - 1).map((d) => d.id);
    await db.delete(schema.autosaveDrafts).where(inArray(schema.autosaveDrafts.id, surplus));
  }
  const [row] = await db.insert(schema.autosaveDrafts).values({ userId: user.userId, clientKey: body.clientKey, module: body.module, language: body.language, payload: body.payload }).returning();
  return { draft: row };
});

export const GET = handle({ permission: "autosave:write", limit: "none" }, async ({ req, db, user }) => {
  const key = req.nextUrl.searchParams.get("clientKey");
  const rows = await db.select().from(schema.autosaveDrafts).where(and(eq(schema.autosaveDrafts.userId, user.userId), key ? eq(schema.autosaveDrafts.clientKey, key) : undefined)).orderBy(desc(schema.autosaveDrafts.updatedAt)).limit(20);
  return { drafts: rows };
});
