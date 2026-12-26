import {
  openStoreForTest,
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  servePagedTask,
  silentLaneFactories,
  type LaneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  mountEpicSession,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import {
  buildChatLinkPolicy,
  firstEagerlyTrueIndex,
  peekChatLinkTile,
} from "@/components/chat/build-chat-link-policy";
import type {
  ChatLinkLifecycle,
  ChatLinkPolicyDeps,
} from "@/components/chat/build-chat-link-policy";
import type { MarkdownFileLink } from "@/markdown/links/markdown-link-context";
import type { FetchResolveArtifactByPathArgs } from "@/lib/host/resolve-artifact-by-path";
import type { ProjectedSidebarNodeOpenArgs } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { FetchWorkspaceFileExistsArgs } from "@/lib/host/probe-workspace-file-exists";
import type {
  EpicCanvasTileRef,
  EpicNodeRef,
} from "@/stores/epics/canvas/types";

const OPEN_EPIC_ID = "epic-open";
const ACTIVE_HOST_ID = "host-active";
const CHAT_HOST_ID = "host-chat";
const TAB_ID = "tab-1";

const SAME_EPIC_ARTIFACT_PATH = `/Users/me/.traycer/epics/${OPEN_EPIC_ID}/artifacts/some-spec/index.md`;
const CROSS_EPIC_ARTIFACT_PATH =
  "/Users/them/.traycer/epics/epic-other/artifacts/parent/child-ticket/index.md";

const taskSelection = vi.hoisted(() => ({ enabled: false }));

vi.mock(
  "@traycer-clients/shared/host-transport/served-stream-majors",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/served-stream-majors")
    >()),
    get TASK_STATE_SELECTION_SUPPORTED() {
      return taskSelection.enabled;
    },
  }),
);

const mocks = vi.hoisted(() => ({
  resolveArtifactByPath:
    vi.fn<
      (
        args: FetchResolveArtifactByPathArgs,
      ) => Promise<ResolveArtifactByPathResult | null>
    >(),
  openProjectedSidebarNodeInTabWhenAvailable:
    vi.fn<(args: ProjectedSidebarNodeOpenArgs) => () => void>(),
  navigateToTabIntent: vi.fn(),
  openOrFocusEpicIntent: vi.fn((input: { epicId: string; focus: unknown }) => ({
    kind: "epic" as const,
    ...input,
  })),
  setWorkspaceFileRevealTarget: vi.fn(),
  workspaceFileRefFromLinkPath:
    vi.fn<
      (
        hostId: string,
        roots: ReadonlyArray<string>,
        path: string,
      ) => { id: string } | null
    >(),
  workspaceFileRefFromAbsoluteFilePath:
    vi.fn<(hostId: string, path: string) => { id: string } | null>(),
  candidateWorkspaceFileRefsForRelativeLinkPath: vi.fn<
    (
      hostId: string,
      roots: ReadonlyArray<string>,
      path: string,
    ) => ReadonlyArray<{
      readonly id: string;
      readonly workspacePath: string;
      readonly filePath: string;
    }> | null
  >(),
  candidateWorkspaceFileRefsForAbsoluteLinkPath: vi.fn<
    (
      hostId: string,
      roots: ReadonlyArray<string>,
      path: string,
    ) => ReadonlyArray<{
      readonly id: string;
      readonly workspacePath: string;
      readonly filePath: string;
    }> | null
  >(),
  fetchWorkspaceFileExists:
    vi.fn<(args: FetchWorkspaceFileExistsArgs) => Promise<boolean>>(),
}));

vi.mock("@/lib/host/resolve-artifact-by-path", () => ({
  fetchResolveArtifactByPath: (args: FetchResolveArtifactByPathArgs) =>
    mocks.resolveArtifactByPath(args),
}));

vi.mock("@/components/epic-canvas/sidebar/open-projected-sidebar-node", () => ({
  openProjectedSidebarNodeInTabWhenAvailable: (
    args: ProjectedSidebarNodeOpenArgs,
  ) => mocks.openProjectedSidebarNodeInTabWhenAvailable(args),
}));

vi.mock("@/lib/tab-navigation", () => ({
  navigateToTabIntent: (navigate: unknown, intent: unknown) => {
    mocks.navigateToTabIntent(navigate, intent);
  },
  openOrFocusEpicIntent: (input: { epicId: string; focus: unknown }) =>
    mocks.openOrFocusEpicIntent(input),
}));

vi.mock("@/stores/epics/canvas/workspace-file-reveal-store", () => ({
  setWorkspaceFileRevealTarget: (
    tabId: string,
    contentId: string,
    line: number,
    col: number | null,
  ) => {
    mocks.setWorkspaceFileRevealTarget(tabId, contentId, line, col);
  },
}));

vi.mock(
  "@/components/epic-canvas/workspace-file/workspace-file-link-ref",
  () => ({
    workspaceFileRefFromLinkPath: (
      hostId: string,
      roots: ReadonlyArray<string>,
      path: string,
    ) => mocks.workspaceFileRefFromLinkPath(hostId, roots, path),
    workspaceFileRefFromAbsoluteFilePath: (hostId: string, path: string) =>
      mocks.workspaceFileRefFromAbsoluteFilePath(hostId, path),
    candidateWorkspaceFileRefsForRelativeLinkPath: (
      hostId: string,
      roots: ReadonlyArray<string>,
      path: string,
    ) =>
      mocks.candidateWorkspaceFileRefsForRelativeLinkPath(hostId, roots, path),
    candidateWorkspaceFileRefsForAbsoluteLinkPath: (
      hostId: string,
      roots: ReadonlyArray<string>,
      path: string,
    ) =>
      mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath(hostId, roots, path),
  }),
);

vi.mock("@/lib/host/probe-workspace-file-exists", () => ({
  fetchWorkspaceFileExists: (args: FetchWorkspaceFileExistsArgs) =>
    mocks.fetchWorkspaceFileExists(args),
}));

let pendingCancel: (() => void) | null = null;
let disposed = false;
let clickToken = 0;
const openTile = vi.fn<ChatLinkPolicyDeps["openTile"]>();

/**
 * The intent every chat link open produces: a single-click gesture into
 * the chat's own tab, with placement left to the setting.
 */
function chatLinkIntent(node: unknown): unknown {
  return {
    node,
    target: { tabId: TAB_ID },
    gesture: "single",
    modifiers: null,
    placement: null,
    dedupe: true,
    source: "direct_ui",
  };
}
const onAsyncFailure = vi.fn();

function createHostClient(requestId: string): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => requestId,
      handlers: {},
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  return spine.createRequester(mockLocalHostEntry);
}

// Distinct client identities so a test
// can assert WHICH client a call actually received - `client` (bound to the
// active/default host) and `workspaceClient` (bound to the chat tab's own
// host) must never be interchangeable.
const DEFAULT_CLIENT = createHostClient("default-client");
const WORKSPACE_CLIENT = createHostClient("workspace-client");

function makeDeps(overrides: Partial<ChatLinkPolicyDeps>): ChatLinkPolicyDeps {
  return {
    tabId: TAB_ID,
    hostId: CHAT_HOST_ID,
    workspaceRoots: ["/repo"],
    activeHostId: ACTIVE_HOST_ID,
    openEpicId: OPEN_EPIC_ID,
    // The builder only forwards these opaquely; the mocked modules ignore them.
    epicHandle: {
      store: {
        getState: () => ({
          writeSessionEnded: false,
          accessLost: false,
          epicDeleted: null,
        }),
        subscribe: vi.fn(),
      },
    } as never,
    queryClient: {} as never,
    client: DEFAULT_CLIENT,
    workspaceClient: WORKSPACE_CLIENT,
    computerOutOfReach: false,
    navigate: (() => undefined) as never,
    openTile,
    peek: false,
    ...overrides,
  };
}

// Lifecycle is threaded in at call time (event context), mirroring how the
// component supplies the refs from inside its click handler.
const lifecycle: ChatLinkLifecycle = {
  isDisposed: () => disposed,
  getPendingProjectedOpenCancel: () => pendingCancel,
  setPendingProjectedOpenCancel: (cancel) => {
    pendingCancel = cancel;
  },
  beginClick: () => {
    clickToken += 1;
    return clickToken;
  },
  isCurrent: (token) => token === clickToken,
  onAsyncFailure,
};

function nextLinkFailure(): Promise<void> {
  const failure = Promise.withResolvers<void>();
  onAsyncFailure.mockImplementationOnce(() => failure.resolve());
  return failure.promise;
}

function nextProjectionWait(): Promise<ProjectedSidebarNodeOpenArgs> {
  const wait = Promise.withResolvers<ProjectedSidebarNodeOpenArgs>();
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockImplementationOnce(
    (args) => {
      wait.resolve(args);
      return () => undefined;
    },
  );
  return wait.promise;
}

it.each(["at the click", "when the records wait expires"] as const)(
  "reports loading for a same-task artifact link awaiting its index %s",
  async (when) => {
    taskSelection.enabled = true;
    const handle = openStoreForTest({
      epicId: OPEN_EPIC_ID,
      userId: "owner",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    onTestFinished(() => {
      taskSelection.enabled = false;
      handle.dispose();
    });
    const attest = (pair: "state1" | "state2Index1", authorityEpoch: string) =>
      handle.store.setState({
        snapshotLoaded: true,
        artifactRecordMode: {
          pair,
          authorityEpoch,
          replicaGeneration: 1,
          cycle: 1,
        },
      });
    const onArtifactLoading = vi.fn();
    const open = buildChatLinkPolicy(makeDeps({ epicHandle: handle }));
    const target = fileLink({ path: SAME_EPIC_ARTIFACT_PATH });
    if (when === "at the click") {
      attest("state2Index1", "paged");
      expect(open(target, { ...lifecycle, onArtifactLoading })).toBe(true);
      expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    } else {
      attest("state1", "whole-list");
      mocks.resolveArtifactByPath.mockResolvedValueOnce({
        artifactId: "artifact",
        kind: "spec",
      });
      const pending = nextProjectionWait();
      expect(open(target, { ...lifecycle, onArtifactLoading })).toBe(true);
      const wait = await pending;
      attest("state2Index1", "paged");
      wait.onTimeout?.();
    }
    expect(onArtifactLoading).toHaveBeenCalledOnce();
    expect(onAsyncFailure).not.toHaveBeenCalled();
    expect(openTile).not.toHaveBeenCalled();
  },
);

it("follows a same-task artifact link from a whole list whose task status is held", async () => {
  taskSelection.enabled = true;
  const handle = openStoreForTest({
    epicId: OPEN_EPIC_ID,
    userId: "owner",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  onTestFinished(() => {
    taskSelection.enabled = false;
    handle.dispose();
  });
  handle.projection.apply({ artifactRecordMode: WHOLE_LIST_MODE }, 1);
  handle.projection.apply({ artifactRecordMode: null }, 1);
  const onArtifactLoading = vi.fn();
  mocks.resolveArtifactByPath.mockResolvedValueOnce({
    artifactId: "artifact",
    kind: "spec",
  });
  const pending = nextProjectionWait();

  buildChatLinkPolicy(makeDeps({ epicHandle: handle }))(
    fileLink({ path: SAME_EPIC_ARTIFACT_PATH }),
    { ...lifecycle, onArtifactLoading },
  );
  expect(onArtifactLoading).not.toHaveBeenCalled();
  const wait = await pending;
  expect(wait.nodeId).toBe("artifact");

  wait.onTimeout?.();
  expect(onAsyncFailure).toHaveBeenCalledOnce();
  expect(onArtifactLoading).not.toHaveBeenCalled();
});

const SESSION_ENDS = [
  {
    end: "its session ends",
    apply: (task: OpenedStoreForTest) => task.dispose(),
  },
  {
    end: "access to it is lost",
    apply: (task: OpenedStoreForTest) =>
      task.projection.apply({ accessLost: true }, 1),
  },
  {
    end: "it is deleted",
    apply: (task: OpenedStoreForTest) =>
      task.projection.apply(
        {
          epicDeleted: {
            deletedByTraycerUserId: null,
            deletedByDisplayName: null,
          },
        },
        1,
      ),
  },
];

it.each(
  SESSION_ENDS.flatMap((end) => [
    { ...end, when: "before the click" as const },
    { ...end, when: "while the path is resolved" as const },
  ]),
)(
  "opens nothing from a same-task artifact link when $end $when, with its whole list still held",
  async ({ apply, when }) => {
    taskSelection.enabled = true;
    const handle = openStoreForTest({
      epicId: OPEN_EPIC_ID,
      userId: "owner",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    onTestFinished(() => {
      taskSelection.enabled = false;
      handle.dispose();
    });
    handle.projection.apply({ artifactRecordMode: WHOLE_LIST_MODE }, 1);
    handle.projection.apply({ artifactRecordMode: null }, 1);
    const onArtifactLoading = vi.fn();
    const resolution =
      Promise.withResolvers<ResolveArtifactByPathResult | null>();
    mocks.resolveArtifactByPath.mockReturnValueOnce(resolution.promise);
    const failed = nextLinkFailure();
    if (when === "before the click") apply(handle);

    buildChatLinkPolicy(makeDeps({ epicHandle: handle }))(
      fileLink({ path: SAME_EPIC_ARTIFACT_PATH }),
      { ...lifecycle, onArtifactLoading },
    );
    if (when === "while the path is resolved") {
      expect(mocks.resolveArtifactByPath).toHaveBeenCalledOnce();
      apply(handle);
      resolution.resolve({ artifactId: "artifact", kind: "spec" });
    } else {
      expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    }

    await failed;
    expect(onAsyncFailure).toHaveBeenCalledOnce();
    expect(onArtifactLoading).not.toHaveBeenCalled();
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
    expect(openTile).not.toHaveBeenCalled();
  },
);

/** A served task session on `hostId`: a paged one, or a whole list of `rows`. */
async function servedSession(
  hostId: string,
  served: "paged" | LaneTask["artifactRecords"],
): Promise<OpenedStoreForTest> {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTestAtHost(
    {
      epicId: OPEN_EPIC_ID,
      userId: "owner",
      factories: lanes.factories,
      writeCommand: null,
    },
    hostId,
  );
  await handle.flush();
  if (served === "paged") servePagedTask(lanes, hostId);
  else
    lanes.serve(laneTask({ authorityEpoch: hostId, artifactRecords: served }));
  await handle.flush();
  return handle;
}

describe("a same-task artifact click whose session is replaced", () => {
  const PHASES = ["path is resolved", "artifact is awaited"] as const;

  beforeEach(() => {
    taskSelection.enabled = true;
  });
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    taskSelection.enabled = false;
  });

  /** Clicks on `outgoing`, then swaps in a whole list that has the artifact. */
  async function clickThenReplace(
    outgoing: OpenedStoreForTest,
    link: MarkdownFileLink,
    phase: (typeof PHASES)[number],
  ): Promise<void> {
    const successor = await servedSession("host-successor", [
      laneArtifactRecord({
        id: "artifact",
        title: "Successor spec",
        kind: "spec",
        parentId: null,
        revision: 1,
      }),
    ]);
    mountEpicSession(outgoing);
    const asked = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<ResolveArtifactByPathResult>();
    mocks.resolveArtifactByPath.mockImplementationOnce(() => {
      asked.resolve();
      return reply.promise;
    });
    const awaited = Promise.withResolvers<void>();
    const { openProjectedSidebarNodeInTabWhenAvailable } =
      await vi.importActual<
        typeof import("@/components/epic-canvas/sidebar/open-projected-sidebar-node")
      >("@/components/epic-canvas/sidebar/open-projected-sidebar-node");
    mocks.openProjectedSidebarNodeInTabWhenAvailable.mockImplementationOnce(
      (args) => {
        const cancel = openProjectedSidebarNodeInTabWhenAvailable(args);
        awaited.resolve();
        return cancel;
      },
    );
    const settled = Promise.withResolvers<void>();
    openTile.mockImplementationOnce(() => settled.resolve());
    onAsyncFailure.mockImplementationOnce(() => settled.resolve());

    buildChatLinkPolicy(makeDeps({ epicHandle: outgoing }))(link, lifecycle);
    await asked.promise;
    if (phase === "artifact is awaited") {
      reply.resolve({ artifactId: "artifact", kind: "spec" });
      await awaited.promise;
    }
    expect(openTile).not.toHaveBeenCalled();
    expect(onAsyncFailure).not.toHaveBeenCalled();
    replaceMountedEpicSession(outgoing, successor);
    reply.resolve({ artifactId: "artifact", kind: "spec" });
    await settled.promise;
  }

  it.each(PHASES)(
    "opens on the replacement of a whole list while its %s",
    async (phase) => {
      await clickThenReplace(
        await servedSession(ACTIVE_HOST_ID, []),
        fileLink({ path: SAME_EPIC_ARTIFACT_PATH }),
        phase,
      );

      expect(openTile).toHaveBeenCalledExactlyOnceWith(
        chatLinkIntent(
          expect.objectContaining({
            id: "artifact",
            name: "Successor spec",
            hostId: ACTIVE_HOST_ID,
          }),
        ),
        "user",
      );
      expect(onAsyncFailure).not.toHaveBeenCalled();
    },
  );

  it.each(PHASES)(
    "opens nothing on the replacement of a paged task, clicked in a hold, while its %s",
    async (phase) => {
      const outgoing = await servedSession(ACTIVE_HOST_ID, "paged");
      outgoing.projection.apply({ artifactRecordMode: null }, 1);
      mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValueOnce([
        {
          id: "artifact-file",
          workspacePath: `/repo/epics/${OPEN_EPIC_ID}/artifacts`,
          filePath: "some-spec/index.md",
        },
      ]);
      mocks.fetchWorkspaceFileExists.mockResolvedValueOnce(true);
      await clickThenReplace(
        outgoing,
        fileLink({ path: "some-spec/index.md" }),
        phase,
      );

      expect(onAsyncFailure).toHaveBeenCalledOnce();
      expect(openTile).not.toHaveBeenCalled();
      expect(pendingCancel).toBeNull();
    },
  );
});

function fileLink(overrides: Partial<MarkdownFileLink>): MarkdownFileLink {
  return {
    path: "src/app.ts",
    line: null,
    col: null,
    isDirectory: false,
    mustExist: false,
    ...overrides,
  };
}

beforeEach(() => {
  pendingCancel = null;
  disposed = false;
  clickToken = 0;
  openTile.mockReset();
  onAsyncFailure.mockReset();
  mocks.resolveArtifactByPath.mockReset();
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockReset();
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockReturnValue(
    () => undefined,
  );
  mocks.navigateToTabIntent.mockReset();
  mocks.openOrFocusEpicIntent.mockClear();
  mocks.setWorkspaceFileRevealTarget.mockReset();
  mocks.workspaceFileRefFromLinkPath.mockReset();
  mocks.workspaceFileRefFromLinkPath.mockReturnValue({ id: "content-1" });
  mocks.workspaceFileRefFromAbsoluteFilePath.mockReset();
  mocks.workspaceFileRefFromAbsoluteFilePath.mockReturnValue(null);
  mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReset();
  mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
    { id: "content-1", workspacePath: "/repo", filePath: "src/app.ts" },
  ]);
  // `null` (no structural candidates) is the default so EXISTING absolute-path
  // tests, written against the old deterministic longest-prefix match, keep
  // exercising that same `openChatWorkspaceFilePreview` fallback (via
  // `workspaceFileRefFromLinkPath`/`workspaceFileRefFromAbsoluteFilePath`)
  // rather than the new probe-race; tests exercising the race set their own
  // candidates explicitly.
  mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockReset();
  mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockReturnValue(null);
  mocks.fetchWorkspaceFileExists.mockReset();
  mocks.fetchWorkspaceFileExists.mockResolvedValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("firstEagerlyTrueIndex", () => {
  it("treats a rejected higher-priority probe as false rather than hanging forever (#2)", async () => {
    const winningIndex = await firstEagerlyTrueIndex([
      Promise.reject(new Error("transport error")),
      Promise.resolve(true),
    ]);
    expect(winningIndex).toBe(1);
  });

  it("resolves -1 (not hanging) when every probe rejects", async () => {
    const winningIndex = await firstEagerlyTrueIndex([
      Promise.reject(new Error("a")),
      Promise.reject(new Error("b")),
    ]);
    expect(winningIndex).toBe(-1);
  });
});

describe("buildChatLinkPolicy", () => {
  it("ignores directory links without calling the RPC", () => {
    const run = buildChatLinkPolicy(makeDeps({}));
    expect(run(fileLink({ isDirectory: true }), lifecycle)).toBe(false);
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    expect(openTile).not.toHaveBeenCalled();
  });

  it("opens a relative non-artifact path as a workspace-file preview after probing the root for existence", async () => {
    const run = buildChatLinkPolicy(makeDeps({}));
    expect(run(fileLink({ path: "src/app.ts" }), lifecycle)).toBe(true);
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    await flush();

    expect(
      mocks.candidateWorkspaceFileRefsForRelativeLinkPath,
    ).toHaveBeenCalledWith(CHAT_HOST_ID, ["/repo"], "src/app.ts");
    expect(mocks.fetchWorkspaceFileExists).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: CHAT_HOST_ID,
        workspacePath: "/repo",
        filePath: "src/app.ts",
        // The workspace client probes the filesystem on the tab's own host.
        client: WORKSPACE_CLIENT,
      }),
    );
    expect(openTile).toHaveBeenCalledWith(
      chatLinkIntent({
        id: "content-1",
        workspacePath: "/repo",
        filePath: "src/app.ts",
      }),
      "user",
    );
  });

  it("probes the tab-scoped workspace client even when it differs from the app-wide default host client", async () => {
    // The tab and the serving computer have separate filesystems.
    const run = buildChatLinkPolicy(
      makeDeps({ hostId: CHAT_HOST_ID, activeHostId: ACTIVE_HOST_ID }),
    );
    run(fileLink({ path: "src/app.ts" }), lifecycle);
    await flush();

    const [args] = mocks.fetchWorkspaceFileExists.mock.calls.at(-1) ?? [];
    expect(args?.client).toBe(WORKSPACE_CLIENT);
    expect(args?.client).not.toBe(DEFAULT_CLIENT);
  });

  it("reports a click failure for a relative link without probing when the tab-scoped workspace client hasn't resolved yet", async () => {
    const run = buildChatLinkPolicy(makeDeps({ workspaceClient: null }));

    expect(run(fileLink({ path: "src/app.ts" }), lifecycle)).toBe(true);
    await flush();

    expect(
      mocks.candidateWorkspaceFileRefsForRelativeLinkPath,
    ).not.toHaveBeenCalled();
    expect(mocks.fetchWorkspaceFileExists).not.toHaveBeenCalled();
    expect(openTile).not.toHaveBeenCalled();
    expect(onAsyncFailure).toHaveBeenCalledTimes(1);
  });

  it("records a reveal target before opening when the link carries a line", async () => {
    const run = buildChatLinkPolicy(makeDeps({}));
    run(fileLink({ path: "src/app.ts", line: 42, col: 7 }), lifecycle);
    await flush();

    expect(mocks.setWorkspaceFileRevealTarget).toHaveBeenCalledWith(
      TAB_ID,
      "content-1",
      42,
      7,
    );
    expect(openTile).toHaveBeenCalledTimes(1);
  });

  it("probes every bound root and opens the first one that has the file", async () => {
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      { id: "root-a-content", workspacePath: "/repo-a", filePath: "app.ts" },
      { id: "root-b-content", workspacePath: "/repo-b", filePath: "app.ts" },
    ]);
    mocks.fetchWorkspaceFileExists.mockImplementation(
      (args: { readonly workspacePath: string }) =>
        Promise.resolve(args.workspacePath === "/repo-b"),
    );
    const run = buildChatLinkPolicy(
      makeDeps({ workspaceRoots: ["/repo-a", "/repo-b"] }),
    );

    expect(run(fileLink({ path: "app.ts" }), lifecycle)).toBe(true);
    await flush();

    expect(openTile).toHaveBeenCalledWith(
      chatLinkIntent({
        id: "root-b-content",
        workspacePath: "/repo-b",
        filePath: "app.ts",
      }),
      "user",
    );
  });

  it("prefers the first root by order even when a later root's probe settles first", async () => {
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      { id: "root-a-content", workspacePath: "/repo-a", filePath: "app.ts" },
      { id: "root-b-content", workspacePath: "/repo-b", filePath: "app.ts" },
    ]);
    let resolveRootA: (exists: boolean) => void = () => undefined;
    mocks.fetchWorkspaceFileExists.mockImplementation(
      (args: { readonly workspacePath: string }) =>
        args.workspacePath === "/repo-a"
          ? new Promise<boolean>((resolve) => {
              resolveRootA = resolve;
            })
          : Promise.resolve(true),
    );
    const run = buildChatLinkPolicy(
      makeDeps({ workspaceRoots: ["/repo-a", "/repo-b"] }),
    );

    run(fileLink({ path: "app.ts" }), lifecycle);
    await flush();
    expect(openTile).not.toHaveBeenCalled();

    resolveRootA(true);
    await flush();

    expect(openTile).toHaveBeenCalledWith(
      chatLinkIntent({
        id: "root-a-content",
        workspacePath: "/repo-a",
        filePath: "app.ts",
      }),
      "user",
    );
  });

  it("opens the first root's hit immediately, without waiting on a still-pending lower-priority root", async () => {
    // Root 0 settles true right away; root 1 never settles within this test.
    // No later root can ever outrank root 0, so the open must not wait for it.
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      { id: "root-a-content", workspacePath: "/repo-a", filePath: "app.ts" },
      { id: "root-b-content", workspacePath: "/repo-b", filePath: "app.ts" },
    ]);
    mocks.fetchWorkspaceFileExists.mockImplementation(
      (args: { readonly workspacePath: string }) =>
        args.workspacePath === "/repo-a"
          ? Promise.resolve(true)
          : new Promise<boolean>(() => undefined),
    );
    const run = buildChatLinkPolicy(
      makeDeps({ workspaceRoots: ["/repo-a", "/repo-b"] }),
    );

    run(fileLink({ path: "app.ts" }), lifecycle);
    await flush();

    expect(openTile).toHaveBeenCalledWith(
      chatLinkIntent({
        id: "root-a-content",
        workspacePath: "/repo-a",
        filePath: "app.ts",
      }),
      "user",
    );
  });

  it("reports a click failure when no bound root has the relative file", async () => {
    mocks.fetchWorkspaceFileExists.mockResolvedValue(false);
    const run = buildChatLinkPolicy(makeDeps({}));

    run(fileLink({ path: "missing.ts" }), lifecycle);
    await flush();

    expect(openTile).not.toHaveBeenCalled();
    expect(onAsyncFailure).toHaveBeenCalledTimes(1);
  });

  it("opens a directory-shaped relative href by probing its canonical index.md candidate", async () => {
    // A trailing-separator href resolves to the directory's `index.md`, not a
    // rejection - `candidateWorkspaceFileRefsForRelativeLinkPath` builds that
    // candidate itself (see workspace-file-link-ref.test.ts); this level only
    // verifies the policy probes and opens whatever candidate it returns.
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      {
        id: "dir-index-content",
        workspacePath: "/repo",
        filePath: "sub-dir/index.md",
      },
    ]);
    const run = buildChatLinkPolicy(makeDeps({}));

    run(fileLink({ path: "sub-dir/" }), lifecycle);
    await flush();

    expect(
      mocks.candidateWorkspaceFileRefsForRelativeLinkPath,
    ).toHaveBeenCalledWith(CHAT_HOST_ID, ["/repo"], "sub-dir/");
    expect(mocks.fetchWorkspaceFileExists).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: "/repo",
        filePath: "sub-dir/index.md",
      }),
    );
    expect(openTile).toHaveBeenCalledWith(
      chatLinkIntent({
        id: "dir-index-content",
        workspacePath: "/repo",
        filePath: "sub-dir/index.md",
      }),
      "user",
    );
  });

  it("reports a click failure for a relative link without probing when there is no bound host", async () => {
    const run = buildChatLinkPolicy(makeDeps({ hostId: null }));

    expect(run(fileLink({ path: "src/app.ts" }), lifecycle)).toBe(true);
    await flush();

    expect(
      mocks.candidateWorkspaceFileRefsForRelativeLinkPath,
    ).not.toHaveBeenCalled();
    expect(mocks.fetchWorkspaceFileExists).not.toHaveBeenCalled();
    expect(openTile).not.toHaveBeenCalled();
    expect(onAsyncFailure).toHaveBeenCalledTimes(1);
  });

  it("resolves a same-epic artifact link and opens it via the projection waiter", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-same",
      kind: "spec",
    });
    const run = buildChatLinkPolicy(makeDeps({}));

    expect(run(fileLink({ path: SAME_EPIC_ARTIFACT_PATH }), lifecycle)).toBe(
      true,
    );
    await flush();

    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: ACTIVE_HOST_ID,
        epicId: OPEN_EPIC_ID,
        filePath: SAME_EPIC_ARTIFACT_PATH,
      }),
    );
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: "artifact-same",
        fallbackHostId: ACTIVE_HOST_ID,
        // `expect.any` is an `any`-typed matcher; type it as the callback it
        // stands in for so the object literal stays free of unsafe `any`.
        openNode: expect.any(
          Function,
        ) as ProjectedSidebarNodeOpenArgs["openNode"],
      }),
    );
    // The cancel handle is retained so an unmount can tear the wait down.
    expect(pendingCancel).not.toBeNull();
    expect(mocks.navigateToTabIntent).not.toHaveBeenCalled();
  });

  it.each([
    ["an artifact directory", "report", true, "html"],
    ["a file inside an html bundle", "report/assets/app.js", false, "html"],
    ["a canvas.json file", "board/canvas.json", false, "canvas"],
  ] as const)(
    "resolves %s through the artifact RPC and opens it via the projection waiter",
    async (_name, relative, isDirectory, kind) => {
      mocks.resolveArtifactByPath.mockResolvedValue({
        artifactId: "artifact-object",
        kind,
      });
      const run = buildChatLinkPolicy(makeDeps({}));
      const path = `/Users/me/.traycer/epics/${OPEN_EPIC_ID}/artifacts/${relative}`;

      expect(run(fileLink({ path, isDirectory }), lifecycle)).toBe(true);
      await flush();

      expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
        expect.objectContaining({ epicId: OPEN_EPIC_ID, filePath: path }),
      );
      expect(
        mocks.openProjectedSidebarNodeInTabWhenAvailable,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ nodeId: "artifact-object" }),
      );
    },
  );

  it("navigates a cross-epic artifact link with a fresh focusedAt", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-cross",
      kind: "ticket",
    });
    const before = Date.now();
    const run = buildChatLinkPolicy(makeDeps({}));

    expect(run(fileLink({ path: CROSS_EPIC_ARTIFACT_PATH }), lifecycle)).toBe(
      true,
    );
    await flush();

    expect(mocks.openOrFocusEpicIntent).toHaveBeenCalledTimes(1);
    const input = mocks.openOrFocusEpicIntent.mock.calls[0][0];
    expect(input.epicId).toBe("epic-other");
    expect(input.focus).toEqual(
      expect.objectContaining({
        focusArtifactId: "artifact-cross",
        focusThreadId: undefined,
        migrationSource: undefined,
      }),
    );
    expect(
      (input.focus as { focusedAt: number }).focusedAt,
    ).toBeGreaterThanOrEqual(before);
    expect(mocks.navigateToTabIntent).toHaveBeenCalledTimes(1);
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
  });

  it("falls back to a file preview when the artifact resolves to null", async () => {
    const path = `/repo/epics/${OPEN_EPIC_ID}/artifacts/missing/index.md`;
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    const run = buildChatLinkPolicy(makeDeps({}));

    const opened = Promise.withResolvers<void>();
    openTile.mockImplementationOnce(() => opened.resolve());
    run(fileLink({ path }), lifecycle);
    await opened.promise;

    expect(openTile).toHaveBeenCalledTimes(1);
    expect(mocks.workspaceFileRefFromLinkPath).toHaveBeenCalledWith(
      CHAT_HOST_ID,
      ["/repo"],
      path,
    );
    expect(openTile).toHaveBeenCalledWith(
      chatLinkIntent({ id: "content-1" }),
      "user",
    );
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
  });

  it.each([
    ["denied", new Error("denied")],
    ["unavailable", new Error("503 Service Unavailable")],
  ] as const)(
    "does not preview a direct artifact link when its resolver is %s",
    async (_name, rejection) => {
      const path = `/repo/epics/${OPEN_EPIC_ID}/artifacts/some-spec/index.md`;
      mocks.resolveArtifactByPath.mockRejectedValue(rejection);
      const run = buildChatLinkPolicy(makeDeps({}));

      const failed = nextLinkFailure();
      run(fileLink({ path }), lifecycle);
      await failed;
      expect(onAsyncFailure).toHaveBeenCalledTimes(1);

      expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
        expect.objectContaining({ epicId: OPEN_EPIC_ID, filePath: path }),
      );
      expect(openTile).not.toHaveBeenCalled();
      expect(
        mocks.openProjectedSidebarNodeInTabWhenAvailable,
      ).not.toHaveBeenCalled();
    },
  );

  it("reports a timeout without previewing an artifact the host found", async () => {
    const path = `/repo/epics/${OPEN_EPIC_ID}/artifacts/some-spec/index.md`;
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-same",
      kind: "spec",
    });
    const run = buildChatLinkPolicy(makeDeps({}));

    const waiting = nextProjectionWait();
    run(fileLink({ path }), lifecycle);
    const projectionWait = await waiting;
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledTimes(1);
    expect(projectionWait.nodeId).toBe("artifact-same");
    projectionWait.onUnavailable();

    expect(openTile).not.toHaveBeenCalled();
    expect(onAsyncFailure).toHaveBeenCalledTimes(1);
  });

  it("drops a stale artifact rejection after a newer click", async () => {
    const first = Promise.withResolvers<ResolveArtifactByPathResult>();
    const staleChecked = Promise.withResolvers<void>();
    mocks.resolveArtifactByPath
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ artifactId: "artifact-newer", kind: "spec" });
    const run = buildChatLinkPolicy(makeDeps({}));
    const link = fileLink({ path: SAME_EPIC_ARTIFACT_PATH });
    const waiting = nextProjectionWait();

    run(link, {
      ...lifecycle,
      isCurrent: (token) => {
        const current = lifecycle.isCurrent(token);
        if (!current) staleChecked.resolve();
        return current;
      },
    });
    run(link, lifecycle);
    expect((await waiting).nodeId).toBe("artifact-newer");

    // A superseded click has no UI callback. Its freshness check signals
    // that the rejection reached the policy.
    first.reject(new Error("transport"));
    await staleChecked.promise;

    expect(openTile).not.toHaveBeenCalled();
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledTimes(1);
    expect(onAsyncFailure).not.toHaveBeenCalled();
  });

  it("drops the deferred open when the tab is disposed mid-resolve", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-same",
      kind: "spec",
    });
    const run = buildChatLinkPolicy(makeDeps({}));

    run(fileLink({ path: SAME_EPIC_ARTIFACT_PATH }), lifecycle);
    disposed = true;
    await flush();

    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
    expect(openTile).not.toHaveBeenCalled();
  });

  it("reports failure for a direct artifact path when the tab has no resolver host", () => {
    const run = buildChatLinkPolicy(makeDeps({ activeHostId: null }));
    expect(run(fileLink({ path: SAME_EPIC_ARTIFACT_PATH }), lifecycle)).toBe(
      true,
    );
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    expect(openTile).not.toHaveBeenCalled();
    expect(onAsyncFailure).toHaveBeenCalledTimes(1);
  });

  it("cancels a prior same-epic projection wait on a superseding plain-file click, without re-opening the prior link", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-same",
      kind: "spec",
    });
    const cancelPriorWait = vi.fn();
    mocks.openProjectedSidebarNodeInTabWhenAvailable.mockReturnValue(
      cancelPriorWait,
    );
    const run = buildChatLinkPolicy(makeDeps({}));

    // First click installs a same-epic projection wait (its cancel handle is
    // retained on the lifecycle).
    run(fileLink({ path: SAME_EPIC_ARTIFACT_PATH }), lifecycle);
    await flush();
    expect(pendingCancel).toBe(cancelPriorWait);
    expect(cancelPriorWait).not.toHaveBeenCalled();

    // A newer plain-file click supersedes it: the prior wait is cancelled
    // (silently — the mock cancel fires no fallback) and the pending handle is
    // cleared, so the prior artifact never opens over the new file.
    expect(run(fileLink({ path: "src/app.ts" }), lifecycle)).toBe(true);
    expect(cancelPriorWait).toHaveBeenCalledTimes(1);
    expect(pendingCancel).toBeNull();
    await flush();
    expect(openTile).toHaveBeenCalledTimes(1);
    expect(openTile).toHaveBeenLastCalledWith(
      chatLinkIntent({
        id: "content-1",
        workspacePath: "/repo",
        filePath: "src/app.ts",
      }),
      "user",
    );
  });

  it("lets the newest click win when an earlier same-epic resolve settles out of order", async () => {
    let settleFirstClick: (value: ResolveArtifactByPathResult) => void = () =>
      undefined;
    let settleSecondClick: (value: ResolveArtifactByPathResult) => void = () =>
      undefined;
    const firstResolve = new Promise<ResolveArtifactByPathResult>((resolve) => {
      settleFirstClick = resolve;
    });
    const secondResolve = new Promise<ResolveArtifactByPathResult>(
      (resolve) => {
        settleSecondClick = resolve;
      },
    );
    mocks.resolveArtifactByPath
      .mockReturnValueOnce(firstResolve)
      .mockReturnValueOnce(secondResolve);
    const run = buildChatLinkPolicy(makeDeps({}));

    run(fileLink({ path: SAME_EPIC_ARTIFACT_PATH }), lifecycle); // token 1
    run(fileLink({ path: SAME_EPIC_ARTIFACT_PATH }), lifecycle); // token 2

    // The newer click resolves first and installs its wait...
    settleSecondClick({ artifactId: "artifact-newer", kind: "spec" });
    await flush();
    // ...then the slow earlier click settles last and must be dropped.
    settleFirstClick({ artifactId: "artifact-older", kind: "spec" });
    await flush();

    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledTimes(1);
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: "artifact-newer" }),
    );
  });

  it("opens a non-artifact out-of-root absolute path via a synthesized workspace ref", async () => {
    // No structural candidate (default mock): falls to the deterministic
    // fallback, where in-root resolution misses (out-of-root) and the
    // absolute-file fallback supplies the synthesized ref so the file still
    // opens.
    mocks.workspaceFileRefFromLinkPath.mockReturnValue(null);
    mocks.workspaceFileRefFromAbsoluteFilePath.mockReturnValue({
      id: "abs-content",
    });
    const skillPath =
      "/Users/me/.traycer/.codex/skills/traycer-review/SKILL.md";
    const run = buildChatLinkPolicy(makeDeps({}));

    expect(run(fileLink({ path: skillPath }), lifecycle)).toBe(true);
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    await flush();

    expect(mocks.workspaceFileRefFromAbsoluteFilePath).toHaveBeenCalledWith(
      CHAT_HOST_ID,
      skillPath,
    );
    expect(openTile).toHaveBeenCalledWith(
      chatLinkIntent({
        id: "abs-content",
      }),
      "user",
    );
  });

  it("opens the direct absolute candidate when a non-index.md artifact-tree file does not resolve, instead of coercing it into a directory reference (A)", async () => {
    const directRef = {
      id: "readme-content",
      workspacePath: "/repo/epics/e1/artifacts/spec",
      filePath: "README.md",
    };
    const dirIndexRef = {
      id: "readme-index-content",
      workspacePath: "/repo/epics/e1/artifacts/spec/README.md",
      filePath: "index.md",
    };
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockReturnValue([
      directRef,
      dirIndexRef,
    ]);
    mocks.fetchWorkspaceFileExists.mockImplementation(
      (args: { readonly workspacePath: string }) =>
        Promise.resolve(args.workspacePath === directRef.workspacePath),
    );
    const run = buildChatLinkPolicy(makeDeps({}));

    run(
      fileLink({ path: "/repo/epics/e1/artifacts/spec/README.md" }),
      lifecycle,
    );
    await flush();

    // README.md is a real file - not the `index.md` fallback, even though
    // BOTH candidates were probed.
    expect(openTile).toHaveBeenCalledWith(chatLinkIntent(directRef), "user");
  });

  it("synthesizes an out-of-root ref when a non-index.md artifact-tree file does not resolve and no root contains it", async () => {
    const synthesized = { id: "synth-content" };
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    mocks.workspaceFileRefFromLinkPath.mockReturnValue(null);
    mocks.workspaceFileRefFromAbsoluteFilePath.mockReturnValue(synthesized);
    const run = buildChatLinkPolicy(makeDeps({}));
    const path = `/Users/them/.traycer/epics/${OPEN_EPIC_ID}/artifacts/report/assets/app.js`;

    run(fileLink({ path }), lifecycle);
    await flush();

    expect(mocks.workspaceFileRefFromAbsoluteFilePath).toHaveBeenCalledWith(
      CHAT_HOST_ID,
      path,
    );
    expect(openTile).toHaveBeenCalledWith(chatLinkIntent(synthesized), "user");
    expect(onAsyncFailure).not.toHaveBeenCalled();
  });

  it("probes relative candidates when a non-index.md artifact-tree file does not resolve", async () => {
    const winner = {
      id: "relative-winner",
      workspacePath: "/repo",
      filePath: "epics/other-epic/artifacts/report/app.js",
    };
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      winner,
    ]);
    const run = buildChatLinkPolicy(makeDeps({}));

    run(
      fileLink({
        path: "../../.traycer/epics/other-epic/artifacts/report/app.js",
      }),
      lifecycle,
    );
    await flush();

    expect(mocks.fetchWorkspaceFileExists).toHaveBeenCalled();
    expect(openTile).toHaveBeenCalledWith(chatLinkIntent(winner), "user");
  });

  it("falls back to the index.md candidate when the direct absolute target doesn't exist (A, C1)", async () => {
    const directRef = {
      id: "sub-ticket-content",
      workspacePath: "/repo/epics/e1/artifacts",
      filePath: "01-sub-ticket",
    };
    const dirIndexRef = {
      id: "sub-ticket-index-content",
      workspacePath: "/repo/epics/e1/artifacts/01-sub-ticket",
      filePath: "index.md",
    };
    mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockReturnValue([
      directRef,
      dirIndexRef,
    ]);
    mocks.fetchWorkspaceFileExists.mockImplementation(
      (args: { readonly workspacePath: string }) =>
        Promise.resolve(args.workspacePath === dirIndexRef.workspacePath),
    );
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-sub-ticket",
      kind: "ticket",
    });
    const run = buildChatLinkPolicy(makeDeps({}));

    run(
      fileLink({ path: "/repo/epics/e1/artifacts/01-sub-ticket" }),
      lifecycle,
    );
    await flush();

    // The winning candidate is index.md-shaped, so it routes through the
    // artifact resolver (B) rather than opening a raw file preview.
    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        epicId: "e1",
        filePath: "/repo/epics/e1/artifacts/01-sub-ticket",
      }),
    );
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
    expect(mocks.navigateToTabIntent).toHaveBeenCalledTimes(1);
    expect(openTile).not.toHaveBeenCalled();
  });

  it("opens the direct absolute candidate when NEITHER candidate is confirmed to exist, preserving the open-any-file capability", async () => {
    const directRef = {
      id: "unsynced-content",
      workspacePath: "/repo",
      filePath: "just-written.ts",
    };
    const dirIndexRef = {
      id: "unsynced-index-content",
      workspacePath: "/repo/just-written.ts",
      filePath: "index.md",
    };
    mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockReturnValue([
      directRef,
      dirIndexRef,
    ]);
    mocks.fetchWorkspaceFileExists.mockResolvedValue(false);
    // The fallback re-derives the direct ref via `openChatWorkspaceFilePreview`
    // (the same pre-existing synchronous path the no-candidates/no-client
    // branches already use) rather than reusing the race's own candidate
    // object, so this must resolve to the SAME ref the mocked candidate list
    // above used for its direct (non-index.md) entry.
    mocks.workspaceFileRefFromLinkPath.mockReturnValue(directRef);
    const run = buildChatLinkPolicy(makeDeps({}));

    run(fileLink({ path: "/repo/just-written.ts" }), lifecycle);
    await flush();

    expect(openTile).toHaveBeenCalledWith(chatLinkIntent(directRef), "user");
    expect(onAsyncFailure).not.toHaveBeenCalled();
    // A non-artifact-shaped miss never attempts the RPC at all.
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
  });

  it("tries a structurally artifact-shaped candidate through the resolver before defaulting to the direct candidate when neither local probe hits (#4)", async () => {
    const directRef = {
      id: "foreign-direct",
      workspacePath: "/Users/them/.traycer/epics/foreign-epic/artifacts",
      filePath: "some-dir",
    };
    const dirIndexRef = {
      id: "foreign-index",
      workspacePath:
        "/Users/them/.traycer/epics/foreign-epic/artifacts/some-dir",
      filePath: "index.md",
    };
    mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockReturnValue([
      directRef,
      dirIndexRef,
    ]);
    mocks.fetchWorkspaceFileExists.mockResolvedValue(false);
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-foreign",
      kind: "spec",
    });
    const run = buildChatLinkPolicy(makeDeps({}));

    run(
      fileLink({
        path: "/Users/them/.traycer/epics/foreign-epic/artifacts/some-dir",
      }),
      lifecycle,
    );
    await flush();

    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        epicId: "foreign-epic",
        filePath: "/Users/them/.traycer/epics/foreign-epic/artifacts/some-dir",
      }),
    );
    // Cross-epic (differs from OPEN_EPIC_ID): navigate, not a same-epic preview.
    expect(mocks.navigateToTabIntent).toHaveBeenCalledTimes(1);
    expect(openTile).not.toHaveBeenCalled();
  });

  it("falls back to the direct candidate when the artifact-shaped fallback also misses (#4)", async () => {
    const directRef = {
      id: "foreign-direct-miss",
      workspacePath: "/Users/them/.traycer/epics/foreign-epic/artifacts",
      filePath: "some-dir",
    };
    const dirIndexRef = {
      id: "foreign-index-miss",
      workspacePath:
        "/Users/them/.traycer/epics/foreign-epic/artifacts/some-dir",
      filePath: "index.md",
    };
    mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockReturnValue([
      directRef,
      dirIndexRef,
    ]);
    mocks.fetchWorkspaceFileExists.mockResolvedValue(false);
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    mocks.workspaceFileRefFromLinkPath.mockReturnValue(directRef);
    const run = buildChatLinkPolicy(makeDeps({}));

    run(
      fileLink({
        path: "/Users/them/.traycer/epics/foreign-epic/artifacts/some-dir",
      }),
      lifecycle,
    );
    await flush();

    expect(openTile).toHaveBeenCalledWith(chatLinkIntent(directRef), "user");
    expect(mocks.navigateToTabIntent).not.toHaveBeenCalled();
  });

  it("tries a structurally artifact-shaped candidate through the resolver even when the chat's own workspace client hasn't resolved yet (#4)", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-foreign-no-client",
      kind: "spec",
    });
    const run = buildChatLinkPolicy(makeDeps({ workspaceClient: null }));

    run(
      fileLink({
        path: "/Users/them/.traycer/epics/foreign-epic/artifacts/some-dir",
      }),
      lifecycle,
    );
    await flush();

    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        epicId: "foreign-epic",
        filePath: "/Users/them/.traycer/epics/foreign-epic/artifacts/some-dir",
      }),
    );
    expect(mocks.navigateToTabIntent).toHaveBeenCalledTimes(1);
    expect(openTile).not.toHaveBeenCalled();
  });

  it("routes a resolved RELATIVE workspace-file winner through the artifact resolver when it lands on an index.md (B)", async () => {
    const winner = {
      id: "cross-artifact-content",
      workspacePath: "/repo",
      filePath: "epics/other-epic/artifacts/spec/index.md",
    };
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      winner,
    ]);
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-cross",
      kind: "spec",
    });
    const run = buildChatLinkPolicy(makeDeps({}));

    run(
      fileLink({ path: "../../.traycer/epics/other-epic/artifacts/spec" }),
      lifecycle,
    );
    await flush();

    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        epicId: "other-epic",
        filePath: "../../.traycer/epics/other-epic/artifacts/spec",
      }),
    );
    expect(mocks.navigateToTabIntent).toHaveBeenCalledTimes(1);
    expect(openTile).not.toHaveBeenCalled();
  });

  it("rejects a relative file that resolves into a denied task", async () => {
    const winner = {
      id: "cross-artifact-content",
      workspacePath: "/repo/epics/other-epic/artifacts",
      filePath: "spec/index.md",
    };
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      winner,
    ]);
    mocks.resolveArtifactByPath.mockRejectedValue(new Error("denied"));
    const run = buildChatLinkPolicy(
      makeDeps({ workspaceRoots: [winner.workspacePath] }),
    );

    const failed = nextLinkFailure();
    run(fileLink({ path: "spec/index.md" }), lifecycle);
    await failed;
    expect(onAsyncFailure).toHaveBeenCalledTimes(1);

    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        epicId: "other-epic",
        filePath: `${winner.workspacePath}/spec/index.md`,
      }),
    );
    expect(openTile).not.toHaveBeenCalled();
  });

  it("falls back to opening the winning file when its index.md-shaped path doesn't resolve to a real artifact (B)", async () => {
    const winner = {
      id: "coincidental-content",
      workspacePath: "/repo",
      filePath: "epics/other-epic/artifacts/spec/index.md",
    };
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      winner,
    ]);
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    const run = buildChatLinkPolicy(makeDeps({}));

    run(
      fileLink({ path: "../../.traycer/epics/other-epic/artifacts/spec" }),
      lifecycle,
    );
    await flush();

    expect(openTile).toHaveBeenCalledWith(chatLinkIntent(winner), "user");
  });

  it("keeps the artifact-null fallback a no-op with out-of-root synthesis disabled (D5)", async () => {
    // The artifact resolves to null and its out-of-root `index.md` misses the
    // in-root resolver; with synthesis gated off on the artifact fallback, the
    // absolute helper must NOT be consulted and nothing opens (CL-1 no-op).
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    mocks.workspaceFileRefFromLinkPath.mockReturnValue(null);
    const run = buildChatLinkPolicy(makeDeps({}));

    run(fileLink({ path: SAME_EPIC_ARTIFACT_PATH }), lifecycle);
    await flush();

    expect(mocks.workspaceFileRefFromAbsoluteFilePath).not.toHaveBeenCalled();
    expect(openTile).not.toHaveBeenCalled();
    expect(onAsyncFailure).toHaveBeenCalledTimes(1);
  });

  it("keeps an index.md artifact link that resolves null from synthesizing an out-of-root ref, unlike other artifact-tree files", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    mocks.workspaceFileRefFromLinkPath.mockReturnValue(null);
    mocks.workspaceFileRefFromAbsoluteFilePath.mockReturnValue({
      id: "must-not-open",
    });
    const run = buildChatLinkPolicy(makeDeps({}));

    run(
      fileLink({
        path: `/Users/them/.traycer/epics/${OPEN_EPIC_ID}/artifacts/some-spec/index.md`,
      }),
      lifecycle,
    );
    await flush();

    expect(mocks.workspaceFileRefFromAbsoluteFilePath).not.toHaveBeenCalled();
    expect(openTile).not.toHaveBeenCalled();
  });

  it.each([
    ["no local candidate", null, true],
    [
      "only candidates whose probes miss",
      [{ id: "dir-direct", workspacePath: "/repo", filePath: "report" }],
      false,
    ],
  ])(
    "opens nothing and reports one failure when an unresolved artifact directory link has %s",
    async (_name, candidates, exists) => {
      mocks.resolveArtifactByPath.mockResolvedValue(null);
      mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockReturnValue(
        candidates,
      );
      mocks.fetchWorkspaceFileExists.mockResolvedValue(exists);
      mocks.workspaceFileRefFromAbsoluteFilePath.mockReturnValue({
        id: "must-not-open",
      });
      const run = buildChatLinkPolicy(makeDeps({}));

      expect(
        run(
          fileLink({
            path: `/Users/them/.traycer/epics/${OPEN_EPIC_ID}/artifacts/report`,
            isDirectory: true,
          }),
          lifecycle,
        ),
      ).toBe(true);
      await flush();

      expect(openTile).not.toHaveBeenCalled();
      expect(mocks.workspaceFileRefFromAbsoluteFilePath).not.toHaveBeenCalled();
      expect(onAsyncFailure).toHaveBeenCalledTimes(1);
    },
  );

  it("opens the index.md candidate the real helper generates for an unresolved artifact directory link when the probe confirms it", async () => {
    const actual = await vi.importActual<
      typeof import("@/components/epic-canvas/workspace-file/workspace-file-link-ref")
    >("@/components/epic-canvas/workspace-file/workspace-file-link-ref");
    mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockImplementation(
      actual.candidateWorkspaceFileRefsForAbsoluteLinkPath,
    );
    const root = "/Users/me/.traycer";
    const directory = `${root}/epics/${OPEN_EPIC_ID}/artifacts/report`;
    // Only the directory's index.md exists; the bare directory path reads as
    // missing, exactly like `workspace.readFile` on a directory.
    mocks.fetchWorkspaceFileExists.mockImplementation((args) =>
      Promise.resolve(args.filePath.endsWith("/index.md")),
    );
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    const run = buildChatLinkPolicy(makeDeps({ workspaceRoots: [root] }));

    run(fileLink({ path: directory, isDirectory: true }), lifecycle);
    await flush();

    expect(openTile).toHaveBeenCalledTimes(1);
    // Each generated ref carries a fresh random instance id, so compare the
    // address the helper derived rather than the whole object.
    expect(openTile).toHaveBeenCalledWith(
      chatLinkIntent(
        expect.objectContaining({
          workspacePath: root,
          filePath: `epics/${OPEN_EPIC_ID}/artifacts/report/index.md`,
        }),
      ),
      "user",
    );
    expect(onAsyncFailure).not.toHaveBeenCalled();
  });

  it("does not preview a directory when its index lookup fails after a confirmed miss", async () => {
    const path = `/repo/epics/${OPEN_EPIC_ID}/artifacts/report`;
    mocks.resolveArtifactByPath
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("transport"));
    const run = buildChatLinkPolicy(makeDeps({ workspaceClient: null }));

    const failed = nextLinkFailure();
    run(fileLink({ path }), lifecycle);
    await failed;
    expect(onAsyncFailure).toHaveBeenCalledTimes(1);

    expect(
      mocks.resolveArtifactByPath.mock.calls.map(([args]) => args.filePath),
    ).toEqual([path, `${path}/index.md`]);
    expect(openTile).not.toHaveBeenCalled();
  });
});

describe("peekChatLinkTile", () => {
  const DOCUMENT_TILE: EpicNodeRef = {
    id: "artifact-same",
    instanceId: "document-instance",
    type: "spec",
    name: "Some spec",
    hostId: ACTIVE_HOST_ID,
  };
  const ABSOLUTE_CANDIDATES = [
    { id: "direct", workspacePath: "/repo", filePath: "notes" },
    { id: "index", workspacePath: "/repo/notes", filePath: "index.md" },
  ];

  /** The computer knows the path as a document the task already holds. */
  function holdDocument(): void {
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: DOCUMENT_TILE.id,
      kind: "spec",
    });
    mocks.openProjectedSidebarNodeInTabWhenAvailable.mockImplementation(
      (args) => {
        args.openNode(DOCUMENT_TILE);
        return () => undefined;
      },
    );
  }

  function peeked() {
    return vi.fn<(tile: EpicCanvasTileRef | null) => void>();
  }

  it.each([
    {
      link: "a relative file at a line",
      click: fileLink({ line: 42, col: 7 }),
      arrange: () => undefined,
    },
    {
      link: "a relative file only a later folder has",
      click: fileLink({ path: "app.ts" }),
      arrange: () => {
        mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
          { id: "root-a", workspacePath: "/repo-a", filePath: "app.ts" },
          { id: "root-b", workspacePath: "/repo-b", filePath: "app.ts" },
        ]);
        mocks.fetchWorkspaceFileExists.mockImplementation((args) =>
          Promise.resolve(args.workspacePath === "/repo-b"),
        );
      },
    },
    {
      link: "an absolute file in a folder",
      click: fileLink({ path: "/repo/notes" }),
      arrange: () => {
        mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockReturnValue(
          ABSOLUTE_CANDIDATES,
        );
      },
    },
    {
      link: "an absolute path the computer has no file at",
      click: fileLink({ path: "/repo/notes" }),
      arrange: () => {
        mocks.candidateWorkspaceFileRefsForAbsoluteLinkPath.mockReturnValue(
          ABSOLUTE_CANDIDATES,
        );
        mocks.fetchWorkspaceFileExists.mockResolvedValue(false);
      },
    },
    {
      link: "an absolute file outside every folder",
      click: fileLink({ path: "/elsewhere/SKILL.md" }),
      arrange: () => {
        mocks.workspaceFileRefFromLinkPath.mockReturnValue(null);
        mocks.workspaceFileRefFromAbsoluteFilePath.mockReturnValue({
          id: "outside",
        });
      },
    },
    {
      link: "a document of this task",
      click: fileLink({ path: SAME_EPIC_ARTIFACT_PATH }),
      arrange: holdDocument,
    },
    {
      link: "a document's folder",
      click: fileLink({
        path: `/Users/me/.traycer/epics/${OPEN_EPIC_ID}/artifacts/some-spec`,
        isDirectory: true,
      }),
      arrange: holdDocument,
    },
    {
      link: "a relative file that is a document",
      click: fileLink({ path: "artifacts/some-spec/index.md" }),
      arrange: () => {
        mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
          {
            id: "relative-document",
            workspacePath: `/Users/me/.traycer/epics/${OPEN_EPIC_ID}`,
            filePath: "artifacts/some-spec/index.md",
          },
        ]);
        holdDocument();
      },
    },
    {
      link: "a document path the computer does not know",
      click: fileLink({ path: SAME_EPIC_ARTIFACT_PATH }),
      arrange: () => {
        mocks.resolveArtifactByPath.mockResolvedValue(null);
      },
    },
  ])(
    "reports the tile a click opens for $link, and itself opens nothing",
    async ({ click, arrange }) => {
      arrange();
      const deps = makeDeps({});
      const found = peeked();

      peekChatLinkTile(deps, click, found);
      await flush();

      expect(openTile).not.toHaveBeenCalled();
      expect(mocks.setWorkspaceFileRevealTarget).not.toHaveBeenCalled();

      buildChatLinkPolicy(deps)(click, lifecycle);
      await flush();

      expect(openTile).toHaveBeenCalledOnce();
      const [[{ node }]] = openTile.mock.calls;
      expect(found.mock.calls).toEqual([[node]]);
    },
  );

  it.each([
    {
      link: "another task's document",
      click: fileLink({ path: CROSS_EPIC_ARTIFACT_PATH }),
      arrange: () => {
        mocks.resolveArtifactByPath.mockResolvedValue({
          artifactId: "artifact-cross",
          kind: "ticket",
        });
      },
    },
    {
      link: "a relative file no folder has",
      click: fileLink({ path: "missing.ts" }),
      arrange: () => {
        mocks.fetchWorkspaceFileExists.mockResolvedValue(false);
      },
    },
    {
      link: "a document the computer refuses",
      click: fileLink({ path: SAME_EPIC_ARTIFACT_PATH }),
      arrange: () => {
        mocks.resolveArtifactByPath.mockRejectedValue(new Error("denied"));
      },
    },
    {
      link: "a folder, which a click leaves alone",
      click: fileLink({ path: "src/", isDirectory: true }),
      arrange: () => undefined,
    },
  ])(
    "reports no tile, and goes nowhere, for $link",
    async ({ click, arrange }) => {
      arrange();
      const found = peeked();

      peekChatLinkTile(makeDeps({}), click, found);
      await flush();

      expect(found.mock.calls).toEqual([[null]]);
      expect(openTile).not.toHaveBeenCalled();
      expect(mocks.navigateToTabIntent).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      answer: "whether a file exists",
      click: fileLink({}),
      arrange: () => {
        const exists = Promise.withResolvers<boolean>();
        mocks.fetchWorkspaceFileExists.mockReturnValue(exists.promise);
        return () => exists.resolve(true);
      },
    },
    {
      answer: "which document a path is",
      click: fileLink({ path: SAME_EPIC_ARTIFACT_PATH }),
      arrange: () => {
        const lookup =
          Promise.withResolvers<ResolveArtifactByPathResult | null>();
        mocks.resolveArtifactByPath.mockReturnValue(lookup.promise);
        return () =>
          lookup.resolve({ artifactId: DOCUMENT_TILE.id, kind: "spec" });
      },
    },
  ])(
    "reports nothing when cancelled before the computer says $answer",
    async ({ click, arrange }) => {
      const answer = arrange();
      const found = peeked();

      const cancel = peekChatLinkTile(makeDeps({}), click, found);
      cancel();
      answer();
      await flush();

      expect(found).not.toHaveBeenCalled();
      expect(
        mocks.openProjectedSidebarNodeInTabWhenAvailable,
      ).not.toHaveBeenCalled();
    },
  );

  it("ends its wait for a document still arriving when cancelled", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: DOCUMENT_TILE.id,
      kind: "spec",
    });
    const endWait = vi.fn();
    const waiting = Promise.withResolvers<void>();
    mocks.openProjectedSidebarNodeInTabWhenAvailable.mockImplementation(() => {
      waiting.resolve();
      return endWait;
    });
    const found = peeked();

    const cancel = peekChatLinkTile(
      makeDeps({}),
      fileLink({ path: SAME_EPIC_ARTIFACT_PATH }),
      found,
    );
    await waiting.promise;
    cancel();

    expect(endWait).toHaveBeenCalledOnce();
    expect(found).not.toHaveBeenCalled();
  });
});
