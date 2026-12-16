import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CommandPaletteShell,
  type PaletteRootListProps,
} from "@/components/command-palette/command-palette-shell";
import { OpenerRootView } from "@/components/command-palette/palette-cmdk";
import { TooltipProvider } from "@/components/ui/tooltip";
import { openSource } from "@/lib/commands/sources/open.source";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import type {
  WorktreeBindingSelectorRowV12,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxCancelWakeFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { BrowserSessionsLifecycle } from "@traycer-clients/shared/platform/browser-view";
import {
  fakePrepareOpenTab,
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { BROWSERS_UNSUPPORTED_MESSAGE } from "@traycer-clients/shared/platform/browser-view";
import {
  hostScopeOptionFixture,
  teamComputerOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  sandboxHostEntryFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  wakeSandboxOnPick,
  wakeSandboxOnPickWithOutcome,
} from "@/lib/sandboxes/sandbox-wake";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import type { OpenTileIntoTargetGroupArgs } from "@/lib/commands/actions/open-into-target";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import type { RetainingChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import {
  EMPTY_PROJECTED_SLICES,
  type ArtifactProjection,
  type ChatProjection,
  type EpicProjectedSlices,
} from "@/stores/epics/open-epic/types";

const spies = vi.hoisted(() => ({
  openTileIntoTargetGroup: vi.fn<(args: OpenTileIntoTargetGroupArgs) => void>(),
  refreshHostDirectory: vi.fn(() => Promise.resolve([])),
  toast: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  publicationTargetArgs: vi.fn(),
  openBrowserTab:
    vi.fn<
      (
        sessionId: string | null,
        url: string,
      ) => Promise<{ readonly sessionId: string; readonly tabId: string }>
    >(),
  retryBrowserSessions: vi.fn(),
  retryTerminalBindings: vi.fn(),
  setBrowserPinSelection: vi.fn(),
  setTerminalPinSelection: vi.fn(),
  retryBrowserHosts: vi.fn(),
}));
const sandboxBindingMock = vi.hoisted<{
  current: FakeSandboxBinding | null;
}>(() => ({ current: null }));
// A terminal's task directory is named by its host's directory row; this
// suite has no host directory and no task terminal in the task's own folder.
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@/lib/sandboxes/sandbox-wake", () => ({
  wakeSandboxOnPick: vi.fn(),
  wakeSandboxOnPickWithOutcome: vi.fn().mockResolvedValue({ kind: "awake" }),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(spies.toast, {
    error: spies.toastError,
    warning: spies.toastWarning,
  }),
}));
/** A real directory row the host lookup answers with instead of its stand-in. */
const hostEntryOverride = vi.hoisted<{ current: HostDirectoryEntry | null }>(
  () => ({ current: null }),
);
const activeHostIdMock = vi.hoisted<{ current: string | null }>(() => ({
  current: "default-host",
}));
/**
 * Extra hosts a test adds to BOTH the directory and the host-options rows, so
 * the two stay in step: the CMD-T other-host list is the directory's dialable
 * entries filtered through the host-options picker rule.
 */
const extraHostsMock = vi.hoisted<{
  directory: HostDirectoryEntry[];
  options: HostScopeOption[];
}>(() => ({ directory: [], options: [] }));
const remoteHostAvailableMock = vi.hoisted<{ current: boolean }>(() => ({
  current: true,
}));
const browserHostIdMock = vi.hoisted<{ current: string | null }>(() => ({
  current: "default-host",
}));
const browserPinSelectionMock = vi.hoisted<{ current: string | null }>(() => ({
  current: null,
}));
// The new-terminal surface's own pin, kept separate from the browser
// surface's so one can't leak into the other's resolution.
const terminalPinSelectionMock = vi.hoisted<{ current: string | null }>(() => ({
  current: null,
}));
// The `effective` fallback tier, kept separate from `browserHostIdMock`
// (which several existing tests use to force the browser surface's resolved
// host directly).
const effectiveHostIdMock = vi.hoisted<{ current: string | null }>(() => ({
  current: "default-host",
}));
// Overridable per test so a sole-task-host scenario can supply a projection
// whose chats all name one host; defaults to `FAKE_PROJECTION`
// once that is declared below.
type ActiveEpicProjectionFixture = EpicProjectedSlices &
  Pick<OpenEpicState, "chatMigration"> &
  Partial<
    Pick<
      OpenEpicState,
      | "chatRecordListAuthoritative"
      | "chatRecordListFailed"
      | "chatPublicationRedirectRevision"
      | "chatPublicationRedirectRevisionSupported"
      | "snapshotLoaded"
    >
  >;
const activeEpicProjectionMock = vi.hoisted<{
  current: ActiveEpicProjectionFixture | null;
}>(() => ({ current: null }));
const browserItemsMock = vi.hoisted<{
  current: ReadonlyArray<BrowserSessionInfo>;
}>(() => ({ current: [] }));
const browserLifecycleMock = vi.hoisted<{
  current: BrowserSessionsLifecycle;
}>(() => ({ current: "live" }));
const browserInventoryReadyMock = vi.hoisted<{ current: boolean }>(() => ({
  current: true,
}));

function browserSessionsStateFor(hostId: string | null): BrowserSessionsState {
  const openTab: BrowserSessionsState["openTab"] = (sessionId, url) =>
    spies.openBrowserTab(sessionId, url).then((opened) => ({
      ...opened,
      handoffToken: null,
    }));
  return {
    viewports: {},
    setViewport: () => Promise.resolve(),
    reportViewport: () => undefined,
    hostId,
    lifecycle: browserLifecycleMock.current,
    inventoryReady: browserInventoryReadyMock.current,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 1,
    items: browserItemsMock.current,
    errorMessage: null,
    retry: () => {
      spies.retryBrowserSessions();
    },
    openTab,
    prepareOpenTab: fakePrepareOpenTab({
      hostId: () => hostId ?? "default-host",
      scope: { kind: "epic", epicId: "epic-1" },
      openTab,
    }),
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.resolve(),
    moveTab: () => Promise.resolve(),
  };
}
const ACTIVE_ROWS = vi.hoisted<WorktreeBindingSelectorRowV12[]>(() => [
  {
    hostId: "default-host",
    runningDir: "/work/active-repo",
    workspacePath: "/work/active-repo",
    worktreePath: null,
    mode: "local",
    isGitRepo: true,
    repoIdentifier: null,
    branch: null,
    isPrimary: true,
    isImported: false,
    setupState: "not_required",
    disabledReason: null,
    sources: [],
    isGitResolvePending: false,
  },
]);
type TerminalBindingsFixture = {
  active: {
    data: {
      rows: WorktreeBindingSelectorRowV12[];
      folderlessCwd: string | null;
    };
    isPending: boolean;
    isError: boolean;
    isFetching: boolean;
    refetch: () => Promise<unknown>;
  };
  remote: {
    data: {
      rows: WorktreeBindingSelectorRowV12[];
      folderlessCwd: string | null;
    };
    isPending: boolean;
    isError: boolean;
    isFetching: boolean;
    refetch: () => Promise<unknown>;
  };
};
const QUEUED_HOST_ID = "queued-terminal-host";

const terminalBindingsMock = vi.hoisted<TerminalBindingsFixture>(() => ({
  active: {
    data: {
      rows: ACTIVE_ROWS,
      folderlessCwd: "/work/default-cwd",
    },
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: spies.retryTerminalBindings,
  },
  remote: {
    data: {
      rows: [
        {
          hostId: "terminal-host",
          runningDir: "/remote/feature-worktree",
          workspacePath: "/remote/repo",
          worktreePath: "/remote/feature-worktree",
          mode: "worktree" as const,
          isGitRepo: true,
          repoIdentifier: null,
          branch: "feature",
          isPrimary: false,
          isImported: false,
          setupState: "not_required" as const,
          disabledReason: null,
          sources: [],
          isGitResolvePending: false,
        },
      ] satisfies WorktreeBindingSelectorRowV12[],
      folderlessCwd: "/remote/default-cwd",
    },
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: spies.retryTerminalBindings,
  },
}));
// The woken queued host's own folders: the remote rows, listed under its id.
const queuedTerminalBindings: TerminalBindingsFixture["remote"] = {
  ...terminalBindingsMock.remote,
  data: {
    ...terminalBindingsMock.remote.data,
    rows: terminalBindingsMock.remote.data.rows.map((row) => ({
      ...row,
      hostId: QUEUED_HOST_ID,
    })),
  },
};
const latestConversationWorkspaceSeedMock = vi.hoisted(() => ({
  intent: {
    entries: [
      {
        kind: "local",
        workspacePath: "/repo-seeded",
        repoIdentifier: { owner: "traycerai", repo: "seeded" },
        isPrimary: true,
      },
    ],
  } satisfies WorktreeIntent,
  seed: {
    intent: null as WorktreeIntent | null,
    workspace: { folders: [], folderInfoByPath: {} },
    sourceOwnerId: "c1",
    sourceOwnerKind: "chat",
  },
}));
latestConversationWorkspaceSeedMock.seed.intent =
  latestConversationWorkspaceSeedMock.intent;

function chat(
  id: string,
  title: string,
  hostId: string | null,
  parentId: string | null,
): ChatProjection {
  return {
    id,
    title,
    parentId,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId,
    isTitleEditedByUser: false,
    // Ordinary registry-backed chat - this suite exercises the open
    // command's subpages, not doc residency.
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
  };
}
function artifact(args: {
  readonly id: string;
  readonly title: string;
  readonly kind: "spec" | "ticket" | "story" | "review";
  readonly parentId: string | null;
  readonly status: number | null;
}): ArtifactProjection {
  return {
    id: args.id,
    kind: args.kind,
    title: args.title,
    folderName: "",
    parentId: args.parentId,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: args.status,
    createdManually: false,
  };
}

function teamComputerOption(hostId: string, name: string): HostScopeOption {
  const item: HostListItem = {
    hostId,
    displayName: name,
    platform: "linux",
    kind: "machine",
    publicKey: "pk",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: null,
    },
    owner: { kind: "team", id: "team-a", name: "Alpha" },
  };
  return hostScopeOptionFixture({
    hostId,
    name,
    isLocalMachine: false,
    isActive: false,
    connectable: true,
    registered: true,
    kind: "machine",
    item,
    sandbox: null,
  });
}

const EMPTY_PROJECTION: ActiveEpicProjectionFixture = {
  ...EMPTY_PROJECTED_SLICES,
  chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
  snapshotLoaded: true,
};
const FAKE_PROJECTION: ActiveEpicProjectionFixture = {
  ...EMPTY_PROJECTION,
  chats: {
    allIds: ["c1", "c2", "c3", "c:colon"],
    byId: {
      // Lives on a different host than the active one ("default-host") -
      // should carry a host badge.
      c1: chat("c1", "Chat One", "chat-host", null),
      // Lives on the active host - no badge.
      c2: chat("c2", "Chat Two", "default-host", "c1"),
      // Lives on a directory-listed host whose label is blank - the badge
      // must fall back to the raw hostId, not render an empty chip.
      c3: chat("c3", "Chat Three", "blank-label-host", "c1"),
      "c:colon": chat("c:colon", "Colon Chat", "default-host", null),
    },
  },
  artifacts: {
    allIds: ["s1", "t1"],
    byId: {
      s1: artifact({
        id: "s1",
        title: "Spec One",
        kind: "spec",
        parentId: null,
        status: null,
      }),
      t1: artifact({
        id: "t1",
        title: "Ticket One",
        kind: "ticket",
        parentId: "s1",
        status: 1,
      }),
    },
  },
};
activeEpicProjectionMock.current = FAKE_PROJECTION;

/** A projection whose chats all name the same one host. */
function soleHostProjection(hostId: string): ActiveEpicProjectionFixture {
  return {
    ...EMPTY_PROJECTION,
    chats: {
      allIds: ["only-chat"],
      byId: { "only-chat": chat("only-chat", "Only chat", hostId, null) },
    },
  };
}

vi.mock("@/lib/commands/actions", () => ({
  openTileIntoTargetGroup: spies.openTileIntoTargetGroup,
  openCreatedChatWhenProjected: vi.fn(),
}));
// The cloud chat list the Agents sub-page folds against the projection, as
// the sidebar does. Whole `CloudChatSummary` rows, so the next field a
// consumer starts reading fails `compile` here rather than reading
// `undefined`; the publication map is empty, so the fold is `chatId`
// equality.
const cloudChatsMock = vi.hoisted<{ current: CloudChatSummary[] }>(() => ({
  current: [],
}));
const cloudListMock = vi.hoisted<{
  current: {
    isEnabled: boolean;
    isPending: boolean;
    isError: boolean;
    error: { code: string } | null;
  };
}>(() => ({
  current: { isEnabled: true, isPending: false, isError: false, error: null },
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: () => ({
    data: { chats: cloudChatsMock.current },
    dataUpdatedAt: 1,
    isFetching: false,
    refetch: () => Promise.resolve(),
    ...cloudListMock.current,
  }),
}));
// The viewer's collaborators, as the task's collaborator query lists them.
const collaboratorsMock = vi.hoisted<{
  current: ReadonlyArray<{ userId: string; displayName: string }>;
}>(() => ({ current: [] }));
vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({
    data: { flatRows: collaboratorsMock.current },
  }),
}));
// Whether the cloud list states each row's kind; off, an unlabelled row has
// no role and stays an unclassified chat.
vi.mock(
  "@/lib/bots-in-tasks/unlabelled-cloud-chat",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/bots-in-tasks/unlabelled-cloud-chat")
    >()),
    useCloudChatRowsStateKinds: () => false,
  }),
);
const activityMock = vi.hoisted<{
  current: {
    working: ReadonlySet<string>;
    turn: ReadonlySet<string>;
    doing: ReadonlyMap<string, string>;
  };
}>(() => ({
  current: { working: new Set(), turn: new Set(), doing: new Map() },
}));
vi.mock("@/stores/agent-activity-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/agent-activity-store")>()),
  useEpicAgentActivity: () => activityMock.current,
}));
const publicationTargetsMock = vi.hoisted<{
  current:
    | {
        redirected: ReadonlyArray<{
          chatId: string;
          publicationChatId: string;
        }>;
      }
    | undefined;
}>(() => ({ current: undefined }));
// The directory rows a cloud-only leaf reads when it RUNS, to choose between
// the owner's live chat and its published copy. A host absent here is one
// the directory does not list: unreachable.
const directoryRowsMock = vi.hoisted<{
  current: Record<string, HostDirectoryEntry>;
}>(() => ({ current: {} }));
vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () => actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);
vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-connection-registry")
    >()),
    readHostDirectoryEntry: (hostId: string) =>
      directoryRowsMock.current[hostId] ?? null,
    subscribeHostRowChanged: () => () => undefined,
  }),
);
vi.mock(
  "@/hooks/chats/use-chat-publication-targets",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/chats/use-chat-publication-targets")
      >();
    return {
      ...actual,
      useChatPublicationTargets: (args: {
        readonly chatIds: readonly string[];
        readonly chatIdsAuthoritative: boolean;
        readonly chatRecordListFailed: boolean;
        readonly publicationRedirectRevision: string | null;
        readonly publicationRedirectRevisionSupported: boolean | null;
        readonly recordListStore: unknown;
      }) => {
        spies.publicationTargetArgs(args);
        return { data: publicationTargetsMock.current };
      },
    };
  },
);
function cloudChat(args: {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly ownerHostId: string;
  readonly title: string | null;
  readonly publishedAt: number | null;
  readonly creatorUserId?: string | null;
  readonly chatKind?: ChatKind;
  readonly threadOf?: string;
  readonly createdAt?: number;
}): CloudChatSummaryV13 {
  return {
    identity: {
      taskId: "epic-1",
      chatId: args.chatId,
      ownerUserId: args.ownerUserId,
    },
    ownerHostId: args.ownerHostId,
    createdAt: args.createdAt ?? 1,
    visibility: "task",
    title: args.title,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: args.publishedAt,
    throughRecordSeq: null,
    isOwnedByViewer: args.ownerUserId === "user-test",
    creatorUserId: args.creatorUserId ?? null,
    ...(args.chatKind === undefined ? {} : { chatKind: args.chatKind }),
    ...(args.threadOf === undefined ? {} : { threadOf: args.threadOf }),
  };
}
vi.mock("@/lib/commands/sources/open/use-active-epic-projection", () => ({
  useActiveEpicProjection: () => activeEpicProjectionMock.current,
  useActiveEpicHandle: () => null,
  // The host serving the active epic's projection - what the opener stamps
  // into tiles and reads the epic's own records from (PR #1243). The
  // suite's "active host" knob drives it, so every arm below reads as before.
  useActiveEpicHostId: () => activeHostIdMock.current,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => activeHostIdMock.current,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) => ({ mockHostId: hostId }),
  useHostDirectoryEntryForHostId: (hostId: string | null) => {
    if (hostId === null) return null;
    if (
      hostEntryOverride.current !== null &&
      hostEntryOverride.current.hostId === hostId
    ) {
      return hostEntryOverride.current;
    }
    return {
      hostId,
      label: hostId === "browser-host" ? "Browser Mac" : "Default Mac",
      kind: "remote",
      websocketUrl: `ws://${hostId}.test`,
      version: null,
      transportDialability: "dialable",
    };
  },
}));
vi.mock("@/hooks/host/use-surface-host-pin", () => ({
  // Keeps the kind in the key (not collapsed to a shared "browsers:" prefix)
  // so the resolver below can tell a browser surface from a new-terminal one.
  useTabSurfaceKey: (kind: string, tabId: string) => `${kind}:${tabId}`,
  // Resolves pin, then default, then the suite's "effective" knob - with the
  // pin/fallback pair picked by which surface is asking.
  useSurfaceHostPinWithDefault: (
    surfaceKey: string,
    defaultHostId: string | null,
  ) => {
    const isTerminal = surfaceKey.startsWith("new-terminal:");
    const selection = isTerminal
      ? terminalPinSelectionMock.current
      : browserPinSelectionMock.current;
    return {
      selection,
      resolvedHostId:
        selection ??
        defaultHostId ??
        (isTerminal ? effectiveHostIdMock.current : browserHostIdMock.current),
      followingHostId: defaultHostId ?? effectiveHostIdMock.current,
      setSelection: isTerminal
        ? spies.setTerminalPinSelection
        : spies.setBrowserPinSelection,
    };
  },
}));
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => {
    const hosts = [
      hostScopeOptionFixture({
        hostId: "default-host",
        name: "Default Mac",
        isLocalMachine: false,
        isActive: true,
        connectable: true,
        settingUp: false,
        terminalRunNote: null,
        registered: false,
        platform: null,
        version: null,
        updateState: null,
        sandbox: null,
        kind: null,
      }),
      hostScopeOptionFixture({
        hostId: "browser-host",
        name: "Browser Mac",
        isLocalMachine: false,
        isActive: false,
        connectable: true,
        settingUp: false,
        terminalRunNote: null,
        registered: false,
        platform: null,
        version: null,
        updateState: null,
        sandbox: null,
        kind: null,
      }),
      ...extraHostsMock.options,
    ];
    return {
      hosts,
      readHosts: () => [...hosts.slice(0, 2), ...extraHostsMock.options],
      isLoading: false,
      listsFailed: false,
      retryLists: spies.retryBrowserHosts,
    };
  },
}));
vi.mock("@/components/epic-canvas/renderers/use-browser-sessions", () => ({
  useBrowserSessionsForHost: (args: { readonly hostId: string | null }) =>
    browserSessionsStateFor(args.hostId),
  useBrowserSessionInventoryForHost: (args: {
    readonly hostId: string | null;
  }) => ({
    state: browserSessionsStateFor(args.hostId),
    coordinatorKey: "browser-session-inventory",
    readState: () => browserSessionsStateFor(args.hostId),
  }),
}));
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpic: () => terminalBindingsMock.active,
  useWorktreeListBindingsForEpicForClient: (args: {
    readonly client: { readonly mockHostId: string } | null;
  }) =>
    args.client?.mockHostId === "terminal-host"
      ? terminalBindingsMock.remote
      : terminalBindingsMock.active,
  useTerminalWorkspaceBindings: () => terminalBindingsMock.active,
  useTerminalWorkspaceBindingsForClient: (args: {
    readonly client: { readonly mockHostId: string } | null;
  }) => {
    if (args.client?.mockHostId === QUEUED_HOST_ID)
      return queuedTerminalBindings;
    return args.client?.mockHostId === "terminal-host"
      ? terminalBindingsMock.remote
      : terminalBindingsMock.active;
  },
}));
// terminals-subpage reads the host client (passed to the mocked useTerminalList
// below); stub it so the hook does not require a <HostRuntimeProvider>.
vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    sandboxBindingMock.current ?? {
      directory: {
        refresh: () => {
          void spies.refreshHostDirectory();
        },
        onChange: () => ({ dispose() {} }),
        getLocalHostId: () => null,
      },
    },
  useHostClient: () => ({
    request: () => new Promise(() => {}),
    resolveHostById: (hostId: string) => {
      if (hostId === "default-host") {
        return {
          hostId,
          label: "Default Mac",
          kind: "local",
          websocketUrl: "ws://default-host.test",
          version: null,
          transportDialability: "dialable",
        };
      }
      if (hostId === "terminal-host") {
        return {
          hostId,
          label: "Remote Terminal Mac",
          kind: "remote",
          websocketUrl: remoteHostAvailableMock.current
            ? "ws://terminal-host.test"
            : null,
          version: null,
          transportDialability: remoteHostAvailableMock.current
            ? "dialable"
            : "not-dialable",
        };
      }
      if (hostId === QUEUED_HOST_ID) {
        return {
          hostId,
          label: "Queued terminal host",
          kind: "remote",
          websocketUrl: "ws://queued-terminal-host.test",
          version: null,
          transportDialability: "dialable",
        };
      }
      return null;
    },
    getActiveHostId: () => "default-host",
    getRequestContextUserId: () => "user-test",
    onChange: () => () => undefined,
  }),
}));
vi.mock("@/hooks/worktree/use-latest-conversation-workspace-seed", () => ({
  useLatestConversationWorkspaceSeed: () => ({
    seed: latestConversationWorkspaceSeedMock.seed,
    pending: false,
  }),
}));
// chats-subpage resolves a mismatched chat's hostId to a friendly label; a
// host id absent from this list (e.g. an unlisted/offline host) falls back to
// the raw id in the badge.
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: "chat-host",
        label: "Other Mac",
        kind: "remote",
        websocketUrl: null,
        version: null,
        transportDialability: "dialable",
      },
      {
        hostId: "blank-label-host",
        label: "",
        kind: "remote",
        websocketUrl: null,
        version: null,
        transportDialability: "dialable",
      },
      {
        hostId: "terminal-host",
        label: "Remote Terminal Mac",
        kind: "remote",
        websocketUrl: "ws://terminal-host.test",
        version: null,
        transportDialability: "dialable",
      },
      ...extraHostsMock.directory,
    ],
  }),
}));
vi.mock("@/hooks/terminal/use-terminal-list-query", () => ({
  useTerminalList: () => ({
    data: {
      sessions: [
        {
          sessionId: "term-1",
          scope: { kind: "epic", epicId: "epic-1" },
          sessionKind: "terminal",
          status: "running",
          title: "shell one",
          cwd: "/work/repo",
        },
        {
          sessionId: "term-signin",
          scope: { kind: "epic", epicId: "epic-1" },
          sessionKind: "terminal",
          status: "running",
          title: "Copilot sign-in",
          cwd: "~",
          lifecycleOwner: "manager",
        },
        {
          sessionId: "term-setup",
          scope: { kind: "epic", epicId: "epic-1" },
          sessionKind: "terminal",
          status: "running",
          title: "Setup: traycer feature",
          cwd: "/work/repo",
          lifecycleOwner: "manager",
        },
        {
          sessionId: "term-registry",
          scope: { kind: "epic", epicId: "epic-1" },
          sessionKind: "terminal",
          status: "running",
          title: "durable shadow",
          cwd: "/work/repo",
          lifecycleOwner: "registry",
        },
      ],
    },
  }),
}));
import {
  useAgentsOpenerItems,
  useBotsOpenerItems,
  useThreadsOpenerItems,
} from "@/lib/commands/sources/open/agents-subpage";
import { useTerminalsOpenerItems } from "@/lib/commands/sources/open/terminals-subpage";
import { useBrowserOpenerItems } from "@/lib/commands/sources/open/browser-subpage";
import { PaletteQueryProvider } from "@/lib/commands/palette-query-context";
import { useArtifactsOpenerItems } from "@/lib/commands/sources/open/artifacts-subpage";
import {
  DEFAULT_BROWSER_TILE_URL,
  DEFAULT_BROWSER_VIEWPORT_PRESET,
} from "@/stores/epics/canvas/tile-schema/browser-tile";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  recordProviderLoginTerminal,
  useProviderLoginTerminalsStore,
} from "@/stores/providers/provider-login-terminals";
import {
  recordSetupTerminal,
  useSetupTerminalsStore,
} from "@/stores/worktree/setup-terminals";
import { isHostEpicTerminalRef } from "@/stores/epics/canvas/types";

const navigateNestedFocusSpy = vi.fn<NavigateNestedFocus>();

function noopRouter(): KeybindingRouter {
  return {
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
    navigateNestedFocus: navigateNestedFocusSpy,
  };
}

const CTX: CommandContext = {
  pathname: "/",
  router: noopRouter(),
  activeTabId: "tab-1",
  activeEpicId: "epic-1",
  focusedComposerKind: null,
  targetGroupId: "group-1",
};

function OpenRootList(props: PaletteRootListProps) {
  return createElement(OpenerRootView, {
    items: openSource.getItems(props.ctx),
    onSelect: props.onSelect,
  });
}

function renderOpenPalette(
  category: "Terminals" | "Browser",
  queryClient: QueryClient | null,
) {
  useCommandPaletteStore.setState({
    open: true,
    query: "",
    pinnedIds: [],
    recentIds: [],
  });
  const palette = createElement(CommandPaletteShell, {
    ctx: CTX,
    RootList: OpenRootList,
  });
  const view = render(
    createElement(
      TooltipProvider,
      null,
      category === "Browser"
        ? palette
        : createElement(
            QueryClientProvider,
            { client: queryClient ?? new QueryClient() },
            palette,
          ),
    ),
  );
  fireEvent.click(screen.getByText(category, { exact: true }));
  return view;
}

const QUEUED_SANDBOX_ID = "queued-terminal-sandbox";
const VIEWER_ID = "queued-terminal-viewer";

function queuedSummary(operationId: string, state: "starting" | "resuming") {
  return sandboxSummaryFixture({
    id: QUEUED_SANDBOX_ID,
    hostId: QUEUED_HOST_ID,
    state,
    wakeOperationId: operationId,
    capacityWait: { operationId, since: 1_791_000_020_000 },
  });
}

function queuedHostOption(summary: SandboxSummary | null): HostScopeOption {
  const state = summary?.state ?? "suspended";
  return hostScopeOptionFixture({
    hostId: QUEUED_HOST_ID,
    name: "Queued terminal host",
    isLocalMachine: false,
    isActive: false,
    connectable: false,
    entry: sandboxHostEntryFixture(QUEUED_HOST_ID, "suspended", false),
    kind: "sandbox",
    sandbox: {
      state,
      frozen: false,
      summary:
        summary ??
        sandboxSummaryFixture({
          id: QUEUED_SANDBOX_ID,
          hostId: QUEUED_HOST_ID,
          state: "suspended",
        }),
      ownerKind: "unknown",
      teamOwned: false,
    },
  });
}

function setupQueuedTerminalPalette(summary: SandboxSummary | null) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const binding = createFakeSandboxBinding();
  sandboxBindingMock.current = binding;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER_ID, username: "Viewer" },
  });
  queryClient.setQueryData(sandboxQueryKeys.list(binding.auth, VIEWER_ID), {
    sandboxes: summary === null ? [] : [summary],
  });
  extraHostsMock.options = [
    ...extraHostsMock.options,
    queuedHostOption(summary),
  ];
  extraHostsMock.directory = [
    {
      hostId: QUEUED_HOST_ID,
      label: "Queued terminal host",
      kind: "remote",
      websocketUrl: "ws://queued-terminal-host.test",
      version: null,
      transportDialability: "dialable",
    },
  ];
  renderOpenPalette("Terminals", queryClient);
  fireEvent.click(screen.getByRole("option", { name: "Create new terminal" }));
  fireEvent.click(screen.getByRole("option", { name: /Queued terminal host/ }));
  return { binding, queryClient };
}

function pressDisabledPaletteOption(label: string, query: string): void {
  const input = screen.getByRole("combobox", { name: "Search commands" });
  fireEvent.change(input, { target: { value: query } });
  const option = screen.getByText(label).closest('[role="option"]');
  if (option === null) throw new Error(`Missing palette option: ${label}`);
  expect(option.getAttribute("aria-disabled")).toBe("true");
  const recentIds = useCommandPaletteStore.getState().recentIds;
  fireEvent.click(option);
  fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
  expect(useCommandPaletteStore.getState().recentIds).toEqual(recentIds);
  expect(useCommandPaletteStore.getState().open).toBe(true);
  expect(option.isConnected).toBe(true);
}

const DEFAULT_COMPUTER = {
  hostId: "default-host",
  kind: "remote",
  teamOwned: false,
  route: "relay" as const,
} as const;

function mountDefaultComputer() {
  return mountTestSelectionAuthority({
    hosts: [DEFAULT_COMPUTER],
    readyComputers: [DEFAULT_COMPUTER.hostId],
  });
}

function setColdPool(): void {
  mountTestSelectionAuthority({ hosts: [] });
}

describe("rendered Open palette on a cold pool", () => {
  it("ignores click and Enter on Create new terminal with no ready or wakeable owner", () => {
    extraHostsMock.options = [];
    setColdPool();
    renderOpenPalette("Terminals", null);

    pressDisabledPaletteOption("Create new terminal", "Create new terminal");
    expect(
      screen.queryByPlaceholderText("Create terminal in folder"),
    ).toBeNull();
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });

  it("ignores click and Enter on the terminal folder Retry after the owner disappears", () => {
    terminalBindingsMock.active.isError = true;
    const authority = mountDefaultComputer();
    renderOpenPalette("Terminals", null);
    fireEvent.click(
      screen.getByRole("option", { name: "Create new terminal" }),
    );
    act(() => {
      authority.goCold(DEFAULT_COMPUTER.hostId);
    });

    pressDisabledPaletteOption("Retry folder check", "Retry folder check");
    expect(spies.retryTerminalBindings).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "New browser",
      query: "open:browser:new New browser",
      lifecycle: "live",
    },
    {
      label: "Open https://example.com/cold-pool",
      query: "https://example.com/cold-pool",
      lifecycle: "live",
    },
    {
      label: "Retry loading open tabs",
      query: "Retry loading open tabs",
      lifecycle: "failed",
    },
  ] as const)(
    "ignores click and Enter on the rendered $label option without a ready owner",
    ({ label, query, lifecycle }) => {
      browserPinSelectionMock.current = "browser-host";
      browserLifecycleMock.current = lifecycle;
      browserInventoryReadyMock.current = lifecycle === "live";
      setColdPool();
      renderOpenPalette("Browser", null);

      pressDisabledPaletteOption(label, query);
      expect(spies.openBrowserTab).not.toHaveBeenCalled();
      expect(spies.retryBrowserSessions).not.toHaveBeenCalled();
      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    },
  );
});

describe("queued wake actions in the terminal palette", () => {
  afterEach(() => {
    sandboxBindingMock.current = null;
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("shows the matching capacity wait and lets the person cancel operation A", async () => {
    const { binding } = setupQueuedTerminalPalette(
      queuedSummary("operation-A", "starting"),
    );

    expect(await screen.findByText("Waiting for capacity")).toBeTruthy();
    const cancel = screen.getByRole("option", { name: /^Cancel/ });
    await userEvent.click(cancel);

    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      QUEUED_SANDBOX_ID,
      "operation-A",
    );
  });

  it("shows a visible refusal for Cancel even after the option unmounts, and sends nothing else", async () => {
    const answer = Promise.withResolvers<SandboxCancelWakeFetchResult>();
    const { binding, queryClient } = setupQueuedTerminalPalette(
      queuedSummary("operation-A", "starting"),
    );
    binding.auth.cancelSandboxWake.mockReturnValueOnce(answer.promise);

    const cancel = await screen.findByRole("option", { name: /^Cancel/ });
    await userEvent.click(cancel);
    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      QUEUED_SANDBOX_ID,
      "operation-A",
    );
    act(() => {
      queryClient.setQueryData(sandboxQueryKeys.list(binding.auth, VIEWER_ID), {
        sandboxes: [],
      });
    });
    await waitFor(() => expect(cancel.isConnected).toBe(false));
    await act(async () => {
      answer.resolve(refusal(500, "provider_failed"));
      await answer.promise;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    expect(spies.toastError).toHaveBeenCalledTimes(1);
    expect(spies.toastError.mock.calls[0]?.[0]).toMatch(/cancel/i);
    // Reported through the auth error helper, so the refusal's own message rides along.
    expect(spies.toastError.mock.calls[0]?.[1]).toHaveProperty(
      "description",
      expect.any(String),
    );
    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledTimes(1);
  });

  it("shows a failed verification of the queued wait when the row left the list before the press ran", async () => {
    const { binding, queryClient } = setupQueuedTerminalPalette(
      queuedSummary("operation-A", "starting"),
    );
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    const cancel = await screen.findByRole("option", { name: /^Cancel/ });

    act(() => {
      fireEvent.click(cancel);
      queryClient.setQueryData(sandboxQueryKeys.list(binding.auth, VIEWER_ID), {
        sandboxes: [],
      });
    });

    await waitFor(() => expect(spies.toastError).toHaveBeenCalledTimes(1));
    expect(spies.toastError.mock.calls[0]?.[0]).toMatch(/cancel/i);
    expect(binding.auth.cancelSandboxWake).not.toHaveBeenCalled();
  });

  it("shows nothing for a refusal that lands under another account", async () => {
    const answer = Promise.withResolvers<SandboxCancelWakeFetchResult>();
    const { binding, queryClient } = setupQueuedTerminalPalette(
      queuedSummary("operation-A", "starting"),
    );
    binding.auth.cancelSandboxWake.mockReturnValueOnce(answer.promise);
    await userEvent.click(
      await screen.findByRole("option", { name: /^Cancel/ }),
    );
    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledTimes(1);

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "another-viewer", username: "Other" },
      });
    });
    await act(async () => {
      answer.resolve(refusal(500, "provider_failed"));
      await answer.promise;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    expect(spies.toastError).not.toHaveBeenCalled();
  });

  it("suppresses A's refusal once operation B has replaced A in the list", async () => {
    const answer = Promise.withResolvers<SandboxCancelWakeFetchResult>();
    const { binding, queryClient } = setupQueuedTerminalPalette(
      queuedSummary("operation-A", "starting"),
    );
    binding.auth.cancelSandboxWake.mockReturnValueOnce(answer.promise);
    await userEvent.click(
      await screen.findByRole("option", { name: /^Cancel/ }),
    );
    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
      QUEUED_SANDBOX_ID,
      "operation-A",
    );

    act(() => {
      queryClient.setQueryData(sandboxQueryKeys.list(binding.auth, VIEWER_ID), {
        sandboxes: [queuedSummary("operation-B", "resuming")],
      });
    });
    await act(async () => {
      answer.resolve(refusal(500, "provider_failed"));
      await answer.promise;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    expect(spies.toastError).not.toHaveBeenCalled();
    expect(binding.auth.cancelSandboxWake).toHaveBeenCalledTimes(1);
  });

  it("restores the Wake offer on a subpage opened on a queue once that queue ends", async () => {
    const { binding, queryClient } = setupQueuedTerminalPalette(
      queuedSummary("operation-A", "starting"),
    );
    expect(await screen.findByRole("option", { name: /^Cancel/ })).toBeTruthy();

    act(() => {
      extraHostsMock.options = extraHostsMock.options.map((option) =>
        option.hostId === QUEUED_HOST_ID ? queuedHostOption(null) : option,
      );
      queryClient.setQueryData(sandboxQueryKeys.list(binding.auth, VIEWER_ID), {
        sandboxes: [
          sandboxSummaryFixture({
            id: QUEUED_SANDBOX_ID,
            hostId: QUEUED_HOST_ID,
            state: "suspended",
          }),
        ],
      });
    });

    expect(await screen.findByText("Wake Queued terminal host")).toBeTruthy();
    expect(screen.queryByRole("option", { name: /^Cancel/ })).toBeNull();
    expect(wakeSandboxOnPickWithOutcome).not.toHaveBeenCalled();
  });

  describe("releasing a woken host's folders on a fresh read of the same sandbox", () => {
    const FOLDER = "/remote/feature-worktree";
    // The label splits the directory and its basename across spans.
    const FOLDER_OPTION = { name: /feature-worktree/ };
    const awakeRow = (wakeOperationId: string | undefined) =>
      sandboxSummaryFixture({
        id: QUEUED_SANDBOX_ID,
        hostId: QUEUED_HOST_ID,
        state: "awake",
        wakeOperationId,
        guestConfigured: true,
        capacityWaitSupported: true,
      });
    const wakeOption = () =>
      screen.getByText("Wake Queued terminal host").closest('[role="option"]');

    async function wake(input: {
      outcome: { kind: "awake"; wakeOperationId?: string };
      read: (binding: FakeSandboxBinding) => void;
    }) {
      const palette = setupQueuedTerminalPalette(null);
      vi.mocked(wakeSandboxOnPickWithOutcome).mockResolvedValueOnce(
        input.outcome,
      );
      input.read(palette.binding);
      fireEvent.click(screen.getByText("Wake Queued terminal host"));
      await waitFor(() =>
        expect(palette.binding.auth.listSandboxes).toHaveBeenCalled(),
      );
      return palette;
    }
    /** The wake's answer has been fully handled: its offer is usable again. */
    const settledBlocked = () =>
      waitFor(() =>
        expect(wakeOption()?.getAttribute("aria-disabled")).not.toBe("true"),
      );
    const answers = (row: SandboxSummary) => (binding: FakeSandboxBinding) =>
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [row] },
      });

    it.each([
      {
        name: "A's own Awake after a wake that returned A",
        outcome: { kind: "awake" as const, wakeOperationId: "operation-A" },
        row: awakeRow("operation-A"),
        released: true,
      },
      {
        name: "a bare wake against a bare ready row",
        outcome: { kind: "awake" as const },
        row: awakeRow(undefined),
        released: true,
      },
      {
        name: "an Awake B after a wake that returned A",
        outcome: { kind: "awake" as const, wakeOperationId: "operation-A" },
        row: awakeRow("operation-B"),
        released: false,
      },
      {
        name: "a row that carries an id after a bare wake",
        outcome: { kind: "awake" as const },
        row: awakeRow("operation-B"),
        released: false,
      },
    ])(
      "shows the folders only for $name",
      async ({ outcome, row, released }) => {
        await wake({ outcome, read: answers(row) });

        if (released) {
          fireEvent.click(await screen.findByRole("option", FOLDER_OPTION));
          expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
          expect(launchedTerminalCwd(lastTileOpen().ref)).toBe(FOLDER);
        } else {
          await settledBlocked();
          expect(screen.queryByRole("option", FOLDER_OPTION)).toBeNull();
          expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
        }
      },
    );

    function publishAwakeHost(awake: SandboxSummary): void {
      extraHostsMock.options = extraHostsMock.options.map((option) =>
        option.hostId === QUEUED_HOST_ID
          ? hostScopeOptionFixture({
              hostId: QUEUED_HOST_ID,
              name: "Queued terminal host",
              isLocalMachine: false,
              isActive: false,
              connectable: true,
              entry: sandboxHostEntryFixture(QUEUED_HOST_ID, "awake", false),
              kind: "sandbox",
              sandbox: {
                state: "awake",
                frozen: false,
                summary: awake,
                ownerKind: "unknown",
                teamOwned: false,
              },
            })
          : option,
      );
    }

    /** A page opened on queue A whose host later reads awake and connectable, with the same A listed. */
    async function retainedQueueFindsAwakeA() {
      const { binding, queryClient } = setupQueuedTerminalPalette(
        queuedSummary("operation-A", "starting"),
      );
      expect(
        await screen.findByRole("option", { name: /^Cancel/ }),
      ).toBeTruthy();
      const awake = awakeRow("operation-A");
      act(() => {
        publishAwakeHost(awake);
        queryClient.setQueryData(
          sandboxQueryKeys.list(binding.auth, VIEWER_ID),
          { sandboxes: [awake] },
        );
      });
      const folder = await screen.findByRole("option", FOLDER_OPTION);
      const listKey = sandboxQueryKeys.list(binding.auth, VIEWER_ID);
      return { binding, queryClient, awake, folder, listKey };
    }

    it("selects the healthy A's folder once, with the right directory, no Wake and no verb", async () => {
      const { binding, folder } = await retainedQueueFindsAwakeA();
      expect(screen.queryByText("Wake Queued terminal host")).toBeNull();

      fireEvent.click(folder);

      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
      expect(launchedTerminalCwd(lastTileOpen().ref)).toBe(FOLDER);
      expect(wakeSandboxOnPickWithOutcome).not.toHaveBeenCalled();
      expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    });

    it.each([
      {
        name: "the same A's settings stop being applied",
        later: (awake: SandboxSummary) => ({
          sandboxes: [{ ...awake, guestConfigured: false }],
        }),
      },
      {
        name: "A's cache entry disappears",
        later: () => ({ sandboxes: [] as SandboxSummary[] }),
      },
    ])(
      "opens nothing from the visible folder when $name in the same tick as the click, while the host options still say awake",
      async ({ later }) => {
        const { binding, queryClient, awake, folder, listKey } =
          await retainedQueueFindsAwakeA();

        act(() => {
          queryClient.setQueryData(listKey, later(awake));
          fireEvent.click(folder);
        });

        expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
        expect(wakeSandboxOnPickWithOutcome).not.toHaveBeenCalled();
        expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
      },
    );

    it("does not launch from a stale folder when B replaces A before the next render", async () => {
      const { binding, queryClient } = await wake({
        outcome: { kind: "awake", wakeOperationId: "operation-A" },
        read: answers(awakeRow("operation-A")),
      });
      const folder = await screen.findByRole("option", FOLDER_OPTION);

      act(() => {
        queryClient.setQueryData(
          sandboxQueryKeys.list(binding.auth, VIEWER_ID),
          { sandboxes: [awakeRow("operation-B")] },
        );
        fireEvent.click(folder);
      });

      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    });

    it("a list read that fails after the folders were released retires them: no launch from the stale folder, feedback, and a fresh explicit Wake releases one launch", async () => {
      const { binding, queryClient } = await wake({
        outcome: { kind: "awake", wakeOperationId: "operation-A" },
        read: answers(awakeRow("operation-A")),
      });
      const folder = await screen.findByRole("option", FOLDER_OPTION);
      const key = sandboxQueryKeys.list(binding.auth, VIEWER_ID);

      // The refused refresh retains the old rows without being a success.
      await act(async () => {
        await queryClient
          .fetchQuery({
            queryKey: key,
            queryFn: () => Promise.reject(new Error("offline")),
            staleTime: 0,
            retry: false,
          })
          .catch(() => undefined);
      });
      fireEvent.click(folder);

      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
      // toastFromAuthError(error, "Couldn't check this sandbox.")
      expect(spies.toastError).toHaveBeenCalledTimes(1);
      expect(spies.toastError.mock.calls[0]?.[0]).toBe(
        "Couldn't check this sandbox.",
      );
      await settledBlocked();
      expect(screen.queryByRole("option", FOLDER_OPTION)).toBeNull();

      // Only a new, explicit Wake choice releases folders again.
      vi.mocked(wakeSandboxOnPickWithOutcome).mockResolvedValueOnce({
        kind: "awake",
        wakeOperationId: "operation-A",
      });
      fireEvent.click(screen.getByText("Wake Queued terminal host"));
      fireEvent.click(await screen.findByRole("option", FOLDER_OPTION));

      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
      expect(launchedTerminalCwd(lastTileOpen().ref)).toBe(FOLDER);
    });

    it("after a list read fails following acceptance, the matching Awake host and the same Awake A recovering show fresh folders with no second Wake, and one new folder choice opens one launch", async () => {
      // The press keeps the offered host suspended: only the lost-list path,
      // which clears the press, lets the Awake offer take over.
      const { binding, queryClient } = await wake({
        outcome: { kind: "awake", wakeOperationId: "operation-A" },
        read: answers(awakeRow("operation-A")),
      });
      const stale = await screen.findByRole("option", FOLDER_OPTION);
      const key = sandboxQueryKeys.list(binding.auth, VIEWER_ID);

      await act(async () => {
        await queryClient
          .fetchQuery({
            queryKey: key,
            queryFn: () => Promise.reject(new Error("offline")),
            staleTime: 0,
            retry: false,
          })
          .catch(() => undefined);
      });
      fireEvent.click(stale);
      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
      expect(spies.toastError).toHaveBeenCalledTimes(1);

      // The same A is Awake again, and the host options now say so.
      const awake = awakeRow("operation-A");
      act(() => {
        publishAwakeHost(awake);
        queryClient.setQueryData(key, { sandboxes: [awake] });
      });
      const fresh = await screen.findByRole("option", FOLDER_OPTION);
      expect(fresh).not.toBe(stale);
      fireEvent.click(stale);

      // Recovery launches nothing by itself, and wakes nothing again.
      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
      expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledTimes(1);
      expect(binding.auth.runSandboxVerb).not.toHaveBeenCalled();
      expect(screen.queryByText("Wake Queued terminal host")).toBeNull();

      fireEvent.click(fresh);

      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
      expect(launchedTerminalCwd(lastTileOpen().ref)).toBe(FOLDER);
      expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledTimes(1);
    });

    it("shows no folders when the account changes while the fresh read is in flight", async () => {
      await wake({
        outcome: { kind: "awake", wakeOperationId: "operation-A" },
        read: (binding) =>
          binding.auth.listSandboxes.mockImplementation(() => {
            useAuthStore.setState({
              status: "signed-in",
              contextMetadata: { userId: "another-viewer", username: "Other" },
            });
            return Promise.resolve({
              kind: "ok" as const,
              response: { sandboxes: [awakeRow("operation-A")] },
            });
          }),
      });
      await settledBlocked();

      expect(screen.queryByRole("option", FOLDER_OPTION)).toBeNull();
      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    });
  });

  it.each(["cancel", "before", "after"])(
    "handles Cancel while a terminal wake is pending (%s replacement)",
    async (order) => {
      const wake = Promise.withResolvers<{ kind: "stopped" }>();
      vi.mocked(wakeSandboxOnPickWithOutcome).mockReturnValueOnce(wake.promise);
      const { binding, queryClient } = setupQueuedTerminalPalette(null);
      fireEvent.click(screen.getByText("Wake Queued terminal host"));
      expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledTimes(1);
      const key = sandboxQueryKeys.list(binding.auth, VIEWER_ID);
      const publish = (operationId: string): void => {
        queryClient.setQueryData(key, {
          sandboxes: [queuedSummary(operationId, "resuming")],
        });
      };
      publish("operation-A");
      const first = await screen.findByRole("option", { name: /^Cancel/ });
      const stop = async (): Promise<void> => {
        await act(async () => {
          wake.resolve({ kind: "stopped" });
          await wake.promise;
        });
      };
      if (order === "before") await stop();
      if (order !== "cancel") {
        publish("operation-B");
        fireEvent.click(first);
        await waitFor(() => expect(first.isConnected).toBe(false));
        expect(binding.auth.cancelSandboxWake).not.toHaveBeenCalled();
      }
      if (order === "after") await stop();
      await userEvent.click(screen.getByRole("option", { name: /^Cancel/ }));
      if (order === "cancel") await stop();
      expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
        QUEUED_SANDBOX_ID,
        order === "cancel" ? "operation-A" : "operation-B",
      );
      expect(await screen.findByText("Wake Queued terminal host")).toBeTruthy();
      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
      expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledTimes(1);
    },
  );
});

function renderItems(
  hook: (ctx: CommandContext) => ReadonlyArray<CommandItem>,
): ReadonlyArray<CommandItem> {
  const client = new QueryClient();
  return renderHook(() => hook(CTX), {
    wrapper: ({ children }) =>
      createElement(QueryClientProvider, { client }, children),
  }).result.current;
}

const poolServingWitness: RetainingChatServingWitness = {
  verdictFor: () => "unknown",
  endedUnservedFor: () => false,
  subscribe: () => () => undefined,
  retain: () => () => undefined,
  reopen: () => undefined,
  servingFor: () => null,
};

function renderItemsWithPoolServingWitness(
  hook: (ctx: CommandContext) => ReadonlyArray<CommandItem>,
): ReadonlyArray<CommandItem> {
  return renderHook(() => hook(CTX), {
    wrapper: ({ children }) =>
      createElement(
        ChatServingWitnessContext.Provider,
        { value: poolServingWitness },
        children,
      ),
  }).result.current;
}

function renderBrowserItems(
  items: ReadonlyArray<BrowserSessionInfo>,
): ReadonlyArray<CommandItem> {
  browserItemsMock.current = items;
  return renderHook(() => useBrowserOpenerItems(CTX)).result.current;
}

function renderBrowserItemsWithQuery(
  items: ReadonlyArray<BrowserSessionInfo>,
  query: string,
): ReadonlyArray<CommandItem> {
  browserItemsMock.current = items;
  return renderHook(() => useBrowserOpenerItems(CTX), {
    wrapper: ({ children }) =>
      createElement(PaletteQueryProvider, { value: query }, children),
  }).result.current;
}

function runById(items: ReadonlyArray<CommandItem>, id: string): void {
  const item = items.find((entry) => entry.id === id);
  if (item === undefined) throw new Error(`no opener item ${id}`);
  void item.run(CTX);
}

function lastTileOpen(): OpenTileIntoTargetGroupArgs {
  const call = spies.openTileIntoTargetGroup.mock.calls.at(-1);
  if (call === undefined) throw new Error("openTileIntoTargetGroup not called");
  return call[0];
}

function launchedTerminalCwd(
  ref: OpenTileIntoTargetGroupArgs["ref"],
): string | undefined {
  if (ref.type !== "terminal" || !isHostEpicTerminalRef(ref)) {
    return undefined;
  }
  return ref.legacyFallback.cwd;
}

afterEach(() => {
  useSelectionAuthorityStore.getState().reset();
  cleanup();
  useCommandPaletteStore.setState({
    open: false,
    query: "",
    pinnedIds: [],
    recentIds: [],
  });
  vi.clearAllMocks();
  spies.openBrowserTab.mockReset();
  cloudChatsMock.current = [];
  cloudListMock.current = {
    isEnabled: true,
    isPending: false,
    isError: false,
    error: null,
  };
  collaboratorsMock.current = [];
  publicationTargetsMock.current = undefined;
  activityMock.current = {
    working: new Set(),
    turn: new Set(),
    doing: new Map(),
  };
  directoryRowsMock.current = {};
  activeHostIdMock.current = "default-host";
  browserHostIdMock.current = "default-host";
  browserPinSelectionMock.current = null;
  terminalPinSelectionMock.current = null;
  effectiveHostIdMock.current = "default-host";
  activeEpicProjectionMock.current = FAKE_PROJECTION;
  browserItemsMock.current = [];
  hostEntryOverride.current = null;
  browserLifecycleMock.current = "live";
  browserInventoryReadyMock.current = true;
  remoteHostAvailableMock.current = true;
  extraHostsMock.directory = [];
  extraHostsMock.options = [];
  terminalBindingsMock.active.data.rows = ACTIVE_ROWS;
  terminalBindingsMock.active.data.folderlessCwd = "/work/default-cwd";
  terminalBindingsMock.active.isPending = false;
  terminalBindingsMock.active.isError = false;
  terminalBindingsMock.active.isFetching = false;
  terminalBindingsMock.remote.isPending = false;
  terminalBindingsMock.remote.isError = false;
  terminalBindingsMock.remote.isFetching = false;
  useNewConversationModalOpenStore.getState().close();
  useNewConversationModalStore.getState().resetForTests();
  useProviderLoginTerminalsStore.setState(
    useProviderLoginTerminalsStore.getInitialState(),
    true,
  );
  useSetupTerminalsStore.setState(
    useSetupTerminalsStore.getInitialState(),
    true,
  );
});

function localChat(id: string, patch: Partial<ChatProjection>): ChatProjection {
  return { ...chat(id, id, "default-host", null), ...patch };
}

function projectionOf(
  chats: ReadonlyArray<ChatProjection>,
  artifacts: ActiveEpicProjectionFixture["artifacts"],
): ActiveEpicProjectionFixture {
  return {
    ...EMPTY_PROJECTION,
    snapshotLoaded: true,
    artifacts,
    chats: {
      allIds: chats.map((entry) => entry.id),
      byId: Object.fromEntries(chats.map((entry) => [entry.id, entry])),
    },
  };
}

function itemOf(items: ReadonlyArray<CommandItem>, id: string): CommandItem {
  const item = items.find((entry) => entry.id === id);
  if (item === undefined) throw new Error(`no opener item ${id}`);
  return item;
}

function idsOf(items: ReadonlyArray<CommandItem>): ReadonlyArray<string> {
  return items.map((item) => item.id);
}

function chatMeta(
  items: ReadonlyArray<CommandItem>,
  id: string,
): NonNullable<CommandItem["openerChatRow"]> {
  const meta = itemOf(items, id).openerChatRow;
  if (meta === undefined) throw new Error(`no chat metadata on ${id}`);
  return meta;
}

const SAMPLE_APPEARANCE = {
  mark: { kind: "mascot" as const, shape: "owl" },
  color: "teal",
};

describe("Bots opener sub-page", () => {
  it("forwards projection revision and readiness to publication targets", () => {
    activeEpicProjectionMock.current = {
      ...FAKE_PROJECTION,
      chatRecordListAuthoritative: false,
      chatRecordListFailed: true,
      chatPublicationRedirectRevision: "redirect-r8",
      chatPublicationRedirectRevisionSupported: true,
    };

    renderItems(useBotsOpenerItems);

    expect(spies.publicationTargetArgs).toHaveBeenLastCalledWith({
      client: { mockHostId: "default-host" },
      epicId: "epic-1",
      chatIds: FAKE_PROJECTION.chats.allIds,
      publicationRedirectRevision: "redirect-r8",
      publicationRedirectRevisionSupported: true,
      recordListStore: null,
      chatIdsAuthoritative: false,
      chatRecordListFailed: true,
      enabled: true,
    });
  });

  it("leads with New bot, which opens the new-conversation modal into the target pane", () => {
    const items = renderItems(useBotsOpenerItems);
    expect(items[0]?.id).toBe("open:chats:new");
    expect(items[0]?.label).toBe("New bot");
    expect(items[0]?.subpage).toBeNull();
    expect(idsOf(items)).toEqual([
      "open:chats:new",
      "open:chats:c1",
      "open:chats:c:colon",
    ]);

    runById(items, "open:chats:new");
    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: { kind: "tab", paneId: "group-1", index: null },
      parentId: null,
      hostId: null,
    });
  });

  it("opens an existing bot into the target pane through the router seam", () => {
    const items = renderItems(useBotsOpenerItems);
    runById(items, "open:chats:c1");
    const opened = lastTileOpen();
    expect(opened.groupId).toBe("group-1");
    expect(opened.tabId).toBe("tab-1");
    expect(opened.ref.id).toBe("c1");
    expect(opened.ref.type).toBe("chat");
    expect(opened.navigateNestedFocus).toBe(navigateNestedFocusSpy);
  });

  it("keeps the leaf id prefix the palette keys analytics off", () => {
    const items = renderItems(useBotsOpenerItems);
    expect(items.every((item) => /^open:chats:/.test(item.id))).toBe(true);
  });

  it("lists active bots by creation time, then chat id, then owner, with archived bots last", () => {
    activeEpicProjectionMock.current = projectionOf(
      [
        localChat("late", { createdAt: 30 }),
        localChat("tie-b", { createdAt: 20 }),
        localChat("archived", { createdAt: 1, archivedAt: 5 }),
        localChat("early", { createdAt: 10 }),
        localChat("tie-a", { createdAt: 20 }),
      ],
      EMPTY_PROJECTION.artifacts,
    );
    const items = renderItems(useBotsOpenerItems);
    expect(idsOf(items)).toEqual([
      "open:chats:new",
      "open:chats:early",
      "open:chats:tie-a",
      "open:chats:tie-b",
      "open:chats:late",
      "open:chats:archived",
    ]);
    expect(chatMeta(items, "open:chats:late").archived).toBe(false);
    expect(chatMeta(items, "open:chats:archived").archived).toBe(true);
    expect(itemOf(items, "open:chats:archived").keywords).toContain("archived");
  });

  it("breaks a start-time and chat id tie by owner key", () => {
    activeEpicProjectionMock.current = projectionOf(
      [localChat("dup", { createdAt: 1 })],
      EMPTY_PROJECTION.artifacts,
    );
    cloudChatsMock.current = [
      cloudChat({
        chatId: "dup",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: "Teammate dup",
        publishedAt: 1,
        chatKind: "bot",
        createdAt: 1,
      }),
    ];
    const items = renderItems(useBotsOpenerItems);
    expect(idsOf(items)).toEqual([
      "open:chats:new",
      "open:chats:cloud:collaborator-1:dup",
      "open:chats:dup",
    ]);
  });

  it("names an untitled bot New bot without rewriting its row identity", () => {
    activeEpicProjectionMock.current = projectionOf(
      [localChat("fresh", { title: "" })],
      EMPTY_PROJECTION.artifacts,
    );
    const items = renderItems(useBotsOpenerItems);
    const fresh = itemOf(items, "open:chats:fresh");
    expect(fresh.label).toBe("New bot");
    expect(fresh.openerChatRow).toMatchObject({
      kind: "bot",
      chatId: "fresh",
      archived: false,
      activity: "idle",
      parentBot: null,
    });
    runById(items, "open:chats:fresh");
    expect(lastTileOpen().ref).toMatchObject({ id: "fresh", type: "chat" });
  });

  it("carries a local bot's saved appearance and gives a cloud-only bot none", () => {
    activeEpicProjectionMock.current = projectionOf(
      [localChat("styled", { appearance: SAMPLE_APPEARANCE })],
      EMPTY_PROJECTION.artifacts,
    );
    cloudChatsMock.current = [
      cloudChat({
        chatId: "remote-bot",
        ownerUserId: "user-test",
        ownerHostId: "default-host",
        title: "Remote bot",
        publishedAt: 1,
        chatKind: "bot",
      }),
    ];
    const items = renderItems(useBotsOpenerItems);
    expect(chatMeta(items, "open:chats:styled").appearance).toEqual(
      SAMPLE_APPEARANCE,
    );
    expect(
      chatMeta(items, "open:chats:cloud:user-test:remote-bot").appearance,
    ).toBeNull();
  });

  it("marks a working bot with its activity tier", () => {
    activityMock.current = {
      working: new Set(["c1", "c:colon"]),
      turn: new Set(["c1"]),
      doing: new Map(),
    };
    const items = renderItems(useBotsOpenerItems);
    expect(chatMeta(items, "open:chats:c1").activity).toBe("turn");
    expect(chatMeta(items, "open:chats:c:colon").activity).toBe("background");
  });

  it("labels a teammate's bot by collaborator name, never a raw id", () => {
    collaboratorsMock.current = [
      { userId: "collab-named", displayName: "Casey Rivers" },
      { userId: "collab-unnamed", displayName: "collab-unnamed" },
    ];
    activeEpicProjectionMock.current = projectionOf(
      [
        localChat("mine", { createdAt: 1 }),
        localChat("named", {
          createdAt: 2,
          userId: "collab-named",
          ownedByViewer: false,
        }),
        localChat("unnamed", {
          createdAt: 3,
          userId: "collab-unnamed",
          ownedByViewer: false,
        }),
        localChat("stranger", {
          createdAt: 4,
          userId: "collab-stranger",
          ownedByViewer: false,
        }),
        localChat("machine", {
          createdAt: 5,
          userId: "env_team",
          ownedByViewer: false,
        }),
      ],
      EMPTY_PROJECTION.artifacts,
    );
    const items = renderItems(useBotsOpenerItems);
    expect(chatMeta(items, "open:chats:mine").ownerLabel).toBeNull();
    expect(chatMeta(items, "open:chats:named").ownerLabel).toBe("Casey Rivers");
    expect(chatMeta(items, "open:chats:unnamed").ownerLabel).toBe("Teammate");
    expect(chatMeta(items, "open:chats:stranger").ownerLabel).toBe("Teammate");
    expect(chatMeta(items, "open:chats:machine").ownerLabel).toBe(
      "Team computer",
    );
    for (const item of items) {
      expect(item.keywords.join(" ")).not.toMatch(/collab-|env_team/);
    }
  });

  it("keeps same-id chats of different owners distinct", () => {
    cloudChatsMock.current = [
      cloudChat({
        chatId: "c1",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: "Teammate c1",
        publishedAt: 1,
        chatKind: "bot",
      }),
    ];
    const items = renderItems(useBotsOpenerItems);
    expect(idsOf(items)).toEqual(
      expect.arrayContaining([
        "open:chats:c1",
        "open:chats:cloud:collaborator-1:c1",
      ]),
    );
    expect(
      chatMeta(items, "open:chats:cloud:collaborator-1:c1").ownerLabel,
    ).toBe("Teammate");
  });

  it("folds the viewer's published copy into its local bot but not another owner's row", () => {
    publicationTargetsMock.current = {
      redirected: [{ chatId: "pub-bot", publicationChatId: "pub-copy" }],
    };
    activeEpicProjectionMock.current = projectionOf(
      [localChat("pub-bot", {})],
      EMPTY_PROJECTION.artifacts,
    );
    cloudChatsMock.current = [
      cloudChat({
        chatId: "pub-copy",
        ownerUserId: "user-test",
        ownerHostId: "default-host",
        title: "Published copy",
        publishedAt: 1,
        chatKind: "bot",
      }),
      cloudChat({
        chatId: "pub-copy",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: "Teammate copy",
        publishedAt: 1,
        chatKind: "bot",
      }),
    ];
    const items = renderItems(useBotsOpenerItems);
    expect(idsOf(items)).toEqual([
      "open:chats:new",
      "open:chats:pub-bot",
      "open:chats:cloud:collaborator-1:pub-copy",
    ]);
  });

  it("badges a bot on another host with the directory label", () => {
    const items = renderItems(useBotsOpenerItems);
    expect(itemOf(items, "open:chats:c1").hostBadge).toBe("Other Mac");
    expect(itemOf(items, "open:chats:c:colon").hostBadge).toBeUndefined();
  });

  it("does not badge any bot while the active host id is still unresolved", () => {
    activeHostIdMock.current = null;
    const items = renderItems(useBotsOpenerItems);
    expect(itemOf(items, "open:chats:c1").hostBadge).toBeUndefined();
  });

  describe("with no bots", () => {
    beforeEach(() => {
      activeEpicProjectionMock.current = {
        ...projectionOf([], EMPTY_PROJECTION.artifacts),
        chatRecordListAuthoritative: true,
      };
    });

    function notice(items: ReadonlyArray<CommandItem>): CommandItem {
      expect(items[0]?.id).toBe("open:chats:new");
      expect(items).toHaveLength(2);
      return items[1];
    }

    it("says there are none once the lists have answered", () => {
      const item = notice(renderItems(useBotsOpenerItems));
      expect(item).toMatchObject({
        label: "No bots yet.",
        statusNotice: "empty",
        disabled: true,
      });
    });

    it("says it is loading until the task snapshot arrives", () => {
      activeEpicProjectionMock.current = {
        ...EMPTY_PROJECTION,
        snapshotLoaded: false,
      };
      expect(notice(renderItems(useBotsOpenerItems))).toMatchObject({
        label: "Loading bots…",
        statusNotice: "loading",
      });
    });

    it("says it is loading while the enabled cloud list is pending", () => {
      cloudListMock.current = { ...cloudListMock.current, isPending: true };
      expect(notice(renderItems(useBotsOpenerItems)).statusNotice).toBe(
        "loading",
      );
    });

    it("does not wait on a disabled cloud list", () => {
      cloudListMock.current = {
        ...cloudListMock.current,
        isEnabled: false,
        isPending: true,
      };
      expect(notice(renderItems(useBotsOpenerItems)).statusNotice).toBe(
        "empty",
      );
    });

    it("says it could not load when the record list failed", () => {
      activeEpicProjectionMock.current = {
        ...EMPTY_PROJECTION,
        snapshotLoaded: true,
        chatRecordListFailed: true,
      };
      expect(notice(renderItems(useBotsOpenerItems))).toMatchObject({
        label: "Couldn’t load bots.",
        statusNotice: "error",
      });
    });

    it("says it could not load when the cloud list failed, except on a host that does not serve it", () => {
      cloudListMock.current = {
        ...cloudListMock.current,
        isError: true,
        error: { code: "E_INTERNAL" },
      };
      expect(notice(renderItems(useBotsOpenerItems)).statusNotice).toBe(
        "error",
      );
      cloudListMock.current = {
        ...cloudListMock.current,
        isError: true,
        error: { code: "E_HOST_UNSUPPORTED" },
      };
      expect(notice(renderItems(useBotsOpenerItems)).statusNotice).toBe(
        "empty",
      );
    });
  });

  it("keeps local bots listed, with no notice, while the cloud list is disabled", () => {
    cloudListMock.current = {
      ...cloudListMock.current,
      isEnabled: false,
      isPending: true,
    };
    const items = renderItems(useBotsOpenerItems);
    expect(idsOf(items)).toEqual([
      "open:chats:new",
      "open:chats:c1",
      "open:chats:c:colon",
    ]);
    expect(items.some((item) => item.statusNotice !== undefined)).toBe(false);
  });
});

describe("Threads opener sub-page", () => {
  function threadFixture(): ActiveEpicProjectionFixture {
    return projectionOf(
      [
        localChat("b-old", { title: "First bot", createdAt: 1 }),
        localChat("b-new", { title: "Second bot", createdAt: 2 }),
        localChat("b-arch", {
          title: "Retired bot",
          createdAt: 0,
          archivedAt: 9,
          appearance: SAMPLE_APPEARANCE,
        }),
        localChat("t-b", {
          chatKind: "thread",
          threadOf: "b-new",
          createdAt: 4,
        }),
        localChat("t-a2", {
          chatKind: "thread",
          threadOf: "b-old",
          createdAt: 3,
        }),
        localChat("t-a1", {
          chatKind: "thread",
          threadOf: "b-old",
          createdAt: 5,
        }),
        localChat("t-a1-twin", {
          chatKind: "thread",
          threadOf: "b-old",
          createdAt: 5,
        }),
        localChat("t-retired", {
          chatKind: "thread",
          threadOf: "b-arch",
          createdAt: 6,
        }),
        localChat("t-orphan", {
          chatKind: "thread",
          threadOf: "gone",
          createdAt: 7,
        }),
        localChat("t-parentless", { chatKind: "thread", createdAt: 8 }),
        localChat("t-done", {
          chatKind: "thread",
          threadOf: "b-old",
          createdAt: 9,
          archivedAt: 10,
        }),
      ],
      EMPTY_PROJECTION.artifacts,
    );
  }

  it("lists threads by parent bot order, newest started first within a parent, orphans last, then archived", () => {
    activeEpicProjectionMock.current = threadFixture();
    const items = renderItems(useThreadsOpenerItems);
    expect(idsOf(items)).toEqual([
      "open:chats:t-a1",
      "open:chats:t-a1-twin",
      "open:chats:t-a2",
      "open:chats:t-b",
      "open:chats:t-retired",
      "open:chats:t-parentless",
      "open:chats:t-orphan",
      "open:chats:t-done",
    ]);
    expect(chatMeta(items, "open:chats:t-done").archived).toBe(true);
    expect(chatMeta(items, "open:chats:t-a1").archived).toBe(false);
  });

  it("carries each thread's parent bot, keeping an archived bot's label and marking orphans unavailable", () => {
    activeEpicProjectionMock.current = threadFixture();
    const items = renderItems(useThreadsOpenerItems);
    expect(chatMeta(items, "open:chats:t-a1")).toMatchObject({
      kind: "thread",
      parentBot: { botChatId: "b-old", label: "First bot", appearance: null },
    });
    expect(chatMeta(items, "open:chats:t-retired").parentBot).toEqual({
      botChatId: "b-arch",
      label: "Retired bot",
      appearance: SAMPLE_APPEARANCE,
    });
    for (const id of ["t-orphan", "t-parentless"]) {
      expect(chatMeta(items, `open:chats:${id}`).parentBot).toEqual({
        botChatId: null,
        label: "Bot unavailable",
        appearance: null,
      });
    }
    expect(itemOf(items, "open:chats:t-a1").keywords).toContain("First bot");
  });

  it("names an untitled thread New thread and opens the thread itself into the target pane", () => {
    activeEpicProjectionMock.current = projectionOf(
      [
        localChat("host-bot", { title: "Host bot" }),
        localChat("fresh-thread", {
          title: "",
          chatKind: "thread",
          threadOf: "host-bot",
        }),
      ],
      EMPTY_PROJECTION.artifacts,
    );
    const items = renderItems(useThreadsOpenerItems);
    expect(itemOf(items, "open:chats:fresh-thread").label).toBe("New thread");
    expect(items.some((item) => item.id === "open:chats:new")).toBe(false);

    runById(items, "open:chats:fresh-thread");
    const opened = lastTileOpen();
    expect(opened.groupId).toBe("group-1");
    expect(opened.tabId).toBe("tab-1");
    expect(opened.ref).toMatchObject({ id: "fresh-thread", type: "chat" });
  });

  it("includes a teammate's threads, resolved against that teammate's own bots", () => {
    collaboratorsMock.current = [
      { userId: "collab-1", displayName: "Casey Rivers" },
    ];
    activeEpicProjectionMock.current = projectionOf(
      [
        localChat("shared-id", { title: "My bot", createdAt: 1 }),
        localChat("their-bot", {
          title: "Their bot",
          createdAt: 2,
          userId: "collab-1",
          ownedByViewer: false,
        }),
        localChat("their-thread", {
          chatKind: "thread",
          threadOf: "their-bot",
          createdAt: 3,
          userId: "collab-1",
          ownedByViewer: false,
        }),
        localChat("their-lookalike", {
          chatKind: "thread",
          threadOf: "shared-id",
          createdAt: 4,
          userId: "collab-1",
          ownedByViewer: false,
        }),
        localChat("my-lookalike", {
          chatKind: "thread",
          threadOf: "their-bot",
          createdAt: 5,
        }),
      ],
      EMPTY_PROJECTION.artifacts,
    );
    const items = renderItems(useThreadsOpenerItems);
    expect(chatMeta(items, "open:chats:their-thread")).toMatchObject({
      ownerLabel: "Casey Rivers",
      parentBot: { botChatId: "their-bot", label: "Their bot" },
    });
    expect(
      chatMeta(items, "open:chats:their-lookalike").parentBot,
    ).toMatchObject({ botChatId: null, label: "Bot unavailable" });
    expect(chatMeta(items, "open:chats:my-lookalike").parentBot).toMatchObject({
      botChatId: null,
      label: "Bot unavailable",
    });
  });

  it("resolves cloud threads within the same owner, and a published alias back to the local bot", () => {
    publicationTargetsMock.current = {
      redirected: [{ chatId: "pub-bot", publicationChatId: "pub-copy" }],
    };
    activeEpicProjectionMock.current = projectionOf(
      [localChat("pub-bot", { title: "Published bot" })],
      EMPTY_PROJECTION.artifacts,
    );
    cloudChatsMock.current = [
      cloudChat({
        chatId: "mine-by-alias",
        ownerUserId: "user-test",
        ownerHostId: "default-host",
        title: "By alias",
        publishedAt: 1,
        chatKind: "thread",
        threadOf: "pub-copy",
      }),
      cloudChat({
        chatId: "their-bot",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: "Their bot",
        publishedAt: 1,
        chatKind: "bot",
      }),
      cloudChat({
        chatId: "theirs",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: "Theirs",
        publishedAt: 1,
        chatKind: "thread",
        threadOf: "their-bot",
      }),
      cloudChat({
        chatId: "theirs-lookalike",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: "Lookalike",
        publishedAt: 1,
        chatKind: "thread",
        threadOf: "pub-bot",
      }),
    ];
    const items = renderItems(useThreadsOpenerItems);
    expect(
      chatMeta(items, "open:chats:cloud:user-test:mine-by-alias").parentBot,
    ).toMatchObject({ botChatId: "pub-bot", label: "Published bot" });
    expect(
      chatMeta(items, "open:chats:cloud:collaborator-1:theirs").parentBot,
    ).toMatchObject({ botChatId: "their-bot", label: "Their bot" });
    expect(
      chatMeta(items, "open:chats:cloud:collaborator-1:theirs-lookalike")
        .parentBot,
    ).toMatchObject({ botChatId: null, label: "Bot unavailable" });
  });

  it("resolves a cloud thread's bot in the published namespace after a fork, keeping the other computer's bot separate", () => {
    publicationTargetsMock.current = {
      redirected: [{ chatId: "bot-a", publicationChatId: "bot-b" }],
    };
    activeEpicProjectionMock.current = projectionOf(
      [
        localChat("bot-a", {
          title: "Local Forked Bot",
          appearance: SAMPLE_APPEARANCE,
          createdAt: 1,
        }),
        localChat("local-thread-of-fork", {
          chatKind: "thread",
          threadOf: "bot-a",
          createdAt: 2,
        }),
      ],
      EMPTY_PROJECTION.artifacts,
    );
    cloudChatsMock.current = [
      cloudChat({
        chatId: "bot-b",
        ownerUserId: "user-test",
        ownerHostId: "default-host",
        title: "Local Forked Bot",
        publishedAt: 1,
        chatKind: "bot",
      }),
      cloudChat({
        chatId: "bot-a",
        ownerUserId: "user-test",
        ownerHostId: "other-host",
        title: "Other Machine Bot",
        publishedAt: 1,
        chatKind: "bot",
        createdAt: 3,
      }),
      cloudChat({
        chatId: "thread-of-incumbent",
        ownerUserId: "user-test",
        ownerHostId: "other-host",
        title: "Incumbent thread",
        publishedAt: 1,
        chatKind: "thread",
        threadOf: "bot-a",
        createdAt: 4,
      }),
      cloudChat({
        chatId: "thread-of-fork",
        ownerUserId: "user-test",
        ownerHostId: "default-host",
        title: "Fork thread",
        publishedAt: 1,
        chatKind: "thread",
        threadOf: "bot-b",
        createdAt: 5,
      }),
    ];

    const bots = renderItems(useBotsOpenerItems);
    const botLabels = bots.flatMap((item) =>
      item.openerChatRow === undefined ? [] : [item.label],
    );
    expect(botLabels).toEqual(["Local Forked Bot", "Other Machine Bot"]);

    const items = renderItems(useThreadsOpenerItems);
    expect(
      chatMeta(items, "open:chats:cloud:user-test:thread-of-incumbent")
        .parentBot,
    ).toMatchObject({ label: "Other Machine Bot", appearance: null });
    expect(
      chatMeta(items, "open:chats:cloud:user-test:thread-of-fork").parentBot,
    ).toMatchObject({
      label: "Local Forked Bot",
      appearance: SAMPLE_APPEARANCE,
    });
    expect(
      chatMeta(items, "open:chats:local-thread-of-fork").parentBot,
    ).toMatchObject({
      label: "Local Forked Bot",
      appearance: SAMPLE_APPEARANCE,
    });
    // Threads sit under their bot in the Bots page's order, so the incumbent's
    // thread follows both of the fork's threads.
    expect(idsOf(items)).toEqual([
      "open:chats:cloud:user-test:thread-of-fork",
      "open:chats:local-thread-of-fork",
      "open:chats:cloud:user-test:thread-of-incumbent",
    ]);
  });

  it("badges a thread started on another host", () => {
    activeEpicProjectionMock.current = projectionOf(
      [
        localChat("host-bot", {}),
        localChat("far-thread", {
          chatKind: "thread",
          threadOf: "host-bot",
          hostId: "chat-host",
        }),
      ],
      EMPTY_PROJECTION.artifacts,
    );
    const items = renderItems(useThreadsOpenerItems);
    expect(itemOf(items, "open:chats:far-thread").hostBadge).toBe("Other Mac");
  });

  describe("with no threads", () => {
    it("says there are none, is loading, or could not load", () => {
      activeEpicProjectionMock.current = {
        ...projectionOf([], EMPTY_PROJECTION.artifacts),
        chatRecordListAuthoritative: true,
      };
      expect(renderItems(useThreadsOpenerItems)).toMatchObject([
        { label: "No threads yet.", statusNotice: "empty", disabled: true },
      ]);
      activeEpicProjectionMock.current = {
        ...EMPTY_PROJECTION,
        snapshotLoaded: false,
      };
      expect(renderItems(useThreadsOpenerItems)).toMatchObject([
        { label: "Loading threads…", statusNotice: "loading" },
      ]);
      activeEpicProjectionMock.current = {
        ...EMPTY_PROJECTION,
        snapshotLoaded: true,
        chatRecordListFailed: true,
      };
      expect(renderItems(useThreadsOpenerItems)).toMatchObject([
        { label: "Couldn’t load threads.", statusNotice: "error" },
      ]);
    });

    it("lists no notice when a thread exists", () => {
      activeEpicProjectionMock.current = projectionOf(
        [localChat("only", { chatKind: "thread" })],
        EMPTY_PROJECTION.artifacts,
      );
      expect(idsOf(renderItems(useThreadsOpenerItems))).toEqual([
        "open:chats:only",
      ]);
    });
  });
});

describe("Workers opener sub-page", () => {
  function workerFixture(): ActiveEpicProjectionFixture {
    return projectionOf(
      [
        localChat("bot", { title: "Host bot", createdAt: 1 }),
        localChat("thread", {
          title: "Side thread",
          chatKind: "thread",
          threadOf: "bot",
          createdAt: 2,
        }),
        localChat("w1", { title: "Worker one", parentId: "bot", createdAt: 3 }),
        localChat("w2", { title: "Worker two", parentId: "w1", createdAt: 4 }),
        localChat("w3", {
          title: "Worker three",
          parentId: "w2",
          createdAt: 5,
          archivedAt: 6,
        }),
        localChat("w4", {
          title: "Worker four",
          parentId: "thread",
          createdAt: 7,
        }),
        localChat("w5", { title: "Worker five", parentId: "s1", createdAt: 8 }),
        localChat("w6", { title: "Worker six", parentId: "w3", createdAt: 9 }),
      ],
      FAKE_PROJECTION.artifacts,
    );
  }

  it("offers no creation row, and lists workers beneath hidden parents at the root", () => {
    const items = renderItems(useAgentsOpenerItems);
    expect(idsOf(items)).toEqual(["open:chats:c2", "open:chats:c3"]);
    expect(items.every((item) => /^open:chats:/.test(item.id))).toBe(true);
    expect(itemOf(items, "open:chats:c2").agentTreeRow).toMatchObject({
      depth: 0,
      ancestorIds: [],
      hasChildren: false,
      activity: "idle",
    });
  });

  it("promotes workers past hidden bots, threads, artifacts and other-section parents", () => {
    activeEpicProjectionMock.current = workerFixture();
    const items = renderItems(useAgentsOpenerItems);
    // Active section first, then the archived one; a worker whose parent sits
    // in the other section climbs to its nearest retained ancestor.
    expect(idsOf(items)).toEqual([
      "open:chats:w1",
      "open:chats:w2",
      "open:chats:w6",
      "open:chats:w4",
      "open:chats:w5",
      "open:chats:w3",
    ]);
    const treeOf = (id: string) =>
      itemOf(items, `open:chats:${id}`).agentTreeRow;
    expect(treeOf("w1")).toMatchObject({
      depth: 0,
      ancestorIds: [],
      hasChildren: true,
    });
    expect(treeOf("w2")).toMatchObject({
      depth: 1,
      ancestorIds: ["w1"],
      hasChildren: true,
    });
    expect(treeOf("w6")).toMatchObject({
      depth: 2,
      ancestorIds: ["w1", "w2"],
      hasChildren: false,
    });
    expect(treeOf("w4")).toMatchObject({ depth: 0, ancestorIds: [] });
    expect(treeOf("w5")).toMatchObject({ depth: 0, ancestorIds: [] });
    expect(treeOf("w3")).toMatchObject({
      depth: 0,
      ancestorIds: [],
      hasChildren: false,
    });
    expect(chatMeta(items, "open:chats:w3").archived).toBe(true);
    expect(chatMeta(items, "open:chats:w1").archived).toBe(false);
  });

  it("names a settled worker, and an untitled one Untitled worker", () => {
    activeEpicProjectionMock.current = projectionOf(
      [
        localChat("host-bot", { title: "Host bot" }),
        localChat("w-blank", { title: "", parentId: "host-bot" }),
        localChat("w-named", { title: "Named", parentId: "host-bot" }),
      ],
      EMPTY_PROJECTION.artifacts,
    );
    const items = renderItems(useAgentsOpenerItems);
    expect(itemOf(items, "open:chats:w-blank").label).toBe("Untitled worker");
    expect(chatMeta(items, "open:chats:w-blank").kind).toBe("worker");
    expect(itemOf(items, "open:chats:w-named").label).toBe("Named");
  });

  it("keeps an artifact's chat in Workers as an untitled legacy chat, without renaming its tile", () => {
    activeEpicProjectionMock.current = projectionOf(
      [localChat("artifact-chat", { title: "", parentId: "s1" })],
      FAKE_PROJECTION.artifacts,
    );
    const items = renderItems(useAgentsOpenerItems);
    const row = itemOf(items, "open:chats:artifact-chat");
    expect(row.label).toBe("Untitled chat");
    expect(row.openerChatRow?.kind).toBe("legacy-chat");
    expect(row.keywords).toContain("chat");
    runById(items, "open:chats:artifact-chat");
    expect(lastTileOpen().ref.name).not.toBe("Untitled chat");
    expect(lastTileOpen().ref.name.length).toBeGreaterThan(0);
  });

  it("keeps cloud rows with no stated kind in Workers as legacy chats, and a stated worker as a worker", () => {
    cloudChatsMock.current = [
      cloudChat({
        chatId: "unlabelled",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: null,
        publishedAt: 1,
      }),
      cloudChat({
        chatId: "stated",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: null,
        publishedAt: 2,
        chatKind: "agent",
      }),
    ];
    const items = renderItems(useAgentsOpenerItems);
    const legacy = itemOf(items, "open:chats:cloud:collaborator-1:unlabelled");
    expect(legacy.label).toBe("Untitled chat");
    expect(legacy.openerChatRow).toMatchObject({
      kind: "legacy-chat",
      appearance: null,
      ownerLabel: "Teammate",
    });
    const stated = itemOf(items, "open:chats:cloud:collaborator-1:stated");
    expect(stated.label).toBe("Untitled worker");
    expect(stated.openerChatRow?.kind).toBe("worker");
  });

  it("names untitled chats of the task by their kind on each page", () => {
    activeEpicProjectionMock.current = {
      ...EMPTY_PROJECTION,
      snapshotLoaded: true,
      chats: {
        allIds: ["u-bot", "u-thread", "u-agent", "titled"],
        byId: {
          "u-bot": chat("u-bot", "", "default-host", null),
          "u-thread": {
            ...chat("u-thread", "", "default-host", null),
            chatKind: "thread",
          },
          "u-agent": chat("u-agent", "", "default-host", "u-bot"),
          titled: chat("titled", "Kickoff", "default-host", null),
        },
      },
    };
    const labelIn = (
      hook: (ctx: CommandContext) => ReadonlyArray<CommandItem>,
      id: string,
    ) =>
      renderItems(hook).find((item) => item.id === `open:chats:${id}`)?.label;
    expect(labelIn(useBotsOpenerItems, "u-bot")).toBe("New bot");
    expect(labelIn(useBotsOpenerItems, "titled")).toBe("Kickoff");
    expect(labelIn(useThreadsOpenerItems, "u-thread")).toBe("New thread");
    expect(labelIn(useAgentsOpenerItems, "u-agent")).toBe("Untitled worker");
  });

  it("names an untitled cloud-only chat by the kind its owner states", () => {
    cloudChatsMock.current = [
      cloudChat({
        chatId: "remote-bot",
        ownerUserId: "user-test",
        ownerHostId: "default-host",
        title: null,
        publishedAt: 10,
        chatKind: "bot",
      }),
      cloudChat({
        chatId: "remote-thread",
        ownerUserId: "user-test",
        ownerHostId: "default-host",
        title: "",
        publishedAt: 9,
        chatKind: "thread",
      }),
      cloudChat({
        chatId: "remote-unstated",
        ownerUserId: "user-test",
        ownerHostId: "default-host",
        title: null,
        publishedAt: 8,
      }),
    ];
    const id = (chatId: string) => `open:chats:cloud:user-test:${chatId}`;
    expect(
      itemOf(renderItems(useBotsOpenerItems), id("remote-bot")).label,
    ).toBe("New bot");
    expect(
      itemOf(renderItems(useThreadsOpenerItems), id("remote-thread")).label,
    ).toBe("New thread");
    expect(
      itemOf(renderItems(useAgentsOpenerItems), id("remote-unstated")).label,
    ).toBe("Untitled chat");
  });

  it("marks a working worker with its activity tier on the row and its tree", () => {
    activityMock.current = {
      working: new Set(["c2", "c3"]),
      turn: new Set(["c2"]),
      doing: new Map(),
    };
    const items = renderItems(useAgentsOpenerItems);
    expect(chatMeta(items, "open:chats:c2").activity).toBe("turn");
    expect(itemOf(items, "open:chats:c2").agentTreeRow?.activity).toBe("turn");
    expect(chatMeta(items, "open:chats:c3").activity).toBe("background");
  });

  // The sidebar shows a chat the cloud lists before this device's record
  // table holds it; the opener lists the same rows, after the tree, so a chat
  // started on another machine is not in one surface and missing from the
  // other for a record poll.
  it("lists the cloud's chats that fold into no local chat after the tree, newest first, and opens a reachable owner's chat live", () => {
    directoryRowsMock.current = {
      "chat-host": {
        hostId: "chat-host",
        label: "Other Mac",
        kind: "remote",
        websocketUrl: "ws://chat-host.test",
        version: null,
        transportDialability: "dialable",
      },
    };
    cloudChatsMock.current = [
      cloudChat({
        chatId: "older-remote",
        ownerUserId: "user-test",
        ownerHostId: "chat-host",
        title: null,
        publishedAt: 10,
      }),
      // Folds into local `c1` by chatId: not a second row.
      cloudChat({
        chatId: "c1",
        ownerUserId: "user-test",
        ownerHostId: "chat-host",
        title: "Chat One",
        publishedAt: 50,
      }),
      cloudChat({
        chatId: "tied-b",
        ownerUserId: "collaborator-2",
        ownerHostId: "default-host",
        title: "Tied b",
        publishedAt: 20,
      }),
      cloudChat({
        chatId: "newer-remote",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: "Remote chat",
        publishedAt: 20,
      }),
    ];
    const items = renderItems(useAgentsOpenerItems);
    const older = "open:chats:cloud:user-test:older-remote";
    expect(idsOf(items)).toEqual([
      "open:chats:c2",
      "open:chats:c3",
      "open:chats:cloud:collaborator-1:newer-remote",
      "open:chats:cloud:collaborator-2:tied-b",
      older,
    ]);
    expect(
      idsOf(renderItems(useBotsOpenerItems)).filter((id) => id.endsWith(":c1")),
    ).toEqual(["open:chats:c1"]);
    const olderItem = itemOf(items, older);
    expect(olderItem.label).toBe("Untitled chat");
    expect(olderItem.hostBadge).toBe("Other Mac");
    expect(olderItem.agentTreeRow).toMatchObject({
      nodeId: "cloud:user-test:older-remote",
      depth: 0,
      hasChildren: false,
      activity: "idle",
    });
    expect(chatMeta(items, older).activity).toBe("idle");

    runById(items, older);
    const opened = lastTileOpen();
    expect(opened.groupId).toBe("group-1");
    expect(opened.ref).toMatchObject({
      id: "older-remote",
      type: "chat",
      hostId: "chat-host",
    });
  });

  it("opens the creator's environment-owned cloud summary on its sleeping team sandbox with the owner key", () => {
    const owner: RemoteHostDirectoryEntry = {
      ...keylessDirectoryPq,
      hostId: "team-sandbox",
      label: "Team sandbox",
      kind: "remote",
      websocketUrl: null,
      version: null,
      transportDialability: "not-dialable",
      owner: null,
      publicKey: "team-key",
      relayFuseGrace: false,
      remoteStatus: {
        connectivity: "offline",
        viewerReachability: "ok",
        clientCloud: "ok",
        updateState: "current",
        appVersion: null,
        lastSeenAt: null,
      },
      sandbox: {
        state: "suspended",
        frozen: false,
        profile: null,
        ownerTeamName: "Platform",
        ownerTeamId: "team-1",
      },
    };
    directoryRowsMock.current[owner.hostId] = owner;
    cloudChatsMock.current = [
      cloudChat({
        chatId: "creator-sandbox-chat",
        ownerUserId: "env_team",
        creatorUserId: "user-test",
        ownerHostId: owner.hostId,
        title: "Creator chat",
        publishedAt: 10,
      }),
    ];
    const items = renderItemsWithPoolServingWitness(useAgentsOpenerItems);

    runById(items, "open:chats:cloud:env_team:creator-sandbox-chat");

    expect(lastTileOpen().ref).toMatchObject({
      id: "creator-sandbox-chat",
      type: "chat",
      hostId: owner.hostId,
      ownerUserId: "env_team",
    });
    expect(
      chatMeta(items, "open:chats:cloud:env_team:creator-sandbox-chat")
        .ownerLabel,
    ).toBe("Team computer");
  });

  // The live tile's own published-copy fallback recovers the owner from a
  // same-host projection row, and a cloud-only chat has none - so the leaf
  // itself opens the copy, carrying the cloud identity, as the sidebar's
  // cloud row does for an owner the directory does not list.
  it("opens an unreachable cloud chat as its published copy on the reading host without a pool", () => {
    cloudChatsMock.current = [
      cloudChat({
        chatId: "offline-remote",
        ownerUserId: "collaborator-1",
        ownerHostId: "gone-host",
        title: "Gone chat",
        publishedAt: 5,
      }),
    ];
    const items = renderItems(useAgentsOpenerItems);
    runById(items, "open:chats:cloud:collaborator-1:offline-remote");
    expect(lastTileOpen().ref).toMatchObject({
      id: "published-chat:epic-1:collaborator-1:offline-remote",
      type: "published-chat",
      name: "Gone chat",
      hostId: "default-host",
      chatId: "offline-remote",
      ownerUserId: "collaborator-1",
      ownerHostId: "gone-host",
    });
  });

  it("does not badge a worker on the active host, and badges one on a blank-label host as the host", () => {
    const items = renderItems(useAgentsOpenerItems);
    expect(itemOf(items, "open:chats:c2").hostBadge).toBeUndefined();
    expect(itemOf(items, "open:chats:c3").hostBadge).toBe("the host");
  });

  it("does not badge any worker while the active host id is still unresolved", () => {
    activeHostIdMock.current = null;
    const items = renderItems(useAgentsOpenerItems);
    expect(itemOf(items, "open:chats:c2").hostBadge).toBeUndefined();
    expect(itemOf(items, "open:chats:c3").hostBadge).toBeUndefined();
  });

  describe("with no workers", () => {
    it("says there are none, is loading, or could not load", () => {
      activeEpicProjectionMock.current = {
        ...projectionOf([], EMPTY_PROJECTION.artifacts),
        chatRecordListAuthoritative: true,
      };
      expect(renderItems(useAgentsOpenerItems)).toMatchObject([
        { label: "No workers yet.", statusNotice: "empty", disabled: true },
      ]);
      activeEpicProjectionMock.current = {
        ...EMPTY_PROJECTION,
        snapshotLoaded: false,
      };
      expect(renderItems(useAgentsOpenerItems)).toMatchObject([
        { label: "Loading workers…", statusNotice: "loading" },
      ]);
      activeEpicProjectionMock.current = {
        ...EMPTY_PROJECTION,
        snapshotLoaded: true,
        chatRecordListFailed: true,
      };
      expect(renderItems(useAgentsOpenerItems)).toMatchObject([
        { label: "Couldn’t load workers.", statusNotice: "error" },
      ]);
    });

    it("waits for the chat record list before saying there are no workers", () => {
      activeEpicProjectionMock.current = {
        ...EMPTY_PROJECTION,
        snapshotLoaded: true,
        chatRecordListAuthoritative: false,
        chatRecordListFailed: false,
      };
      expect(renderItems(useAgentsOpenerItems)).toMatchObject([
        { label: "Loading workers…", statusNotice: "loading" },
      ]);

      activeEpicProjectionMock.current = {
        ...EMPTY_PROJECTION,
        snapshotLoaded: true,
        chatRecordListAuthoritative: true,
        chatRecordListFailed: false,
      };
      expect(renderItems(useAgentsOpenerItems)).toMatchObject([
        { label: "No workers yet.", statusNotice: "empty", disabled: true },
      ]);

      activeEpicProjectionMock.current = {
        ...EMPTY_PROJECTION,
        snapshotLoaded: true,
        chatRecordListAuthoritative: false,
        chatRecordListFailed: true,
      };
      expect(renderItems(useAgentsOpenerItems)).toMatchObject([
        { label: "Couldn’t load workers.", statusNotice: "error" },
      ]);
    });
  });
});

describe("Terminals opener sub-page", () => {
  // The other-host list keeps only hosts the picker rule offers, so the
  // directory's remote terminal host needs its matching host-options row.
  beforeEach(() => {
    extraHostsMock.options = [
      hostScopeOptionFixture({
        hostId: "terminal-host",
        name: "Remote Terminal Mac",
        isLocalMachine: false,
        isActive: false,
        connectable: true,
      }),
    ];
  });

  it("keeps the palette folder Retry inert on a cold pool and working when its computer serves", () => {
    terminalBindingsMock.active.isError = true;
    const authority = mountDefaultComputer();
    authority.goCold(DEFAULT_COMPUTER.hostId);

    const newTerminal = renderItems(useTerminalsOpenerItems)[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }
    const poolItems = renderItems(newTerminal.subpage.useItems);
    const poolRetry = poolItems.find(
      (item) => item.label === "Retry folder check",
    );
    if (poolRetry === undefined) throw new Error("expected folder Retry");
    expect(poolRetry.disabled).toBe(true);
    runById(poolItems, poolRetry.id);
    expect(spies.retryTerminalBindings).not.toHaveBeenCalled();

    act(() => {
      authority.connectComputer(DEFAULT_COMPUTER.hostId);
      authority.finishReturnDamping();
    });
    const servingItems = renderItems(newTerminal.subpage.useItems);
    const servingRetry = servingItems.find(
      (item) => item.label === "Retry folder check",
    );
    if (servingRetry === undefined) throw new Error("expected folder Retry");
    expect(servingRetry.disabled).toBe(false);
    runById(servingItems, servingRetry.id);
    expect(spies.retryTerminalBindings).toHaveBeenCalledTimes(1);
  });

  it("keeps new-terminal creation in cmdk and launches from the selected active-host workspace", () => {
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    expect(newTerminal.id).toBe("open:terminals:new");
    expect(newTerminal.label).toBe("Create new terminal");
    expect(newTerminal.subpage?.title).toBe("Create terminal in folder");
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }

    const workspaces = renderItems(newTerminal.subpage.useItems);
    expect(spies.refreshHostDirectory).toHaveBeenCalledTimes(1);
    const activeWorkspace = workspaces.find(
      (item) => item.label === "/work/active-repo",
    );
    expect(activeWorkspace?.subpage).toBeNull();
    runById(workspaces, activeWorkspace?.id ?? "missing");
    runById(workspaces, activeWorkspace?.id ?? "missing");
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);

    const opened = lastTileOpen();
    expect(opened.tabId).toBe("tab-1");
    expect(opened.groupId).toBe("group-1");
    expect(opened.ref.type).toBe("terminal");
    expect(opened.ref.hostId).toBe("default-host");
    if (opened.ref.type !== "terminal") {
      throw new Error("expected terminal ref");
    }
    expect(isHostEpicTerminalRef(opened.ref)).toBe(true);
    expect(launchedTerminalCwd(opened.ref)).toBe("/work/active-repo");
  });

  it("opens and launches a terminal on a ready team computer while the pool serves", () => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "terminal-host",
          kind: "remote",
          teamOwned: true,
          route: "relay" as const,
        },
      ],
      readyComputers: ["terminal-host"],
    });
    extraHostsMock.options = [
      teamComputerOption("terminal-host", "Alpha terminal"),
    ];

    const newTerminal = renderItems(useTerminalsOpenerItems)[0];
    expect(newTerminal.disabled).not.toBe(true);
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }

    const hostChoices = renderItems(newTerminal.subpage.useItems);
    const teamComputer = hostChoices.find(
      (item) => item.label === "Alpha terminal",
    );
    if (teamComputer?.subpage === null || teamComputer?.subpage === undefined) {
      throw new Error("expected the ready team computer's workspace page");
    }
    const workspaces = renderItems(teamComputer.subpage.useItems);
    const workspace = workspaces.find(
      (item) => item.label === "/remote/feature-worktree",
    );
    runById(workspaces, workspace?.id ?? "missing");

    const opened = lastTileOpen();
    expect(opened.ref.type).toBe("terminal");
    expect(opened.ref.hostId).toBe("terminal-host");
    if (opened.ref.type !== "terminal") {
      throw new Error("expected terminal ref");
    }
    expect(isHostEpicTerminalRef(opened.ref)).toBe(true);
    expect(launchedTerminalCwd(opened.ref)).toBe("/remote/feature-worktree");
  });

  it("offers other hosts as fuzzy subpages and launches through their transient client", () => {
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }
    const workspaces = renderItems(newTerminal.subpage.useItems);
    const remoteHost = workspaces.find(
      (item) => item.label === "Remote Terminal Mac",
    );
    expect(remoteHost?.subpage?.title).toBe(
      "Create terminal on Remote Terminal Mac",
    );
    if (remoteHost?.subpage === null || remoteHost?.subpage === undefined) {
      throw new Error("expected remote-host workspace subpage");
    }

    const remoteWorkspaces = renderItems(remoteHost.subpage.useItems);
    const remoteWorkspace = remoteWorkspaces.find(
      (item) => item.label === "/remote/feature-worktree",
    );
    runById(remoteWorkspaces, remoteWorkspace?.id ?? "missing");

    const opened = lastTileOpen();
    expect(opened.ref.type).toBe("terminal");
    expect(opened.ref.hostId).toBe("terminal-host");
    if (opened.ref.type !== "terminal") {
      throw new Error("expected terminal ref");
    }
    expect(isHostEpicTerminalRef(opened.ref)).toBe(true);
    expect(launchedTerminalCwd(opened.ref)).toBe("/remote/feature-worktree");
  });

  it("offers the personal host, never the Automations pod, an agent's burst sandbox or an unanswered sandbox", () => {
    const dialable = (hostId: string, label: string): HostDirectoryEntry => ({
      hostId,
      label,
      kind: "remote",
      websocketUrl: `ws://${hostId}.test`,
      version: null,
      transportDialability: "dialable",
    });
    const sandboxOption = (
      hostId: string,
      name: string,
      summary: SandboxSummary | null,
    ): HostScopeOption =>
      hostScopeOptionFixture({
        hostId,
        name,
        isLocalMachine: false,
        isActive: false,
        connectable: true,
        kind: "sandbox",
        sandbox: {
          state: "awake",
          frozen: false,
          summary,
          ownerKind: "unknown",
          teamOwned: false,
        },
      });
    extraHostsMock.directory = [
      dialable("burst-host", "Task box"),
      dialable("pod-host", "Automations"),
      dialable("unanswered-host", "Unanswered box"),
    ];
    extraHostsMock.options = [
      ...extraHostsMock.options,
      sandboxOption(
        "burst-host",
        "Task box",
        sandboxSummaryFixture({ hostId: "burst-host", burst: true }),
      ),
      sandboxOption(
        "pod-host",
        "Automations",
        sandboxSummaryFixture({ hostId: "pod-host", kind: "automation" }),
      ),
      sandboxOption("unanswered-host", "Unanswered box", null),
    ];

    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }
    const labels = renderItems(newTerminal.subpage.useItems).map(
      (item) => item.subpage?.title ?? null,
    );

    expect(labels).toContain("Create terminal on Remote Terminal Mac");
    expect(labels).not.toContain("Create terminal on Automations");
    expect(labels).not.toContain("Create terminal on Task box");
    expect(labels).not.toContain("Create terminal on Unanswered box");
  });

  it("still offers Create terminal on a sleeping personal sandbox that has no dialable endpoint yet", () => {
    extraHostsMock.directory = [
      {
        hostId: "sleeping-host",
        label: "Sleeping box",
        kind: "remote",
        websocketUrl: null,
        version: null,
        transportDialability: "dialable",
      },
    ];
    extraHostsMock.options = [
      ...extraHostsMock.options,
      hostScopeOptionFixture({
        hostId: "sleeping-host",
        name: "Sleeping box",
        isLocalMachine: false,
        isActive: false,
        connectable: false,
        kind: "sandbox",
        sandbox: {
          state: "suspended",
          frozen: false,
          summary: sandboxSummaryFixture({
            hostId: "sleeping-host",
            state: "suspended",
            burst: false,
          }),
          ownerKind: "unknown",
          teamOwned: false,
        },
      }),
    ];

    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }
    const labels = renderItems(newTerminal.subpage.useItems).map(
      (item) => item.subpage?.title ?? null,
    );

    expect(labels).toContain("Create terminal on Sleeping box");
  });

  it.each([false, true])(
    "wakes a named sleeping sandbox from its workspace page with pool=%s",
    async (onPool) => {
      // A signed-in press with a fake binding, so the wake's fresh read can be answered.
      const binding = createFakeSandboxBinding();
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: {
          sandboxes: [
            sandboxSummaryFixture({
              hostId: "sleeping-host",
              state: "awake",
              guestConfigured: true,
              capacityWaitSupported: true,
            }),
          ],
        },
      });
      sandboxBindingMock.current = binding;
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: VIEWER_ID, username: "Viewer" },
      });
      onTestFinished(() => {
        sandboxBindingMock.current = null;
        useAuthStore.setState(useAuthStore.getInitialState(), true);
      });
      if (onPool) {
        const authority = mountTestSelectionAuthority({
          hosts: [
            {
              hostId: "sleeping-host",
              kind: "sandbox",
              teamOwned: false,
              route: "relay" as const,
            },
          ],
        });
        authority.goCold("sleeping-host");
      }
      const sleeping = hostScopeOptionFixture({
        hostId: "sleeping-host",
        name: "Sleeping box",
        isLocalMachine: false,
        isActive: false,
        connectable: false,
        entry: sandboxHostEntryFixture("sleeping-host", "suspended", false),
        kind: "sandbox",
        sandbox: {
          state: "suspended",
          frozen: false,
          summary: sandboxSummaryFixture({
            hostId: "sleeping-host",
            state: "suspended",
            burst: false,
          }),
          ownerKind: "unknown",
          teamOwned: false,
        },
      });
      extraHostsMock.directory = [
        {
          hostId: "sleeping-host",
          label: "Sleeping box",
          kind: "remote",
          websocketUrl: null,
          version: null,
          transportDialability: "dialable",
        },
      ];
      extraHostsMock.options = [...extraHostsMock.options, sleeping];
      const items = renderItems(useTerminalsOpenerItems);
      const newTerminal = items[0];
      expect(newTerminal.disabled).toBe(false);
      if (newTerminal.subpage === null) {
        throw new Error("expected terminal workspace subpage");
      }
      const hostPage = renderItems(newTerminal.subpage.useItems).find(
        (item) => item.subpage?.title === "Create terminal on Sleeping box",
      );
      if (hostPage === undefined || hostPage.subpage === null) {
        throw new Error("expected the sleeping host's page");
      }
      const [wake] = renderItems(hostPage.subpage.useItems);
      expect(wakeSandboxOnPick).not.toHaveBeenCalled();
      expect(wakeSandboxOnPickWithOutcome).not.toHaveBeenCalled();

      await act(async () => {
        await wake.run(CTX);
      });

      expect(wakeSandboxOnPick).not.toHaveBeenCalled();
      expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledTimes(1);
      expect(wakeSandboxOnPickWithOutcome).toHaveBeenCalledWith(
        sleeping,
        "open-terminal",
      );
    },
  );

  describe("a team's Automations pod", () => {
    const POD_HOST = "team-pod-host";
    const POD_ID = "sbx-team-pod";

    const teamPodOption = (environmentId: string | null): HostScopeOption => {
      const item: HostListItem = {
        hostId: POD_HOST,
        displayName: "Team pod",
        platform: "linux",
        kind: "sandbox",
        publicKey: "pk",
        createdAt: "2026-10-01T00:00:00.000Z",
        updatePolicy: "manual",
        status: {
          connectivity: "connectable",
          viewerReachability: "unknown",
          clientCloud: "ok",
          updateState: "current",
          appVersion: "1.5.0",
          lastSeenAt: null,
        },
        owner: { kind: "team", id: "team-a", name: "Alpha" },
      };
      return hostScopeOptionFixture({
        hostId: POD_HOST,
        name: "Team pod",
        isLocalMachine: false,
        isActive: false,
        connectable: false,
        kind: "sandbox",
        item,
        sandbox: {
          state: "released",
          frozen: false,
          summary: sandboxSummaryFixture({
            id: POD_ID,
            hostId: POD_HOST,
            kind: "automation",
            environmentId,
          }),
          ownerKind: "team",
          teamOwned: true,
        },
      });
    };

    function newTerminalItems(): ReadonlyArray<CommandItem> {
      const items = renderItems(useTerminalsOpenerItems);
      const newTerminal = items[0];
      if (newTerminal.subpage === null) {
        throw new Error("expected terminal workspace subpage");
      }
      return renderItems(newTerminal.subpage.useItems);
    }

    it("lists no row for a team's pod, whether or not it can be dialed", () => {
      for (const dialable of [false, true]) {
        extraHostsMock.options = [teamPodOption("env-team")];
        extraHostsMock.directory = [
          {
            hostId: POD_HOST,
            label: "Team pod",
            kind: "remote",
            websocketUrl: dialable ? `ws://${POD_HOST}.test` : null,
            version: null,
            transportDialability: "dialable",
          },
        ];

        const rows = newTerminalItems();

        expect(
          rows.some((item) => /^open:terminals:new:(team-)?pod/.test(item.id)),
        ).toBe(false);
        expect(rows.map((item) => item.subpage?.title ?? null)).not.toContain(
          "Create terminal on Team pod",
        );
      }
    });
  });

  it("rechecks remote host reachability when a workspace leaf is invoked", () => {
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }
    const workspaces = renderItems(newTerminal.subpage.useItems);
    const remoteHost = workspaces.find(
      (item) => item.label === "Remote Terminal Mac",
    );
    if (remoteHost?.subpage === null || remoteHost?.subpage === undefined) {
      throw new Error("expected remote-host workspace subpage");
    }
    const remoteWorkspaces = renderItems(remoteHost.subpage.useItems);
    const remoteWorkspace = remoteWorkspaces.find(
      (item) => item.label === "/remote/feature-worktree",
    );

    // The row remains mounted with cached workspace data while the live host
    // directory changes underneath it. Invocation must use that live state.
    remoteHostAvailableMock.current = false;
    runById(remoteWorkspaces, remoteWorkspace?.id ?? "missing");

    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    // The refusal used to be silent - the row just did nothing.
    expect(spies.toast).toHaveBeenCalledTimes(1);
    expect(spies.toast.mock.calls[0]?.[0]).toContain("Remote Terminal Mac");
  });

  it("keeps reachable remote hosts selectable while no active host is resolved", () => {
    // The new-terminal surface no longer reads `useActiveEpicHostId` at all -
    // its resolution runs through `useActiveEpicSurfaceHostPin`, whose only
    // fallback tier (with the multi-host `FAKE_PROJECTION` supplying no sole
    // task default) is the app's effective host.
    effectiveHostIdMock.current = null;
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }

    const workspaces = renderItems(newTerminal.subpage.useItems);
    expect(workspaces.map((item) => item.label)).toEqual([
      "Remote Terminal Mac",
    ]);
  });

  it("shows a loading hint while a remote host's workspaces are loading", () => {
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }
    const remoteHost = renderItems(newTerminal.subpage.useItems).find(
      (item) => item.label === "Remote Terminal Mac",
    );
    if (remoteHost?.subpage === null || remoteHost?.subpage === undefined) {
      throw new Error("expected remote-host workspace subpage");
    }

    terminalBindingsMock.remote.isPending = true;
    const remoteWorkspaces = renderItems(remoteHost.subpage.useItems);
    expect(remoteWorkspaces.map((item) => item.label)).toEqual([
      "Loading folders…",
    ]);
  });

  it("shows an error hint when a remote host's workspace query fails", () => {
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }
    const remoteHost = renderItems(newTerminal.subpage.useItems).find(
      (item) => item.label === "Remote Terminal Mac",
    );
    if (remoteHost?.subpage === null || remoteHost?.subpage === undefined) {
      throw new Error("expected remote-host workspace subpage");
    }

    terminalBindingsMock.remote.isError = true;
    const remoteWorkspaces = renderItems(remoteHost.subpage.useItems);
    expect(remoteWorkspaces.map((item) => item.label)).toEqual([
      "Couldn't load folders",
      "Retry folder check",
    ]);
    const retry = remoteWorkspaces.find(
      (item) => item.label === "Retry folder check",
    );
    if (retry === undefined) throw new Error("expected workspace retry item");
    void retry.run(CTX);
    expect(spies.retryTerminalBindings).toHaveBeenCalledOnce();
    expect(retry.keepOpen).toBe(true);
    expect(retry.id).toBe("workspace-check:terminal:terminal-host:retry");
    expect(retry.id.startsWith("open:terminals:")).toBe(false);
    expect(retry.disabled).toBe(false);
  });

  it("keeps partial workspace rows visible and offers a non-terminal retry leaf", () => {
    terminalBindingsMock.active.data.rows = [
      ACTIVE_ROWS[0],
      {
        ...ACTIVE_ROWS[0],
        hostId: "unverified-host",
        runningDir: "/work/unverified",
        worktreePath: "/work/unverified",
        branch: "unverified",
        disabledReason: "missing_worktree_path",
        isGitResolvePending: true,
      },
    ];
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }
    const workspaceItems = renderItems(newTerminal.subpage.useItems);
    const workspaceLabels = workspaceItems.map((item) => item.label);
    expect(workspaceLabels).toEqual(
      expect.arrayContaining([
        "/work/active-repo",
        "Retry folder check",
        "Remote Terminal Mac",
      ]),
    );
    expect(workspaceLabels).not.toContain("/work/unverified");
    const retry = workspaceItems.find(
      (item) => item.label === "Retry folder check",
    );
    expect(retry?.id).toBe("workspace-check:terminal:default-host:retry");
    expect(retry?.disabled).toBe(false);
    expect(retry?.id.startsWith("open:terminals:")).toBe(false);
  });

  it("disables the unchanged Retry leaf while its workspace check is fetching", () => {
    terminalBindingsMock.remote.isError = true;
    terminalBindingsMock.remote.isFetching = true;
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }
    const remoteHost = renderItems(newTerminal.subpage.useItems).find(
      (item) => item.label === "Remote Terminal Mac",
    );
    if (remoteHost?.subpage === null || remoteHost?.subpage === undefined) {
      throw new Error("expected remote-host workspace subpage");
    }
    const retry = renderItems(remoteHost.subpage.useItems).find(
      (item) => item.label === "Retry folder check",
    );
    expect(retry?.label).toBe("Retry folder check");
    expect(retry?.disabled).toBe(true);
    expect(retry?.id).toBe("workspace-check:terminal:terminal-host:retry");
    expect(retry?.id.startsWith("open:terminals:")).toBe(false);
  });

  it("does not offer the folderless fallback when another host owns a workspace", () => {
    terminalBindingsMock.active.data.rows = [
      { ...ACTIVE_ROWS[0], hostId: "other-host" },
    ];
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }

    const workspaces = renderItems(newTerminal.subpage.useItems);
    expect(workspaces.map((item) => item.label)).toEqual([
      "Remote Terminal Mac",
    ]);
  });

  it("keeps an unresolved workspace visible as a non-actionable checking row", () => {
    terminalBindingsMock.active.data.rows = [
      {
        ...ACTIVE_ROWS[0],
        disabledReason: "missing_worktree_path",
        isGitResolvePending: true,
      },
    ];
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }

    const checking = renderItems(newTerminal.subpage.useItems).find(
      (item) => item.label === "/work/active-repo",
    );
    if (checking === undefined) {
      throw new Error("expected checking workspace row");
    }
    expect(checking.description).toBe("Checking folder…");
    expect(checking.statusBadge).toBe("Checking folder…");
    expect(checking.disabled).toBe(true);
    void checking.run(CTX);
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });

  it("keeps failed setup visible while allowing terminal creation", () => {
    terminalBindingsMock.active.data.rows = [
      {
        ...ACTIVE_ROWS[0],
        setupState: "failed",
        // Compatibility with an older host that still projected setup failure
        // as a disabled reason.
        disabledReason: "setup_failed",
      },
    ];
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }

    const warning = renderItems(newTerminal.subpage.useItems).find(
      (item) => item.label === "/work/active-repo",
    );
    if (warning === undefined) {
      throw new Error("expected setup warning workspace row");
    }
    expect(warning.description).toBe(
      "Setup did not complete, but the worktree is still usable.",
    );
    expect(warning.statusBadge).toBe("Setup failed");
    expect(warning.disabled).not.toBe(true);
    void warning.run(CTX);
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
  });

  it("shows an error when a folderless terminal directory cannot be resolved", () => {
    terminalBindingsMock.active.data.rows = [];
    terminalBindingsMock.active.data.folderlessCwd = null;
    const items = renderItems(useTerminalsOpenerItems);
    const newTerminal = items[0];
    if (newTerminal.subpage === null) {
      throw new Error("expected terminal workspace subpage");
    }

    const error = renderItems(newTerminal.subpage.useItems).find(
      (item) => item.label === "Couldn't resolve terminal directory",
    );
    if (error === undefined) {
      throw new Error("expected folderless directory error");
    }
    void error.run(CTX);
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });

  it("opens an existing terminal into the target group, with no host badge", () => {
    const items = renderItems(useTerminalsOpenerItems);
    const existingItem = items.find((i) => i.id === "open:terminals:term-1");
    // `terminal.list` is only ever queried against the active host, so every
    // listed session is already on it - never mismatched, never badged.
    expect(existingItem?.hostBadge).toBeUndefined();

    runById(items, "open:terminals:term-1");
    const existing = lastTileOpen();
    expect(existing.ref.id).toBe("term-1");
    expect(existing.ref.type).toBe("terminal");
    expect(existing.navigateNestedFocus).toBe(navigateNestedFocusSpy);
  });

  // A sign-in terminal reopened from the palette must carry its origin too -
  // `terminal.list` cannot say who created a session, so without this the
  // eviction-recreate path (correct for an ordinary shell) would spawn a bare
  // prompt under the sign-in session's id once the host lost the PTY.
  it("carries provider-login origin for a recorded sign-in session, and leaves an unrecorded one plain", () => {
    recordProviderLoginTerminal({
      hostId: "default-host",
      sessionId: "term-signin",
      providerId: "copilot",
    });
    const items = renderItems(useTerminalsOpenerItems);

    runById(items, "open:terminals:term-signin");
    const signInOpened = lastTileOpen();
    if (signInOpened.ref.type !== "terminal") {
      throw new Error("expected terminal");
    }
    expect(signInOpened.ref.origin).toBe("provider-login");
    expect(signInOpened.ref.originProviderId).toBe("copilot");

    runById(items, "open:terminals:term-1");
    const plainOpened = lastTileOpen();
    if (plainOpened.ref.type !== "terminal") {
      throw new Error("expected terminal");
    }
    expect(plainOpened.ref.origin).toBeUndefined();
  });

  it("carries setup origin for a recorded setup session, and leaves an unrecorded one plain", () => {
    recordSetupTerminal({
      hostId: "default-host",
      sessionId: "term-setup",
    });
    const items = renderItems(useTerminalsOpenerItems);

    runById(items, "open:terminals:term-setup");
    const setupOpened = lastTileOpen();
    if (setupOpened.ref.type !== "terminal") {
      throw new Error("expected terminal");
    }
    expect(setupOpened.ref.origin).toBe("setup");

    runById(items, "open:terminals:term-1");
    const plainOpened = lastTileOpen();
    if (plainOpened.ref.type !== "terminal") {
      throw new Error("expected terminal");
    }
    expect(plainOpened.ref.origin).toBeUndefined();
  });

  it("carries manager lifecycleOwner from the list without origin-store evidence", () => {
    const items = renderItems(useTerminalsOpenerItems);
    runById(items, "open:terminals:term-setup");
    const setupOpened = lastTileOpen();
    if (setupOpened.ref.type !== "terminal") {
      throw new Error("expected terminal");
    }
    expect(setupOpened.ref.lifecycleOwner).toBe("manager");
    expect(setupOpened.ref.origin).toBeUndefined();
    expect(setupOpened.ref.hostId).toBe("default-host");
    expect(isHostEpicTerminalRef(setupOpened.ref)).toBe(false);

    runById(items, "open:terminals:term-signin");
    const loginOpened = lastTileOpen();
    if (loginOpened.ref.type !== "terminal") {
      throw new Error("expected terminal");
    }
    expect(loginOpened.ref.lifecycleOwner).toBe("manager");
    expect(loginOpened.ref.origin).toBeUndefined();
  });

  it("keeps a registry listed row as an import candidate even with a stale origin cache", () => {
    recordSetupTerminal({
      hostId: "default-host",
      sessionId: "term-registry",
    });
    const items = renderItems(useTerminalsOpenerItems);
    runById(items, "open:terminals:term-registry");
    const opened = lastTileOpen();
    if (opened.ref.type !== "terminal") {
      throw new Error("expected terminal");
    }
    expect(opened.ref.lifecycleOwner).toBe("registry");
    expect(opened.ref.origin).toBe("setup");
    expect(isHostEpicTerminalRef(opened.ref)).toBe(false);
  });

  describe("new-terminal task-default host resolution", () => {
    it("lists the sole task host's own workspaces directly when it differs from the app's effective host", () => {
      activeEpicProjectionMock.current = soleHostProjection("terminal-host");
      effectiveHostIdMock.current = "default-host";
      const items = renderItems(useTerminalsOpenerItems);
      const newTerminal = items[0];
      if (newTerminal.subpage === null) {
        throw new Error("expected terminal workspace subpage");
      }

      const workspaces = renderItems(newTerminal.subpage.useItems);
      const remoteWorkspace = workspaces.find(
        (item) => item.label === "/remote/feature-worktree",
      );
      // Listed directly on the top-level subpage - not nested behind a
      // "Remote Terminal Mac" host row, since it's already the resolved host.
      expect(remoteWorkspace?.subpage).toBeNull();
      expect(
        workspaces.some((item) => item.label === "Remote Terminal Mac"),
      ).toBe(false);

      runById(workspaces, remoteWorkspace?.id ?? "missing");
      const opened = lastTileOpen();
      expect(opened.ref.type).toBe("terminal");
      expect(opened.ref.hostId).toBe("terminal-host");
      if (opened.ref.type !== "terminal") {
        throw new Error("expected terminal ref");
      }
      expect(launchedTerminalCwd(opened.ref)).toBe("/remote/feature-worktree");
    });

    it("keeps an explicit new-terminal pin on the effective host even with a sole, different task host", () => {
      activeEpicProjectionMock.current = soleHostProjection("terminal-host");
      effectiveHostIdMock.current = "default-host";
      terminalPinSelectionMock.current = "default-host";
      const items = renderItems(useTerminalsOpenerItems);
      const newTerminal = items[0];
      if (newTerminal.subpage === null) {
        throw new Error("expected terminal workspace subpage");
      }

      const workspaces = renderItems(newTerminal.subpage.useItems);
      expect(
        workspaces.some((item) => item.label === "/work/active-repo"),
      ).toBe(true);
      expect(
        workspaces.some((item) => item.label === "/remote/feature-worktree"),
      ).toBe(false);
      // The sole task host is now the "other" one, reachable as a nested
      // sub-page rather than folded into the pinned host's own list.
      expect(
        workspaces.some((item) => item.label === "Remote Terminal Mac"),
      ).toBe(true);
    });

    it("falls back to the app's effective host when the task has no sole host", () => {
      // `FAKE_PROJECTION` (the default) names different hosts across its
      // chats, so there is no sole task default to resolve to.
      activeEpicProjectionMock.current = FAKE_PROJECTION;
      effectiveHostIdMock.current = "default-host";
      const items = renderItems(useTerminalsOpenerItems);
      const newTerminal = items[0];
      if (newTerminal.subpage === null) {
        throw new Error("expected terminal workspace subpage");
      }

      const workspaces = renderItems(newTerminal.subpage.useItems);
      expect(
        workspaces.some((item) => item.label === "/work/active-repo"),
      ).toBe(true);

      // Zero task hosts (an empty projection) falls back the same way.
      activeEpicProjectionMock.current = EMPTY_PROJECTION;
      const emptyItems = renderItems(useTerminalsOpenerItems);
      const emptyNewTerminal = emptyItems[0];
      if (emptyNewTerminal.subpage === null) {
        throw new Error("expected terminal workspace subpage");
      }
      const emptyWorkspaces = renderItems(emptyNewTerminal.subpage.useItems);
      expect(
        emptyWorkspaces.some((item) => item.label === "/work/active-repo"),
      ).toBe(true);
    });
  });
});

describe("Browser opener sub-page", () => {
  function teamSleepingBrowserHost(): HostScopeOption {
    const team = teamComputerOptionFixture("team-browser-sandbox", false);
    return {
      ...team,
      name: "Alpha sandbox",
      kind: "sandbox",
      sandbox: {
        state: "suspended",
        frozen: false,
        summary: sandboxSummaryFixture({
          hostId: "team-browser-sandbox",
          state: "suspended",
          priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
        }),
        ownerKind: "team",
        teamOwned: true,
      },
    };
  }

  it("keeps the selected badge separate from frozen host details", () => {
    browserPinSelectionMock.current = "frozen-host";
    extraHostsMock.options = [
      hostScopeOptionFixture({
        hostId: "frozen-host",
        name: "Frozen box",
        isLocalMachine: false,
        isActive: false,
        connectable: true,
        kind: "sandbox",
        sandbox: {
          state: "suspended",
          frozen: true,
          summary: sandboxSummaryFixture({
            hostId: "frozen-host",
            state: "suspended",
            frozen: true,
          }),
          ownerKind: "unknown",
          teamOwned: false,
        },
      }),
    ];
    const items = renderBrowserItems([]);
    const subpage = items[0].subpage;
    if (subpage === null) throw new Error("Expected browser host subpage");
    const hostItems = renderHook(() => subpage.useItems(CTX)).result.current;
    const frozen = hostItems.find((item) => item.label === "Frozen box");
    expect(frozen?.statusBadge).toBe("Selected");
    expect(frozen?.description).toContain("Suspended");
    expect(frozen?.description).toContain("Out of credits");
  });

  it("shows the payer and rate in the palette row and wakes a selected sandbox once", () => {
    const sleeping = teamSleepingBrowserHost();
    extraHostsMock.options = [sleeping];
    const items = renderBrowserItems([]);
    const subpage = items[0].subpage;
    if (subpage === null) throw new Error("Expected browser host subpage");
    const hostItems = renderHook(() => subpage.useItems(CTX)).result.current;
    const sandbox = hostItems.find((item) => item.label === "Alpha sandbox");
    if (sandbox === undefined) throw new Error("Expected the eligible sandbox");
    expect(sandbox.description).toContain(
      "Wakes on selection · $0.12 an hour while awake · uses Alpha's credits",
    );
    expect(sandbox.statusBadge).toBeUndefined();

    act(() => {
      void sandbox.run(CTX);
    });

    expect(wakeSandboxOnPick).toHaveBeenCalledTimes(1);
    expect(wakeSandboxOnPick).toHaveBeenCalledWith(sleeping, null);
    expect(spies.setBrowserPinSelection).toHaveBeenCalledWith(
      "team-browser-sandbox",
    );
  });

  it("does not accept a palette pick after its paid wake terms change", () => {
    const sleeping = teamSleepingBrowserHost();
    extraHostsMock.options = [sleeping];
    const items = renderBrowserItems([]);
    const subpage = items[0].subpage;
    if (subpage === null) throw new Error("Expected browser host subpage");
    const hostItems = renderHook(() => subpage.useItems(CTX)).result.current;
    const sandbox = hostItems.find((item) => item.label === "Alpha sandbox");
    if (sandbox === undefined) throw new Error("Expected the eligible sandbox");
    const sandboxState = sleeping.sandbox;
    if (sandboxState === null || sandboxState.summary === null)
      throw new Error("Expected sandbox pricing");
    extraHostsMock.options = [
      {
        ...sleeping,
        sandbox: {
          ...sandboxState,
          summary: {
            ...sandboxState.summary,
            priceMcPerHour: {
              awakeMc: 150,
              suspendedMc: 4,
              stoppedMc: 2,
            },
          },
        },
      },
    ];

    expect(sandbox.readDisabled?.()).toBe(true);
    act(() => {
      void sandbox.run(CTX);
    });

    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(spies.setBrowserPinSelection).not.toHaveBeenCalled();
  });

  it("blocks bare Enter on a searched paid host and accepts deliberate arrow navigation", async () => {
    const sleeping = teamSleepingBrowserHost();
    extraHostsMock.options = [sleeping];
    const user = userEvent.setup();
    renderOpenPalette("Browser", null);
    await user.click(screen.getByRole("option", { name: /Change host/ }));
    const search = screen.getByRole("combobox", { name: "Search commands" });
    await user.type(search, "Alpha sandbox");
    const option = await screen.findByRole("option", { name: /Alpha sandbox/ });
    expect(option.textContent).toContain("$0.12 an hour while awake");
    expect(option.textContent).toContain("uses Alpha's credits");

    expect(document.activeElement).toBe(search);
    await user.keyboard("{Enter}");
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(spies.setBrowserPinSelection).not.toHaveBeenCalled();

    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");

    expect(wakeSandboxOnPick).toHaveBeenCalledTimes(1);
    expect(spies.setBrowserPinSelection).toHaveBeenCalledWith(
      "team-browser-sandbox",
    );
  });

  it("accepts a deliberate click on a searched paid palette host", async () => {
    const sleeping = teamSleepingBrowserHost();
    extraHostsMock.options = [sleeping];
    const user = userEvent.setup();
    renderOpenPalette("Browser", null);
    await user.click(screen.getByRole("option", { name: /Change host/ }));
    const search = screen.getByRole("combobox", { name: "Search commands" });
    await user.type(search, "Alpha sandbox");
    await user.click(
      await screen.findByRole("option", { name: /Alpha sandbox/ }),
    );

    expect(wakeSandboxOnPick).toHaveBeenCalledTimes(1);
    expect(wakeSandboxOnPick).toHaveBeenCalledWith(sleeping, null);
    expect(spies.setBrowserPinSelection).toHaveBeenCalledWith(
      "team-browser-sandbox",
    );
  });

  it("requires a new palette navigation after paid terms refresh", async () => {
    const sleeping = teamSleepingBrowserHost();
    extraHostsMock.options = [sleeping];
    const user = userEvent.setup();
    const view = renderOpenPalette("Browser", null);
    await user.click(screen.getByRole("option", { name: /Change host/ }));
    const search = screen.getByRole("combobox", { name: "Search commands" });
    await user.type(search, "Alpha sandbox");
    await screen.findByRole("option", { name: /Alpha sandbox/ });
    expect(document.activeElement).toBe(search);
    await user.keyboard("{ArrowDown}");
    const currentSandbox = sleeping.sandbox;
    if (currentSandbox === null || currentSandbox.summary === null)
      throw new Error("Expected the sandbox summary");
    const refreshedSleeping = {
      ...sleeping,
      sandbox: {
        ...currentSandbox,
        summary: {
          ...currentSandbox.summary,
          priceMcPerHour: {
            awakeMc: 150,
            suspendedMc: 4,
            stoppedMc: 2,
          },
        },
      },
    };
    extraHostsMock.options = [refreshedSleeping];
    view.rerender(
      createElement(
        TooltipProvider,
        null,
        createElement(CommandPaletteShell, {
          ctx: CTX,
          RootList: OpenRootList,
        }),
      ),
    );
    const refreshedSearch = screen.getByRole("combobox", {
      name: "Search commands",
    });
    expect(document.activeElement).toBe(refreshedSearch);
    await user.keyboard("{Enter}");

    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(spies.setBrowserPinSelection).not.toHaveBeenCalled();

    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(wakeSandboxOnPick).toHaveBeenCalledTimes(1);
    expect(wakeSandboxOnPick).toHaveBeenCalledWith(refreshedSleeping, null);
    expect(spies.setBrowserPinSelection).toHaveBeenCalledTimes(1);
    expect(spies.setBrowserPinSelection).toHaveBeenCalledWith(
      "team-browser-sandbox",
    );
  });

  it("does not let Enter on an exact disabled Linux row fall through to Linux runner", async () => {
    browserPinSelectionMock.current = "linux-exact";
    extraHostsMock.options = [
      hostScopeOptionFixture({
        hostId: "linux-exact",
        name: "Linux",
        isLocalMachine: false,
        isActive: false,
        connectable: true,
        kind: "sandbox",
        sandbox: {
          state: "suspended",
          frozen: true,
          summary: sandboxSummaryFixture({
            hostId: "linux-exact",
            state: "suspended",
            frozen: true,
          }),
          ownerKind: "user",
          teamOwned: false,
        },
      }),
      hostScopeOptionFixture({
        hostId: "linux-runner",
        name: "Linux runner",
        isLocalMachine: false,
        isActive: false,
        connectable: true,
      }),
    ];
    const user = userEvent.setup();
    renderOpenPalette("Browser", null);
    await user.click(screen.getByRole("option", { name: /Change host/ }));
    const search = screen.getByRole("combobox", { name: "Search commands" });
    await user.type(search, "Linux");
    const linuxRows = await screen.findAllByRole("option", { name: /Linux/ });
    const exact = linuxRows.find((row) =>
      row.textContent.includes("Personal · Sandbox"),
    );
    if (exact === undefined)
      throw new Error("Expected the exact Linux sandbox");
    expect(exact.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen
        .getByRole("option", { name: /Linux runner/ })
        .getAttribute("aria-disabled"),
    ).toBe("false");

    expect(document.activeElement).toBe(search);
    await user.keyboard("{Enter}");

    expect(spies.setBrowserPinSelection).not.toHaveBeenCalled();
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();

    await user.clear(search);
    await user.type(search, "Linux runner");
    const runner = await screen.findByRole("option", { name: /Linux runner/ });
    expect(runner.getAttribute("aria-disabled")).toBe("false");
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(spies.setBrowserPinSelection).toHaveBeenCalledTimes(1);
    expect(spies.setBrowserPinSelection).toHaveBeenCalledWith("linux-runner");
  });

  it("requires deliberate navigation to use Follow task host in the palette", async () => {
    browserPinSelectionMock.current = "browser-host";
    const user = userEvent.setup();
    renderOpenPalette("Browser", null);
    await user.click(screen.getByRole("option", { name: /Change host/ }));
    const search = screen.getByRole("combobox", { name: "Search commands" });
    await user.type(search, "Follow task host");
    await screen.findByRole("option", { name: /Follow task host/ });

    expect(document.activeElement).toBe(search);
    await user.keyboard("{Enter}");
    expect(spies.setBrowserPinSelection).not.toHaveBeenCalled();

    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(spies.setBrowserPinSelection).toHaveBeenCalledWith(null);
  });

  it("lists an already-open tab from the Browser surface's host and opens its session pointer", () => {
    browserHostIdMock.current = "browser-host";
    browserPinSelectionMock.current = "browser-host";
    const items = renderBrowserItems([
      sessionInfo({
        sessionId: "session-open",
        hostId: "browser-host",
        lastActivityAt: 1,
        runtime: { kind: "electron", revision: 0 },
        tabs: [
          tabInfo({
            tabId: "tab-open",
            url: "https://example.com/docs",
            title: "Example docs",
          }),
        ],
      }),
    ]);

    expect(items.map((item) => item.label)).toEqual([
      "Change host",
      "New browser",
      "Example docs",
    ]);
    expect(items[0]).toMatchObject({
      id: "open:browser:host",
      statusBadge: "Browser Mac",
    });
    expect(items[2].statusBadge).toBe("example.com");

    const hostSubpage = items[0].subpage;
    if (hostSubpage === null) throw new Error("expected host subpage");
    const hostItems = renderHook(() => hostSubpage.useItems(CTX)).result
      .current;
    expect(hostItems.map((item) => item.label)).toEqual([
      "Follow task host",
      "Browser Mac",
      "Default Mac",
    ]);
    expect(hostItems.map((item) => item.statusBadge)).toEqual([
      "Default Mac",
      "Selected",
      undefined,
    ]);
    expect(hostItems[1]?.description).toContain("Remote computer");
    runById(hostItems, "open:browser:host:default-host");
    expect(spies.setBrowserPinSelection).toHaveBeenCalledWith("default-host");

    runById(items, "open:browser:browser-session:session-open:tab-open");

    expect(lastTileOpen().ref).toMatchObject({
      type: "browser-session",
      hostId: "browser-host",
      sessionId: "session-open",
      tabId: "tab-open",
    });
  });

  it("progresses from loading to a recoverable unavailable state", () => {
    browserLifecycleMock.current = "connecting";
    browserInventoryReadyMock.current = false;
    const loading = renderBrowserItems([]);
    expect(loading[2]).toMatchObject({
      id: "open:browser:loading",
      label: "Loading open tabs…",
      disabled: true,
    });

    browserLifecycleMock.current = "failed";
    const failed = renderBrowserItems([]);
    expect(failed[2]).toMatchObject({
      id: "open:browser:retry",
      label: "Retry loading open tabs",
      statusBadge: "Unavailable",
    });
    runById(failed, "open:browser:retry");
    expect(spies.retryBrowserSessions).toHaveBeenCalledOnce();
  });

  it.each([
    {
      name: "New browser",
      id: "open:browser:new",
      lifecycle: "live" as const,
      inventoryReady: true,
      query: null,
      kind: "open" as const,
      dropsLease: true,
    },
    {
      name: "pasted URL",
      id: "open:browser:url",
      lifecycle: "live" as const,
      inventoryReady: true,
      query: "https://example.com/pool-stale",
      kind: "open" as const,
      dropsLease: false,
    },
    {
      name: "failed inventory Retry",
      id: "open:browser:retry",
      lifecycle: "failed" as const,
      inventoryReady: false,
      query: null,
      kind: "retry" as const,
      dropsLease: true,
    },
  ])(
    "rechecks a retained $name callback after its host stops serving",
    ({ id, lifecycle, inventoryReady, query, kind, dropsLease }) => {
      browserPinSelectionMock.current = "browser-host";
      browserLifecycleMock.current = lifecycle;
      browserInventoryReadyMock.current = inventoryReady;
      const authority = mountTestSelectionAuthority({
        hosts: [
          {
            hostId: "browser-host",
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
        ],
        readyComputers: ["browser-host"],
      });
      authority.goCold("browser-host");
      authority.connectComputer("browser-host");

      const items =
        query === null
          ? renderBrowserItems([])
          : renderBrowserItemsWithQuery([], query);
      const action = items.find((item) => item.id === id);
      if (action === undefined) throw new Error(`Expected ${id}`);
      expect(action.disabled).not.toBe(true);
      const retainedRun = action.run;
      if (kind === "open") {
        spies.openBrowserTab.mockReturnValueOnce(new Promise(() => undefined));
      }

      if (dropsLease) {
        act(() => {
          authority.goCold("browser-host");
        });
      }
      browserLifecycleMock.current = "closed";
      browserInventoryReadyMock.current = false;
      act(() => {
        void retainedRun(CTX);
      });

      if (kind === "open") {
        expect(spies.openBrowserTab).not.toHaveBeenCalled();
      } else {
        expect(spies.retryBrowserSessions).not.toHaveBeenCalled();
      }
    },
  );

  it("names the host update, with nothing to retry, when the host has no browsers", () => {
    browserLifecycleMock.current = "unsupported";
    browserInventoryReadyMock.current = false;
    const items = renderBrowserItems([]);
    expect(items.map((item) => item.id)).toEqual([
      "open:browser:host",
      "open:browser:new",
      "open:browser:unsupported",
    ]);
    expect(items[2]).toMatchObject({
      label: BROWSERS_UNSUPPORTED_MESSAGE,
      disabled: true,
    });
  });

  it("opens New browser through the host and places its session pointer", async () => {
    spies.openBrowserTab.mockResolvedValueOnce({
      sessionId: "session-new",
      tabId: "tab-new",
    });
    const items = renderBrowserItems([]);
    expect(items).toHaveLength(3);
    expect(items[1].id).toBe("open:browser:new");
    expect(items[1].label).toBe("New browser");
    expect(items[2]).toMatchObject({
      id: "open:browser:empty",
      label: "No open tabs",
      disabled: true,
    });

    act(() => runById(items, "open:browser:new"));

    expect(spies.openBrowserTab).toHaveBeenCalledWith(
      null,
      DEFAULT_BROWSER_TILE_URL,
    );
    await waitFor(() => {
      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledOnce();
    });
    const opened = lastTileOpen();
    expect(opened.groupId).toBe("group-1");
    expect(opened.tabId).toBe("tab-1");
    expect(opened.ref).toMatchObject({
      type: "browser-session",
      hostId: "default-host",
      sessionId: "session-new",
      tabId: "tab-new",
      viewportPreset: DEFAULT_BROWSER_VIEWPORT_PRESET,
    });
  });

  it("offers to open a pasted http(s) URL as a new tab, keyed by the URL", async () => {
    spies.openBrowserTab.mockResolvedValueOnce({
      sessionId: "session-url",
      tabId: "tab-url",
    });
    const items = renderBrowserItemsWithQuery(
      [],
      "  https://example.com/docs?q=1  ",
    );
    expect(items.map((item) => item.id)).toEqual([
      "open:browser:host",
      "open:browser:new",
      "open:browser:url",
      "open:browser:empty",
    ]);
    expect(items[2]).toMatchObject({
      label: "Open https://example.com/docs?q=1",
      statusBadge: "New tab",
    });
    // The typed text is a keyword so cmdk keeps the row while the query IS
    // the URL (and the root deep view surfaces it without drilling in).
    expect(items[2].keywords).toContain("https://example.com/docs?q=1");

    act(() => runById(items, "open:browser:url"));

    expect(spies.openBrowserTab).toHaveBeenCalledWith(
      null,
      "https://example.com/docs?q=1",
    );
    await waitFor(() => {
      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledOnce();
    });
    expect(lastTileOpen().ref).toMatchObject({
      type: "browser-session",
      hostId: "default-host",
      sessionId: "session-url",
      tabId: "tab-url",
    });
  });

  describe("a pasted URL carrying a sign-in", () => {
    const CREDENTIALED = "https://alice:token@example.com/private";

    function remoteEntry(kind: "personal" | "sandbox"): HostDirectoryEntry {
      const item: HostListItem = {
        hostId: "default-host",
        displayName: "Default Mac",
        platform: "linux",
        kind,
        publicKey: "pk",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatePolicy: "manual",
        status: {
          connectivity: "connectable",
          viewerReachability: "ok",
          clientCloud: "ok",
          updateState: "current",
          appVersion: "1.5.0",
          lastSeenAt: null,
        },
        ...(kind === "sandbox"
          ? {
              sandboxState: "awake" as const,
              sandboxFrozen: false,
              profile: "agent" as const,
            }
          : {}),
      };
      return hostListItemToDirectoryEntry(item, "wss://relay.example.test");
    }

    it.each(["personal", "sandbox"] as const)(
      "opens the sign-in URL on a %s host",
      async (kind) => {
        hostEntryOverride.current = remoteEntry(kind);
        spies.openBrowserTab.mockResolvedValueOnce({
          sessionId: "session-url",
          tabId: "tab-url",
        });
        const items = renderBrowserItemsWithQuery([], CREDENTIALED);
        act(() => runById(items, "open:browser:url"));
        expect(spies.openBrowserTab).toHaveBeenCalledWith(null, CREDENTIALED);
        await waitFor(() =>
          expect(spies.openTileIntoTargetGroup).toHaveBeenCalledOnce(),
        );
      },
    );
  });

  it("does not grow a URL row for a query without an explicit http(s) scheme", () => {
    for (const query of [
      "",
      "example.com",
      "foo.ts",
      "localhost:3000",
      "ftp://x",
    ]) {
      const items = renderBrowserItemsWithQuery([], query);
      expect(items.map((item) => item.id)).not.toContain("open:browser:url");
    }
  });

  it("routes listing and New browser through the task's sole remote host with no pin, and labels the follow item for it", async () => {
    // No explicit pin (`browserPinSelectionMock` stays null) and the app's
    // own active host stays "default-host" - only the task's agents name
    // "browser-host", so this is the derived default this feature adds, not
    // the app-wide effective host winning by coincidence.
    activeEpicProjectionMock.current = soleHostProjection("browser-host");
    spies.openBrowserTab.mockResolvedValueOnce({
      sessionId: "session-task",
      tabId: "tab-task",
    });
    const items = renderBrowserItems([]);

    expect(items[0]).toMatchObject({
      id: "open:browser:host",
      statusBadge: "Browser Mac",
    });

    const hostSubpage = items[0].subpage;
    if (hostSubpage === null) throw new Error("expected host subpage");
    const hostItems = renderHook(() => hostSubpage.useItems(CTX)).result
      .current;
    expect(hostItems.map((item) => item.label)).toEqual([
      "Follow task host",
      "Browser Mac",
      "Default Mac",
    ]);
    expect(hostItems.map((item) => item.statusBadge)).toEqual([
      "Selected · Browser Mac",
      undefined,
      undefined,
    ]);

    act(() => runById(items, "open:browser:new"));
    expect(spies.openBrowserTab).toHaveBeenCalledWith(
      null,
      DEFAULT_BROWSER_TILE_URL,
    );
    await waitFor(() => {
      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledOnce();
    });
    expect(lastTileOpen().ref).toMatchObject({
      type: "browser-session",
      hostId: "browser-host",
      sessionId: "session-task",
      tabId: "tab-task",
    });
  });
});

describe("Artifacts opener sub-page", () => {
  it("lists the nested artifact tree with status metadata and opens a node", () => {
    const items = renderItems(useArtifactsOpenerItems);
    expect(items.map((i) => i.id)).toEqual([
      "open:artifacts:s1",
      "open:artifacts:t1",
    ]);
    expect(items[0].artifactTreeRow).toMatchObject({
      depth: 0,
      ancestorIds: [],
      hasChildren: true,
      kind: "spec",
      status: null,
    });
    expect(items[1].artifactTreeRow).toMatchObject({
      depth: 1,
      ancestorIds: ["s1"],
      hasChildren: false,
      kind: "ticket",
      status: 1,
    });
    runById(items, "open:artifacts:s1");
    const opened = lastTileOpen();
    expect(opened.groupId).toBe("group-1");
    expect(opened.ref.id).toBe("s1");
    expect(opened.ref.type).toBe("spec");
    expect(opened.navigateNestedFocus).toBe(navigateNestedFocusSpy);
  });
});
