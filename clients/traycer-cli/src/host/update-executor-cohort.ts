import type { HostInstallPlatform } from "../manifest/host-install";

/**
 * The eligible type represents executor capability across platforms. Keep
 * rollout selection in `decideUpdateExecutorCohort` so tests can exercise a
 * platform even when release policy disables it.
 */
export type UpdateExecutorCohortVerdict =
  | { readonly kind: "shadow"; readonly reason: "disabled" }
  | {
      readonly kind: "eligible";
      readonly platform: HostInstallPlatform;
    };

export function decideUpdateExecutorCohort(
  platform: HostInstallPlatform,
): UpdateExecutorCohortVerdict {
  // THE CUTOVER. This is intentionally static release policy, not a test-only
  // runtime switch: `host update` now runs every arm on the attempt executor
  // from `host/update-run.ts`, on every shipped platform, and the shadow
  // verdict this used to return would refuse the command outright.
  //
  // Keeping the decision as a function - rather than deleting the gate - is
  // what leaves one explicit, mockable place for a future rollout to narrow,
  // and what keeps every caller's `!== "eligible"` arm reachable in tests.
  return { kind: "eligible", platform };
}
