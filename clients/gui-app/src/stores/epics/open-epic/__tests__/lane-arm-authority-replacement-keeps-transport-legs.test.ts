/**
 * An authority-epoch replacement over an already-open lane session must keep
 * both transport legs OPEN, and the sync pill must never read "reconnecting"
 * for it.
 *
 * ## Why this suite exists
 *
 * `resetAllPlanes` (`runtime/epic-replica-runtime.ts`), reached whenever the
 * state lane delivers a snapshot with `basis: "authorityEpochChanged"` (or
 * the status lane observes the same epoch move), used to call
 * `control.beginFreshCycle()`. That method resets `hostTransportStatus` /
 * `recordsTransportStatus` back to `"connecting"` WITHOUT closing either
 * socket - but an authority-side replacement does not close the sockets at
 * all, it replaces the replica underneath them. A `StreamSession` that is
 * already `open` never re-reports `open`, so both legs sat on `"connecting"`
 * for the rest of the session and `deriveEpicSyncPillState` derived
 * `"reconnecting"` over a link that was never actually down - the staging
 * "Still reconnecting…" pill (2026-09-04).
 *
 * The fix: `resetAllPlanes` now calls `control.beginAuthorityReplacementCycle()`
 * instead, which resets the per-cycle proofs (snapshot freshness, cloud-sync
 * freshness, migration, fetch error) but leaves both transport legs, the
 * aggregate, `hasConnectedOnce` and `cloudSyncStatus` exactly as the sessions
 * last reported them. `requestFreshSnapshot()` - the CLIENT-driven redial -
 * still uses `beginFreshCycle()`, because it closes and reopens the lane
 * transports itself, so resetting to `"connecting"` there is honest: the
 * legs really do go away and have to report `"open"` again.
 *
 * This suite pins both halves: the authority-replacement path that must keep
 * the legs, and the client-redial path that must still reset them, so a
 * future edit cannot "simplify" one into the other.
 */
import { describe, expect, it } from "vitest";
import type { OpenedStoreForTest } from "../test-support/open-store-for-test";
import { EDITOR_OF_LIVE_TASK, openLaneRig } from "../test-support/lane-arm-rig";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  deriveEpicSyncPillState,
  summarizeEpicWriteCommands,
  type EpicHostDirtyState,
  type EpicSyncPillState,
} from "@/lib/epic-sync-pill-state";
import type { OpenEpicState } from "../store";

async function settle(handle: OpenedStoreForTest): Promise<void> {
  // As many drains as the sibling open-cycle suite names: the command
  // crosses to the worker queue, the send crosses back, the answer crosses
  // again to resolve the record. Nothing in this suite writes, but the same
  // number keeps every projection publish flushed before an assertion reads it.
  await handle.flush();
  await handle.flush();
  await handle.flush();
}

/**
 * Replicates `selectHostDirtyState` from `@/lib/epic-selectors.ts`, which is
 * module-private. Duplicated rather than exported for one caller: this
 * suite reads the store's raw fields directly (`handle.store.getState()`,
 * not a React hook), so it builds the same `EpicSyncPillInputs` a component
 * would get from `useEpicSyncPillState()`.
 */
function hostDirtyStateOf(state: OpenEpicState): EpicHostDirtyState {
  if (!state.hasDirtySnapshotForOpenCycle || state.rootDirty === null) {
    return "unknown";
  }
  if (state.rootDirty) return "dirty";
  return Object.values(state.artifactRoomDirtyByArtifactRoomId).some(
    (dirty) => dirty,
  )
    ? "dirty"
    : "clean";
}

function pillStateOf(state: OpenEpicState): EpicSyncPillState {
  return deriveEpicSyncPillState({
    servedByPool: false,
    hasPendingPoolCommentWrite: false,
    hostTransportStatus: state.hostTransportStatus,
    cloudSyncStatus: state.cloudSyncStatus,
    hasFreshCloudSyncStatus: state.hasFreshCloudSyncStatus,
    hostDirtyState: hostDirtyStateOf(state),
    hasUnsyncedDocClassChanges: state.isDirty,
    writeCommands: summarizeEpicWriteCommands(state.writeCommands),
    hasConnectedOnce: state.hasConnectedOnce,
    // The durability and freshness legs, mapped exactly as
    // `useEpicSyncPillState` maps them (`epic-selectors.ts`).
    durability: state.durabilityStatus ?? undefined,
    localProtection: state.localProtection ?? undefined,
    durabilityLegsNegotiated: state.durabilityLegsNegotiated,
    cloudFreshness: state.cloudFreshness ?? undefined,
    artifactSync: state.artifactSync ?? undefined,
  });
}

describe("an authority-epoch replacement over open lanes keeps both transport legs open and the pill never reads reconnecting", () => {
  it("keeps hostTransportStatus and recordsTransportStatus open across the replacement, and the pill stays synced", async () => {
    const rig = openLaneRig({ unaries: absentLaneUnaries() });
    rig.openLaneSockets();
    rig.deliverStatusSnapshot("authority-epoch-1", EDITOR_OF_LIVE_TASK);
    rig.deliverStateSnapshot("authority-epoch-1", "cold", 1);
    await settle(rig.handle);

    const opened = rig.handle.store.getState();
    expect(opened.hostTransportStatus).toBe("open");
    expect(opened.recordsTransportStatus).toBe("open");
    expect(opened.snapshotLoaded).toBe(true);
    expect(pillStateOf(opened)).toBe("synced");
    const bindingVersionBefore = opened.bindingVersion;

    // The replacement itself: NO transport event accompanies it - the
    // sockets stay exactly as they are, and only the two lanes' next
    // snapshots carry the new epoch. Status first, as the real host sends
    // it: `foldAuthorityEpoch` on the status snapshot is what actually fires
    // the replacement (`epic-status-lane-adapter.ts`), and the state
    // snapshot's own replacement request coalesces into the same one because
    // both name the same transition token.
    rig.deliverStatusSnapshot("authority-epoch-2", EDITOR_OF_LIVE_TASK);
    rig.deliverStateSnapshot("authority-epoch-2", "authorityEpochChanged", 1);
    await settle(rig.handle);

    const replaced = rig.handle.store.getState();
    // Proves the replacement actually ran, rather than the two snapshots
    // above being silently ignored as duplicates.
    expect(replaced.bindingVersion).toBe(bindingVersionBefore + 1);

    // THE REDDENING ASSERTIONS. Before the fix, `resetAllPlanes` called
    // `control.beginFreshCycle()`, which reset both legs to `"connecting"`
    // even though neither socket closed - an already-open `StreamSession`
    // never re-reports `"open"`, so these two stayed `"connecting"` for the
    // rest of the session and the pill derived `"reconnecting"` over a link
    // that was never actually down (the staging "Still reconnecting…" pill,
    // 2026-09-04).
    expect(replaced.hostTransportStatus).toBe("open");
    expect(replaced.recordsTransportStatus).toBe("open");
    expect(replaced.hasConnectedOnce).toBe(true);
    expect(replaced.snapshotLoaded).toBe(true);
    expect(pillStateOf(replaced)).toBe("synced");
    expect(pillStateOf(replaced)).not.toBe("reconnecting");
    expect(pillStateOf(replaced)).not.toBe("connecting");

    rig.handle.dispose();
  });
});

describe("a client-driven requestFreshSnapshot still resets the legs, because it redials and the reopened lanes report open again", () => {
  it("drops both legs to connecting on the redial, then recovers once the reopened sockets report open", async () => {
    const rig = openLaneRig({ unaries: absentLaneUnaries() });
    rig.openLaneSockets();
    rig.deliverStatusSnapshot("authority-epoch-1", EDITOR_OF_LIVE_TASK);
    rig.deliverStateSnapshot("authority-epoch-1", "cold", 1);
    await settle(rig.handle);

    expect(rig.handle.store.getState().hostTransportStatus).toBe("open");
    expect(rig.handle.store.getState().recordsTransportStatus).toBe("open");
    expect(rig.statusFactoryInvocations()).toBe(1);
    expect(rig.stateFactoryInvocations()).toBe(1);

    rig.handle.store.getState().requestFreshSnapshot();
    await settle(rig.handle);

    // The CONTRAST: this path genuinely closes and reopens the sockets, so
    // resetting to "connecting" is honest here - unlike the authority
    // replacement above, these legs really do have to report `"open"` again.
    const redialing = rig.handle.store.getState();
    expect(redialing.hostTransportStatus).toBe("connecting");
    expect(redialing.recordsTransportStatus).toBe("connecting");
    expect(redialing.hasConnectedOnce).toBe(false);

    // The factories were re-invoked by `openTransport()` - a redial that
    // reused the old (now-closed) socket's callbacks would silently do
    // nothing, and this is the assertion that catches that.
    expect(rig.statusFactoryInvocations()).toBe(2);
    expect(rig.stateFactoryInvocations()).toBe(2);

    // Drive the NEWLY captured callbacks - the rig always holds the latest
    // ones - back to open, exactly as a real reconnect would.
    rig.openLaneSockets();
    rig.deliverStatusSnapshot("authority-epoch-1", EDITOR_OF_LIVE_TASK);
    rig.deliverStateSnapshot("authority-epoch-1", "cold", 1);
    await settle(rig.handle);

    const reopened = rig.handle.store.getState();
    expect(reopened.hostTransportStatus).toBe("open");
    expect(reopened.recordsTransportStatus).toBe("open");
    expect(pillStateOf(reopened)).toBe("synced");

    rig.handle.dispose();
  });
});
