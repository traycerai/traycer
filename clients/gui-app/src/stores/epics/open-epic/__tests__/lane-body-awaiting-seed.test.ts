/**
 * The cold open on the lane arm, end to end: a tile mounts before the host has
 * sent a byte, and its body still arrives.
 *
 * ## The defect this pins
 *
 * Taking the lease opens artifact.subscribe before bytes arrive. Keep it
 * open while waiting. The lane key stays equal to the artifact id, so
 * the tile cannot rely on a key change to reacquire the lease.
 *
 * ## Why it is pinned HERE rather than one layer down
 *
 * Only the full path exercises subscription, waiting, seed and installation.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type {
  ArtifactStreamClientFactory,
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { artifactSubscribeServerFrameSchemaV10 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";

const ARTIFACT = "art-1";
const EPOCH = "epoch-1";

function statusSnapshot(): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: EPOCH,
    securityEpoch: 1,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a snapshot frame, got ${parsed.kind}`);
  }
  return parsed;
}

interface LaneRig {
  readonly handle: OpenedStoreForTest;
  /** Install the lanes and mount a tile - the cold open, in that order. */
  open(): Promise<void>;
  seed(): Promise<void>;
  subscribeCount(): number;
  subscriptionIsOpen(): boolean;
}

function createLaneRig(): LaneRig {
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let bodyCallbacks: ArtifactStreamCallbacks | null = null;
  let subscribes = 0;
  let closes = 0;

  const statusFactory: EpicStatusStreamClientFactory = (_epicId, cbs) => {
    statusCallbacks = cbs;
    return { close: () => undefined };
  };
  const stateFactory: EpicStateStreamClientFactory = () => ({
    close: () => undefined,
  });
  const artifactFactory: ArtifactStreamClientFactory = ({ callbacks }) => {
    subscribes += 1;
    bodyCallbacks = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      // COUNTED, because "the subscription is still open" is a claim about
      // something NOT happening, and the close is the only event that could
      // falsify it.
      close: () => {
        closes += 1;
      },
    };
  };

  const laneSelection: EpicLaneSelectionSources = {
    // The relay shape: support never resolves, so the probe's own outcome is
    // what installs the lanes - the way a real remote connection reaches this
    // arm, rather than a manifest a test resolved by hand.
    support: () => "unknown",
    subscribeSupport: () => () => {},
    unaries: absentLaneUnaries(),
    stateStreamClientFactory: stateFactory,
    statusStreamClientFactory: statusFactory,
    artifactStreamClientFactory: artifactFactory,
  };

  const handle = openStoreForTest({
    epicId: "epic-awaiting-seed",
    userId: null,
    factories: {
      laneSelection,
    },
    writeCommand: null,
  });

  function liveBody(): ArtifactStreamCallbacks {
    if (bodyCallbacks === null) throw new Error("no body lane was opened");
    return bodyCallbacks;
  }

  return {
    handle,
    async open(): Promise<void> {
      if (statusCallbacks === null) throw new Error("no status client");
      statusCallbacks.onSnapshot(statusSnapshot(), true);
      handle.store.getState().acquireArtifactBodyLease(ARTIFACT);
      // The lease is a `body/materialize` CALL, so the answer - awaiting or
      // granted - lands a microtask later.
      await handle.flush();
    },
    async seed(): Promise<void> {
      const donor = new Y.Doc();
      // Use the protocol fragment name so the store reads the seeded bytes.
      donor
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .insert(0, [new Y.XmlText("hello")]);
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: EPOCH,
        artifactId: ARTIFACT,
        docGuid: "guid-1",
        // A REAL vector: the tier decodes it, so `""` would be a malformed one
        // rather than an absent one.
        stateVectorBase64: encodeDocStateVectorBase64(donor),
      });
      if (parsed.kind !== "doc") {
        throw new Error(`expected a doc frame, got ${parsed.kind}`);
      }
      liveBody().onDoc(parsed, Y.encodeStateAsUpdate(donor));
      // The first flush delivers ready. The resulting body/materialize retry
      // queues its answer behind that flush, requiring a second one.
      await handle.flush();
      await handle.flush();
    },
    subscribeCount: () => subscribes,
    subscriptionIsOpen: () => subscribes > 0 && closes < subscribes,
  };
}

describe("a body leased before its seed arrives", () => {
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    for (const handle of opened.splice(0)) handle.dispose();
  });

  function rigUnderTest(): LaneRig {
    const rig = createLaneRig();
    expect(
      rig.handle.store.getState().getArtifactFragment(ARTIFACT),
    ).toBeNull();
    expect(
      rig.handle.store.getState().getArtifactFragment("missing"),
    ).toBeNull();
    expect(rig.subscribeCount()).toBe(0);

    opened.push(rig.handle);
    return rig;
  }

  it("keeps its subscription open through the wait, and materializes when the frame lands", async () => {
    const rig = rigUnderTest();
    await rig.open();

    // An open subscription can still be waiting for its first bytes.
    expect(rig.subscribeCount()).toBe(1);
    expect(rig.subscriptionIsOpen()).toBe(true);
    expect(
      rig.handle.store.getState().getArtifactFragment(ARTIFACT),
    ).toBeNull();

    await rig.seed();

    // Retrying materialization on ready preserves document identity.
    expect(
      rig.handle.store.getState().getArtifactBodyAvailability(ARTIFACT),
    ).toBe("ready");
    const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    if (fragment === null) throw new Error("expected a materialized fragment");
    expect(fragment.doc).not.toBeNull();
    // A non-null fragment can be empty. Use toJSON to check its contents.
    expect(fragment.toJSON()).toContain("hello");
  });

  it("does not re-subscribe to deliver the body: the ORIGINAL subscription is the one that seeds it", async () => {
    // Reopening the subscription could also deliver bytes, at the cost of
    // another round trip and a fresh seed per body.
    const rig = rigUnderTest();
    await rig.open();
    await rig.seed();

    expect(rig.subscribeCount()).toBe(1);
    expect(rig.subscriptionIsOpen()).toBe(true);
  });
});
