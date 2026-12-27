// A task-record tile (an artifact, a Deleted artifacts tile) follows the server
// that holds the task, through the REAL `renderTile`: when the epic session
// moves between a computer and Traycer cloud, the tile re-points with no
// reopen. A machine's tile (a chat, a terminal) keeps the host stamped at open.
// One real `HostClient` dispatches to a recording transport per peer: computer
// "A" and the pool each answer in their own words, so a read shows who it hit.
import "../../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ReactNode } from "react";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { renderTile } from "@/components/epic-canvas/renderers/tile-render";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { DeletedArtifactsOpenMenuItem } from "@/components/epic-canvas/deleted-artifacts/deleted-artifacts-open-menu-item";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeDeletedArtifactsTileRef } from "@/stores/epics/canvas/tile-schema/deleted-artifacts-tile";
import type {
  EpicArtifactRef,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { epicArtifactRecordSchema } from "@traycer/protocol/host/epic/state-subscribe";
import { createAppQueryClient } from "@/lib/query-client";
import {
  createTwoPeerHostClient,
  type TwoPeerHostClient,
} from "@/lib/host/test-support/two-peer-host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { taskHostState } from "./task-host-state";

/** Computer "A", one of the two servers a task can be on; the pool is the other. */
const COMPUTER_A: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-a",
  label: "Studio Mac",
};
const A = COMPUTER_A.hostId;
const EPIC_ID = "epic-1";
const VIEW_TAB_ID = "view-1";
const FILE_SHA = "a".repeat(64);
// The file is one length whoever answers, so the cloud pads its words to it.
const FROM_COMPUTER = "from computer A";
const FROM_CLOUD = "from the cloud";
const HTML_SHA = "b".repeat(64);

/** The hosts each wrapper `renderTile` builds around a tile was handed. */
const wrapperHosts = vi.hoisted(() => ({
  wake: [] as string[],
  people: [] as string[],
  chat: [] as string[],
  terminal: [] as string[],
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));
// The tile's client is the real one, addressed to the host the tile resolved.
vi.mock("@/hooks/host/use-tab-host-client", async () => {
  const state = await import("./task-host-state");
  const { stableTestHostRequester } =
    await import("@/lib/host/test-support/stable-host-requester");
  const { useTabHostId } =
    await import("@/components/epic-canvas/hooks/use-tab-host-id");
  return {
    useTabHostClient: () =>
      stableTestHostRequester(state.requireSpine(), useTabHostId()),
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importActual) => {
  const state = await import("./task-host-state");
  const { stableTestHostRequester } =
    await import("@/lib/host/test-support/stable-host-requester");
  return {
    ...(await importActual<
      typeof import("@/hooks/host/use-host-client-for-host-id")
    >()),
    useHostClientForHostId: (hostId: string | null) =>
      hostId === null
        ? null
        : stableTestHostRequester(state.requireSpine(), hostId),
  };
});
// What `renderTile` wraps around a tile, recording the host each was given.
vi.mock("@/components/hosts/sandbox-tile-state-frame", () => ({
  SandboxTileStateFrame: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/components/hosts/sandbox-wake-on-tile-open", () => ({
  SandboxWakeOnTileOpen: (props: { readonly hostId: string }) => {
    wrapperHosts.wake.push(props.hostId);
    return null;
  },
}));
vi.mock(
  "@/components/epic-canvas/renderers/browser-sessions-provider",
  async (importActual) => ({
    ...(await importActual<
      typeof import("@/components/epic-canvas/renderers/browser-sessions-provider")
    >()),
    BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) =>
      props.children,
  }),
);
vi.mock("@/hooks/identity/use-host-team-people", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/identity/use-host-team-people")
  >()),
  HostTeamPeopleProvider: (props: {
    readonly hostId: string;
    readonly children: ReactNode;
  }) => {
    wrapperHosts.people.push(props.hostId);
    return props.children;
  },
}));
vi.mock("@/hooks/drafts/use-tab-draft-mirror", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/drafts/use-tab-draft-mirror")
  >()),
  TabDraftMirrorMount: () => null,
}));
// A machine's tiles: the host each is given is all this suite asks of them.
vi.mock("@/components/epic-canvas/renderers/chat-tile", async () => {
  const { useTabHostId } =
    await import("@/components/epic-canvas/hooks/use-tab-host-id");
  return {
    ChatTile: () => {
      wrapperHosts.chat.push(useTabHostId());
      return <div data-testid="chat-tile-probe" />;
    },
  };
});
vi.mock("@/components/epic-canvas/renderers/terminal-tile", async () => {
  const { useTabHostId } =
    await import("@/components/epic-canvas/hooks/use-tab-host-id");
  return {
    TerminalTile: () => {
      wrapperHosts.terminal.push(useTabHostId());
      return <div data-testid="terminal-tile-probe" />;
    },
  };
});
// A Markdown tile is its Version history entry here; the editor is not the point.
vi.mock("@/components/epic-canvas/renderers/spec-tile", async () => {
  const { ArtifactVersionHistoryEntryPoint } =
    await import("@/components/epic-canvas/renderers/artifact-version-history");
  return {
    SpecTile: (props: { readonly node: { readonly id: string } }) => (
      <ArtifactVersionHistoryEntryPoint artifactId={props.node.id} />
    ),
  };
});
// jsdom has no iframe document to run an HTML page in.
vi.mock("@/components/html-artifact/html-artifact-comment-surface", () => ({
  HtmlArtifactCommentSurface: (props: {
    readonly toolbarControls: ReactNode;
  }) => <div data-testid="html-artifact">{props.toolbarControls}</div>,
}));

// The panel's diff is drawn by a worker-backed renderer jsdom cannot run.
vi.mock("@/components/diff/diff-content-primitive", async (importActual) => ({
  ...(await importActual<
    typeof import("@/components/diff/diff-content-primitive")
  >()),
  DiffContentFrame: (props: { readonly children: ReactNode }) => props.children,
  DiffContentPrimitive: () => <div />,
}));

let queryClient: QueryClient;
let peers: TwoPeerHostClient;
/** Every restore request each peer was sent, in order. */
let restoreRequests: {
  readonly computer: unknown[];
  readonly pool: unknown[];
};
/** The versions computer A lists. */
let computerVersions: Array<
  typeof VERSION | typeof NEWER_VERSION | typeof UNAVAILABLE_VERSION
>;
/** The versions Traycer cloud lists. */
let poolVersions: Array<typeof VERSION | typeof UNAVAILABLE_VERSION>;
/** The versions whose bodies computer A was asked for. */
let computerBodyReads: string[];
const sessions: OpenedStoreForTest[] = [];

const FILE_ARTIFACT = {
  id: "file-1",
  kind: "file",
  folderName: "notes.txt",
  object: {
    sha256: FILE_SHA,
    byteLength: FROM_COMPUTER.length,
    mediaType: "text/plain",
    status: "published",
  },
} as const;

const HTML_ARTIFACT = {
  id: "page-1",
  kind: "html",
  folderName: "report",
  layout: "folder",
  head: {
    files: {
      "index.html": {
        sha256: HTML_SHA,
        byteLength: 10,
        mediaType: "text/html",
        status: "published",
      },
    },
    capturedAt: 1,
  },
} as const;

/** The task's one open session: the replica every handle below reads. */
async function openTaskSession(): Promise<OpenedStoreForTest> {
  const driver = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Task",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
  const session = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: driver.factories,
    writeCommand: null,
  });
  sessions.push(session);
  driver.serve(
    laneTask({
      title: "Task",
      artifactRecords: [FILE_ARTIFACT, HTML_ARTIFACT].map((fields) =>
        epicArtifactRecordSchema.parse({
          title: "Untitled",
          parentId: null,
          createdAt: 0,
          updatedAt: 0,
          createdManually: false,
          revision: 1,
          ...fields,
        }),
      ),
    }),
  );
  await act(async () => {
    await session.flush();
  });
  return session;
}

/**
 * A session handle stamped with the host that serves the task, as the epic
 * session controller builds one when the task moves: a new handle over the
 * same replica, whose host is read from `handleHostIds`.
 */
function handleOn(
  session: OpenedStoreForTest,
  hostId: string,
): OpenedStoreForTest {
  const handle: OpenedStoreForTest = { ...session };
  handleHostIds.set(handle, hostId);
  return handle;
}

function artifactRef(
  type: "file" | "html" | "spec",
  id: string,
  hostId: string,
): EpicArtifactRef {
  return { id, instanceId: `instance-${id}`, type, name: "node", hostId };
}

function bytesOf(text: string) {
  return {
    kind: "bytes",
    bytesBase64: btoa(text),
    offset: 0,
    totalBytes: text.length,
    mediaType: "text/plain",
  } as const;
}

// A current computer: the Deleted artifacts tile reads only a host that
// negotiated the whole recovery surface at its second major.
const COMPUTER_HOLDS = {
  "epic.readArtifactObject": { major: 1, minor: 0 },
  "epic.listFileArtifactVersions": { major: 1, minor: 0 },
  "epic.listHtmlArtifactVersions": { major: 1, minor: 0 },
  "epic.artifactVersions.list": { major: 1, minor: 0 },
  "epic.artifactVersions.getBlob": { major: 1, minor: 0 },
  "epic.artifactVersions.restore": { major: 1, minor: 0 },
  "epic.deletedArtifacts.list": { major: 2, minor: 0 },
  "epic.deletedArtifacts.read": { major: 2, minor: 0 },
  "epic.deletedArtifacts.revive": { major: 2, minor: 0 },
};

const CLOUD_TOKEN = "c".repeat(64);
const COMPUTER_TOKEN = "d".repeat(64);
const VERSION = {
  observationId: "version-1",
  contentHash: "e".repeat(64),
  serializerVersion: 1,
  parentContentHash: null,
  provenance: { kind: "user_session", userId: "user-1" },
  captureStreamId: "stream-1",
  localSeq: 1,
  capturedAt: 1_700_000_000_000,
  available: true,
  degraded: false,
} as const;
const NEWER_VERSION = {
  ...VERSION,
  observationId: "version-0",
  contentHash: "f".repeat(64),
  localSeq: 2,
  capturedAt: VERSION.capturedAt + 60_000,
} as const;
const UNAVAILABLE_VERSION = {
  ...VERSION,
  observationId: "version-gone",
  available: false,
} as const;
const VERSION_BODY = {
  contentHash: VERSION.contentHash,
  markdown: "Saved version",
};
const preflightWith = (currentHash: string) => ({
  kind: "preflight" as const,
  imagesMissing: [],
  threadCount: 0,
  currentHash,
});
const RESTORED = {
  kind: "outcome",
  status: "clean",
  newObservationId: "version-2",
} as const;
const DELETED = {
  artifactId: "gone-1",
  deleteId: "delete-1",
  deletedAt: 1_700_000_000_000,
  title: "Plan",
  kind: "spec",
} as const;

/** A pool that advertises the history and recovery methods a computer does. */
function updatePool(): void {
  recordNegotiatedHostManifest(POOL_HOST_ID, {
    ...COMPUTER_HOLDS,
    "epic.deletedArtifacts.revive": { major: 2, minor: 1 },
  });
}

/** A computer "A" that answers in its own words, and the pool in its own. */
function startPeers(): void {
  peers = createTwoPeerHostClient({
    queryClient,
    computer: COMPUTER_A,
    computerHandlers: {
      "epic.readArtifactObject": () => bytesOf(FROM_COMPUTER),
      "epic.listFileArtifactVersions": () => NO_VERSIONS,
      "epic.listHtmlArtifactVersions": () => NO_VERSIONS,
      "epic.deletedArtifacts.list": () => ({
        source: "legacy",
        entries: [],
        nextCursor: null,
      }),
      "epic.artifactVersions.list": () => ({
        entries: computerVersions,
        nextCursor: null,
      }),
      "epic.artifactVersions.getBlob": (params) => {
        computerBodyReads.push(params.observationId);
        return VERSION_BODY;
      },
      // The token another server issued is stale here; its own is not.
      "epic.artifactVersions.restore": (params) => {
        restoreRequests.computer.push(params);
        if (params.mode === "preflight") return preflightWith(COMPUTER_TOKEN);
        return params.expectedCurrentHash === COMPUTER_TOKEN
          ? RESTORED
          : { kind: "conflict", currentHash: COMPUTER_TOKEN };
      },
    },
    poolHandlers: {
      "epic.readArtifactObject": () =>
        bytesOf(FROM_CLOUD.padEnd(FROM_COMPUTER.length)),
      "epic.deletedArtifacts.list": () => ({
        source: "records",
        entries: [DELETED],
        nextCursor: null,
      }),
      "epic.deletedArtifacts.read": () => ({
        source: "records",
        kind: "markdown",
        markdown: "Saved plan",
      }),
      "epic.artifactVersions.list": () => ({
        entries: poolVersions,
        nextCursor: null,
      }),
      "epic.artifactVersions.getBlob": () => VERSION_BODY,
      "epic.artifactVersions.restore": (params) => {
        restoreRequests.pool.push(params);
        return params.mode === "preflight"
          ? preflightWith(CLOUD_TOKEN)
          : RESTORED;
      },
    },
  });
  taskHostState.spine = peers.spine;
  recordNegotiatedHostManifest(A, COMPUTER_HOLDS);
  recordNegotiatedHostMethods(POOL_HOST_ID, ["epic.readArtifactObject"]);
}

const NO_VERSIONS = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

/** The tile as the canvas mounts it, under the session it reads. */
function tree(session: OpenedStoreForTest, node: EpicCanvasTileRef): ReactNode {
  return (
    <EpicSessionContext.Provider value={session}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
            {renderTile({
              node,
              viewTabId: VIEW_TAB_ID,
              tileId: "tile-1",
              epicId: EPIC_ID,
              isActive: true,
            })}
          </EpicViewTabContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>
    </EpicSessionContext.Provider>
  );
}

function mount(session: OpenedStoreForTest, node: EpicCanvasTileRef) {
  const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  useEpicCanvasStore.getState().openTileInTab(tabId, node);
  const view = render(tree(session, node));
  return {
    /** The epic session moves: the tile is rendered under the new handle. */
    repointTo: (next: OpenedStoreForTest) => {
      view.rerender(tree(next, node));
    },
  };
}

/** Every Deleted artifacts tile the canvas holds, in any tab. */
function deletedArtifactsTiles(): EpicCanvasTileRef[] {
  const tiles: EpicCanvasTileRef[] = [];
  for (const canvas of Object.values(
    useEpicCanvasStore.getState().canvasByTabId,
  )) {
    if (canvas === undefined) continue;
    for (const tile of Object.values(canvas.tilesByInstanceId)) {
      if (tile !== undefined && tile.type === "deleted-artifacts") {
        tiles.push(tile);
      }
    }
  }
  return tiles;
}

function readsTo(peer: "computer" | "pool", method: string): number {
  return peers.methodsSentTo(peer).filter((sent) => sent === method).length;
}

function fileVersionButton(): HTMLElement {
  return screen.getByRole("button", { name: /File version history/ });
}

function htmlVersionButton(): HTMLElement {
  return screen.getByRole("button", { name: /HTML version history/ });
}

beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: () => "blob:test/file",
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: () => undefined,
  });
});
beforeEach(() => {
  queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
  });
  wrapperHosts.wake = [];
  wrapperHosts.people = [];
  wrapperHosts.chat = [];
  wrapperHosts.terminal = [];
  restoreRequests = { computer: [], pool: [] };
  computerVersions = [VERSION];
  poolVersions = [VERSION];
  computerBodyReads = [];
  startPeers();
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  for (const session of sessions.splice(0)) session.dispose();
  queryClient.clear();
});

describe("a task-record tile follows the server that holds the task", () => {
  it("reads the next bytes from Traycer cloud once the computer it was opened on goes away", async () => {
    const session = await openTaskSession();
    const onA = handleOn(session, A);
    const onPool = handleOn(session, POOL_HOST_ID);
    const tile = mount(onA, artifactRef("file", FILE_ARTIFACT.id, A));
    await screen.findByText(FROM_COMPUTER);
    expect(readsTo("pool", "epic.readArtifactObject")).toBe(0);
    const readsOfA = readsTo("computer", "epic.readArtifactObject");

    tile.repointTo(onPool);

    await screen.findByText(FROM_CLOUD);
    expect(readsTo("computer", "epic.readArtifactObject")).toBe(readsOfA);
    expect(wrapperHosts.wake.at(-1)).toBe(POOL_HOST_ID);
    expect(wrapperHosts.people.at(-1)).toBe(POOL_HOST_ID);
  });

  it("reads from the computer and enables the file version picker when the task comes back to it, with no reopen", async () => {
    const session = await openTaskSession();
    const onA = handleOn(session, A);
    const onPool = handleOn(session, POOL_HOST_ID);
    const tile = mount(
      onPool,
      artifactRef("file", FILE_ARTIFACT.id, POOL_HOST_ID),
    );
    await screen.findByText(FROM_CLOUD);
    expect(fileVersionButton().hasAttribute("disabled")).toBe(true);
    expect(readsTo("computer", "epic.readArtifactObject")).toBe(0);

    tile.repointTo(onA);

    await screen.findByText(FROM_COMPUTER);
    await waitFor(() => {
      expect(fileVersionButton().hasAttribute("disabled")).toBe(false);
    });
  });

  it("shows an HTML artifact's version picker disabled on Traycer cloud, and enabled once the task is back on a computer", async () => {
    const session = await openTaskSession();
    const onA = handleOn(session, A);
    const onPool = handleOn(session, POOL_HOST_ID);
    const tile = mount(
      onPool,
      artifactRef("html", HTML_ARTIFACT.id, POOL_HOST_ID),
    );
    await screen.findByTestId("html-artifact");
    expect(htmlVersionButton().hasAttribute("disabled")).toBe(true);

    tile.repointTo(onA);

    await waitFor(() => {
      expect(htmlVersionButton().hasAttribute("disabled")).toBe(false);
    });
  });
});

describe("the entries that need a computer, on Traycer cloud", () => {
  it("shows a Markdown tile's Version history disabled, and pressing it opens no panel", async () => {
    const onPool = handleOn(await openTaskSession(), POOL_HOST_ID);
    mount(onPool, artifactRef("spec", "spec-1", POOL_HOST_ID));

    const entry = await screen.findByTestId("artifact-version-history-entry");
    expect(entry.hasAttribute("disabled")).toBe(true);
    fireEvent.click(entry);

    expect(screen.queryByTestId("artifact-version-history-panel")).toBeNull();
  });

  it("shows the task menu's Deleted artifacts disabled, and pressing it opens no tile", async () => {
    const onPool = handleOn(await openTaskSession(), POOL_HOST_ID);
    // The task's tab is open, so a press that went through would place the
    // recovery tile in it.
    useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
    render(
      <EpicSessionContext.Provider value={onPool}>
        <QueryClientProvider client={queryClient}>
          <TabHostContext.Provider value={POOL_HOST_ID}>
            <DropdownMenu open>
              <DropdownMenuTrigger>Task</DropdownMenuTrigger>
              <DropdownMenuContent>
                <DeletedArtifactsOpenMenuItem epicId={EPIC_ID} />
              </DropdownMenuContent>
            </DropdownMenu>
          </TabHostContext.Provider>
        </QueryClientProvider>
      </EpicSessionContext.Provider>,
    );

    const item = await screen.findByTestId(
      "epic-sidebar-more-open-deleted-artifacts",
    );
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);

    expect(deletedArtifactsTiles()).toEqual([]);
  });
});

describe("an open Deleted artifacts tile", () => {
  it("shows one Connect a computer when the task moves to Traycer cloud, and asks nothing after the move", async () => {
    const session = await openTaskSession();
    const onA = handleOn(session, A);
    const onPool = handleOn(session, POOL_HOST_ID);
    const tile = mount(onA, makeDeletedArtifactsTileRef(EPIC_ID, A));
    await waitFor(() => {
      expect(readsTo("computer", "epic.deletedArtifacts.list")).toBeGreaterThan(
        0,
      );
    });
    const sentToA = peers.methodsSentTo("computer").length;

    tile.repointTo(onPool);

    await screen.findByTestId("deleted-artifacts-computer-needed");
    expect(screen.queryByText("Couldn't load deleted artifacts.")).toBeNull();
    expect(
      screen.queryByText("Deleted artifacts aren't available on this host."),
    ).toBeNull();
    expect(peers.methodsSentTo("computer")).toHaveLength(sentToA);
    expect(
      peers
        .methodsSentTo("pool")
        .filter((method) => method.startsWith("epic.deletedArtifacts.")),
    ).toEqual([]);
  });
});

describe("the tiles that hold one machine's content keep their stamp", () => {
  it("leaves a chat tile and a terminal tile on the computer they were opened on after the task moves", async () => {
    const session = await openTaskSession();
    const onA = handleOn(session, A);
    const onPool = handleOn(session, POOL_HOST_ID);
    const chat = mount(onA, {
      id: "chat-1",
      instanceId: "instance-chat",
      type: "chat",
      name: "Chat",
      hostId: A,
    });
    const terminal = mount(onA, {
      id: "terminal-1",
      instanceId: "instance-terminal",
      type: "terminal",
      name: "Terminal",
      hostId: A,
      titleSource: "default",
      cwd: "/tmp",
    });

    chat.repointTo(onPool);
    terminal.repointTo(onPool);

    expect(new Set(wrapperHosts.chat)).toEqual(new Set([A]));
    expect(new Set(wrapperHosts.terminal)).toEqual(new Set([A]));
  });
});

describe("the task menu's Deleted artifacts on a computer that predates it", () => {
  it("leaves the item out", async () => {
    recordNegotiatedHostMethods(A, ["epic.readArtifactObject"]);
    const onA = handleOn(await openTaskSession(), A);
    render(
      <EpicSessionContext.Provider value={onA}>
        <QueryClientProvider client={queryClient}>
          <TabHostContext.Provider value={A}>
            <DropdownMenu open>
              <DropdownMenuTrigger>Task</DropdownMenuTrigger>
              <DropdownMenuContent>
                <DeletedArtifactsOpenMenuItem epicId={EPIC_ID} />
              </DropdownMenuContent>
            </DropdownMenu>
          </TabHostContext.Provider>
        </QueryClientProvider>
      </EpicSessionContext.Provider>,
    );

    await screen.findByRole("menu");
    expect(
      screen.queryByTestId("epic-sidebar-more-open-deleted-artifacts"),
    ).toBeNull();
  });
});

/** The restore dialog's confirm, once its preflight has answered. */
async function confirmRestore(): Promise<void> {
  const confirm = await screen.findByRole("button", {
    name: "Restore as new version",
  });
  await waitFor(() => {
    expect(confirm.hasAttribute("disabled")).toBe(false);
  });
  fireEvent.click(confirm);
}

/** Opens the Markdown tile's history and asks to restore its one version. */
async function askToRestore(): Promise<void> {
  const entry = await screen.findByTestId("artifact-version-history-entry");
  expect(entry.hasAttribute("disabled")).toBe(false);
  fireEvent.click(entry);
  const restore = await screen.findByRole("button", {
    name: "Restore this version",
  });
  await waitFor(() => {
    expect(restore.hasAttribute("disabled")).toBe(false);
  });
  fireEvent.click(restore);
}

const preflightRequest: unknown = expect.objectContaining({
  mode: "preflight",
});
const executeRequest = (expectedCurrentHash: string): unknown =>
  expect.objectContaining({
    mode: "execute",
    targetObservationId: VERSION.observationId,
    expectedCurrentHash,
  });

describe("history and recovery on a Traycer cloud that offers them", () => {
  it("opens the Deleted artifacts tile from the task menu", async () => {
    updatePool();
    const onPool = handleOn(await openTaskSession(), POOL_HOST_ID);
    useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
    render(
      <EpicSessionContext.Provider value={onPool}>
        <QueryClientProvider client={queryClient}>
          <TabHostContext.Provider value={POOL_HOST_ID}>
            <DropdownMenu open>
              <DropdownMenuTrigger>Task</DropdownMenuTrigger>
              <DropdownMenuContent>
                <DeletedArtifactsOpenMenuItem epicId={EPIC_ID} />
              </DropdownMenuContent>
            </DropdownMenu>
          </TabHostContext.Provider>
        </QueryClientProvider>
      </EpicSessionContext.Provider>,
    );

    const item = await screen.findByTestId(
      "epic-sidebar-more-open-deleted-artifacts",
    );
    expect(item.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(item);

    expect(deletedArtifactsTiles()).toHaveLength(1);
  });

  it("lists and previews deleted artifacts from the cloud", async () => {
    updatePool();
    const onPool = handleOn(await openTaskSession(), POOL_HOST_ID);
    mount(onPool, makeDeletedArtifactsTileRef(EPIC_ID, POOL_HOST_ID));

    await screen.findByRole("button", {
      name: "Preview deleted artifact Plan",
    });
    await screen.findByText("Saved plan");
    expect(
      screen.queryByTestId("deleted-artifacts-computer-needed"),
    ).toBeNull();
    expect(readsTo("pool", "epic.deletedArtifacts.list")).toBeGreaterThan(0);
    expect(readsTo("computer", "epic.deletedArtifacts.list")).toBe(0);
  });

  it("restores a Markdown version with the token the cloud's preflight gave", async () => {
    updatePool();
    const onPool = handleOn(await openTaskSession(), POOL_HOST_ID);
    mount(onPool, artifactRef("spec", "spec-1", POOL_HOST_ID));

    await askToRestore();
    await confirmRestore();

    await waitFor(() => {
      expect(restoreRequests.pool).toEqual([
        preflightRequest,
        executeRequest(CLOUD_TOKEN),
      ]);
    });
    expect(restoreRequests.computer).toEqual([]);
  });

  it("asks a computer the task moved to for a new token when it refuses the cloud's", async () => {
    updatePool();
    const session = await openTaskSession();
    const onA = handleOn(session, A);
    const onPool = handleOn(session, POOL_HOST_ID);
    const tile = mount(onPool, artifactRef("spec", "spec-1", POOL_HOST_ID));
    await askToRestore();
    await screen.findByRole("button", { name: "Restore as new version" });

    tile.repointTo(onA);
    await confirmRestore();

    await waitFor(() => {
      expect(restoreRequests.computer).toEqual([
        executeRequest(CLOUD_TOKEN),
        preflightRequest,
      ]);
    });
    await confirmRestore();
    await waitFor(() => {
      expect(restoreRequests.computer.at(-1)).toEqual(
        executeRequest(COMPUTER_TOKEN),
      );
    });
    expect(restoreRequests.pool).toEqual([preflightRequest]);
  });

  it("counts unavailable versions only while a computer serves the open history", async () => {
    updatePool();
    computerVersions = [VERSION, UNAVAILABLE_VERSION];
    poolVersions = [VERSION, UNAVAILABLE_VERSION];
    const session = await openTaskSession();
    const onA = handleOn(session, A);
    const onPool = handleOn(session, POOL_HOST_ID);
    const tile = mount(onPool, artifactRef("spec", "spec-1", POOL_HOST_ID));
    fireEvent.click(
      await screen.findByTestId("artifact-version-history-entry"),
    );
    const row = `artifact-version-observation-${VERSION.observationId}`;
    const count = () =>
      screen.queryByText(/older versions? (is|are) unavailable/)?.textContent ??
      null;
    await screen.findByTestId(row);
    expect(count()).toBeNull();

    tile.repointTo(onA);
    await waitFor(() => {
      expect(count()).toBe(
        "1 older version is unavailable from this computer.",
      );
    });

    tile.repointTo(onPool);
    await waitFor(() => {
      expect(count()).toBeNull();
    });
    expect(screen.getByTestId("artifact-version-history-panel")).toBeTruthy();
    expect(screen.getByTestId(row)).toBeTruthy();
  });

  it("keeps the version asked about shown when the computer the task moved to lists a newer one", async () => {
    updatePool();
    computerVersions = [NEWER_VERSION, VERSION];
    const session = await openTaskSession();
    const onA = handleOn(session, A);
    const onPool = handleOn(session, POOL_HOST_ID);
    const tile = mount(onPool, artifactRef("spec", "spec-1", POOL_HOST_ID));
    await askToRestore();
    await screen.findByRole("button", { name: "Restore as new version" });

    tile.repointTo(onA);
    await screen.findByTestId(
      `artifact-version-observation-${NEWER_VERSION.observationId}`,
    );

    await confirmRestore();
    await waitFor(() => {
      expect(restoreRequests.computer.at(-1)).toEqual(preflightRequest);
    });
    // Until the restore lands, the body shown stays the asked-about version's.
    expect(computerBodyReads).not.toContain(NEWER_VERSION.observationId);
    await confirmRestore();
    await waitFor(() => {
      expect(restoreRequests.computer.at(-1)).toEqual(
        executeRequest(COMPUTER_TOKEN),
      );
    });
  });
});
