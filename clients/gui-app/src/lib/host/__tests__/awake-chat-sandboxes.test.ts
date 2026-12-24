import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { AuthService } from "@/lib/auth/auth-service";
import { createAwakeChatSandboxes } from "@/lib/host/awake-chat-sandboxes";
import {
  HostDirectoryService,
  type HostDirectoryListener,
} from "@/lib/host/host-directory-service";
import { createAppQueryClient } from "@/lib/query-client";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

const USER_ID = "viewer";
const SANDBOX = "sandbox-host";
const SERVING = "serving-host";

type RowState = "awake" | "suspended";

function chatTile(hostId: string): EpicCanvasTileRef {
  return {
    id: `chat-${hostId}`,
    instanceId: `chat-tile-${hostId}`,
    type: "chat",
    name: "chat",
    hostId,
  };
}

// An older build's tab for the cloud's copy: `hostId` only serves the copy.
const PUBLISHED_TILE: EpicCanvasTileRef = {
  id: "published-1",
  instanceId: "published-tile-1",
  type: "published-chat",
  name: "copy",
  hostId: SERVING,
  taskId: "epic-1",
  chatId: "chat-1",
  ownerUserId: USER_ID,
  ownerHostId: SANDBOX,
};

const TERMINAL_TILE: EpicCanvasTileRef = {
  id: "term-1",
  instanceId: "term-tile-1",
  type: "terminal",
  name: "shell",
  titleSource: "manual",
  hostId: SANDBOX,
  cwd: "/work/repo",
};

const ARTIFACT_TILE: EpicCanvasTileRef = {
  id: "spec-1",
  instanceId: "spec-tile-1",
  type: "spec",
  name: "spec",
  hostId: SANDBOX,
};

function row(hostId: string, state: RowState): RemoteHostDirectoryEntry {
  const entry = sandboxHostEntry(hostId, null);
  if (entry.sandbox === null) throw new Error("the fixture row is a sandbox");
  return { ...entry, sandbox: { ...entry.sandbox, state } };
}

function createHarness() {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  const auth = new AuthService({ runnerHost });
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: null,
    onRegistryPollTick: null,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: null,
  });
  const rows = new Map<string, RemoteHostDirectoryEntry>();
  vi.spyOn(directory, "findById").mockImplementation(
    (hostId) => rows.get(hostId) ?? null,
  );
  const hostListListeners = new Set<HostDirectoryListener>();
  vi.spyOn(directory, "onChange").mockImplementation((listener) => {
    hostListListeners.add(listener);
    return { dispose: () => hostListListeners.delete(listener) };
  });
  const queryClient = createAppQueryClient();
  const listKey = sandboxQueryKeys.list(auth, USER_ID);
  return {
    queryClient,
    listKey,
    rows,
    changeHostList(entry: RemoteHostDirectoryEntry): void {
      rows.set(entry.hostId, entry);
      for (const listener of hostListListeners)
        listener([...rows.values()], null);
    },
    awake: createAwakeChatSandboxes({ queryClient, auth, directory }),
    list(sandboxes: ReadonlyArray<SandboxSummary>): void {
      queryClient.setQueryData<SandboxListResponse>(listKey, {
        sandboxes: [...sandboxes],
      });
    },
  };
}

function listed(hostId: string, state: RowState): SandboxSummary {
  return sandboxSummaryFixture({
    hostId,
    state: state === "awake" ? "awake" : "suspended",
  });
}

function openTiles(tiles: ReadonlyArray<EpicCanvasTileRef>): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Task");
  for (const tile of tiles) {
    useEpicCanvasStore.getState().openTileInTab(tabId, tile);
  }
  return tabId;
}

function closeTile(tabId: string, instanceId: string): void {
  const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null;
  const pane = collectPanes(root).at(0);
  if (pane === undefined) throw new Error("the tab has no pane");
  useEpicCanvasStore.getState().closeCanvasTab(tabId, pane.id, instanceId);
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "Viewer", email: "viewer@example.com" },
      { userId: USER_ID, username: "Viewer" },
      [],
    );
});

afterEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
});

describe("which sandboxes are awake with a chat open here", () => {
  it.each([
    ["a chat tile", chatTile(SANDBOX)],
    ["an old published-copy tile, by the chat's owner", PUBLISHED_TILE],
  ])("names one with %s open", (_name, tile) => {
    const harness = createHarness();
    harness.list([listed(SANDBOX, "awake"), listed(SERVING, "awake")]);
    openTiles([tile]);

    expect([...harness.awake.read()]).toEqual([SANDBOX]);
  });

  it.each([
    ["an asleep one with a chat open", "suspended", [chatTile(SANDBOX)]],
    ["an awake one with no chat open", "awake", []],
    [
      "an awake one with only a terminal and an artifact open",
      "awake",
      [TERMINAL_TILE, ARTIFACT_TILE],
    ],
  ] as const)("does not name %s", (_name, state, tiles) => {
    const harness = createHarness();
    harness.rows.set(SANDBOX, row(SANDBOX, state));
    harness.list([listed(SANDBOX, state)]);
    openTiles(tiles);

    expect([...harness.awake.read()]).toEqual([]);
  });

  it("does not name a computer with a chat open", () => {
    const harness = createHarness();
    harness.rows.set(SANDBOX, {
      ...sandboxHostEntry(SANDBOX, null),
      sandbox: null,
    });
    harness.list([]);
    openTiles([chatTile(SANDBOX)]);

    expect([...harness.awake.read()]).toEqual([]);
  });

  it.each([
    ["suspended", "awake", []],
    ["awake", "suspended", [SANDBOX]],
  ] as const)(
    "goes by the sandbox list reading %s over a host list row reading %s",
    (listState, rowState, named) => {
      const harness = createHarness();
      harness.rows.set(SANDBOX, row(SANDBOX, rowState));
      harness.list([listed(SANDBOX, listState)]);
      openTiles([chatTile(SANDBOX)]);

      expect([...harness.awake.read()]).toEqual(named);
    },
  );

  it.each([
    ["awake", [SANDBOX]],
    ["suspended", []],
  ] as const)(
    "goes by a host list row reading %s before the sandbox list is read",
    (rowState, named) => {
      const harness = createHarness();
      harness.rows.set(SANDBOX, row(SANDBOX, rowState));
      openTiles([chatTile(SANDBOX)]);

      expect([...harness.awake.read()]).toEqual(named);
    },
  );

  it.each([
    ["suspended", "awake", [SANDBOX]],
    ["awake", "suspended", []],
  ] as const)(
    "drops a list reading %s whose last read failed, for a row reading %s",
    async (listState, rowState, named) => {
      const harness = createHarness();
      harness.rows.set(SANDBOX, row(SANDBOX, rowState));
      harness.list([listed(SANDBOX, listState)]);
      openTiles([chatTile(SANDBOX)]);

      await expect(
        harness.queryClient.fetchQuery({
          queryKey: harness.listKey,
          queryFn: () => Promise.reject(new Error("the list is unreachable")),
          staleTime: 0,
          retry: false,
        }),
      ).rejects.toThrow("the list is unreachable");

      expect([...harness.awake.read()]).toEqual(named);
    },
  );

  it("calls back when a listed sandbox wakes or sleeps, not for a refresh that changes nothing", async () => {
    const harness = createHarness();
    harness.list([listed(SANDBOX, "suspended")]);
    openTiles([chatTile(SANDBOX)]);
    const listener = vi.fn();
    const stop = harness.awake.subscribe(listener);

    harness.list([listed(SANDBOX, "awake")]);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));

    const refreshed = vi.fn();
    const stopRefresh = harness.queryClient
      .getQueryCache()
      .subscribe(refreshed);
    harness.list([listed(SANDBOX, "awake")]);
    await vi.waitFor(() => expect(refreshed).toHaveBeenCalled());
    stopRefresh();
    expect(listener).toHaveBeenCalledTimes(1);

    harness.list([listed(SANDBOX, "suspended")]);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(2));

    stop();
    harness.list([listed(SANDBOX, "awake")]);
    expect([...harness.awake.read()]).toEqual([SANDBOX]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("calls back when the host list moves a sandbox no sandbox list speaks of", () => {
    const harness = createHarness();
    harness.changeHostList(row(SANDBOX, "awake"));
    openTiles([chatTile(SANDBOX)]);
    const listener = vi.fn();
    const stop = harness.awake.subscribe(listener);

    harness.changeHostList(row(SANDBOX, "suspended"));
    expect(listener).toHaveBeenCalledTimes(1);

    stop();
    harness.changeHostList(row(SANDBOX, "awake"));
    expect([...harness.awake.read()]).toEqual([SANDBOX]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("calls back when the sandbox list is dropped and the host list decides otherwise", async () => {
    const harness = createHarness();
    harness.changeHostList(row(SANDBOX, "suspended"));
    harness.list([listed(SANDBOX, "awake")]);
    openTiles([chatTile(SANDBOX)]);
    const listener = vi.fn();
    const stop = harness.awake.subscribe(listener);
    onTestFinished(stop);

    harness.queryClient.removeQueries({ queryKey: harness.listKey });

    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    expect([...harness.awake.read()]).toEqual([]);
  });

  it("leaves out a chat of a closed task tab, until the tab is opened again", () => {
    const harness = createHarness();
    harness.list([listed(SANDBOX, "awake")]);
    const tabId = openTiles([chatTile(SANDBOX)]);
    const listener = vi.fn();
    const stop = harness.awake.subscribe(listener);

    useEpicCanvasStore.getState().closeTab(tabId);
    expect([...harness.awake.read()]).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(1);

    useEpicCanvasStore.getState().openEpicTabWithId(tabId, "epic-1", "Task");
    expect([...harness.awake.read()]).toEqual([SANDBOX]);
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
  });

  it("calls back when its chat's tab opens or closes, not for another kind of tab", () => {
    const harness = createHarness();
    harness.list([listed(SANDBOX, "awake")]);
    const tabId = openTiles([]);
    const listener = vi.fn();
    const stop = harness.awake.subscribe(listener);
    const { openTileInTab } = useEpicCanvasStore.getState();
    const chat = chatTile(SANDBOX);

    openTileInTab(tabId, TERMINAL_TILE);
    expect(listener).not.toHaveBeenCalled();

    openTileInTab(tabId, chat);
    expect(listener).toHaveBeenCalledTimes(1);

    closeTile(tabId, chat.instanceId);
    expect(listener).toHaveBeenCalledTimes(2);

    stop();
    openTileInTab(tabId, chat);
    expect([...harness.awake.read()]).toEqual([SANDBOX]);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
