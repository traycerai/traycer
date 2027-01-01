/**
 * An authority-epoch replacement over an already-open lane session must keep
 * both transport legs OPEN, and the sync pill must never read "reconnecting"
 * for it.
 *
 * ## Why this suite exists
 *
 * Open sessions never repeat their open event. An in-band authority change
 * must preserve both legs, aggregate status, hasConnectedOnce and cloud
 * status or the pill can stay stuck reconnecting.
 * beginAuthorityReplacementCycle clears freshness and migration state but
 * keeps INCOMPATIBLE errors. requestFreshSnapshot uses beginFreshCycle
 * because it closes and reopens both sockets.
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

    // Status arrives first and triggers replacement without a socket event.
    // State reports the same transition token, so both requests coalesce.
    rig.deliverStatusSnapshot("authority-epoch-2", EDITOR_OF_LIVE_TASK);
    rig.deliverStateSnapshot("authority-epoch-2", "authorityEpochChanged", 1);
    await settle(rig.handle);

    const replaced = rig.handle.store.getState();
    // Proves the replacement actually ran, rather than the two snapshots
    // above being silently ignored as duplicates.
    expect(replaced.bindingVersion).toBe(bindingVersionBefore + 1);

    expect(replaced.hostTransportStatus).toBe("open");
    expect(replaced.recordsTransportStatus).toBe("open");
    expect(replaced.hasConnectedOnce).toBe(true);
    expect(replaced.snapshotLoaded).toBe(true);
    expect(pillStateOf(replaced)).toBe("synced");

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

    const redialing = rig.handle.store.getState();
    expect(redialing.hostTransportStatus).toBe("connecting");
    expect(redialing.recordsTransportStatus).toBe("connecting");
    expect(redialing.hasConnectedOnce).toBe(false);

    // Reusing the closed sockets’ callbacks would make the redial ineffective.
    expect(rig.statusFactoryInvocations()).toBe(2);
    expect(rig.stateFactoryInvocations()).toBe(2);

    // The rig drives the latest callbacks.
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
