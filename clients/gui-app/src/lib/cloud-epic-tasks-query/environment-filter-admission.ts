import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { RequiredHostMethodVersion } from "@traycer/protocol/host-transport/remote/rpc-types";

/** Matches `cloudTaskFiltersSchema`'s `.max(50)` bound for `environmentIds`. */
export const MAX_HISTORY_ENVIRONMENT_IDS = 50;

/** The `organization.history` minor that adds `environmentIds`, `taskKindsMatchSeparate`, `ownerEnvironmentId` and `appliedFilterContract`. */
const ORGANIZATION_HISTORY_V14_MINOR = 4;

/**
 * Dispatch floor for `organization.history@1.4` requests carrying
 * `environmentIds` or `taskKindsMatchSeparate: true`. Prevents a host or pool
 * rollback below `@1.4` from stripping those keys on the wire.
 */
export const ORGANIZATION_HISTORY_V14_FLOOR: RequiredHostMethodVersion = {
  method: "organization.history",
  version: { major: 1, minor: ORGANIZATION_HISTORY_V14_MINOR },
} as const;

/**
 * Whether a peer's negotiated `organization.history` supports `@1.4`
 * (`environmentIds`, `taskKindsMatchSeparate`, `appliedFilterContract`). Fails
 * closed on `null` (no handshake yet) and `false` (method unsupported).
 */
export function negotiatedOrganizationHistorySupportsV14(
  version: SchemaVersion | null | false,
): boolean {
  if (version === null || version === false) return false;
  return (
    version.major === ORGANIZATION_HISTORY_V14_FLOOR.version.major &&
    version.minor >= ORGANIZATION_HISTORY_V14_FLOOR.version.minor
  );
}

export type UnsupportedHistoryFilterReason =
  | "environment"
  | "combined-type-labels"
  | "task-kinds"
  | "too-many-environments";

export function unsupportedHistoryFilterMessage(
  reason: UnsupportedHistoryFilterReason,
): { readonly title: string; readonly detail: string } {
  switch (reason) {
    case "environment":
      return {
        title: "Can't filter by environment here",
        detail: "Clear the environment filter to see your tasks.",
      };
    case "combined-type-labels":
      return {
        title: "Can't combine Type and Labels filters here",
        detail: "Clear the Type or Labels filter to see your tasks.",
      };
    case "task-kinds":
      return {
        title: "Can't filter by Type here",
        detail: "Clear the Type filter to see your tasks.",
      };
    case "too-many-environments":
      return {
        title: "Too many environments selected",
        detail: `Select up to ${MAX_HISTORY_ENVIRONMENT_IDS} environments to filter your tasks.`,
      };
  }
}

/**
 * Typed fail-closed refusal raised before caching, rendering, or paging when
 * the active History filter contract cannot be enforced end-to-end (either
 * pre-send on peer capability / client bound or post-response on missing
 * `appliedFilterContract: "v1.4"`). Deliberately distinct from `HostRpcError`
 * so cursor-page handlers surface the refusal banner instead of a generic toast.
 */
export class UnsupportedHistoryFilterError extends Error {
  readonly reason: UnsupportedHistoryFilterReason;

  constructor(reason: UnsupportedHistoryFilterReason) {
    super(unsupportedHistoryFilterMessage(reason).title);
    this.name = "UnsupportedHistoryFilterError";
    this.reason = reason;
  }
}
