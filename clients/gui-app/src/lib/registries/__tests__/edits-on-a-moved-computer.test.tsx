/**
 * What a person wrote while their computer was away is saved on it, or in the
 * pool, also when the computer changed meanwhile. The expectations are what
 * 2.0.1 does. The app is the real one; only the servers are scripted.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act } from "@testing-library/react";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openConnectionBlinkRig,
  prepareConnectionBlinkWorld,
} from "@/lib/registries/test-support/epic-session-connection-blink-rig";
import {
  bodyDoc,
  COMPUTER_HOST_ID,
  openProofScenario,
  textOf,
} from "@/lib/registries/test-support/successor-body-rig";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
}));

const BASE = "published words";
const MINE = { kind: "user" as const, id: "synthetic-user" };
const TEAM = { kind: "team" as const, id: "team-a", name: "My team" };

function listedComputer() {
  let row: RemoteHostDirectoryEntry | null = {
    ...keylessDirectoryPq,
    hostId: COMPUTER_HOST_ID,
    label: COMPUTER_HOST_ID,
    kind: "remote",
    websocketUrl: "wss://relay.test/attach",
    version: "1.0.0",
    transportDialability: "dialable",
    publicKey: "pubkey-a",
    owner: MINE,
    registrationRevision: "7",
    access: 1,
    relayFuseGrace: false,
    sandbox: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
  };
  const first = row;
  const findById = (hostId: string) =>
    hostId === COMPUTER_HOST_ID ? row : null;
  const listeners = new Set<() => void>();
  installHostConnectionRegistrySource({
    directory: {
      findById,
      onDirectoryChanged: (listener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    leases: null,
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "owner",
    handlers: {
      "epic.renameArtifact": () => ({ updated: true, committedSeq: null }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: findById,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test",
      identity: {
        userId: "synthetic-user",
        username: "synthetic-user",
        providerHandle: null,
      },
    }),
  );
  onTestFinished(() => {
    resetHostConnectionRegistryForTest();
    spine.dispose();
  });
  const client = spine.createRequesterForHostId(COMPUTER_HOST_ID);
  return {
    client,
    renames: () =>
      messenger.calls
        .filter(({ method }) => method === "epic.renameArtifact")
        .map(({ params }): unknown => Reflect.get(Object(params), "title")),
    list: (next: Partial<RemoteHostDirectoryEntry> | null) => {
      row = next === null ? null : { ...first, ...next };
      act(() => {
        for (const listener of listeners) listener();
      });
    },
  };
}

let restore: (() => void) | null = null;
beforeEach(() => {
  restore = prepareConnectionBlinkWorld();
});
afterEach(() => {
  restore?.();
  restore = null;
});

describe.each([
  { label: "in its room", position: undefined },
  { label: "on the chain", position: 70 },
])(
  "typed while the computer was away, the document $label",
  ({ label, position }) => {
    const slug = label.replaceAll(" ", "-");

    it.each(
      [
        {
          change: "the computer moves to the person's own team",
          next: { owner: TEAM, access: 2 },
        },
        {
          change: "the computer registers again",
          next: { registrationRevision: "12" },
        },
      ].flatMap((each) =>
        ["before the words", "after the words"].map((order) => ({
          ...each,
          order,
        })),
      ),
    )("$change $order", async ({ next, order }) => {
      const computer = listedComputer();
      const name = `${Object.keys(next)[0]}-${slug}-${order.replaceAll(" ", "-")}`;
      const rig = await openConnectionBlinkRig({
        name,
        paragraphs: [BASE],
        position,
        resolveHostClient: (id) =>
          id === COMPUTER_HOST_ID ? computer.client : null,
      });
      const before = __getOpenEpicRegistryForTests().peek(rig.epicId);
      expect(before).not.toBeNull();
      rig.connectionBlinks();
      if (order === "before the words") computer.list(next);
      await rig.type(edits.append(0, "away"));
      if (order === "after the words") computer.list(next);
      expect(computer.client.getActiveHost()).toMatchObject(next);
      await rig.connectionReturns();
      await rig.reaches([`${BASE} away`]);
      expect(
        __getOpenEpicRegistryForTests().peek(rig.epicId),
        "the same session",
      ).toBe(before);
    });

    it("the computer leaves the list and comes back with the same row", async () => {
      const computer = listedComputer();
      const rig = await openConnectionBlinkRig({
        name: `gone-${slug}`,
        paragraphs: [BASE],
        position,
        resolveHostClient: (id) =>
          id === COMPUTER_HOST_ID ? computer.client : null,
      });
      rig.connectionBlinks();
      await rig.type(edits.append(0, "away"));
      computer.list(null);
      computer.list({ access: 2 });
      await rig.connectionReturns();
      await rig.reaches([`${BASE} away`]);
    });
  },
);

describe("a rename made while the computer was away", () => {
  async function renameWhileAway(
    name: string,
    next: Partial<RemoteHostDirectoryEntry>,
  ) {
    const computer = listedComputer();
    const rig = await openConnectionBlinkRig({
      name: `rename-${name.replaceAll(/\W+/g, "-")}`,
      paragraphs: [BASE],
      position: 70,
      resolveHostClient: (id) =>
        id === COMPUTER_HOST_ID ? computer.client : null,
    });
    const registry = __getOpenEpicRegistryForTests();
    const handle = registry.peek(rig.epicId);
    if (handle === null) throw new Error("expected a session");
    await rig.taskStreams(false);
    rig.connectionBlinks();
    await act(() =>
      handle.store.getState().submitWriteCommand({
        kind: "rename-artifact",
        artifactId: rig.artifactId,
        title: "Renamed away",
      }),
    );
    expect(computer.renames()).toEqual([]);
    computer.list(next);
    await rig.taskStreams(true);
    return { computer, kept: registry.peek(rig.epicId) === handle };
  }

  it.each([
    {
      name: "moves to the person's own team",
      next: { owner: TEAM, access: 2 },
    },
    {
      name: "registers again with the same keys",
      next: { registrationRevision: "12" },
    },
  ])("is sent once when the computer $name", async ({ name, next }) => {
    const { computer, kept } = await renameWhileAway(name, next);
    await vi.waitFor(() =>
      expect(computer.renames()).toEqual(["Renamed away"]),
    );
    expect(kept).toBe(true);
  });

  it("goes with its session when the computer comes back with other keys", async () => {
    const { computer, kept } = await renameWhileAway("new keys", {
      publicKey: "pubkey-b",
    });
    expect(kept).toBe(false);
    expect(computer.renames()).toEqual([]);
  });
});

describe("a new session takes over", () => {
  async function typedOnComputer(name: string, nextHostId: string) {
    const computer = listedComputer();
    const scenario = await openProofScenario({
      name,
      hosts: [
        { hostId: COMPUTER_HOST_ID, minor: 5 },
        { hostId: nextHostId, minor: 5 },
      ],
      seed: [BASE],
      seedPosition: 10,
      openedByApp: new Map(),
      resolveHostClient: (id) =>
        id === COMPUTER_HOST_ID ? computer.client : null,
    });
    scenario.first.answers = false;
    scenario.type("away");
    return { scenario, list: computer.list };
  }

  it.each([
    {
      name: "new keys, same owner",
      next: { publicKey: "pubkey-b" },
    },
    {
      name: "new keys and another owner at once",
      next: { publicKey: "pubkey-b", owner: TEAM, access: 2 },
    },
  ])("$name", async ({ name, next }) => {
    const { scenario, list } = await typedOnComputer(
      name.replaceAll(/[ ,]+/g, "-"),
      COMPUTER_HOST_ID,
    );
    const rebuild = vi.spyOn(
      __getOpenEpicRegistryForTests(),
      "releaseForRetryRebuild",
    );
    onTestFinished(() => rebuild.mockRestore());
    const again = await scenario.moveToNext({
      seed: bodyDoc(scenario.artifactId, [BASE], 7901),
      seedPosition: 11,
      movedBy: () => list(next),
    });
    await scenario.settle();
    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(textOf(again.doc, scenario.artifactId)).toEqual([`${BASE} away`]);
  });

  it.each(["before", "during", "after"])(
    "the task goes on in the pool, the owner changes %s that",
    async (order) => {
      const { scenario, list } = await typedOnComputer(
        `pool-${order}`,
        POOL_HOST_ID,
      );
      const moves = () => list({ owner: TEAM, access: 2 });
      if (order === "before") moves();
      // Another copy of the document: only carried words can bring "away".
      const pool = await scenario.moveToNext({
        seed: bodyDoc(scenario.artifactId, [BASE], 7902),
        seedPosition: 11,
        ...(order === "during" ? { beforeReady: moves } : {}),
      });
      if (order === "after") moves();
      await scenario.settle();
      expect(scenario.shown()).toEqual([`${BASE} away`]);
      expect(textOf(pool.doc, scenario.artifactId)).toEqual([`${BASE} away`]);
    },
  );
});
