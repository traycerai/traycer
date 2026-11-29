import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ArtifactBodyCarryManifest } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { __setAgentActivityPlaneAnsweringForTests } from "@/stores/agent-activity-store";
import {
  resetAgentActivity,
} from "@/__tests__/agent-activity-harness";
import {
  OpenEpicSessionRegistry,
} from "@/stores/epics/open-epic/session-registry";
import type {
  ArtifactBodyResidentLease,
  OpenEpicBodyCarryPlacement,
} from "@/stores/epics/open-epic/store";
import { stageArtifactBodyReplay } from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { reserveEpicSessionBodyCarry } from "../epic-session-body-carry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";

const EPIC_ID = "epic-shared-carry-lease";
const USER_ID = "user-shared-carry-lease";
const ARTIFACT_ID = "spec-shared-carry-lease";

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolvePromise!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: (value) => resolvePromise(value) };
}

beforeEach(() => {
  __setAgentActivityPlaneAnsweringForTests();
});

afterEach(() => {
  resetAgentActivity();
});

function bodyDoc(text: string, clientId: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc
    .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
    .insert(0, [paragraph]);
  return doc;
}

function appendParagraph(doc: Y.Doc, text: string): void {
  const body = doc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID));
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  body.insert(body.length, [paragraph]);
}

function replaySource(
  sourceDocGuid: string,
  text: string,
  clientId: number,
  addUnknownRoot: boolean,
): ArtifactBodyCarryManifest["bodies"][number]["source"] {
  const base = bodyDoc("published words", clientId);
  const local = new Y.Doc();
  Y.applyUpdate(local, Y.encodeStateAsUpdate(base));
  local.clientID = clientId + 1000;
  appendParagraph(local, text);
  if (addUnknownRoot) local.getMap("unsupported-root").set("value", text);
  const source = {
    sourceDocGuid,
    baseUpdate: Y.encodeStateAsUpdate(base),
    localUpdate: Y.encodeStateAsUpdate(local),
    includedLocalSequence: 1,
  };
  base.destroy();
  local.destroy();
  return source;
}

function createHandle(
  hostId: string,
  manifest: ArtifactBodyCarryManifest | undefined,
): OpenedStoreForTest {
  const base = openStoreForTest({
    epicId: EPIC_ID,
    userId: USER_ID,
    factories: {
      streamClientFactory: () => ({
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      }),
      laneSelection: null,
    },
    writeCommand: null,
  });
  const handle: OpenedStoreForTest = {
    ...base,
    hostId,
    ...(manifest === undefined
      ? {}
      : {
          pinBodyCarry: (_signal: AbortSignal) => ({
            manifest: Promise.resolve(manifest),
            isCurrent: () => true,
          }),
        }),
  };
  return handle;
}

describe("reserveEpicSessionBodyCarry", () => {
  it("keeps one artifact lease while another same-artifact source remains unplaced", async () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    const firstSource = createHandle("host-a", {
      complete: true,
      bodies: [
        {
          artifactId: ARTIFACT_ID,
          source: replaySource("guid-first-source", "first retained edit", 101, false),
        },
      ],
    });
    firstSource.store.setState({ isDirty: true });
    const secondSource = createHandle(POOL_HOST_ID, {
      complete: true,
      bodies: [
        {
          artifactId: ARTIFACT_ID,
          source: replaySource("guid-second-source", "second retained edit", 202, true),
        },
      ],
    });
    const identity = {
      hostStamp: "host-a",
      ownerIdentityKey: "owner-a",
      editsTransferredToReplacement: false,
      keepsBodyCarrySource: true as const,
    };
    registry.acquireMounted(EPIC_ID, () => firstSource);
    expect(
      registry.replaceMounted(EPIC_ID, firstSource, secondSource, identity),
    ).toBe(true);
    secondSource.store.setState({
      isDirty: true,
      retainedUnsyncedEdits: { liveIsDirty: true },
    });

    const placementsDeferred = deferred<
      readonly OpenEpicBodyCarryPlacement[]
    >();
    const successorBase = createHandle("host-b", undefined);
    const successor: OpenedStoreForTest = {
      ...successorBase,
      reserveBodyCarry: (incoming) => {
        void incoming.then(placementsDeferred.resolve);
      },
    };
    let leaseReleaseCount = 0;
    let resolveLeaseAcquired: (() => void) | null = null;
    const leaseAcquired = new Promise<void>((resolve) => {
      resolveLeaseAcquired = resolve;
    });
    const residentLease: ArtifactBodyResidentLease = {
      resident: Promise.resolve(),
      release: () => {
        leaseReleaseCount += 1;
      },
    };
    successor.store.setState({
      acquireResidentArtifactBodyLease: (artifactId, retention) => {
        expect(artifactId).toBe(ARTIFACT_ID);
        expect(retention).toBe("immediate");
        resolveLeaseAcquired?.();
        return residentLease;
      },
    });
    const reservation = reserveEpicSessionBodyCarry(
      registry,
      secondSource,
      successor,
    );
    if (reservation === null) throw new Error("expected a carry reservation");
    expect(reservation.keepsOutgoing).toBe(true);
    expect(
      registry.replaceMounted(EPIC_ID, secondSource, successor, {
        ...identity,
        hostStamp: POOL_HOST_ID,
      }),
    ).toBe(true);
    reservation.start();
    const placements = await placementsDeferred.promise;
    await leaseAcquired;
    expect(placements).toHaveLength(2);
    expect(placements.map(({ artifactId }) => artifactId)).toEqual([
      ARTIFACT_ID,
      ARTIFACT_ID,
    ]);
    expect(placements[0]?.source.sourceDocGuid).toBe("guid-first-source");
    expect(placements[1]?.source.sourceDocGuid).toBe("guid-second-source");

    const target = bodyDoc("published words", 901);
    const first = placements[0];
    const second = placements[1];
    if (first === undefined || second === undefined) {
      throw new Error("expected both retained body placements");
    }
    const firstPlacement = stageArtifactBodyReplay(
      ARTIFACT_ID,
      target,
      first.source,
      [],
    );
    expect(firstPlacement.kind).toBe("placed");
    if (firstPlacement.kind !== "placed" || firstPlacement.update === null) {
      throw new Error("expected the first edit to place on the target seed");
    }
    Y.applyUpdate(target, firstPlacement.update);
    expect(
      target
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
        .toJSON(),
    ).toContain("first retained edit");

    const secondPlacement = stageArtifactBodyReplay(
      ARTIFACT_ID,
      target,
      second.source,
      [],
    );
    expect(secondPlacement.kind).toBe("unplaced");
    first.covered();
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([secondSource]);
    expect(leaseReleaseCount).toBe(0);

    const next = createHandle("host-c", undefined);
    expect(
      registry.replaceMounted(EPIC_ID, successor, next, {
        hostStamp: "host-b",
        ownerIdentityKey: "owner-b",
        editsTransferredToReplacement: true,
      }),
    ).toBe(true);
    expect(leaseReleaseCount).toBe(1);
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([secondSource]);

    target.destroy();
    registry.disposeAll();
  });
});
