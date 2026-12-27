import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import {
  chatProjection,
  coolAllEpics,
  holdChatRecordRefs,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { commitWithoutNavigation } from "@/lib/canvas/tile-open/open-tile";
import { openTileIntoTargetGroup } from "@/lib/commands/actions/open-into-target";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createAppQueryClient, queryClient } from "@/lib/query-client";
import {
  cloudChatListQueryKey,
  cloudChatViewerIdSnapshot,
} from "@/lib/chats/cloud-chat-list-cache";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import { useNoteChatTabReading } from "@/stores/chats/chat-tab-reading";
import {
  cacheCloudChatList,
  cachePublicationTargets,
  holdPublicationLookup,
  signInViewer,
} from "@/lib/chats/__tests__/publication-lookup-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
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
import { OpenerRowsProvider } from "@/components/command-palette/opener-rows";
import {
  OpenerRootSearchView,
  OpenerRootView,
} from "@/components/command-palette/palette-cmdk";
import { Command, CommandList } from "@/components/ui/command";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  OPENER_ROOT_GROUPS,
  openSource,
} from "@/lib/commands/sources/open.source";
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
import {
  forgetListedSandboxStates,
  recordListedSandboxStates,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { offlineSandboxHost } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  sandboxHostEntryFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  wakeSandboxOnPick,
  wakeSandboxOnPickWithOutcome,
} from "@/lib/sandboxes/sandbox-wake";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import type { OpenTileIntoTargetGroupArgs } from "@/lib/commands/actions/open-into-target";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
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
  openBrowserTabOnWindow: vi.fn<BrowserSessionsState["openTabOnWindow"]>(),
  retryBrowserSessions: vi.fn(),
  retryTerminalBindings: vi.fn(),
  setBrowserPinSelection: vi.fn(),
  setTerminalPinSelection: vi.fn(),
  retryBrowserHosts: vi.fn(),
}));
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
const browserAcceptanceMock = vi.hoisted<{
  current: BrowserSessionsState["remoteDesktopAcceptance"];
}>(() => ({ current: null }));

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
    remoteDesktopAcceptance: browserAcceptanceMock.current,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: (sessionId, tabId, url, desktopWindowId) =>
      spies.openBrowserTabOnWindow(sessionId, tabId, url, desktopWindowId),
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
    parentKind: parentId === null ? "none" : "chat",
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
    allIds: ["c1", "c2", "c:colon"],
    byId: {
      // Lives on a different host than the active one ("default-host") -
      // should carry a host badge.
      c1: chat("c1", "Chat One", "chat-host", null),
      // A worker: listed on neither page.
      c2: chat("c2", "Chat Two", "default-host", "c1"),
      // Lives on the active host - no badge.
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
const activityMock = vi.hoisted<{
  current: {
    working: ReadonlySet<string>;
    turn: ReadonlySet<string>;
  };
}>(() => ({
  current: { working: new Set(), turn: new Set() },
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
// Whether the build has a pool, where a chat's copy is read on its own tile.
const directoryRowsMock = vi.hoisted<{
  current: Record<string, HostDirectoryEntry>;
}>(() => ({ current: {} }));
/** Off, the build has no pool, as most of this suite runs. */
const poolMock = vi.hoisted((): { built: boolean; sessions: Set<string> } => ({
  built: false,
  sessions: new Set(),
}));
vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote")
    >()),
    hasReadyRemoteSession: (hostId: string) => poolMock.sessions.has(hostId),
  }),
);
vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const { poolEntry } =
      await import("@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures");
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        poolMock.built
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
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
  readonly parentChatId?: string | null;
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
    parentChatId: args.parentChatId ?? null,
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
  useActiveEpicArtifactsAwaitIndex: () => false,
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
  }) =>
    args.client?.mockHostId === "terminal-host"
      ? terminalBindingsMock.remote
      : terminalBindingsMock.active,
}));
// terminals-subpage reads the host client (passed to the mocked useTerminalList
// below); stub it so the hook does not require a <HostRuntimeProvider>.
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({
    directory: {
      refresh: spies.refreshHostDirectory,
      onChange: () => ({ dispose() {} }),
      getLocalHostId: () => null,
      findById: (hostId: string) => directoryRowsMock.current[hostId] ?? null,
      hasConcludedDiscovery: () => true,
      awaitsFirstListing: () => false,
      hasFailedDiscovery: () => false,
    },
  }),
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

function renderOpenPalette(category: "Terminals" | "Browser") {
  useCommandPaletteStore.setState({
    open: true,
    query: "",
    pinnedIds: [],
    recentIds: [],
  });
  const view = render(
    createElement(
      TooltipProvider,
      null,
      createElement(CommandPaletteShell, { ctx: CTX, RootList: OpenRootList }),
    ),
  );
  fireEvent.click(screen.getByText(category, { exact: true }));
  return view;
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
  it("renders the Threads opener category with the thread spool glyph", () => {
    useCommandPaletteStore.setState({
      open: true,
      query: "",
      pinnedIds: [],
      recentIds: [],
    });
    render(
      createElement(
        TooltipProvider,
        null,
        createElement(CommandPaletteShell, {
          ctx: CTX,
          RootList: OpenRootList,
        }),
      ),
    );
    const threads = screen.getByRole("option", { name: "Threads" });
    expect(threads.querySelector(".lucide-thread-spool")).not.toBeNull();
  });

  it("ignores click and Enter on Create new terminal with no ready or wakeable owner", () => {
    extraHostsMock.options = [];
    setColdPool();
    renderOpenPalette("Terminals");

    pressDisabledPaletteOption("Create new terminal", "Create new terminal");
    expect(
      screen.queryByPlaceholderText("Create terminal in folder"),
    ).toBeNull();
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
  });

  it("ignores click and Enter on the terminal folder Retry after the owner disappears", () => {
    terminalBindingsMock.active.isError = true;
    const authority = mountDefaultComputer();
    renderOpenPalette("Terminals");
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
      renderOpenPalette("Browser");

      pressDisabledPaletteOption(label, query);
      expect(spies.openBrowserTab).not.toHaveBeenCalled();
      expect(spies.retryBrowserSessions).not.toHaveBeenCalled();
      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    },
  );
});

function renderItems(
  hook: (ctx: CommandContext) => ReadonlyArray<CommandItem>,
): ReadonlyArray<CommandItem> {
  const queryClient = createAppQueryClient();
  return renderHook<ReadonlyArray<CommandItem>, unknown>(() => hook(CTX), {
    wrapper: ({ children }) =>
      createElement(QueryClientProvider, { client: queryClient }, children),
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
  spies.openBrowserTabOnWindow.mockReset();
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
  };
  directoryRowsMock.current = {};
  poolMock.built = false;
  poolMock.sessions = new Set();
  forgetListedSandboxStates();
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
  browserAcceptanceMock.current = null;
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

/**
 * Runs the Bots row `itemId` with `held` open behind another tab, hands what it
 * asks to the real canvas, and gives the task's tiles after.
 */
function pressBotRowWithOpen(input: {
  readonly itemId: string;
  readonly chatId: string;
  readonly held: EpicCanvasTileRef | null;
}) {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId("tab-1", "epic-1", "Task");
  if (input.held !== null) store.openTileInTab("tab-1", input.held);
  store.openTileInTab("tab-1", {
    id: "front",
    instanceId: "front-tab",
    type: "chat",
    name: "In front",
    hostId: "default-host",
  });
  runById(renderItems(useBotsOpenerItems), input.itemId);
  const [pane] = collectPanes(
    useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.root ?? null,
  );
  openTileIntoTargetGroup({
    ...lastTileOpen(),
    groupId: pane.id,
    navigateNestedFocus: commitWithoutNavigation,
  });
  const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-1"];
  const [after] = collectPanes(canvas?.root ?? null);
  const tiles = canvas?.tilesByInstanceId ?? {};
  return {
    front: tiles[after.activeTabId ?? ""],
    theirs: input.held === null ? undefined : tiles[input.held.instanceId],
    liveAtAddress: Object.values(tiles).filter(
      (tile) => tile?.type === "chat" && tile.id === input.chatId,
    ),
  };
}

describe("a Bots row pressed before the second id is known", () => {
  /** B's tab is at the row's address, and the lookup is out. */
  function paneWithAnotherOwnersTab() {
    onTestFinished(() => {
      spies.openTileIntoTargetGroup.mockReset();
      queryClient.clear();
      coolAllEpics();
      useAuthStore.setState(useAuthStore.getInitialState(), true);
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });
    signInViewer("user-test");
    const row = chatProjection("c:colon", {
      userId: "user-test",
      hostId: "default-host",
    });
    warmEpicAtHost("epic-1", [row], "default-host");
    holdChatRecordRefs("epic-1", "c:colon", "default-host", ["user-test"]);
    const lookup = holdPublicationLookup("epic-1", "default-host");
    activeEpicProjectionMock.current = {
      ...FAKE_PROJECTION,
      chats: {
        ...FAKE_PROJECTION.chats,
        byId: {
          ...FAKE_PROJECTION.chats.byId,
          "c:colon": {
            ...FAKE_PROJECTION.chats.byId["c:colon"],
            userId: "user-test",
            hostId: "default-host",
          },
        },
      },
    };
    // The first id in the cloud is the chat of the viewer's other computer.
    cloudChatsMock.current = [
      ["c:colon", "chat-host"],
      ["c:colon-carried-on", "default-host"],
    ].map(([chatId, ownerHostId]) =>
      cloudChat({
        chatId,
        ownerHostId,
        ownerUserId: "user-test",
        title: null,
        publishedAt: 1,
      }),
    );
    cacheCloudChatList({
      hostId: "default-host",
      epicId: "epic-1",
      viewerUserId: "user-test",
      chats: cloudChatsMock.current,
    });
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId("tab-1", "epic-1", "Task");
    store.openTileInTab("tab-1", {
      id: "c:colon",
      instanceId: "their-tab",
      type: "chat",
      name: "Another owner's",
      hostId: "default-host",
      ownerUserId: "someone-else",
    });
    const tiles = () =>
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId["tab-1"]
          ?.tilesByInstanceId ?? {},
      );
    const [pane] = collectPanes(
      useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.root ?? null,
    );
    spies.openTileIntoTargetGroup.mockImplementation((args) => {
      openTileIntoTargetGroup({
        ...args,
        groupId: pane.id,
        navigateNestedFocus: commitWithoutNavigation,
      });
    });
    const rowsOf = (
      useItems: (ctx: CommandContext) => ReadonlyArray<CommandItem>,
    ) =>
      renderHook(() => useItems(CTX), {
        wrapper: ({ children }) =>
          createElement(QueryClientProvider, { client: queryClient }, children),
      }).result.current;
    const items = rowsOf(useBotsOpenerItems);
    const artifactRows = rowsOf(useArtifactsOpenerItems);
    return {
      pressArtifact: () =>
        act(async () => {
          runById(artifactRows, "open:artifacts:s1");
          await Promise.resolve();
        }),
      press: () =>
        act(async () => {
          runById(items, "open:chats:c:colon");
          await Promise.resolve();
        }),
      answer: () =>
        act(async () => {
          lookup.answer([
            { chatId: "c:colon", publicationChatId: "c:colon-carried-on" },
          ]);
          await Promise.resolve();
        }),
      asked: lookup.asked,
      tiles,
      theirs: tiles()[0],
      front: () => {
        const [after] = collectPanes(
          useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.root ?? null,
        );
        return useEpicCanvasStore.getState().canvasByTabId["tab-1"]
          ?.tilesByInstanceId[after.activeTabId ?? ""];
      },
    };
  }

  const COPY = {
    type: "published-chat",
    chatId: "c:colon-carried-on",
    ownerUserId: "user-test",
    ownerHostId: "default-host",
  };

  it("opens nothing until the answer, then the copy under the second id", async () => {
    const pane = paneWithAnotherOwnersTab();

    await pane.press();

    expect(pane.tiles()).toEqual([pane.theirs]);
    await waitFor(() => {
      expect(pane.asked()).toBeGreaterThan(0);
    });

    await pane.answer();

    await waitFor(() => {
      expect(pane.front()).toMatchObject(COPY);
    });
    expect(pane.tiles()).toHaveLength(2);
    expect(pane.tiles()[0]).toBe(pane.theirs);
  });

  it("opens one copy for two presses made before the answer", async () => {
    const pane = paneWithAnotherOwnersTab();

    await pane.press();
    await pane.press();

    expect(pane.tiles()).toEqual([pane.theirs]);

    await pane.answer();

    await waitFor(() => {
      expect(pane.front()).toMatchObject(COPY);
    });
    expect(pane.tiles()).toHaveLength(2);
  });

  /** Lets whatever the answer sets off run. */
  async function answerAndSettle(pane: {
    readonly answer: () => Promise<void>;
  }): Promise<void> {
    await pane.answer();
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    await act(() => new Promise<void>((done) => setTimeout(done, 0)));
  }

  it("leaves an artifact opened before the answer in front, with no copy", async () => {
    const pane = paneWithAnotherOwnersTab();
    await pane.press();

    await pane.pressArtifact();
    await answerAndSettle(pane);

    expect(pane.asked()).toBe(1);
    expect(pane.front()).toMatchObject({ type: "spec", id: "s1" });
    expect(pane.tiles()).toHaveLength(2);
  });

  it("opens nothing once the header tab is closed before the answer", async () => {
    const pane = paneWithAnotherOwnersTab();
    await pane.press();

    act(() => useEpicCanvasStore.getState().closeTab("tab-1"));
    await answerAndSettle(pane);

    expect(pane.asked()).toBe(1);
    expect(pane.tiles()).toEqual([pane.theirs]);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
  });
});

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
    };
    const items = renderItems(useBotsOpenerItems);
    expect(chatMeta(items, "open:chats:c1").activity).toBe("turn");
    expect(chatMeta(items, "open:chats:c:colon").activity).toBe("background");
  });

  it("labels a teammate's bot by collaborator name, never a raw id or an email address", () => {
    collaboratorsMock.current = [
      { userId: "collab-named", displayName: "Casey Rivers" },
      { userId: "collab-unnamed", displayName: "collab-unnamed" },
      { userId: "collab-address", displayName: "someone@example.com" },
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
        localChat("address", {
          createdAt: 6,
          userId: "collab-address",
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
    expect(chatMeta(items, "open:chats:address").ownerLabel).toBe("Teammate");
    for (const item of items) {
      expect(item.keywords.join(" ")).not.toMatch(
        /collab-|env_team|someone@example\.com/,
      );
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

    it("says it is loading until the chat record list answers", () => {
      activeEpicProjectionMock.current = {
        ...EMPTY_PROJECTION,
        snapshotLoaded: true,
        chatRecordListAuthoritative: false,
        chatRecordListFailed: false,
      };
      expect(notice(renderItems(useBotsOpenerItems)).statusNotice).toBe(
        "loading",
      );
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

  it("badges a thread started on another host, and one on a blank-label host as the host", () => {
    activeEpicProjectionMock.current = projectionOf(
      [
        localChat("host-bot", {}),
        localChat("far-thread", {
          chatKind: "thread",
          threadOf: "host-bot",
          hostId: "chat-host",
        }),
        localChat("unnamed-host-thread", {
          chatKind: "thread",
          threadOf: "host-bot",
          hostId: "blank-label-host",
        }),
      ],
      EMPTY_PROJECTION.artifacts,
    );
    const items = renderItems(useThreadsOpenerItems);
    expect(itemOf(items, "open:chats:far-thread").hostBadge).toBe("Other Mac");
    expect(itemOf(items, "open:chats:unnamed-host-thread").hostBadge).toBe(
      "the host",
    );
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

describe("Bots and Threads opener rows by kind and source", () => {
  it("lists a worker, an artifact's chat and a chat of no stated kind on neither page", () => {
    activeEpicProjectionMock.current = projectionOf(
      [
        localChat("host-bot", { title: "Host bot" }),
        localChat("host-thread", { chatKind: "thread", threadOf: "host-bot" }),
        localChat("worker", { parentId: "host-bot" }),
        localChat("artifact-chat", { parentId: "s1", parentKind: "artifact" }),
      ],
      FAKE_PROJECTION.artifacts,
    );
    cloudChatsMock.current = [
      cloudChat({
        chatId: "their-worker",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: "Their worker",
        publishedAt: 1,
        chatKind: "agent",
      }),
      cloudChat({
        chatId: "legacy-under-unknown",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: "Their older chat",
        publishedAt: 1,
        parentChatId: "parent-not-held",
      }),
    ];
    expect(idsOf(renderItems(useBotsOpenerItems))).toEqual([
      "open:chats:new",
      "open:chats:host-bot",
    ]);
    expect(idsOf(renderItems(useThreadsOpenerItems))).toEqual([
      "open:chats:host-thread",
    ]);
  });

  it("finds a bot by title in the opener's root search, and no row for a worker's title", () => {
    activeEpicProjectionMock.current = projectionOf(
      [
        localChat("host-bot", { title: "Maple" }),
        localChat("worker", { title: "Quillfeather", parentId: "host-bot" }),
      ],
      EMPTY_PROJECTION.artifacts,
    );
    const items = openSource
      .getItems(CTX)
      .filter((item) => OPENER_ROOT_GROUPS[0].itemIds.includes(item.id));
    const searchRoot = (query: string) =>
      createElement(
        TooltipProvider,
        null,
        createElement(
          Command,
          { shouldFilter: false },
          createElement(
            CommandList,
            null,
            createElement(
              OpenerRowsProvider,
              { value: { rankQuery: query, rowsChanged: () => undefined } },
              createElement(OpenerRootSearchView, {
                items,
                ctx: CTX,
                onSelect: () => undefined,
              }),
            ),
          ),
        ),
      );
    const { rerender } = render(searchRoot("Maple"));
    expect(screen.getByRole("option", { name: "Bots → Maple" })).not.toBeNull();

    rerender(searchRoot("Quillfeather"));
    expect(screen.queryAllByRole("option")).toEqual([]);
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
    ];
    const id = (chatId: string) => `open:chats:cloud:user-test:${chatId}`;
    expect(
      itemOf(renderItems(useBotsOpenerItems), id("remote-bot")).label,
    ).toBe("New bot");
    expect(
      itemOf(renderItems(useThreadsOpenerItems), id("remote-thread")).label,
    ).toBe("New thread");
  });

  it("lists the cloud's chats that fold into no local chat, and opens a reachable owner's chat live", () => {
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
        chatId: "remote",
        ownerUserId: "user-test",
        ownerHostId: "chat-host",
        title: "Remote bot",
        chatKind: "bot",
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
    ];
    const items = renderItems(useBotsOpenerItems);
    const remote = "open:chats:cloud:user-test:remote";
    expect(idsOf(items)).toContain(remote);
    expect(idsOf(items).filter((id) => id.endsWith(":c1"))).toEqual([
      "open:chats:c1",
    ]);
    expect(itemOf(items, remote).hostBadge).toBe("Other Mac");

    runById(items, remote);
    const opened = lastTileOpen();
    expect(opened.groupId).toBe("group-1");
    expect(opened.ref).toMatchObject({
      id: "remote",
      type: "chat",
      hostId: "chat-host",
    });
  });

  it.each([
    {
      row: "a recorded bot's",
      itemId: "open:chats:c:colon",
      chatId: "c:colon",
      hostId: "default-host",
      recordOwners: [],
    },
    {
      row: "a twice-recorded bot's",
      itemId: "open:chats:c:colon",
      chatId: "c:colon",
      hostId: "default-host",
      recordOwners: ["user-test", "someone-else"],
    },
    {
      row: "a cloud bot's",
      itemId: "open:chats:cloud:user-test:older-remote",
      chatId: "older-remote",
      hostId: "chat-host",
      recordOwners: [],
    },
  ])(
    "opens $row row as its copy beside another owner's tab, and live without one",
    ({ itemId, chatId, hostId, recordOwners }) => {
      onTestFinished(() => {
        coolAllEpics();
        useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      });
      warmEpicAtHost(
        "epic-1",
        [
          chatProjection("c:colon", {
            userId: "user-test",
            hostId: "default-host",
          }),
        ],
        "session-host",
      );
      holdChatRecordRefs("epic-1", chatId, hostId, recordOwners);
      // The row names the owner the session lists for the chat.
      activeEpicProjectionMock.current = {
        ...FAKE_PROJECTION,
        chats: {
          ...FAKE_PROJECTION.chats,
          byId: {
            ...FAKE_PROJECTION.chats.byId,
            "c:colon": {
              ...FAKE_PROJECTION.chats.byId["c:colon"],
              userId: "user-test",
            },
          },
        },
      };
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
          chatKind: "bot",
          publishedAt: 10,
        }),
      ];
      const theirs: EpicCanvasTileRef = {
        id: chatId,
        instanceId: "their-tab",
        type: "chat",
        name: "Another owner's",
        hostId,
        ownerUserId: "someone-else",
      };
      const press = (held: EpicCanvasTileRef | null) =>
        pressBotRowWithOpen({ itemId, chatId, held });

      const beside = press(theirs);

      expect(beside.front).toMatchObject({
        type: "published-chat",
        chatId,
        ownerUserId: "user-test",
        ownerHostId: hostId,
        hostId: "session-host",
      });
      expect(beside.theirs).toEqual(theirs);
      expect(beside.liveAtAddress).toEqual([theirs]);
      expect(press(null).front).toMatchObject({
        type: "chat",
        id: chatId,
        hostId,
      });
    },
  );

  it.each([
    {
      chat: "the viewer's chat on the computer serving the task",
      hostId: "default-host",
      userId: "user-test",
      publishedUnder: "c:colon-carried-on",
    },
    {
      chat: "the viewer's chat on another computer",
      hostId: "chat-host",
      userId: "user-test",
      publishedUnder: "c:colon",
    },
    {
      chat: "another person's chat",
      hostId: "default-host",
      userId: "teammate",
      publishedUnder: "c:colon",
    },
  ])(
    "opens the copy of $chat, carried on under a second id, as $publishedUnder",
    ({ hostId, userId, publishedUnder }) => {
      onTestFinished(() => {
        queryClient.clear();
        coolAllEpics();
        useAuthStore.setState(useAuthStore.getInitialState(), true);
        useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      });
      signInViewer("user-test");
      const row = chatProjection("c:colon", { userId, hostId });
      warmEpicAtHost("epic-1", [row], "session-host");
      activeEpicProjectionMock.current = {
        ...FAKE_PROJECTION,
        chats: {
          ...FAKE_PROJECTION.chats,
          byId: {
            ...FAKE_PROJECTION.chats.byId,
            "c:colon": {
              ...FAKE_PROJECTION.chats.byId["c:colon"],
              userId,
              hostId,
              ownedByViewer: userId === "user-test",
            },
          },
        },
      };
      cachePublicationTargets({
        hostId: "default-host",
        epicId: "epic-1",
        chatIds: ["c:colon"],
        viewerUserId: "user-test",
        redirected: [
          { chatId: "c:colon", publicationChatId: "c:colon-carried-on" },
        ],
      });
      const theirs: EpicCanvasTileRef = {
        id: "c:colon",
        instanceId: "their-tab",
        type: "chat",
        name: "Another owner's",
        hostId,
        ownerUserId: "someone-else",
      };

      const after = pressBotRowWithOpen({
        itemId: "open:chats:c:colon",
        chatId: "c:colon",
        held: theirs,
      });

      expect(after.front).toMatchObject({
        type: "published-chat",
        chatId: publishedUnder,
        ownerUserId: userId,
        ownerHostId: hostId,
      });
      expect(after.theirs).toEqual(theirs);
    },
  );

  it.each(
    [
      {
        row: "a recorded bot's",
        itemId: "open:chats:c:colon",
        chatId: "c:colon",
        hostId: "default-host",
      },
      {
        row: "a cloud bot's",
        itemId: "open:chats:cloud:user-test:older-remote",
        chatId: "older-remote",
        hostId: "chat-host",
      },
    ].flatMap((target) => [
      { ...target, headSha256: "a".repeat(64), opened: "published-chat" },
      { ...target, headSha256: null, opened: "chat" },
    ]),
  )(
    "opens $row row as a new $opened tab beside unreadable ones while its computer refuses the task",
    ({ itemId, chatId, hostId, headSha256, opened }) => {
      onTestFinished(() => {
        resetHostOlderThanDataRefusalsForTests();
        queryClient.clear();
        coolAllEpics();
        useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      });
      warmEpicAtHost(
        "epic-1",
        [
          chatProjection("c:colon", {
            userId: "user-test",
            hostId: "default-host",
          }),
        ],
        "session-host",
      );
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
      const listed: CloudChatSummaryV13 = {
        ...cloudChat({
          chatId,
          ownerUserId: "user-test",
          ownerHostId: hostId,
          title: null,
          chatKind: "bot",
          publishedAt: 10,
        }),
        headSha256,
      };
      cloudChatsMock.current = [listed];
      queryClient.setQueryData(
        cloudChatListQueryKey({
          hostId: "session-host",
          viewerUserId: cloudChatViewerIdSnapshot(),
          taskId: "epic-1",
        }),
        { chats: [listed] },
      );
      const live: EpicCanvasTileRef = {
        id: chatId,
        instanceId: "live-tab",
        type: "chat",
        name: "Held live",
        hostId,
        ownerUserId: "user-test",
      };
      const copy = makePublishedChatTileRef({
        taskId: "epic-1",
        chatId,
        ownerUserId: "user-test",
        ownerHostId: hostId,
        name: "Held copy",
        hostId: "session-host",
      });
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId("tab-1", "epic-1", "Task");
      store.openTileInTab("tab-1", copy);
      store.openTileInTab("tab-1", live);
      for (const tab of [copy, live]) {
        renderHook(() => useNoteChatTabReading(tab.instanceId, "unreadable"));
      }
      recordHostOlderThanDataRefusal({
        hostId,
        epicId: "epic-1",
        hostVersion: null,
        now: 1,
      });

      runById(renderItems(useBotsOpenerItems), itemId);
      const [pane] = collectPanes(
        useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.root ?? null,
      );
      openTileIntoTargetGroup({
        ...lastTileOpen(),
        groupId: pane.id,
        navigateNestedFocus: commitWithoutNavigation,
      });

      const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-1"];
      const [after] = collectPanes(canvas?.root ?? null);
      expect(
        after.tabInstanceIds.map((id) => canvas?.tilesByInstanceId[id]),
      ).toMatchObject([
        { instanceId: copy.instanceId },
        { instanceId: live.instanceId },
        { type: opened },
      ]);
    },
  );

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
    poolMock.built = true;
    directoryRowsMock.current[owner.hostId] = owner;
    cloudChatsMock.current = [
      {
        ...cloudChat({
          chatId: "creator-sandbox-chat",
          ownerUserId: "env_team",
          creatorUserId: "user-test",
          ownerHostId: owner.hostId,
          title: "Creator chat",
          chatKind: "bot",
          publishedAt: 10,
        }),
        headSha256: "head-creator",
      },
    ];
    const items = renderItems(useBotsOpenerItems);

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

  it.each([
    { cloud: "with", sessions: [POOL_HOST_ID] },
    { cloud: "without", sessions: [] },
  ])(
    "opens a sandbox's chat in the chat tile just after a wake, $cloud a cloud connection",
    ({ sessions }) => {
      const owner = offlineSandboxHost("own-sandbox");
      directoryRowsMock.current[owner.hostId] = owner;
      poolMock.built = true;
      poolMock.sessions = new Set(sessions);
      recordListedSandboxStates([
        sandboxSummaryFixture({ hostId: owner.hostId, state: "awake" }),
      ]);
      cloudChatsMock.current = [
        {
          ...cloudChat({
            chatId: "woken-chat",
            ownerUserId: "user-test",
            ownerHostId: owner.hostId,
            title: "Woken chat",
            chatKind: "bot",
            publishedAt: 10,
          }),
          headSha256: "a".repeat(64),
        },
      ];
      const items = renderItems(useBotsOpenerItems);

      runById(items, "open:chats:cloud:user-test:woken-chat");

      expect(lastTileOpen().ref).toMatchObject({
        id: "woken-chat",
        type: "chat",
        hostId: owner.hostId,
        ownerUserId: "user-test",
      });
    },
  );

  // The live tile's own published-copy fallback recovers the owner from a
  // same-host projection row, and a cloud-only chat has none - so the leaf
  // itself opens the copy, carrying the cloud identity, as the sidebar's
  // cloud row does for an owner the directory does not list.
  it("opens an unreachable cloud chat as its published copy on the reading host without a pool", () => {
    onTestFinished(() => {
      coolAllEpics();
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });
    warmEpicAtHost("epic-1", [], "default-host");
    cloudChatsMock.current = [
      cloudChat({
        chatId: "offline-remote",
        ownerUserId: "collaborator-1",
        ownerHostId: "gone-host",
        title: "Gone chat",
        chatKind: "bot",
        publishedAt: 5,
      }),
    ];
    const { front } = pressBotRowWithOpen({
      itemId: "open:chats:cloud:collaborator-1:offline-remote",
      chatId: "offline-remote",
      held: null,
    });
    expect(front).toMatchObject({
      id: "published-chat:epic-1:collaborator-1:offline-remote",
      type: "published-chat",
      name: "Gone chat",
      hostId: "default-host",
      chatId: "offline-remote",
      ownerUserId: "collaborator-1",
      ownerHostId: "gone-host",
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

  it("offers the personal host and an agent's burst sandbox, never the Automations pod or an unanswered sandbox", () => {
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
          registryState: "awake",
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
    expect(labels).toContain("Create terminal on Task box");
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
          registryState: "suspended",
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
          registryState: "suspended",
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
          registryState: "released",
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
        registryState: "suspended",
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
          registryState: "suspended",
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
    renderOpenPalette("Browser");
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
    renderOpenPalette("Browser");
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
    const view = renderOpenPalette("Browser");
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
          registryState: "suspended",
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
    renderOpenPalette("Browser");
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
    renderOpenPalette("Browser");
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
    expect(spies.openBrowserTabOnWindow).not.toHaveBeenCalled();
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

  it("opens New browser on the accepted remote desktop window and places the tab it returns", async () => {
    browserAcceptanceMock.current = {
      desktopWindowId: "win-1",
      accepted: true,
      refusalReason: null,
    };
    spies.openBrowserTabOnWindow.mockResolvedValueOnce({
      ok: true,
      placement: "placed",
      sessionId: "session-window",
      tabId: "tab-window",
      handoffToken: null,
    });
    const items = renderBrowserItems([]);

    act(() => runById(items, "open:browser:new"));

    expect(spies.openBrowserTabOnWindow).toHaveBeenCalledWith(
      null,
      null,
      DEFAULT_BROWSER_TILE_URL,
      "win-1",
    );
    expect(spies.openBrowserTab).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledOnce();
    });
    expect(lastTileOpen().ref).toMatchObject({
      type: "browser-session",
      hostId: "default-host",
      sessionId: "session-window",
      tabId: "tab-window",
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
