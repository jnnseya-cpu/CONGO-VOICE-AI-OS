import { boundedInt, handle } from "@server/core/api";
import { recentActivity } from "@server/ai/agents/reporting";
import type { ModuleType } from "@server/db/schema";
export const GET = handle({ permission: "case:read" }, async ({ req }) => ({ activity: await recentActivity(boundedInt(req.nextUrl.searchParams.get("limit"), 10, 1, 200), (req.nextUrl.searchParams.get("module") as ModuleType | null) ?? undefined) }));
