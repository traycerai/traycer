/**
 * A move to another server is running when the directory names the owner of the
 * computer the window still shows. The app is the real one; the servers' frames
 * are scripted by `test-support/successor-body-rig.ts`.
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
import { act, cleanup } from "@testing-library/react";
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
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  bodyDoc,
  COMPUTER_HOST_ID,
  openProofScenario,
  textOf,
  type ProofScenario,
} from "@/lib/registries/test-support/successor-body-rig";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
}));

const SEED = "published words";

describe("the shown computer's owner becomes known while a move is running", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    vi.restoreAllMocks();
  });

  /** The window shows a computer whose row has a key and does not name an owner yet. */
  async function openOnComputer(
    name: string,
    nextHostId: string,
  ): Promise<{
    readonly scenario: ProofScenario;
    /** The directory now lists this row for the computer. */
    readonly list: (next: Partial<RemoteHostDirectoryEntry>) => void;
    /** The row now names its owner; the key is the same. */
    readonly nameOwner: () => void;
    readonly presentation: () => {
      readonly kind: string;
      readonly targetHostId: string | null;
    };
  }> {
    let row: RemoteHostDirectoryEntry = {
      ...keylessDirectoryPq,
      hostId: COMPUTER_HOST_ID,
      label: COMPUTER_HOST_ID,
      kind: "remote",
      websocketUrl: "wss://relay.test/attach",
      version: "1.0.0",
      transportDialability: "dialable",
      publicKey: "pubkey-a",
      registrationRevision: "7",
      owner: null,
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
    const findById = (hostId: string) =>
      hostId === COMPUTER_HOST_ID ? row : null;
    const rowListeners = new Set<() => void>();
    installHostConnectionRegistrySource({
      directory: {
        findById,
        onDirectoryChanged: (listener) => {
          rowListeners.add(listener);
          return { dispose: () => rowListeners.delete(listener) };
        },
      },
      leases: null,
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      messenger: new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => "late-owner",
        handlers: {},
      }),
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: findById,
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
    );
    onTestFinished(() => {
      resetHostConnectionRegistryForTest();
      spine.dispose();
    });
    const computer = spine.createRequesterForHostId(COMPUTER_HOST_ID);
    const scenario = await openProofScenario({
      name,
      hosts: [
        { hostId: COMPUTER_HOST_ID, minor: 5 },
        { hostId: nextHostId, minor: 5 },
      ],
      seed: [SEED],
      seedPosition: 10,
      openedByApp: new Map(),
      resolveHostClient: (hostId) =>
        hostId === COMPUTER_HOST_ID ? computer : null,
    });
    const list = (next: Partial<RemoteHostDirectoryEntry>) => {
      row = { ...row, ...next };
      act(() => {
        for (const listener of rowListeners) listener();
      });
    };
    return {
      scenario,
      list,
      nameOwner: () => {
        list({ owner: { kind: "user", id: "owner-a" } });
        expect(computer.getActiveHost()?.owner).toEqual(row.owner);
      },
      presentation: () =>
        getEpicSessionController().readTabSnapshot(
          `epic-${name}`,
          `tab-${name}`,
        ).presentation,
    };
  }

  it("the move goes on and installs its successor", async () => {
    const { scenario, nameOwner, presentation } = await openOnComputer(
      "late-owner",
      POOL_HOST_ID,
    );

    const pool = await scenario.moveToNext({
      seed: bodyDoc(scenario.artifactId, [SEED], 7101),
      seedPosition: 11,
      sameAs: scenario.first,
      beforeReady: () => {
        expect(presentation(), "the move is running").toMatchObject({
          kind: "establishing",
          targetHostId: POOL_HOST_ID,
        });
        nameOwner();
      },
    });
    await scenario.settle();

    expect(presentation()).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    expect(scenario.shownBy()).toBe(POOL_HOST_ID);
    scenario.type("after");
    await scenario.settle();
    expect(textOf(pool.doc, scenario.artifactId)).toEqual([`${SEED} after`]);
  });

  it("with the computer gone as well, the words typed at the last moment stay, once", async () => {
    const { scenario, nameOwner, presentation } = await openOnComputer(
      "late-owner-dead",
      POOL_HOST_ID,
    );
    scenario.first.answers = false;

    const pool = await scenario.moveToNext({
      seed: scenario.first.doc,
      seedPosition: 11,
      sameAs: scenario.first,
      beforeReady: () => {
        expect(presentation(), "the move is running").toMatchObject({
          kind: "establishing",
          targetHostId: POOL_HOST_ID,
        });
        scenario.type("last");
        scenario.faultWorker(scenario.first);
        nameOwner();
      },
    });
    await scenario.settle();

    expect(presentation()).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    expect(scenario.shownBy()).toBe(POOL_HOST_ID);
    expect(scenario.shown()).toEqual([`${SEED} last`]);
    expect(pool.received(), "sent once").toHaveLength(1);
    expect(textOf(pool.doc, scenario.artifactId)).toEqual([`${SEED} last`]);
  });

  it("keeps the document and its unsent words when the computer's row is withheld and then registers again", async () => {
    const { scenario, list } = await openOnComputer(
      "registered-again",
      COMPUTER_HOST_ID,
    );
    const before = scenario.shownBy();
    scenario.first.answers = false;
    scenario.type("unsent");
    list({ withheld: true, websocketUrl: null });
    expect(scenario.shownBy()).toBe(before);
    expect(scenario.shown()).toEqual([`${SEED} unsent`]);

    const again = await scenario.moveToNext({
      seed: bodyDoc(scenario.artifactId, [SEED], 7201),
      seedPosition: 11,
      movedBy: () =>
        list({
          withheld: undefined,
          websocketUrl: "wss://relay.test/attach",
          registrationRevision: "12",
        }),
    });
    await scenario.settle();

    expect(scenario.shown()).toEqual([`${SEED} unsent`]);
    expect(textOf(again.doc, scenario.artifactId)).toEqual([`${SEED} unsent`]);
  });

  it("keeps words with the person once the access they were typed under ends, also after the move", async () => {
    const { scenario, list } = await openOnComputer(
      "ended-after-move",
      POOL_HOST_ID,
    );
    list({ owner: { kind: "team", id: "team-a", name: "A" }, access: 1 });
    scenario.first.answers = false;
    scenario.type("unsent");

    const pool = await scenario.moveToNext({
      seed: bodyDoc(scenario.artifactId, [SEED], 7401),
      seedPosition: 11,
    });
    expect(pool.received()).toEqual([]);
    list({ access: 2 });
    await scenario.settle();

    expect(pool.received()).toEqual([]);
    expect(scenario.shown()).toEqual([SEED]);
    expect(
      __getOpenEpicRegistryForTests().retainedCountForTests(scenario.epicId),
    ).toBe(1);
  });

  it.each([
    {
      name: "the computer goes to another owner",
      next: { owner: { kind: "team" as const, id: "team-b", name: "B" } },
    },
    { name: "the same row returns after access ended", next: { access: 2 } },
  ])(
    "opens the document anew when $name, and gives it none of the unsent words",
    async ({ name, next }) => {
      const { scenario, list } = await openOnComputer(
        name.replaceAll(" ", "-"),
        COMPUTER_HOST_ID,
      );
      list({ owner: { kind: "team", id: "team-a", name: "A" }, access: 1 });
      scenario.first.answers = false;
      scenario.type("unsent");
      expect(scenario.shown()).toEqual([`${SEED} unsent`]);

      const again = await scenario.moveToNext({
        seed: bodyDoc(scenario.artifactId, [SEED], 7301),
        seedPosition: 11,
        movedBy: () => list(next),
      });
      await scenario.settle();

      expect(again.received()).toEqual([]);
      expect(textOf(again.doc, scenario.artifactId)).toEqual([SEED]);
      expect(scenario.shown()).toEqual([SEED]);
      expect(
        __getOpenEpicRegistryForTests().retainedCountForTests(scenario.epicId),
      ).toBe(1);
    },
  );
});
