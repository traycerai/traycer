/**
 * `EpicLaneUnaries` for a suite whose subject is not the lane unaries.
 *
 * Every member REJECTS, and that is the considered default rather than a
 * convenience. The alternative - resolving `getWorkspaceContext` with an empty
 * context - would be projected into `snapshotMeta` as authoritative, so a suite
 * that never meant to exercise the read would assert against invented repos,
 * folders and a permission role. A rejection is what the refresh policy already
 * handles (log, retry on the next trigger) and it establishes nothing.
 *
 * Keep this helper rejection-only so tests of these reads must supply
 * their own implementations through the real seam.
 */
import type { EpicLaneUnaries } from "../runtime/epic-replica-runtime";

export function absentLaneUnaries(): EpicLaneUnaries {
  return {
    getWorkspaceContext: () =>
      Promise.reject(
        new Error("this suite declared no epic.getWorkspaceContext transport"),
      ),
    retryMigration: () =>
      Promise.reject(
        new Error("this suite declared no epic.retryMigration transport"),
      ),
    retryChatMigration: () =>
      Promise.reject(
        new Error("this suite declared no epic.retryChatMigration transport"),
      ),
  };
}
