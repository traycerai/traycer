/** Availability as reported by the body lane and read by a mounted tile. */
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
import type { EpicArtifactRoomAvailability } from "@/stores/epics/open-epic/types";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";

const ARTIFACT = "art-1";
const EPOCH = "epoch-1";

/** What the tile actually reads. Both readers, because both are consumed. */
function availabilityAsTileSeesIt(handle: OpenedStoreForTest): {
  readonly projected: EpicArtifactRoomAvailability | undefined;
  readonly derived: EpicArtifactRoomAvailability;
} {
  const state = handle.store.getState();
  return {
    projected: state.artifactRooms.stateByArtifactId[ARTIFACT],
    derived: state.getArtifactBodyAvailability(ARTIFACT),
  };
}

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

function createBodyLane() {
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let bodyCallbacks: ArtifactStreamCallbacks | null = null;
  let bodySubscribes = 0;

  const statusFactory: EpicStatusStreamClientFactory = (_epicId, cbs) => {
    statusCallbacks = cbs;
    return { close: () => undefined };
  };
  const stateFactory: EpicStateStreamClientFactory = () => ({
    close: () => undefined,
  });
  const artifactFactory: ArtifactStreamClientFactory = ({ callbacks: cbs }) => {
    bodySubscribes += 1;
    // Capture each new subscription. The adapter ignores callbacks from
    // earlier generations.
    bodyCallbacks = cbs;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      close: () => undefined,
    };
  };

  const laneSelection: EpicLaneSelectionSources = {
    // Relay support stays unknown, so the probe must install the lanes.
    support: () => "unknown",
    subscribeSupport: () => () => {},
    unaries: absentLaneUnaries(),
    stateStreamClientFactory: stateFactory,
    statusStreamClientFactory: statusFactory,
    artifactStreamClientFactory: artifactFactory,
  };
  const handle = openStoreForTest({
    epicId: "epic-availability-lanes",
    userId: null,
    factories: { laneSelection },
    writeCommand: null,
  });

  function liveBody(): ArtifactStreamCallbacks {
    if (bodyCallbacks === null) throw new Error("no body lane was opened");
    return bodyCallbacks;
  }
  function unavailable(terminal: boolean): void {
    const parsed = artifactSubscribeServerFrameSchemaV10.parse({
      kind: "unavailable",
      hasBinaryPayload: false,
      authorityEpoch: EPOCH,
      artifactId: ARTIFACT,
      code: "bodyUnavailable",
      reason: "the host cannot materialise this body",
      terminal,
    });
    if (parsed.kind !== "unavailable") {
      throw new Error(`expected an unavailable frame, got ${parsed.kind}`);
    }
    liveBody().onUnavailable(parsed);
  }

  return {
    handle,
    open(): void {
      if (statusCallbacks === null) throw new Error("no status client");
      // Installs the lanes off the probe's outcome, and names the epoch a body
      // lane attaches under.
      statusCallbacks.onSnapshot(statusSnapshot(), true);
      // The tile mounting is what opens the body lane on this arm.
      handle.store.getState().acquireArtifactBodyLease(ARTIFACT);
    },
    reportServing(): void {
      const seed = new Y.Doc();
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: EPOCH,
        artifactId: ARTIFACT,
        docGuid: "guid-1",
        // A REAL vector. The schema accepts any string, but the tier decodes
        // it, so `""` is not "no vector" here - it is a malformed one.
        stateVectorBase64: encodeDocStateVectorBase64(seed),
      });
      if (parsed.kind !== "doc") {
        throw new Error(`expected a doc frame, got ${parsed.kind}`);
      }
      liveBody().onDoc(parsed, Y.encodeStateAsUpdate(seed));
      seed.destroy();
    },
    reportGivenUp: () => unavailable(true),
    reportRetrying: () => unavailable(false),
    cycleTransport(): void {
      // Exercise a reconnect that retains the body handle.
      liveBody().onConnectionStatus("reconnecting", null, null, null);
      liveBody().onConnectionStatus("open", null, null, null);
    },
    reopenAfterGivingUp(): void {
      if (statusCallbacks === null) throw new Error("no status client");
      // The terminal body is detached. Drive the surviving control lane from
      // a known non-open state because a first open is not a reconnect.
      const before = bodySubscribes;
      statusCallbacks.onConnectionStatus("reconnecting", null, null, null);
      statusCallbacks.onConnectionStatus("open", null, null, null);
      if (bodySubscribes <= before) {
        throw new Error(
          `the reconnect edge opened no new body subscription (still ${String(bodySubscribes)})`,
        );
      }
    },
  };
}

describe("artifact body availability", () => {
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    for (const handle of opened.splice(0)) handle.dispose();
  });

  function armUnderTest() {
    const arm = createBodyLane();
    opened.push(arm.handle);
    arm.open();
    return arm;
  }

  it("a body the host is serving reads READY", () => {
    // A ready frame must reach the availability map under the artifact id.
    const arm = armUnderTest();
    arm.reportServing();

    expect(availabilityAsTileSeesIt(arm.handle)).toEqual({
      projected: "ready",
      derived: "ready",
    });
  });

  it("a body the host has given up on reads UNAVAILABLE", () => {
    const arm = armUnderTest();
    arm.reportGivenUp();

    expect(availabilityAsTileSeesIt(arm.handle)).toEqual({
      projected: "unavailable",
      derived: "unavailable",
    });
  });

  it("a body the host is still retrying reads RETRYING", () => {
    // The member that makes this a tri-state rather than a boolean: a tile
    // shows a transient state without tearing its editor down.
    const arm = armUnderTest();
    arm.reportRetrying();

    expect(availabilityAsTileSeesIt(arm.handle)).toEqual({
      projected: "retrying",
      derived: "retrying",
    });
  });

  it("a body the host has said NOTHING about reads unavailable - absence is not readiness", () => {
    const arm = armUnderTest();

    const seen = availabilityAsTileSeesIt(arm.handle);
    expect(seen.projected).toBeUndefined();
    expect(seen.derived).toBe("unavailable");
  });

  it("moves READY -> UNAVAILABLE -> READY, ending where it started", () => {
    const arm = armUnderTest();

    arm.reportServing();
    expect(availabilityAsTileSeesIt(arm.handle).derived).toBe("ready");

    arm.reportGivenUp();
    expect(availabilityAsTileSeesIt(arm.handle).derived).toBe("unavailable");

    arm.reopenAfterGivingUp();
    arm.reportServing();
    expect(availabilityAsTileSeesIt(arm.handle).derived).toBe("ready");
  });

  it("re-announces after the transport cycles, rather than latching the drop", () => {
    const arm = armUnderTest();
    arm.reportServing();
    expect(availabilityAsTileSeesIt(arm.handle).derived).toBe("ready");

    arm.cycleTransport();
    arm.reportServing();

    expect(availabilityAsTileSeesIt(arm.handle)).toEqual({
      projected: "ready",
      derived: "ready",
    });
  });
});
