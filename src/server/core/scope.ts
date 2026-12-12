/**
 * Module scope, applied to the citizen data a case is made of — not just to the case.
 *
 * `ROLE_MODULE_SCOPE` says a community health worker sees health, an agronomist
 * agriculture, a teacher education. `/api/v1/cases` enforced it. Nothing else
 * did, and `case:read` is held by all three of those roles — so the scope was
 * decorative:
 *
 *   • `/api/v1/interactions/{id}` — the citizen's own words, any module
 *   • `/api/v1/interactions/{id}/audio` — the recording of them saying it
 *   • `/api/v1/files/{id}` — the photograph of the child
 *   • `/api/v1/sessions/{id}` — the conversation around it
 *
 * A teacher could not open a health *case*, and could open the photograph
 * attached to it. That is the wrong way round: the attachment is the sensitive
 * part. On this platform the file in question is a photograph of a sick child
 * or a voice recording of a mother describing symptoms, so the gap was a
 * cross-module disclosure of exactly the data the module split exists to
 * contain.
 *
 * Roles with no module scope — `gov_admin`, `platform_admin`, `ngo` — are
 * unaffected, because national supervision is the point of those roles. The
 * owner of a record always reaches their own.
 */
import "server-only";

import { forbidden } from "./errors";
import { moduleScopeFor } from "./rbac";
import type { ModuleType, Role } from "@server/db/schema";

/**
 * Throw unless this role may see this module.
 *
 * A record with no module recorded (`null`) is visible to a scoped role: the
 * alternative is that a general enquiry nobody classified becomes unreachable
 * by every field officer, which would break triage rather than secure it.
 */
export function assertModuleVisible(role: Role, module: ModuleType | null | undefined): void {
  const scope = moduleScopeFor(role);
  if (scope === null) return;
  if (module === null || module === undefined) return;
  if (!scope.includes(module)) throw forbidden();
}

/** True when this role may see this module. The non-throwing form, for filters. */
export function moduleVisible(role: Role, module: ModuleType | null | undefined): boolean {
  const scope = moduleScopeFor(role);
  if (scope === null) return true;
  if (module === null || module === undefined) return true;
  return scope.includes(module);
}
