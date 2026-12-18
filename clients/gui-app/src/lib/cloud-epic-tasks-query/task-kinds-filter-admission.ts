import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { RequiredHostMethodVersion } from "@traycer/protocol/host-transport/remote/rpc-types";

/** The `organization.history` minor that first accepts `filters.taskKinds`. */
const ORGANIZATION_HISTORY_FACTORY_FILTER_MINOR = 3;

/**
 * Dispatch floor for `organization.history` requests carrying `filters.taskKinds`.
 * Prevents a host that rolled back below `@1.3` after the last recorded handshake
 * from stripping `taskKinds` on the wire and answering with an unfiltered page.
 */
export const ORGANIZATION_HISTORY_TASK_KINDS_FLOOR: RequiredHostMethodVersion =
  {
    method: "organization.history",
    version: { major: 1, minor: ORGANIZATION_HISTORY_FACTORY_FILTER_MINOR },
  } as const;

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
    version.major === ORGANIZATION_HISTORY_TASK_KINDS_FLOOR.version.major &&
    version.minor >= ORGANIZATION_HISTORY_TASK_KINDS_FLOOR.version.minor
  );
}
