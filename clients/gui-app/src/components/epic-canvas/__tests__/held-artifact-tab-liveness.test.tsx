import { Profiler } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { makeBlankTileRef } from "@/stores/epics/canvas/tile-schema/blank-tile";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { ActiveTabBody } from "@/components/epic-canvas/canvas/tab-group-view";
import { useEpicRouteSynchronization } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import { TooltipProvider } from "@/components/ui/tooltip";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { prepareHeldBodyReleaseWorld } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  bodyDoc,
  COMPUTER_HOST_ID,
  openProofScenario,
  type ProofServer,
} from "@/lib/registries/test-support/successor-body-rig";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { EpicSessionProvider } from "@/providers/epic-session-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useEpicCanvas, useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

const NAME = "held-artifact-tab-liveness";
const EPIC_ID = `epic-${NAME}`;
const TAB_ID = `tab-${NAME}`;
const INSTANCE_ID = "spec-instance";
const TEXT = "Words in the outgoing editor";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: () => EPIC_ID,
  useRouter: () => ({
    history: {},
    state: {
      location: { pathname: `/epics/${EPIC_ID}/${TAB_ID}`, search: {} },
    },
  }),
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  const { HostClient } =
    await import("@traycer-clients/shared/host-client/host-client");
  const { MockHostMessenger } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-messenger");
  const { hostRpcRegistry } = await import("@traycer/protocol/host/index");
  const client = new HostClient({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: () => null,
    messenger: new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "held-artifact-tab-test",
      handlers: {},
    }),
  });
  return {
    ...actual,
    useHostClient: () => client,
    useHostRuntimeClient: () => client,
  };
});

let restoreWorld: (() => void) | undefined;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  cleanup();
  restoreWorld?.();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
});

function RouteEffects() {
  useEpicRouteSynchronization({
    epicId: EPIC_ID,
    tabId: TAB_ID,
    focusedAt: undefined,
    focusArtifactId: undefined,
    focusThreadId: undefined,
    focusPaneId: undefined,
    focusTileInstanceId: undefined,
    focusAgentPublicId: undefined,
  });
  return null;
}

function SpecPane() {
  const canvas = useEpicCanvas(TAB_ID);
  if (canvas.root?.kind !== "pane") return null;
  const tile = canvas.tilesByInstanceId[INSTANCE_ID];
  return tile === undefined ? null : (
    <ActiveTabBody
      activeTab={tile}
      epicId={EPIC_ID}
      tabId={TAB_ID}
      groupId={canvas.root.id}
      selected
      globallyActive
    />
  );
}

function renderSpecPane(sweep: boolean, onCommit: () => void) {
  const ref = { kind: "epic", id: TAB_ID } as const;
  const itemId = `tab:epic:${TAB_ID}`;
  useTabsStore.setState({
    items: [{ kind: "tab", id: itemId, ref }],
    activeItemId: itemId,
    stripOrder: [ref],
  });
  const client = new QueryClient();
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://example.test",
    authnBaseUrl: "https://example.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  return render(
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <TooltipProvider>
          <EpicAccessCoordinator />
          <EpicSessionProvider epicId={EPIC_ID} tabId={TAB_ID}>
            <EpicSessionGate fallback={null}>
              {sweep ? <RouteEffects /> : null}
              <Profiler id="spec-pane" onRender={onCommit}>
                <SpecPane />
              </Profiler>
            </EpicSessionGate>
          </EpicSessionProvider>
        </TooltipProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

it("mounts a whole-list artifact body with its first rows and keeps it through a records hold", async () => {
  const id = `spec-${NAME}`;
  const registry = __getOpenEpicRegistryForTests();
  const commits: { live: boolean; pending: boolean }[] = [];
  const scenario = await openProofScenario({
    name: NAME,
    hosts: [{ hostId: COMPUTER_HOST_ID, minor: 5 }],
    seed: [TEXT],
    seedPosition: 1,
    openedByApp: new Map(),
    beforeFirstAnswer: () => {
      useEpicCanvasStore.getState().openTileInTab(TAB_ID, {
        id,
        instanceId: INSTANCE_ID,
        type: "spec",
        hostId: COMPUTER_HOST_ID,
        name: "Synthetic spec",
      });
      renderSpecPane(false, () => {
        commits.push({
          live:
            registry.peek(EPIC_ID)?.store.getState().artifacts.byId[id] !==
            undefined,
          pending: screen.queryByText("Loading…") !== null,
        });
      });
    },
  });
  const body = () => document.querySelector("[data-artifact-editor]");
  await waitFor(() => expect(body()?.textContent).toBe(TEXT));
  const editor = body();
  const handle = registry.peek(EPIC_ID);
  expect(handle?.store.getState().artifactRecordMode?.pair).toBe("state1");
  expect(commits.some(({ live }) => !live)).toBe(true);
  expect(commits.some(({ live }) => live)).toBe(true);
  expect(commits.filter(({ live, pending }) => live && pending)).toEqual([]);

  scenario.lose(scenario.first);
  await scenario.settle();

  expect(registry.peek(EPIC_ID)).toBe(handle);
  expect(handle?.store.getState().artifactRecordMode).toBeNull();
  expect(handle?.store.getState().artifactRecordDisplayMode?.pair).toBe(
    "state1",
  );
  expect(body()).toBe(editor);
  expect(body()?.textContent).toBe(TEXT);
  expect(commits.filter(({ live, pending }) => live && pending)).toEqual([]);
});

it("keeps a whole-list artifact tab open while Delete waits and after a refusal", async () => {
  const requested: string[] = [];
  const reply = Promise.withResolvers<{
    deleted: boolean;
    committedSeq: null;
  }>();
  const entry = { ...mockLocalHostEntry, hostId: COMPUTER_HOST_ID };
  const client = new HostClient({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === COMPUTER_HOST_ID ? entry : null),
    messenger: new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "held-delete",
      handlers: {
        "epic.deleteArtifact": ({ artifactId }) => {
          requested.push(artifactId);
          return reply.promise;
        },
      },
    }),
  });
  client.setRequestContext(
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
  const requester = client.createRequester(entry);
  const scenario = await openProofScenario({
    name: NAME,
    hosts: [{ hostId: COMPUTER_HOST_ID, minor: 5 }],
    resolveHostClient: (id) => (id === COMPUTER_HOST_ID ? requester : null),
    seed: [TEXT],
    seedPosition: 1,
    openedByApp: new Map(),
  });
  const id = scenario.artifactId;
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("Expected the whole-list session");
  const canvas = useEpicCanvasStore.getState();
  canvas.openTileInTab(TAB_ID, {
    id,
    instanceId: INSTANCE_ID,
    type: "spec",
    hostId: COMPUTER_HOST_ID,
    name: "Synthetic spec",
  });
  canvas.openTileInTab(TAB_ID, makeBlankTileRef());
  renderSpecPane(true, () => undefined);
  await scenario.settle();

  const commandId = await handle.store.getState().enqueueWriteCommand({
    kind: "delete-artifact",
    artifactId: id,
  });
  if (commandId === null) throw new Error("Expected the Delete to be queued");
  const outcome = handle.store.getState().waitForWriteCommand(commandId);
  await scenario.settle();
  expect(requested).toEqual([id]);

  const artifactTile = () =>
    useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId[
      INSTANCE_ID
    ];
  expect(artifactTile()?.id).toBe(id);
  expect(handle.store.getState().artifacts.allIds).toContain(id);

  act(() => reply.resolve({ deleted: false, committedSeq: null }));
  await scenario.settle();
  await expect(outcome).resolves.toMatchObject({ state: "superseded" });
  expect(artifactTile()?.id).toBe(id);
  expect(handle.store.getState().deletedArtifacts.allIds).toEqual([]);
});

async function loadSuccessorWithMissingRecord(sweep: boolean) {
  const scenario = await openProofScenario({
    name: NAME,
    hosts: [
      { hostId: COMPUTER_HOST_ID, minor: 5 },
      { hostId: POOL_HOST_ID, minor: 5 },
    ],
    seed: [TEXT],
    seedPosition: 1,
    openedByApp: new Map(),
  });
  const id = scenario.artifactId;
  const registry = __getOpenEpicRegistryForTests();
  const outgoing = registry.peek(EPIC_ID);
  if (outgoing === null) throw new Error("Expected the outgoing session");
  useEpicCanvasStore.getState().openTileInTab(TAB_ID, {
    id,
    instanceId: INSTANCE_ID,
    type: "spec",
    hostId: COMPUTER_HOST_ID,
    name: "Synthetic spec",
  });
  const { container } = renderSpecPane(sweep, () => undefined);
  const before = await waitFor(() => {
    const editor = container.querySelector("[data-artifact-editor]");
    if (editor === null) throw new Error("Expected the outgoing editor");
    expect(editor.textContent).toBe(TEXT);
    expect(editor.getAttribute("contenteditable")).toBe("true");
    return editor;
  });
  // The React editor supplies the real mount and lease for this repoint.
  act(() => scenario.closeTile());
  expect(outgoing.mountedBodyIds?.()).toContain(id);
  const editor: unknown = Reflect.get(before, "editor");
  if (!(editor instanceof Editor)) throw new Error("Expected a Tiptap editor");
  scenario.first.answers = false;
  act(() => {
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " edit");
  });
  await scenario.settle();
  expect(outgoing.mountedBodyOwesWork?.(id)).toBe(true);
  let heldAtInstall = false;
  onTestFinished(
    registry.subscribe(() => {
      if (
        registry.peek(EPIC_ID)?.hostId === POOL_HOST_ID &&
        registry.heldArtifactBody(EPIC_ID, id)?.source === outgoing &&
        outgoing.store.getState().getArtifactFragment(id) !== null
      )
        heldAtInstall = true;
    }),
  );
  const pool = await scenario.moveToNext({
    seed: bodyDoc(id, ["Successor body"], 6200),
    seedPosition: 1,
    omitArtifactRecord: true,
    deferBodySeed: true,
  });
  await scenario.settle();
  const successor = registry.peek(EPIC_ID);
  expect(successor?.hostId).toBe(POOL_HOST_ID);
  expect(successor?.store.getState().snapshotLoaded).toBe(true);
  expect(successor?.store.getState().artifacts.allIds).toEqual([]);
  expect(successor?.store.getState().deletedArtifacts.allIds).toEqual([]);
  expect(heldAtInstall).toBe(true);
  return {
    id,
    pool,
    scenario,
    before,
    readEditor: () => container.querySelector("[data-artifact-editor]"),
  };
}

function announceDeletion(pool: ProofServer, id: string): void {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "delta",
    hasBinaryPayload: false,
    authorityEpoch: pool.authorityEpoch,
    seq: 1,
    artifactUpserts: [],
    artifactTombstones: [
      {
        kind: "spec",
        id,
        title: "Synthetic spec",
        deletedAt: "2026-01-01T00:00:00.000Z",
        revision: 2,
      },
    ],
    commentThreadUpserts: [],
    commentThreadRemovals: [],
    epicMeta: null,
  });
  if (frame.kind !== "delta") throw new Error("Expected an artifact delta");
  act(() => pool.stateLane.onDelta(frame));
}

function revokeAccess(pool: ProofServer): void {
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "permissionChanged",
    hasBinaryPayload: false,
    authorityEpoch: pool.authorityEpoch,
    securityEpoch: 2,
    permissionRole: null,
  });
  if (frame.kind !== "permissionChanged")
    throw new Error("Expected revocation");
  act(() => pool.statusLane.onTransition(frame, true));
}

function openInstance() {
  return useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId[
    INSTANCE_ID
  ];
}

it("keeps the outgoing editor through omission and a body refusal until a tombstone", async () => {
  const { before, id, pool, readEditor, scenario } =
    await loadSuccessorWithMissingRecord(false);
  expect(readEditor()).toBe(before);
  expect(readEditor()?.textContent).toBe(`${TEXT} edit`);
  expect(readEditor()?.getAttribute("contenteditable")).toBe("true");
  expect(screen.queryByTestId("deleted-node-body")).toBeNull();

  const stream = pool.stream();
  if (stream === null) throw new Error("Expected the successor body request");
  act(() => stream.refuseNotFound());
  await scenario.settle();
  expect(stream.closed).toBe(true);
  expect(readEditor()).toBe(before);

  announceDeletion(pool, id);
  await scenario.settle();
  expect(screen.getByTestId("deleted-node-body").textContent).toContain(
    "This node was deleted.",
  );
  expect(readEditor()).toBeNull();
});

it("keeps the tile in the route sweep until an explicit artifact tombstone", async () => {
  const { before, id, pool, readEditor, scenario } =
    await loadSuccessorWithMissingRecord(true);
  expect(openInstance()?.id).toBe(id);
  expect(readEditor()).toBe(before);

  announceDeletion(pool, id);
  await scenario.settle();
  expect(openInstance()).toBeUndefined();
  expect(readEditor()).toBeNull();
});

it("closes the task when the successor revokes access to a held editor", async () => {
  const { before, pool, readEditor, scenario } =
    await loadSuccessorWithMissingRecord(true);
  expect(readEditor()).toBe(before);

  revokeAccess(pool);
  await scenario.settle();
  expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(TAB_ID);
  expect(readEditor()).toBeNull();
});
