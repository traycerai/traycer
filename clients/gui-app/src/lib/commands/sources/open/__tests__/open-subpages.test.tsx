import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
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
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";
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
// A terminal's task directory is named by its host's directory row; this
// suite has no host directory and no task terminal in the task's own folder.
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@/lib/sandboxes/sandbox-wake", () => ({
  wakeSandboxOnPick: vi.fn(),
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
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: () => ({ data: { chats: cloudChatsMock.current } }),
}));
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
        return { data: undefined };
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
}): CloudChatSummaryV13 {
  return {
    identity: {
      taskId: "epic-1",
      chatId: args.chatId,
      ownerUserId: args.ownerUserId,
    },
    ownerHostId: args.ownerHostId,
    createdAt: 1,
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
vi.mock("@/components/settings/host-scope/use-host-options", () => {
  // Dispatch rereads the same rows, as the real hook's readHosts does.
  const currentHosts = () => [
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
    useHostOptions: () => ({
      hosts: currentHosts(),
      readHosts: currentHosts,
      activeHostId: "default-host",
      isLoading: false,
      listsFailed: false,
      retryLists: spies.retryBrowserHosts,
    }),
  };
});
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
import { useAgentsOpenerItems } from "@/lib/commands/sources/open/agents-subpage";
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

function renderOpenPalette(category: "Terminals" | "Browser"): void {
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
      createElement(CommandPaletteShell, { ctx: CTX, RootList: OpenRootList }),
    ),
  );
  fireEvent.click(screen.getByText(category, { exact: true }));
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
    savedPick: DEFAULT_COMPUTER.hostId,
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
  return renderHook<ReadonlyArray<CommandItem>, unknown>(() => hook(CTX)).result
    .current;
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

/** A personal sandbox row, whose summary a later read may take away or turn into a pod. */
function sandboxRowWith(
  hostId: string,
  summary: SandboxSummary | null,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: "Task box",
    isLocalMachine: false,
    isActive: false,
    connectable: true,
    kind: "sandbox",
    sandbox: {
      state: "awake",
      frozen: false,
      summary,
      ownerKind: "user",
      teamOwned: false,
    },
  });
}

const BURST_SUMMARY = (hostId: string) =>
  sandboxSummaryFixture({ hostId, burst: true, idleMinutes: 30 });
const LOST_ELIGIBILITY = [
  ["a lost summary", null],
  ["an Automations summary", sandboxSummaryFixture({ kind: "automation" })],
] as const;

/** An ordinary sandbox asleep on a team's or the person's credits, wakeable only by a pick. */
function sleepingBox(
  summary: SandboxSummary,
  ownerKind: "user" | "team",
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId: "sleeping-host",
    name: "Sleeping box",
    isLocalMachine: false,
    isActive: false,
    connectable: false,
    kind: "sandbox",
    sandbox: {
      state: "suspended",
      frozen: false,
      summary,
      ownerKind,
      teamOwned: ownerKind === "team",
      environmentTeam:
        ownerKind === "team"
          ? { teamId: "team-a", teamName: "Alpha" }
          : undefined,
    },
  });
}

const SLEEPING_SUMMARY = sandboxSummaryFixture({
  hostId: "sleeping-host",
  state: "suspended",
});
/** What changes between listing a sleeping row and pressing it. */
const STALE_WAKE = [
  [
    "its price",
    sandboxSummaryFixture({
      hostId: "sleeping-host",
      state: "suspended",
      priceMcPerHour: { awakeMc: 240, suspendedMc: 4, stoppedMc: 2 },
    }),
    "user",
  ],
  ["its payer", SLEEPING_SUMMARY, "team"],
  [
    "its offer",
    {
      ...SLEEPING_SUMMARY,
      priceMcPerHour: {
        awakeMc: 120,
        suspendedMc: 4,
        stoppedMc: 2,
        offer: { startAwakeMc: 120, ceilingAwakeMc: 1440 },
      },
    },
    "user",
  ],
] as const;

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

describe("Agents opener sub-page", () => {
  it("forwards projection revision and readiness to publication targets", () => {
    activeEpicProjectionMock.current = {
      ...FAKE_PROJECTION,
      chatRecordListAuthoritative: false,
      chatRecordListFailed: true,
      chatPublicationRedirectRevision: "redirect-r8",
      chatPublicationRedirectRevisionSupported: true,
    };
    cloudChatsMock.current = [
      cloudChat({
        chatId: "cloud-row",
        ownerUserId: "user-test",
        ownerHostId: "chat-host",
        title: "Cloud row",
        publishedAt: 10,
      }),
    ];

    renderItems(useAgentsOpenerItems);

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

  it("names an untitled chat of the task by its kind", () => {
    activeEpicProjectionMock.current = {
      ...EMPTY_PROJECTION,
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
    const items = renderItems(useAgentsOpenerItems);
    const labelOf = (id: string) =>
      items.find((item) => item.id === `open:chats:${id}`)?.label;
    expect(labelOf("u-bot")).toBe("New bot");
    expect(labelOf("u-thread")).toBe("New thread");
    expect(labelOf("u-agent")).toBe("Untitled worker");
    expect(labelOf("titled")).toBe("Kickoff");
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
    const items = renderItems(useAgentsOpenerItems);
    const labelOf = (id: string) =>
      items.find((item) => item.id === `open:chats:cloud:user-test:${id}`)
        ?.label;
    expect(labelOf("remote-bot")).toBe("New bot");
    expect(labelOf("remote-thread")).toBe("New thread");
    expect(labelOf("remote-unstated")).toBe("Untitled agent");
  });

  it("leads with creation leaves, then follows the canonical nested Agent tree", () => {
    const items = renderItems(useAgentsOpenerItems);
    expect(items[0]?.id).toBe("open:chats:new");
    expect(items[0]?.label).toBe("New agent (messages)");
    expect(items[0]?.subpage).toBeNull();
    const ids = items.map((i) => i.id);
    expect(ids).toContain("open:chats:c1");
    expect(ids).toContain("open:chats:c:colon");
    expect(ids.indexOf("open:chats:c2")).toBeGreaterThan(
      ids.indexOf("open:chats:c1"),
    );
    expect(ids.indexOf("open:chats:c3")).toBeGreaterThan(
      ids.indexOf("open:chats:c1"),
    );
    expect(
      items.find((item) => item.id === "open:chats:c1")?.agentTreeRow,
    ).toMatchObject({
      depth: 0,
      ancestorIds: [],
      hasChildren: true,
      activity: "idle",
    });
    expect(
      items.find((item) => item.id === "open:chats:c2")?.agentTreeRow,
    ).toMatchObject({
      depth: 1,
      ancestorIds: ["c1"],
      hasChildren: false,
      activity: "idle",
    });
  });

  // The sidebar shows a chat the cloud lists before this device's record
  // table holds it; the opener lists the same rows, after the tree, so a chat
  // started on another machine is not in one surface and missing from the
  // other for a record poll.
  it("lists the cloud's chats that fold into no local chat, newest first, and opens a reachable owner's chat live", () => {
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
        chatId: "newer-remote",
        ownerUserId: "collaborator-1",
        ownerHostId: "default-host",
        title: "Remote chat",
        publishedAt: 20,
      }),
    ];
    const items = renderItems(useAgentsOpenerItems);
    const ids = items.map((i) => i.id);
    const newer = "open:chats:cloud:collaborator-1:newer-remote";
    const older = "open:chats:cloud:user-test:older-remote";
    expect(ids.filter((id) => id.endsWith(":c1"))).toEqual(["open:chats:c1"]);
    expect(ids.indexOf(newer)).toBeGreaterThan(ids.indexOf("open:chats:c3"));
    expect(ids.indexOf(older)).toBeGreaterThan(ids.indexOf(newer));
    const olderItem = items.find((i) => i.id === older);
    expect(olderItem?.label).toBe("Untitled agent");
    expect(olderItem?.hostBadge).toBe("Other Mac");
    expect(olderItem?.agentTreeRow).toMatchObject({
      nodeId: "cloud:user-test:older-remote",
      depth: 0,
    });
    expect(items.find((i) => i.id === newer)?.hostBadge).toBeUndefined();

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

  it("preserves the leaf id prefixes the palette keys analytics off", () => {
    const items = renderItems(useAgentsOpenerItems);
    // `palette-cmdk-controller` maps `open:chats:*` -> open_chat. Merging
    // the visible category must not renumber the leaves out from under
    // that routing.
    expect(items.every((i) => /^open:chats:/.test(i.id))).toBe(true);
  });

  it("starts a Chat-interface agent and opens an existing one into the target", () => {
    const items = renderItems(useAgentsOpenerItems);
    runById(items, "open:chats:new");
    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: { kind: "tab", paneId: "group-1", index: null },
      parentId: null,
      hostId: null,
    });
    runById(items, "open:chats:c1");
    const opened = lastTileOpen();
    expect(opened.groupId).toBe("group-1");
    expect(opened.tabId).toBe("tab-1");
    expect(opened.ref.id).toBe("c1");
    expect(opened.ref.type).toBe("chat");
    // Proves the "existing" opener leaf threads the ctx.router navigation
    // seam through instead of bypassing it.
    expect(opened.navigateNestedFocus).toBe(navigateNestedFocusSpy);
  });

  // Chat leaves reach these assertions through the merged Agents sub-page:
  // `useChatsOpenerItems` now returns `{ create, existing }`, while
  // `useAgentsOpenerItems` is the flat list the palette actually renders.
  it("badges a chat whose hostId differs from the active host, using the directory label", () => {
    const items = renderItems(useAgentsOpenerItems);
    const mismatched = items.find((i) => i.id === "open:chats:c1");
    expect(mismatched?.hostBadge).toBe("Other Mac");
  });

  it("does not badge a chat whose hostId matches the active host", () => {
    const items = renderItems(useAgentsOpenerItems);
    const matched = items.find((i) => i.id === "open:chats:c2");
    expect(matched?.hostBadge).toBeUndefined();
  });

  it('badges "the host", never the raw hostId, when the directory-listed label is blank', () => {
    const items = renderItems(useAgentsOpenerItems);
    const blankLabel = items.find((i) => i.id === "open:chats:c3");
    expect(blankLabel?.hostBadge).toBe("the host");
  });

  it("does not badge any chat while the active host id is still unresolved", () => {
    activeHostIdMock.current = null;
    const items = renderItems(useAgentsOpenerItems);
    const c1 = items.find((i) => i.id === "open:chats:c1");
    const c2 = items.find((i) => i.id === "open:chats:c2");
    const c3 = items.find((i) => i.id === "open:chats:c3");
    expect(c1?.hostBadge).toBeUndefined();
    expect(c2?.hostBadge).toBeUndefined();
    expect(c3?.hostBadge).toBeUndefined();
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

  it.each(LOST_ELIGIBILITY)(
    "gates a terminal workspace launch at dispatch when its host turns into %s",
    (_name, summary) => {
      extraHostsMock.options = [
        sandboxRowWith("terminal-host", BURST_SUMMARY("terminal-host")),
      ];
      const newTerminal = renderItems(useTerminalsOpenerItems)[0];
      if (newTerminal.subpage === null) {
        throw new Error("expected terminal workspace subpage");
      }
      const host = renderItems(newTerminal.subpage.useItems).find(
        (item) => item.label === "Task box",
      );
      if (host?.subpage === null || host?.subpage === undefined) {
        throw new Error("expected the host's workspace page");
      }
      const workspaces = renderItems(host.subpage.useItems);
      const workspace = workspaces.find(
        (item) => item.label === "/remote/feature-worktree",
      );
      extraHostsMock.options = [sandboxRowWith("terminal-host", summary)];

      runById(workspaces, workspace?.id ?? "missing");

      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    },
  );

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

  it("offers the personal host and a confirmed burst sandbox, never the Automations pod or an unanswered sandbox", () => {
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
          ownerKind: "user",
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
        sandboxSummaryFixture({
          hostId: "burst-host",
          burst: true,
          idleMinutes: 30,
        }),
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
    const hostItems = renderItems(newTerminal.subpage.useItems);
    const labels = hostItems.map((item) => item.subpage?.title ?? null);

    expect(labels).toContain("Create terminal on Remote Terminal Mac");
    expect(labels).toContain("Create terminal on Task box");
    // Cost, payer and idle behaviour show before the pick, and rendering wakes nothing.
    const badge = hostItems.find(
      (item) => item.subpage?.title === "Create terminal on Task box",
    )?.statusBadge;
    expect(badge).toContain("Personal");
    expect(badge).toContain("$0.12 an hour while awake");
    expect(badge).toContain("Suspends after 30 idle min");
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(labels).not.toContain("Create terminal on Automations");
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
          ownerKind: "user",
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
    (onPool) => {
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
        kind: "sandbox",
        sandbox: {
          state: "suspended",
          frozen: false,
          summary: sandboxSummaryFixture({
            hostId: "sleeping-host",
            state: "suspended",
            burst: false,
          }),
          ownerKind: "user",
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
      expect(wakeSandboxOnPick).not.toHaveBeenCalled();

      const pageItems = renderItems(hostPage.subpage.useItems);
      expect(wakeSandboxOnPick).not.toHaveBeenCalled();

      const wake = pageItems.find((item) => item.label === "Wake Sleeping box");
      if (wake === undefined) throw new Error("expected a Wake action");
      runById(pageItems, wake.id);

      expect(wakeSandboxOnPick).toHaveBeenCalledWith(sleeping, "open-terminal");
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
  it("appends the frozen condition to the lifecycle word in a pinned host row", () => {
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
          ownerKind: "user",
          teamOwned: false,
        },
      }),
    ];
    const items = renderBrowserItems([]);
    const subpage = items[0].subpage;
    if (subpage === null) throw new Error("Expected browser host subpage");
    const hostItems = renderHook(() => subpage.useItems(CTX)).result.current;
    expect(
      hostItems.find((item) => item.label === "Frozen box")?.statusBadge,
    ).toBe("Selected · Suspended · Out of credits");
  });

  it.each(STALE_WAKE)(
    "shows a sleeping sandbox's payer and hourly rate before Wake, and denies the wake when %s changed since it was listed",
    (_change, changed, changedOwner) => {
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
      extraHostsMock.options = [sleepingBox(SLEEPING_SUMMARY, "user")];
      const newTerminal = renderItems(useTerminalsOpenerItems)[0];
      if (newTerminal.subpage === null) {
        throw new Error("expected terminal workspace subpage");
      }
      const hostPage = renderItems(newTerminal.subpage.useItems).find(
        (item) => item.subpage?.title === "Create terminal on Sleeping box",
      );
      if (hostPage?.subpage === null || hostPage?.subpage === undefined) {
        throw new Error("expected the sleeping host's page");
      }
      const pageItems = renderItems(hostPage.subpage.useItems);
      const wake = pageItems.find((item) => item.label === "Wake Sleeping box");
      for (const badge of [hostPage.statusBadge, wake?.statusBadge]) {
        expect(badge).toContain("Personal");
        expect(badge).toContain("$0.12 an hour while awake");
      }

      extraHostsMock.options = [sleepingBox(changed, changedOwner)];
      runById(pageItems, wake?.id ?? "missing");

      expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    },
  );

  it.each(LOST_ELIGIBILITY)(
    "lists no workspace and opens nothing on a pinned terminal host that turns into %s, even from a stale click",
    (_name, summary) => {
      terminalPinSelectionMock.current = "terminal-host";
      extraHostsMock.options = [
        sandboxRowWith("terminal-host", BURST_SUMMARY("terminal-host")),
      ];
      const newTerminal = renderItems(useTerminalsOpenerItems)[0];
      if (newTerminal.subpage === null) {
        throw new Error("expected terminal workspace subpage");
      }
      const listed = renderItems(newTerminal.subpage.useItems);
      const workspace = listed.find(
        (item) => item.label === "/remote/feature-worktree",
      );
      expect(workspace).toBeDefined();

      extraHostsMock.options = [sandboxRowWith("terminal-host", summary)];
      const relisted = renderItems(newTerminal.subpage.useItems);
      runById(listed, workspace?.id ?? "missing");

      expect(
        relisted.some((item) => item.label === "/remote/feature-worktree"),
      ).toBe(false);
      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    },
  );

  it("shows a burst sandbox's payer, rate and idle suspension before it is picked, from the merged awake status", () => {
    extraHostsMock.options = [
      hostScopeOptionFixture({
        hostId: "burst-host",
        name: "Task box",
        isLocalMachine: false,
        isActive: false,
        connectable: true,
        kind: "sandbox",
        sandbox: {
          state: "awake",
          frozen: false,
          summary: sandboxSummaryFixture({
            hostId: "burst-host",
            state: "stopped",
            burst: true,
            idleMinutes: 30,
          }),
          ownerKind: "user",
          teamOwned: false,
        },
      }),
    ];
    const subpage = renderBrowserItems([])[0].subpage;
    if (subpage === null) throw new Error("Expected browser host subpage");
    const badge = renderHook(() => subpage.useItems(CTX)).result.current.find(
      (item) => item.label === "Task box",
    )?.statusBadge;

    expect(badge).toContain("Personal");
    expect(badge).toContain("$0.12 an hour while awake");
    expect(badge).toContain("Suspends after 30 idle min");
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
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
    expect(hostItems.map((item) => [item.label, item.statusBadge])).toEqual([
      ["Follow task host", "Default Mac"],
      ["Default Mac", "Active"],
      ["Browser Mac", "Selected"],
    ]);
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
        savedPick: "browser-host",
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

  it.each(STALE_WAKE)(
    "shows a sleeping sandbox's payer and hourly rate before it is picked, and denies the pick when %s changed since it was listed",
    (_change, changed, changedOwner) => {
      extraHostsMock.options = [sleepingBox(SLEEPING_SUMMARY, "user")];
      const subpage = renderBrowserItems([])[0].subpage;
      if (subpage === null) throw new Error("Expected browser host subpage");
      const hostItems = renderHook(() => subpage.useItems(CTX)).result.current;
      const sleeping = hostItems.find((item) => item.label === "Sleeping box");
      expect(sleeping?.statusBadge).toContain("Personal");
      expect(sleeping?.statusBadge).toContain("$0.12 an hour while awake");

      extraHostsMock.options = [sleepingBox(changed, changedOwner)];
      runById(hostItems, sleeping?.id ?? "missing");

      expect(wakeSandboxOnPick).not.toHaveBeenCalled();
      expect(spies.setBrowserPinSelection).not.toHaveBeenCalled();
    },
  );

  it.each(LOST_ELIGIBILITY)(
    "gates New browser and a pasted URL at dispatch when the pinned host turns into %s, leaving the pin and rows alone",
    (_name, summary) => {
      browserHostIdMock.current = "burst-host";
      browserPinSelectionMock.current = "burst-host";
      extraHostsMock.options = [
        sandboxRowWith("burst-host", BURST_SUMMARY("burst-host")),
      ];
      const items = renderBrowserItemsWithQuery(
        [
          sessionInfo({
            sessionId: "session-open",
            hostId: "burst-host",
            lastActivityAt: 1,
            runtime: { kind: "electron", revision: 0 },
            tabs: [tabInfo({ tabId: "tab-open", url: "https://example.com/" })],
          }),
        ],
        "https://example.com/stale",
      );
      extraHostsMock.options = [sandboxRowWith("burst-host", summary)];

      runById(items, "open:browser:new");
      runById(items, "open:browser:url");

      expect(spies.openBrowserTab).not.toHaveBeenCalled();
      expect(spies.setBrowserPinSelection).not.toHaveBeenCalled();
      // A tab that is already open is only re-shown, so it stays available.
      runById(items, "open:browser:browser-session:session-open:tab-open");
      expect(lastTileOpen().ref).toMatchObject({
        type: "browser-session",
        sessionId: "session-open",
      });
    },
  );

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
    expect(hostItems.map((item) => [item.label, item.statusBadge])).toEqual([
      ["Follow task host", "Selected · Browser Mac"],
      ["Default Mac", "Active"],
      ["Browser Mac", undefined],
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
