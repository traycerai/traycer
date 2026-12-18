import type { SchemaVersion } from "@traycer/protocol/framework/index";

/** The `organization.history` minor that first accepts `filters.taskKinds`. */
const ORGANIZATION_HISTORY_FACTORY_FILTER_MINOR = 3;

/**
 * Whether a peer's negotiated `organization.history` accepts `filters.taskKinds`
 * and preserves task `kind`/`appearance` on returned rows. Fails closed on
 * `null` (no handshake yet) and `false` (method unsupported).
 */
export function negotiatedOrganizationHistorySupportsTaskKinds(
  version: SchemaVersion | null | false,
): boolean {
  if (version === null || version === false) return false;
  return (
    version.major === 1 &&
    version.minor >= ORGANIZATION_HISTORY_FACTORY_FILTER_MINOR
  );
}
