import {
  forgetNotifiedRemovedArtifacts,
  sweepRemovedCanvasTabs,
  takeRestoredOwnDeletions,
} from "@/components/epic-canvas/hooks/removed-artifact-tab-notice";
import { STATE_STREAM_VERSION_UNAVAILABLE } from "@traycer/protocol/host-transport/remote/stream-codec";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  NO_LANE_STATE_CHANGES,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { createStore } from "zustand";
import { idleWriteAdmission } from "@/stores/epics/open-epic/test-support/write-admission-fixture";
import {
  act,
  cleanup,
  fireEvent,
  render as renderWithoutQueryClient,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type HostRpcRegistry } from "@traycer/protocol/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { toast } from "sonner";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  ExpiredEpicWriteOutcomeError,
  PoolReplacementAbandonedWriteError,
} from "@/lib/local-epic-write-outcome";
import { forwardRef, type ReactElement, type ReactNode } from "react";
import { userEvent } from "@testing-library/user-event";
import type { Mock } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { openPoolWriteAdoptionFixture } from "@/stores/epics/open-epic/test-support/pool-write-adoption-fixture";
import type { DeleteAdoptionWitness } from "@/stores/epics/open-epic/runtime/epic-write-adoption-baseline";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ArtifactRecordMode } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import type { HoverCardProps } from "@/components/ui/hover-card";
import { type ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useAppDialogStore } from "@/stores/dialogs/app-dialog-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  panelHeaderSearchSurfaceKey,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import {
  ArtifactTreeSurfaceContext,
  type ArtifactTreeSurface,
} from "@/components/epic-canvas/sidebar/artifact-tree-surface";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { goBack } from "@/lib/commands/actions/history-navigation";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  requestSidebarNodeReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
import { RAIL_REGION_BY_PANEL } from "@/lib/layout/rail";

const writeText = vi.hoisted(() =>
  vi.fn((_value: string) => Promise.resolve()),
);
Object.defineProperty(globalThis.navigator, "clipboard", {
  value: { writeText },
  configurable: true,
});

interface TestTreeNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly title: string;
  readonly type: "spec" | "ticket" | "story" | "review" | "chat";
  readonly status: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface TestRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly type: TestTreeNode["type"];
  readonly status: number | null;
  readonly createdAt: number;
  readonly hostId: string;
}

interface TestDeleteArtifactVariables {
  readonly epicId: string;
  readonly artifactId: string;
  readonly confirmedWitness?: DeleteAdoptionWitness | null;
}

interface TestDeleteArtifactMutation {
  readonly mutateAsync: (
    variables: TestDeleteArtifactVariables,
  ) => Promise<{ readonly deleted: boolean }>;
}

interface TestIndicatorState {
  readonly unreadFailure: boolean;
  readonly pendingFork: boolean;
  readonly pendingApproval: boolean;
  readonly pendingInterview: boolean;
  readonly unreadDone: boolean;
}

interface TestState {
  readonly createArtifactMutate: Mock;
  readonly deleteArtifactMutateAsync: Mock;
  deleteArtifactMutation: TestDeleteArtifactMutation | null;
  realOpenEpicHandle: OpenEpicStoreHandle | null;
  readonly deleteChatMutateAsync: Mock;
  /**
   * Rename RPCs, deliberately NEVER settled by default (they return a promise
   * that stays pending). The rename editor must close on COMMIT, not on the
   * ack, so a mock that resolved would make that assertion vacuous - it would
   * pass on the old close-on-success code too.
   */
  /** Phase 1.1 optimistic-overlay stamps, as the rename path calls them. */
  readonly beginRenameMutation: Mock;
  readonly retirePendingMutation: Mock;
  readonly exportArtifactsMutate: Mock;
  readonly localDeleteArtifact: Mock;
  readonly closeCanvasTab: Mock;
  /**
   * What `findOpenArtifactInTab` returns for a content id. Used to prove bulk
   * chat delete does not close tiles by id (a same-id other-host tab).
   */
  openArtifactById: Readonly<
    Record<string, { readonly paneId: string; readonly instanceId: string }>
  >;
  /** What `findOpenTileInTab` returns for a `${id}::${hostId}` identity. */
  openTileByIdentity: Readonly<
    Record<string, { readonly paneId: string; readonly instanceId: string }>
  >;
  readonly markArtifactSelfDeleted: Mock;
  readonly unmarkArtifactSelfDeleted: Mock;
  readonly pruneRecoveryTiles: Mock;
  sessionReady: boolean;
  snapshotLoaded: boolean;
  /** The worker-published arm and selected mode the artifact panel reads. */
  installedArm: "legacy" | "lanes" | null;
  artifactRecordMode: ArtifactRecordMode | null;
  artifactRecordDisplayMode: ArtifactRecordMode | null;
  /**
   * Whether `epic.listChatRecords` has answered. While false a persisted
   * nested row can still be absent from the tree, so the delete disclosure
   * states no number.
   */
  chatRecordListAuthoritative: boolean;
  /**
   * Whether the task holds a bot beyond the rows drawn, so deleting a bot row
   * leaves the task a bot. A case about a task's only bot turns it off.
   */
  survivingBot: boolean;
  chatRecordListFailed: boolean;
  chatPublicationRedirectRevision: string | null;
  chatPublicationRedirectRevisionSupported: boolean | null;
  /** Whether the session's host serves Deleted artifacts. */
  deletedArtifactsAvailable: boolean;
  activeArtifactId: string | null;
  openTileContentIds: ReadonlySet<string>;
  chatFilterOwnership: "all" | "mine" | "others";
  /** The tab's front panel; the reveal is served only by the panel in front. */
  activeLeftPanelId: "artifacts" | "chats";
  expandedIds: ReadonlySet<string>;
  tree: {
    readonly rootIds: readonly string[];
    readonly childrenByParent: Readonly<Record<string, readonly string[]>>;
    readonly nodeById: Readonly<Record<string, TestTreeNode | undefined>>;
  };
  records: readonly TestRecord[];
  indicatorChats: Readonly<Record<string, TestIndicatorState>>;
  indicatorChatsByHost: Readonly<
    Record<string, Readonly<Record<string, TestIndicatorState>>>
  >;
  activeAgentIds: ReadonlySet<string>;
  activityTierById: Map<string, "turn" | "background">;
  /** Subscribers of the tier mock, as the activity store's would be. */
  activityTierListeners: Set<() => void>;
  permissionRole: "owner" | "editor" | null;
  connectionStatus: "open" | "closed";
  /**
   * The host's `epic.setChatArchived` support, as the registry reports it:
   * `true` advertised, `false` known absent, `null` no handshake yet. One knob
   * for both consumers - affordances read the fail-closed boolean derived from
   * it, and archive HIDING reads the tri-state - so a test can never put the
   * two into a combination the real registry could not produce.
   */
  archiveSupport: boolean | null;
  archiveVisibility: "unarchived" | "archived" | "all";
  /** Ids whose record carries a non-null `archivedAt`. */
  archivedIds: readonly string[];
  rowHostId: string | null;
  rowHostIdByNode: Readonly<Record<string, string>>;
  useRealFleetIndicators: boolean;
  realFleetHookRenders: number;
  useRealAddressableHost: boolean;
  useRealServingHost: boolean;
  realHostBinding: HostRuntimeBinding<HostRpcRegistry> | null;
  disposeRealHostBinding: (() => void) | null;
  preparedOpenRefs: Array<{ type: string; id: string; hostId: string }>;
  rowHostEntry: unknown;
  rowHostClient: unknown;
  activeHostClient: unknown;
  sessionHandleByChatId: Readonly<
    Record<string, ChatSessionStoreHandle | null>
  >;
}

const testState = vi.hoisted<TestState>(() => ({
  createArtifactMutate: vi.fn(),
  deleteArtifactMutateAsync: vi.fn(),
  deleteArtifactMutation: null,
  realOpenEpicHandle: null,
  deleteChatMutateAsync: vi.fn(),
  beginRenameMutation: vi.fn(() => "req-rename-1"),
  retirePendingMutation: vi.fn(),
  exportArtifactsMutate: vi.fn(),
  localDeleteArtifact: vi.fn(),
  closeCanvasTab: vi.fn(),
  openArtifactById: {},
  openTileByIdentity: {},
  markArtifactSelfDeleted: vi.fn(),
  unmarkArtifactSelfDeleted: vi.fn(),
  pruneRecoveryTiles: vi.fn(),
  sessionReady: true,
  snapshotLoaded: true,
  installedArm: "legacy",
  artifactRecordMode: null,
  artifactRecordDisplayMode: null,
  chatRecordListAuthoritative: true,
  survivingBot: true,
  chatRecordListFailed: false,
  chatPublicationRedirectRevision: null,
  chatPublicationRedirectRevisionSupported: null,
  deletedArtifactsAvailable: false,
  activeArtifactId: null,
  openTileContentIds: new Set<string>(),
  chatFilterOwnership: "all",
  activeLeftPanelId: "artifacts",
  expandedIds: new Set<string>(),
  tree: {
    rootIds: [],
    childrenByParent: {},
    nodeById: {},
  },
  records: [],
  indicatorChats: {},
  indicatorChatsByHost: {},
  activeAgentIds: new Set<string>(),
  activityTierById: new Map<string, "turn" | "background">(),
  activityTierListeners: new Set<() => void>(),
  permissionRole: "owner",
  connectionStatus: "open",
  archiveSupport: true,
  archiveVisibility: "unarchived",
  archivedIds: [],
  rowHostId: "host-1",
  rowHostIdByNode: {},
  useRealFleetIndicators: false,
  realFleetHookRenders: 0,
  useRealAddressableHost: false,
  useRealServingHost: false,
  realHostBinding: null,
  disposeRealHostBinding: null,
  preparedOpenRefs: [],
  rowHostEntry: { hostId: "host-1" },
  rowHostClient: { getActiveHostId: () => "host-1" },
  activeHostClient: { getActiveHostId: () => "host-1" },
  sessionHandleByChatId: {},
}));

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

// The panel re-provides its own `StreamRuntimeContext` for the host its pin
// resolved to. `null` is that hook's FOLLOWING answer, so the panel falls back
// to the ambient binding this suite supplies - the client every assertion here
// is about. Which transport the pin resolves to is a different question, and
// it has its own suite: `use-surface-host-stream-binding.test.tsx`.
// The hook returns the value to PROVIDE: the ambient binding while following
// (this suite's), the pin's own once built, null while pending. Following here.
vi.mock("@/hooks/host/use-surface-host-stream-binding", async () => {
  const { use } = await import("react");
  const { StreamRuntimeContext } =
    await import("@/lib/host/stream-runtime-context");
  return { useSurfaceHostStreamBinding: () => use(StreamRuntimeContext) };
});

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/registries/chat-session-registry")
    >();
  return {
    ...actual,
    useExistingChatSessionHandle: (_epicId: string, chatId: string) =>
      testState.sessionHandleByChatId[chatId] ?? null,
  };
});

// The artifact panel now hosts a search box; keep its host query inert so these
// tree-focused tests do not depend on cloud-search results. The render wrapper
// supplies QueryClient for local mutations; this fixture has no real host
// client to serve cloud reads.
vi.mock("@/hooks/epic/use-epic-search-artifacts-query", () => ({
  useEpicSearchArtifacts: () => ({
    computerNeeded: false,
    isSuccess: false,
    isError: false,
    isFetching: false,
    data: undefined,
    error: null,
    refetch: () => undefined,
  }),
}));

vi.mock("@/components/epic-canvas/dnd/epic-canvas-dnd-context-value", () => ({
  useEpicCanvasDnd: () => ({
    activeSource: null,
    dropPreview: null,
    interactionLocked: false,
    clearDropPreview: () => undefined,
  }),
}));

vi.mock("@/components/epic-canvas/add-node-dropdown", () => ({
  AddNodeDropdown: (props: { readonly children: ReactNode }) => props.children,
}));

vi.mock("@/components/epic-canvas/add-node-options", () => ({
  ARTIFACT_PANEL_EXCLUDED_TYPES: [],
}));

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-sort-menu", () => ({
  ArtifactSortMenu: () => <button type="button">Sort artifacts</button>,
}));

vi.mock("@/components/epic-canvas/sidebar/epic-terminal-sidebar", () => ({
  TerminalsPanelActions: () => null,
  TerminalsPanelBody: () => null,
}));

vi.mock("@/components/epic-canvas/git-diff/git-diff-panel-body-live", () => ({
  GitDiffPanelBodyLive: () => null,
}));

vi.mock("@/components/epic-canvas/git-diff/git-diff-panel-actions", () => ({
  GitDiffPanelActions: () => null,
}));

vi.mock("@/components/worktree/worktree-owner-metadata", () => ({
  WorktreeOwnerMetadataTooltip: (props: { readonly trigger: ReactNode }) =>
    props.trigger,
}));

vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/notifications/use-fleet-notification-indicators")
      >();
    return {
      ...actual,
      useFleetNotificationIndicators: (args: {
        readonly scopes: ReadonlyArray<{
          readonly hostId: string;
          readonly chatIds: ReadonlyArray<string>;
        }>;
        readonly unaskedHostIds: ReadonlySet<string>;
        readonly chatEpicIds: Readonly<Record<string, string>> | undefined;
        readonly freshnessMode: "base" | "activity";
        readonly isCloud: boolean;
        readonly enabled: boolean;
      }) => {
        if (testState.useRealFleetIndicators) {
          testState.realFleetHookRenders += 1;
          return actual.useFleetNotificationIndicators(args);
        }
        return args.scopes.map((scope) => {
          const available =
            testState.indicatorChatsByHost[scope.hostId] ??
            testState.indicatorChats;
          const data = {
            epics: {},
            chats: Object.fromEntries(
              scope.chatIds.flatMap((chatId) =>
                Object.hasOwn(available, chatId)
                  ? [[chatId, available[chatId]]]
                  : [],
              ),
            ),
            complete: true,
          };
          return {
            hostId: scope.hostId,
            chatIds: scope.chatIds,
            dead: false,
            reachable: true,
            asked: !args.unaskedHostIds.has(scope.hostId),
            data,
            hasAnswer: true,
            isPending: false,
            error: null,
          };
        });
      },
    };
  },
);

// Pass-through by default, so every entry is in the DOM without opening its
// menu. The overflow-to-search focus tests switch to the real Radix menu: what
// they pin is where focus lands once the menu closes, and only Radix's own
// close handling can move it.
const dropdownMenuMode = vi.hoisted(() => ({ real: false }));

interface PassThroughMenuItemProps {
  readonly children: ReactNode;
  readonly onSelect: () => void;
  readonly "data-testid": string;
  readonly disabled: boolean;
  // `undefined` is not padding: a HARD-disabled entry OMITS the key entirely
  // so Radix's own derived `aria-disabled` survives, and only a soft-disabled
  // one spreads `true`. Declaring it as a required boolean would describe a
  // shape the production component never emits.
  readonly "aria-disabled": boolean | undefined;
  readonly "aria-describedby": string | undefined;
}

vi.mock("@/components/ui/dropdown-menu", async (importOriginal) => {
  const realMenu =
    await importOriginal<typeof import("@/components/ui/dropdown-menu")>();
  return {
    DropdownMenu: (props: { readonly children: ReactNode }) =>
      dropdownMenuMode.real ? (
        <realMenu.DropdownMenu {...props} />
      ) : (
        props.children
      ),
    DropdownMenuTrigger: (props: { readonly children: ReactNode }) =>
      dropdownMenuMode.real ? (
        <realMenu.DropdownMenuTrigger {...props} />
      ) : (
        props.children
      ),
    DropdownMenuContent: (props: { readonly children: ReactNode }) =>
      dropdownMenuMode.real ? (
        <realMenu.DropdownMenuContent {...props} />
      ) : (
        <div>{props.children}</div>
      ),
    // Forwards `aria-disabled` as well as `disabled`: real Radix renders a
    // `<div role="menuitem" aria-disabled>`, and an entry that carries a
    // disabled-reason is soft-disabled through ARIA alone (so it stays
    // keyboard-reachable). A mock that dropped it would report every such entry
    // as ENABLED and quietly invert the assertions that depend on it.
    DropdownMenuItem: (props: PassThroughMenuItemProps) =>
      dropdownMenuMode.real ? (
        <realMenu.DropdownMenuItem {...props} />
      ) : (
        <button
          type="button"
          role="menuitem"
          data-testid={props["data-testid"]}
          disabled={props.disabled}
          aria-disabled={props["aria-disabled"]}
          aria-describedby={props["aria-describedby"]}
          onClick={props.onSelect}
        >
          {props.children}
        </button>
      ),
    DropdownMenuSeparator: () =>
      dropdownMenuMode.real ? <realMenu.DropdownMenuSeparator /> : null,
  };
});

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: (props: { readonly children: ReactNode }) => props.children,
  TooltipTrigger: (props: { readonly children: ReactNode }) => props.children,
  // `role="tooltip"` so `tooltipTextIn` can find the label this mock renders
  // eagerly (the real content only exists while the tooltip is open).
  TooltipContent: (props: { readonly children: ReactNode }) => (
    <div role="tooltip">{props.children}</div>
  ),
}));

vi.mock("@/components/ui/hover-card", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/ui/hover-card")>();
  return {
    ...actual,
    // The label-chip appearance (`AgentHoverTooltip`'s fallback, the rail's
    // tile labels) is the plain-tooltip case this suite's rows exercise
    // without hovering, same as the `ui/tooltip` mock above and for the same
    // reason: mounted eagerly here so a query can find it, where the real
    // primitive mounts content only while open. The preview-card appearance
    // (worktree owner metadata) keeps the real component - this file already
    // short-circuits that path via its own `worktree-owner-metadata` mock, so
    // nothing here depends on it, and other suites in this tree do rely on its
    // real hover/floating behaviour.
    HoverCard: (props: HoverCardProps) =>
      props.appearance === "tooltip" ? (
        <>
          {props.trigger}
          <div role="tooltip">{props.content}</div>
        </>
      ) : (
        <actual.HoverCard {...props} />
      ),
  };
});

function openRowMore(nodeId: string): void {
  fireEvent.click(screen.getByTestId(`epic-sidebar-more-${nodeId}`));
}

const ROW_MORE_NODE_IDS = [
  "chat-grandchild",
  "ticket-child",
  "chat-child",
  "agent-child",
  "agent-root",
  "chat-root",
  "spec-root",
] as const;

function dropdownItem(suffix: string): HTMLElement {
  const testId = `epic-sidebar-${suffix}`;
  const existing = screen.queryByTestId(testId);
  if (existing !== null) return existing;
  for (const nodeId of ROW_MORE_NODE_IDS) {
    if (suffix === nodeId || suffix.endsWith(`-${nodeId}`)) {
      openRowMore(nodeId);
      break;
    }
  }
  return screen.getByTestId(testId);
}

vi.mock("@/components/ui/sidebar", () => ({
  Sidebar: (props: {
    readonly children: ReactNode;
    readonly "data-testid": string;
    readonly "data-left-panel-id": string;
  }) => (
    <aside
      data-testid={props["data-testid"]}
      data-left-panel-id={props["data-left-panel-id"]}
    >
      {props.children}
    </aside>
  ),
  // Forwards its ref: the chat tree's virtual list scrolls this element.
  SidebarContent: forwardRef<
    HTMLDivElement,
    {
      readonly children: ReactNode;
      readonly "data-testid"?: string;
    }
  >((props, ref) => (
    <div ref={ref} data-testid={props["data-testid"]}>
      {props.children}
    </div>
  )),
  SidebarGroup: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
  SidebarGroupContent: forwardRef<
    HTMLDivElement,
    { readonly children: ReactNode; readonly "data-testid"?: string }
  >((props, ref) => (
    <div ref={ref} data-testid={props["data-testid"]}>
      {props.children}
    </div>
  )),
}));

vi.mock("@/hooks/host/use-addressable-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-addressable-host-id")
    >();
  return {
    ...actual,
    useAddressableHostId: () =>
      testState.useRealAddressableHost
        ? actual.useAddressableHostId()
        : "host-1",
  };
});

vi.mock(
  "@/hooks/host/use-notifications-serving-host-entry",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/host/use-notifications-serving-host-entry")
      >();
    return {
      ...actual,
      useNotificationsServingHostId: () =>
        testState.useRealServingHost
          ? actual.useNotificationsServingHostId()
          : null,
    };
  },
);

vi.mock("@/hooks/worktree/use-latest-conversation-workspace-seed", () => ({
  useLatestConversationWorkspaceSeed: () => ({ seed: null, pending: false }),
}));

vi.mock("@/hooks/worktree/use-worktree-get-binding-query", () => ({
  useWorktreeGetBinding: () => ({
    data: { binding: null, missingWorktreePaths: [] },
    isError: false,
    isPending: false,
  }),
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicDeleteChatInBatch: () => ({
    mutate: vi.fn(),
    mutateAsync: testState.deleteChatMutateAsync,
    isPending: false,
  }),
}));

// The Mobile simulators panel's presence rule is asked for on every render of
// the panel host. This fixture has no host binding to serve `simulator.status`,
// so neither input is present and the panel is absent from the rail.
vi.mock(
  "@/components/epic-canvas/sidebar/use-simulator-panel-availability",
  () => ({
    useSimulatorPanelAvailability: () => ({
      localHostRunsSimulators: false,
      hasSimulatorRecords: false,
    }),
  }),
);

// The agent hover card's host projection reads the sandbox list, and this
// suite's eager hover-card mock mounts that card on every agent row. Keep the
// list empty because this fixture has no host binding for the real query.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRow: () => undefined,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => testState.activeHostClient,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => testState.activeHostClient,
  // A local chat row asks whether a team owns its host; no sign-in, no read.
  useHostBinding: () => testState.realHostBinding,
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => testState.rowHostClient,
}));

vi.mock(
  "@/hooks/host/use-host-directory-list-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/host/use-host-directory-list-query")
      >();
    const useHostDirectoryList = () =>
      testState.useRealFleetIndicators
        ? actual.useHostDirectoryList()
        : { data: undefined, fetchStatus: "idle" as const };
    return {
      ...actual,
      useHostDirectoryList,
      useHostDirectoryListQuery: (subscribed: boolean) =>
        testState.useRealFleetIndicators
          ? actual.useHostDirectoryListQuery(subscribed)
          : { data: undefined, fetchStatus: "idle" as const },
    };
  },
);

vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => testState.rowHostEntry,
}));

vi.mock("@/hooks/epic/use-epic-node-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-node-mutations")
  >()),
  useEpicCreateArtifact: () => ({
    mutate: testState.createArtifactMutate,
    isPending: false,
  }),
  useEpicDeleteArtifact: () => ({
    mutate: vi.fn(),
    mutateAsync: testState.deleteArtifactMutateAsync,
    isPending: false,
  }),
  useEpicDeleteArtifactInBatch: () => ({
    mutate: vi.fn(),
    mutateAsync:
      testState.deleteArtifactMutation?.mutateAsync ??
      testState.deleteArtifactMutateAsync,
    isPending: false,
  }),
  useEpicRenameArtifact: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: () => ({
    mutate: testState.exportArtifactsMutate,
    isPending: false,
  }),
}));

// `pruneRecoveryTiles` spied so its PREDICATE can be inspected directly -
// the fact under test ("terminal agents are excluded from this broad prune,
// deferring to the hook's own owner-scoped one") lives in that predicate's
// body, not in any store side effect this harness could otherwise observe.
vi.mock("@/lib/tab-recovery/history", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-recovery/history")>()),
  pruneRecoveryTiles: (
    isDeleted: (tile: unknown, epicId: string) => boolean,
  ): void => {
    testState.pruneRecoveryTiles(isDeleted);
  },
}));

/**
 * What the mocked hooks read lives in `testState`, which React cannot watch,
 * and the tree's body is memoized on props that a re-render of the host leaves
 * equal. The host publishes here after every render, and the hook below that
 * the body always calls listens, so a re-render reaches the body and its rows.
 */
const renderTick = vi.hoisted(() => {
  let tick = 0;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => tick,
    publish: () => {
      tick += 1;
      for (const listener of [...listeners]) listener();
    },
  };
});

/** Who watches the fake task store, so a test can publish a change to it. */
const storeListeners = vi.hoisted(() => new Set<(state: unknown) => void>());

function handleState() {
  const state = fakeEpicStoreState();
  // The controller's real preflight routes through this handle union,
  // so keep owner hosts and list authority aligned with the panel's
  // store fixture.
  return {
    ...state,
    ...idleWriteAdmission,
    deleteArtifact: testState.localDeleteArtifact,
    tree: testState.tree,
    renameArtifact: vi.fn(),
    beginRenameMutation: testState.beginRenameMutation,
    retirePendingMutation: testState.retirePendingMutation,
    isLatestRenameStamp: () => true,
  };
}

vi.mock("@/providers/use-open-epic-handle", () => ({
  // The row-level optional-session gate reads no mounted EpicSessionContext.
  // The deletion controller below gets its own store fixture for preflight.
  useMaybeOpenEpicHandle: () => testState.realOpenEpicHandle,
  useOpenEpicHandle: () => {
    if (testState.realOpenEpicHandle !== null)
      return testState.realOpenEpicHandle;
    if (!testState.sessionReady) {
      throw new Error(
        "useOpenEpicHandle must be called inside <EpicSessionProvider>.",
      );
    }
    return {
      epicId: "epic-1",
      store: {
        getState: handleState,
        subscribe: (listener: (state: unknown) => void) => {
          storeListeners.add(listener);
          return () => {
            storeListeners.delete(listener);
          };
        },
      },
    };
  },
}));

/** Records what the tile-open executor prepared, for the routing assertions. */
function recordPreparedOpen(
  _tabId: string,
  ref: { type: string; id: string; hostId: string },
): null {
  testState.preparedOpenRefs.push({
    type: ref.type,
    id: ref.id,
    hostId: ref.hostId,
  });
  return null;
}

vi.mock("@/stores/epics/canvas/store", async (importOriginal) => {
  const { useEpicCanvasStore: realCanvas } =
    await importOriginal<typeof import("@/stores/epics/canvas/store")>();
  return {
    findOpenArtifactInTab: (_tabId: string, nodeId: string) =>
      testState.openArtifactById[nodeId] ?? null,
    // Keyed by id AND host, like the real selector: a same-id tile on another
    // host is a different identity and must never be returned for a lookup
    // naming this one.
    findOpenTileInTab: (
      _tabId: string,
      node: { readonly id: string; readonly hostId?: string | null },
    ) =>
      testState.openTileByIdentity[`${node.id}::${node.hostId ?? ""}`] ?? null,
    useActiveEpicArtifactId: () => testState.activeArtifactId,
    useActiveEpicArtifactRef: () =>
      testState.activeArtifactId === null
        ? null
        : { id: testState.activeArtifactId, type: "spec" },
    useEpicCanvasStore: Object.assign(
      (selector: (state: unknown) => unknown) =>
        selector({
          // No tile is in front for the panel's follow rule to read.
          canvasByTabId: {},
          closeCanvasTab: testState.closeCanvasTab,
          markArtifactSelfDeleted: testState.markArtifactSelfDeleted,
          openTilePreviewInTab: vi.fn(),
          pendingRootCreatesByEpic: {},
          preAckRootCreatesByEpic: {},
          promotePreviewInTab: vi.fn(),
          renameArtifactInTab: vi.fn(),
          unmarkArtifactSelfDeleted: testState.unmarkArtifactSelfDeleted,
        }),
      {
        // `openTileWithNavigation` reads the store imperatively: `canvasByTabId`
        // for the resolver, `tabsById[tabId].epicId` to decide whether to wrap
        // the prepare in `navigateNested`, and the `*FromSource` actions the
        // executor dispatches into. Only the boundary functions are exposed -
        // never a raw `openTileInTab` - so a regression to a direct canvas
        // mutation throws instead of silently passing.
        setState: realCanvas.setState.bind(realCanvas),
        subscribe: realCanvas.subscribe.bind(realCanvas),
        getState: () => ({
          canvasByTabId: {},
          tabsById: { [TAB_ID]: { epicId: EPIC_ID } },
          prepareOpenTileInTabFocusTargetFromSource: recordPreparedOpen,
          prepareOpenTilePreviewInTabFocusTargetFromSource: recordPreparedOpen,
          prepareOpenTileInBackgroundTabFocusTargetFromSource:
            recordPreparedOpen,
          closedTilePayloadsByTabId: {},
          discardClosedTilePayload: vi.fn(),
          markArtifactSelfDeleted: testState.markArtifactSelfDeleted,
          unmarkArtifactSelfDeleted: testState.unmarkArtifactSelfDeleted,
        }),
      },
    ),
    useIsActiveEpicArtifact: () => false,
    useOpenTileContentIds: () => testState.openTileContentIds,
  };
});

// Most cases rely on every row re-rendering with the panel, so they read the
// `testState` they mutate. A case that counts row renders turns `stable` on, so
// the mocks hand back what the real selectors do while nothing moves: the same
// actions and the same empty list, not fresh ones per render that would
// re-mint every row's `expansion` prop and the sharing context.
const rowRenderMode = vi.hoisted(() => ({ stable: false }));
const NO_CHAT_IDS = vi.hoisted<readonly string[]>(() => Object.freeze([]));
const STABLE_EXPANSION_ACTIONS = vi.hoisted(() => ({
  collapse: vi.fn(),
  collapseAll: vi.fn(),
  expand: vi.fn(),
  forgetCollapsed: vi.fn(),
}));

vi.mock("@/stores/epics/epic-sidebar-expansion-store", () => ({
  useEpicSidebarEffectiveExpanded: () => testState.expandedIds,
  useEpicSidebarExpansionStore: (selector: (state: unknown) => unknown) =>
    selector(
      rowRenderMode.stable
        ? STABLE_EXPANSION_ACTIONS
        : {
            collapse: vi.fn(),
            collapseAll: vi.fn(),
            expand: vi.fn(),
            forgetCollapsed: vi.fn(),
          },
    ),
}));

// The rail's shape and its per-panel Hide/Show live beside the bijection
// now, not on the panel store, so the sidebar's two reads are
// stubbed where they are actually imported from.
vi.mock("@/lib/layout/rail-view", () => ({
  useLayoutRail: () => [{ kind: "panel", id: RAIL_REGION_BY_PANEL.artifacts }],
  usePanelVisibilityOverrides: () => ({}),
}));
vi.mock("@/stores/epics/left-panel-store", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    CHAT_ARCHIVE_VISIBILITY: {
      Unarchived: "unarchived",
      Archived: "archived",
      All: "all",
    },
    CHAT_OWNERSHIP: {
      All: "all",
      Mine: "mine",
      Others: "others",
    },
    isChatFilterActive: () => testState.chatFilterOwnership !== "all",
    matchesChatOwnershipFilter: (
      isOwnedByViewer: boolean,
      ownership: "all" | "mine" | "others",
    ) =>
      ownership === "all" ||
      (ownership === "mine" ? isOwnedByViewer : !isOwnedByViewer),
    useAcknowledgedRootCreatePending: () => null,
    useActiveLeftPanelId: () => testState.activeLeftPanelId,
    useArtifactSort: () => ({ field: "updated", direction: "desc" }),
    useChatFilter: () => ({
      ownership: testState.chatFilterOwnership,
    }),
    useChatArchiveVisibility: () => testState.archiveVisibility,
    useChatSort: () => {
      useSyncExternalStore(renderTick.subscribe, renderTick.snapshot);
      return { field: "updated", direction: "desc" };
    },
    useCommentsPanelRevealed: () => false,
    useEpicLeftPanelStore: (selector: (state: unknown) => unknown) =>
      selector({
        clearAcknowledgedRootCreatePending: vi.fn(),
        clearLocalRootCreatePending: vi.fn(),
        panelSectionCollapsedByPanelId: {},
        setAcknowledgedRootCreatePending: vi.fn(),
        setActivePanelId: vi.fn(),
        setLocalRootCreatePending: vi.fn(),
      }),
    useLocalRootCreatePending: () => null,
  };
});

vi.mock("@/hooks/epic/use-chat-archive-support", () => ({
  SET_CHAT_ARCHIVED_METHOD: "epic.setChatArchived",
  useChatArchiveSupported: () => testState.archiveSupport === true,
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => testState.deletedArtifactsAvailable,
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => testState.archiveSupport === true,
  useHostMethodSupport: () => testState.archiveSupport,
}));

const ARCHIVE_SUPPORTED_METHODS = vi.hoisted(
  () => new Set(["epic.setChatArchived"]),
);
const ARCHIVE_ABSENT_METHODS = vi.hoisted(() => new Set<string>());
vi.mock(
  "@traycer-clients/shared/host-transport/negotiated-manifest-registry",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/negotiated-manifest-registry")
      >();
    return {
      ...actual,
      getNegotiatedHostMethods: () => {
        if (testState.archiveSupport === null) return null;
        if (!testState.archiveSupport) return ARCHIVE_ABSENT_METHODS;
        return ARCHIVE_SUPPORTED_METHODS;
      },
    };
  },
);

vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  EPIC_COLLABORATORS_OPEN_REFRESH_MS: 5 * 60_000,
  useEpicCollaboratorsQuery: () => ({
    data: undefined,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    query: { dataUpdatedAt: 0, refetch: vi.fn() },
  }),
}));

vi.mock("@/lib/epic-selectors", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribeRecords = (listener: () => void): (() => void) => {
    storeListeners.add(listener);
    return () => {
      storeListeners.delete(listener);
    };
  };
  const subscribeActivityTiers = (listener: () => void): (() => void) => {
    testState.activityTierListeners.add(listener);
    return () => {
      testState.activityTierListeners.delete(listener);
    };
  };
  return {
    useEpicCommentRoomAvailability: () => ({ kind: "available" }),
    useAncestorIds: () => new Set<string>(),
    useEpicChatPendingMove: () => false,
    useChildIds: (parentId: string) =>
      testState.tree.childrenByParent[parentId] ?? [],
    useEpicActiveAgentIds: () => testState.activeAgentIds,
    // Awareness reports a tier per working agent. An agent whose host did not
    // classify it reads as "turn", so tests that only set `activeAgentIds` keep
    // their pre-tier behaviour.
    // Subscribed like the real hook, so a tier change re-renders exactly the
    // components that read it.
    useEpicAgentActivityTiers: () => {
      const tierById = useSyncExternalStore(
        subscribeActivityTiers,
        () => testState.activityTierById,
      );
      return new Map(
        [...testState.activeAgentIds].map((id) => [
          id,
          tierById.get(id) ?? "turn",
        ]),
      );
    },
    // ChatProgressIcon reads the REGISTERED (keyed, non-throwing) selector for
    // the same data, so a whole-module mock has to answer that form too.
    useRegisteredEpicAgentActivityTiers: () =>
      new Map(
        [...testState.activeAgentIds].map((id) => [
          id,
          testState.activityTierById.get(id) ?? "turn",
        ]),
      ),
    useChatById: () => null,
    useEpicArtifact: (artifactId: string | null) => {
      if (artifactId === null) return null;
      const node = testState.tree.nodeById[artifactId];
      if (node === undefined) return null;
      return {
        id: node.id,
        kind: node.type,
        title: node.title,
        updatedAt: node.updatedAt,
      };
    },
    useEpicArchivedNodeIds: () => testState.archivedIds,
    useEpicArtifactRecords: () =>
      useSyncExternalStore(subscribeRecords, () => testState.records),
    // Dedup input for the cloud-chat section. Empty: this suite is about the
    // LOCAL tree, and the section hides itself when the cloud list has nothing
    // to add - which, with no host client bound here, it never does.
    useEpicChatIds: () => (rowRenderMode.stable ? NO_CHAT_IDS : []),
    useEpicChatRecordListAuthoritative: () =>
      testState.chatRecordListAuthoritative,
    useEpicChatRecordListFailed: () => testState.chatRecordListFailed,
    useEpicChatPublicationRedirectRevision: () =>
      testState.chatPublicationRedirectRevision,
    useEpicChatPublicationRedirectRevisionSupported: () =>
      testState.chatPublicationRedirectRevisionSupported,
    useEpicChatIdsNamedByCloudRows: () => [],
    useEpicFileArtifactViewer: () => null,
    useEpicArtifactStatus: (artifactId: string) =>
      testState.tree.nodeById[artifactId]?.status ?? null,
    useEpicConnectionStatus: () => testState.connectionStatus,
    useEpicNodeArchived: (nodeId: string) =>
      testState.archivedIds.includes(nodeId),
    useEpicNodeHostId: (nodeId: string) =>
      testState.rowHostIdByNode[nodeId] ?? testState.rowHostId,
    useEpicNodeHostIds: (nodeIds: ReadonlyArray<string>) =>
      nodeIds.map((nodeId) =>
        Object.hasOwn(testState.rowHostIdByNode, nodeId)
          ? testState.rowHostIdByNode[nodeId]
          : (testState.rowHostId ?? "host-1"),
      ),
    useEpicNodeOwnerUserId: () => "user-1",
    useEpicNodeOwnerKind: () => "chat",
    // The row's last-activity time. Production reads the chat/TUI PROJECTION
    // rather than the tree node (the node's copy lags - see the selector's doc),
    // but these fixtures only ever set it on the node, so the fake sources it
    // from there. Rows without one read 0, which the row renders as no time.
    useEpicNodeUpdatedAt: (nodeId: string) => {
      return testState.tree.nodeById[nodeId]?.updatedAt ?? 0;
    },
    useEpicPermissionRole: () => testState.permissionRole,
    useRegisteredEpicPermissionRole: () => testState.permissionRole,
    useEpicShown: () => testState.snapshotLoaded,
    useEpicSnapshotMeta: () => ({ epicLight: { title: "Test epic" } }),
    useEpicTreeIndex: () =>
      useSyncExternalStore(subscribeRecords, () => testState.tree),
    useEpicTreeNode: (nodeId: string) =>
      testState.tree.nodeById[nodeId] ?? null,
    useRootIds: () => testState.tree.rootIds,
  };
});

function fakeEpicStoreState() {
  const chatRecords = testState.records.filter(
    (record) => record.type === "chat",
  );
  return {
    commentThreads: { byArtifactId: {} },
    snapshotLoaded: testState.snapshotLoaded,
    aheadTakenBack: null,
    installedArm: testState.installedArm,
    artifactRecordMode: testState.artifactRecordMode,
    artifactRecordDisplayMode: testState.artifactRecordDisplayMode,
    // Whether the chat record list has answered. True in every fixture that
    // predates the delete disclosure's readiness read, which is the settled
    // state every count assertion here is about.
    chatRecordListAuthoritative: testState.chatRecordListAuthoritative,
    chatPublicationRedirectRevision: testState.chatPublicationRedirectRevision,
    chatPublicationRedirectRevisionSupported:
      testState.chatPublicationRedirectRevisionSupported,
    chatPublicationTargetCoverage: [],
    chatRecordListAnswerSequence: createStore<number>(() => 0),
    recordChatPublicationRedirectRevision: () => undefined,
    // The list's sort-clock override reads the record heads, which these
    // fixtures still publish none of, so the override stays empty and every
    // row sorts by the stamp on its node; `chats` itself is populated below
    // so the real `useEpicNodeHostIds`/`useSurfaceHostPin` selector can see
    // this task's chat hosts.
    chatRecordHeads: {},
    chatRecordStarters: {},
    chatRecordPublicIds: {},
    recordStandIns: EMPTY_RECORD_STAND_INS,
    chats: {
      allIds: [
        ...chatRecords.map((record) => record.id),
        ...(testState.survivingBot ? ["chat-survivor"] : []),
      ],
      byId: Object.fromEntries(
        // Each chat states its kind, as every chat a host has labelled does:
        // a kind-less one would carry "Not ready yet", which is not what
        // these rows are about.
        [
          ...chatRecords.map((record) => ({
            id: record.id,
            title: record.name,
            hostId: record.hostId,
            chatKind: record.parentId === null ? "bot" : "agent",
          })),
          ...(testState.survivingBot
            ? [
                {
                  id: "chat-survivor",
                  title: "Survivor bot",
                  hostId: testState.rowHostId,
                  chatKind: "bot",
                },
              ]
            : []),
        ].map((chat) => [
          chat.id,
          {
            ...chat,
            // What the bot rule reads of a chat: active, settled, not moving.
            archivedAt: null,
            pendingMove: false,
            createdAt: 0,
            updatedAt: 0,
          },
        ]),
      ),
    },
    // A store always carries the task's chat migration, which a chat row's
    // read-only mark reads.
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    // The tree index, because the row-level tree reads subscribe HERE now
    // rather than through `useEpicTreeIndex`. A row that used to take the
    // whole slice re-rendered on every record change; it now selects its own
    // answer out of the store, so this fake has to carry what production
    // reads. Same object the `epic-selectors` fake hands back, so the two
    // mocks cannot disagree about the shape of the tree.
    tree: testState.tree,
    artifacts: {
      allIds: testState.records
        .filter((record) => record.type !== "chat")
        .map((record) => record.id),
      byId: Object.fromEntries(
        testState.records.map((record) => [
          record.id,
          {
            id: record.id,
            kind: record.type,
            parentId: record.parentId,
            status: record.status,
            createdAt: record.createdAt,
            title: record.name,
            updatedAt: 1,
          },
        ]),
      ),
    },
    // The task panel's chat census reads Deleted artifacts too, which this
    // fake has none of.
    deletedArtifacts: { allIds: [], byId: {} },
  };
}

const taskStateSelection = vi.hoisted(() => ({ supported: false }));
vi.mock(
  "@traycer-clients/shared/host-transport/served-stream-majors",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/served-stream-majors")
    >()),
    get TASK_STATE_SELECTION_SUPPORTED(): boolean {
      return taskStateSelection.supported;
    },
  }),
);

vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (selector: (state: unknown) => unknown) =>
    selector(fakeEpicStoreState()),
  useMaybeEpicStore: (selector: (state: unknown) => unknown) =>
    selector(fakeEpicStoreState()),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-client-for-host-id")
    >();
  return {
    ...actual,
    useHostClientForHostId: () => testState.rowHostClient,
  };
});

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    data: {
      providers: [
        {
          providerId: "claude-code",
          profiles: [],
        },
      ],
    },
  }),
}));

// `importOriginal` keeps the real `tilePlacement` defaults: a row click runs
// the real `openTile` seam, which reads placement off `getState()`.
vi.mock("@/stores/settings/settings-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/settings/settings-store")>();
  const state = {
    artifactIconColorMode: "none",
    artifactIconColors: {
      chat: undefined,
      review: undefined,
      spec: undefined,
      story: undefined,
      ticket: undefined,
    },
    tilePlacement: actual.DEFAULT_TILE_PLACEMENT_SETTINGS,
    uiFontSize: actual.DEFAULT_UI_FONT_SIZE,
  };
  return {
    ...actual,
    useSettingsStore: Object.assign(
      (selector: (settingsState: typeof state) => unknown) => selector(state),
      {
        getState: () => state,
        // `theme-applier` subscribes at module load, and this graph reaches it.
        subscribe: () => () => undefined,
      },
    ),
  };
});

import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import {
  EpicLeftPanelHost,
  EpicLeftPanelLoadingHost,
} from "@/components/epic-canvas/sidebar/epic-sidebar";
import {
  BASE_PAD_LEFT,
  INDENT_PX,
} from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { useBotLeavingStore } from "@/stores/task-bots/bot-leaving-store";
import { EMPTY_RECORD_STAND_INS } from "@/stores/epics/open-epic/types";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

const TAB_ID = "tab-1";
const EPIC_ID = "epic-1";
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false },
    mutations: { retry: false },
  },
});

function render(ui: ReactElement) {
  return renderWithoutQueryClient(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <SnapshotLoadingProvider
          value={{
            snapshotLoaded: testState.snapshotLoaded,
            snapshotFetchError: null,
          }}
        >
          {children}
        </SnapshotLoadingProvider>
      </QueryClientProvider>
    ),
  });
}

// `isCloudChatListSettled` / `cloudChatListAuthorizesRecordSweep` now take the
// cloud-capability verdict as a required argument, read here off the REAL
// `useAuthStore` (only `useCloudChatList` itself is stubbed above). The store
// defaults to `signed-out`, under which every "settled" assertion in this
// file would fail closed vacuously - stage `signed-in` for the whole file,
// module-scope, so every describe block below gets it without its own copy.
beforeEach(() => {
  queryClient.clear();
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  cleanup();
  taskStateSelection.supported = false;
  testState.disposeRealHostBinding?.();
  testState.disposeRealHostBinding = null;
  testState.realHostBinding = null;
  testState.useRealFleetIndicators = false;
  testState.realFleetHookRenders = 0;
  testState.useRealAddressableHost = false;
  testState.useRealServingHost = false;
  testState.rowHostIdByNode = {};
  queryClient.clear();
  useAppLocalNotificationsStore.getState().resetForTests();
  // Zustand stores are module scope, so a status staged here outlives this
  // file inside the same worker.
  useAuthStore.setState({ status: "signed-out" });
  useSelectionAuthorityStore.getState().reset();
  testState.survivingBot = true;
  storeListeners.clear();
  useBotLeavingStore.setState({ leaving: {} });
});

/** What deleting the seeded tree's root sends, with its subtree as confirmed. */
const SPEC_ROOT_DELETE: TestDeleteArtifactVariables = {
  epicId: EPIC_ID,
  artifactId: "spec-root",
  confirmedWitness: {
    kind: "delete-artifact",
    taskId: EPIC_ID,
    artifact: { id: "spec-root", kind: "spec", createdAt: 1 },
    parentId: null,
    descendants: [
      {
        artifact: { id: "ticket-child", kind: "ticket", createdAt: 1 },
        parentId: "spec-root",
      },
    ],
  },
};

describe("epic sidebar selection mode", () => {
  beforeEach(() => {
    testState.deleteArtifactMutateAsync.mockResolvedValue({ deleted: true });
    testState.deleteChatMutateAsync.mockResolvedValue({ deleted: true });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    testState.sessionReady = true;
    testState.snapshotLoaded = true;
    testState.installedArm = "legacy";
    testState.artifactRecordMode = null;
    testState.artifactRecordDisplayMode = null;
    testState.chatRecordListAuthoritative = true;
    testState.chatRecordListFailed = false;
    testState.chatPublicationRedirectRevision = null;
    testState.chatPublicationRedirectRevisionSupported = null;
    testState.deletedArtifactsAvailable = false;
    testState.deleteArtifactMutation = null;
    testState.realOpenEpicHandle = null;
    testState.activeArtifactId = null;
    testState.openTileContentIds = new Set<string>();
    testState.chatFilterOwnership = "all";
    testState.activeLeftPanelId = "artifacts";
    testState.expandedIds = new Set<string>();
    testState.tree = {
      rootIds: [],
      childrenByParent: {},
      nodeById: {},
    };
    testState.records = [];
    testState.indicatorChats = {};
    testState.indicatorChatsByHost = {};
    testState.activeAgentIds = new Set<string>();
    testState.activityTierById = new Map();
    testState.permissionRole = "owner";
    testState.connectionStatus = "open";
    testState.archiveSupport = true;
    testState.archiveVisibility = "unarchived";
    testState.archivedIds = [];
    testState.openArtifactById = {};
    testState.openTileByIdentity = {};
    testState.rowHostId = "host-1";
    testState.rowHostIdByNode = {};
    testState.preparedOpenRefs = [];
    testState.rowHostEntry = { hostId: "host-1" };
    testState.rowHostClient = { getActiveHostId: () => "host-1" };
    testState.activeHostClient = { getActiveHostId: () => "host-1" };
    testState.sessionHandleByChatId = {};
    useNewConversationModalStore.getState().resetForTests();
    useNewConversationModalOpenStore.getState().close();
    useAppDialogStore.getState().closeDialog();
    usePanelHeaderSearchStore.setState(
      usePanelHeaderSearchStore.getInitialState(),
      true,
    );
    useSidebarNodeRevealStore.setState(
      { requestsByViewTabId: {}, visibleByViewTabId: {} },
      true,
    );
  });

  it("scrolls to and flash-highlights a requested artifact row", async () => {
    seedArtifactTree();
    usePanelHeaderSearchStore
      .getState()
      .openSearch(TAB_ID, "artifacts", "no match");
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    requestSidebarNodeReveal(TAB_ID, "ticket-child");

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    const row = screen.getByRole("button", { name: /^Child ticket/ });
    await waitFor(() => {
      expect(scrollIntoView.mock.instances).toContain(row);
    });
    expect(row.dataset.sidebarRevealHighlighted).toBe("true");
    expect(screen.getByRole("button", { name: /^Child ticket/ })).toBe(row);
    expect(
      usePanelHeaderSearchStore.getState().openBySurfaceKey[
        panelHeaderSearchSurfaceKey(TAB_ID, "artifacts")
      ],
    ).toBeUndefined();
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB_ID],
    ).toBeUndefined();
  });

  it("flash-highlights an artifact row while it is being renamed", async () => {
    seedArtifactTree();
    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);
    openRowMore("ticket-child");
    fireEvent.click(dropdownItem("rename-ticket-child"));

    act(() => requestSidebarNodeReveal(TAB_ID, "ticket-child"));

    const row = document.querySelector<HTMLElement>(
      '[data-sidebar-node-id="ticket-child"]',
    );
    await waitFor(() => {
      expect(row?.dataset.sidebarRevealHighlighted).toBe("true");
    });
  });

  it("keeps artifact header actions in stable create, more, sort order", () => {
    seedArtifactTree();

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    const section = screen.getByTestId("epic-left-panel-section-artifacts");
    expect(section.firstElementChild?.className).toContain("@container");
    const add = screen.getByRole("button", { name: "Add artifact" });
    const more = screen.getByTestId("epic-sidebar-more-artifacts");
    const sort = screen.getByRole("button", { name: "Sort artifacts" });
    expect(add.compareDocumentPosition(more)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(more.compareDocumentPosition(sort)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(more.className).not.toContain("hidden");

    fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
    expect(
      screen.getByTestId("epic-sidebar-artifact-selection-count").className,
    ).toContain("@max-[21rem]:hidden");
    expect(
      section.querySelector('[data-panel-header-mode="selection"]'),
    ).not.toBeNull();
  });

  it("renders the loading panels before the epic session handle exists", () => {
    testState.sessionReady = false;

    render(<EpicLeftPanelLoadingHost epicId={EPIC_ID} tabId={TAB_ID} />);

    expect(screen.getByTestId("epic-sidebar")).not.toBeNull();
  });

  it("replaces the loading panel with the kept task's unpaged tree after the v1 projection arrives", () => {
    taskStateSelection.supported = true;
    testState.installedArm = "lanes";
    const view = render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    expect(screen.getByTestId("artifacts-panel-skeleton")).not.toBeNull();

    seedArtifactTree();
    testState.artifactRecordMode = {
      pair: "state1",
      authorityEpoch: "kept-epoch",
      replicaGeneration: 1,
      cycle: 2,
    };
    view.rerender(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
    expect(screen.getByTestId("epic-sidebar-item-spec-root")).not.toBeNull();
    expect(screen.getByTestId("epic-sidebar-item-ticket-child")).not.toBeNull();
  });

  it("shows the empty artifact panel state when there are no artifacts", () => {
    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    expect(screen.getByTestId("epic-artifact-sidebar-empty")).not.toBeNull();
    expect(screen.getByText("No artifacts yet.")).not.toBeNull();
  });

  /**
   * "This will ALSO delete" is what the selection does not already name, so a
   * selection holding both the spec and its only ticket adds nothing. It used
   * to read "Nested items under selected rows may also be deleted." - a hedge
   * that was wrong in both directions: vague where the tree knows the count,
   * and alarming where there is nothing extra to delete.
   */
  it("says nothing extra when the whole artifact subtree is selected", async () => {
    seedArtifactTree();

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    expect(within(dialog).queryByTestId("confirm-cascade-meta")).toBeNull();
    expect(
      within(dialog).getByText("This action cannot be undone."),
    ).toBeTruthy();
  });

  /**
   * Two spec roots, one ticket each: the selection names only the roots, so
   * both tickets are extra, and the sentence addresses the roots as "them".
   */
  it("counts the artifacts a whole selection takes with it and addresses them as them", async () => {
    const specA = treeNode("spec-a", null, "Spec A", "spec");
    const specB = treeNode("spec-b", null, "Spec B", "spec");
    const ticketA = treeNode("ticket-a", "spec-a", "Ticket A", "ticket");
    const ticketB = treeNode("ticket-b", "spec-b", "Ticket B", "ticket");
    testState.expandedIds = new Set<string>();
    testState.tree = {
      rootIds: ["spec-a", "spec-b"],
      childrenByParent: { "spec-a": ["ticket-a"], "spec-b": ["ticket-b"] },
      nodeById: {
        "spec-a": specA,
        "spec-b": specB,
        "ticket-a": ticketA,
        "ticket-b": ticketB,
      },
    };
    testState.records = [specA, specB, ticketA, ticketB].map(recordFromNode);

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
    fireEvent.click(screen.getByTestId("epic-sidebar-select-spec-a"));
    fireEvent.click(screen.getByTestId("epic-sidebar-select-spec-b"));
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    expect(within(dialog).getByTestId("confirm-cascade-meta").textContent).toBe(
      "This will also delete 2 tickets nested under them.",
    );
  });

  it("keeps artifact add inline and exposes ellipsis actions on right-click", async () => {
    seedArtifactTree();

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    expect(screen.getByTestId("epic-sidebar-add-spec-root")).not.toBeNull();
    fireEvent.contextMenu(screen.getByTestId("epic-sidebar-item-spec-root"));

    expect(
      await screen.findByRole("menuitem", { name: "Export as Markdown" }),
    ).not.toBeNull();
    expect(screen.getByRole("menuitem", { name: "Rename" })).not.toBeNull();
    expect(screen.getByRole("menuitem", { name: "Delete" })).not.toBeNull();
  });

  it("keeps the Artifacts overflow actions available during search", () => {
    seedArtifactTree();
    usePanelHeaderSearchStore
      .getState()
      .openSearch(TAB_ID, "artifacts", "spec");

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    expect(
      screen.getByRole("button", { name: "More artifact actions" }),
    ).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Collapse all" })).toBeTruthy();
    expect(
      screen.queryByRole("menuitem", { name: "Search artifacts" }),
    ).toBeNull();
  });

  describe("overflow menu search entry, through the real menu", () => {
    beforeEach(() => {
      dropdownMenuMode.real = true;
    });

    afterEach(() => {
      dropdownMenuMode.real = false;
    });

    // Selects the entry the way a click does, then lets Radix finish closing:
    // it hands focus back on a timer after the menu content unmounts, so an
    // assertion made before that timer would pass on a focus that is about to
    // be taken away.
    async function selectOverflowEntry(
      triggerLabel: string,
      entryLabel: string,
    ): Promise<void> {
      fireEvent.pointerDown(
        screen.getByRole("button", { name: triggerLabel }),
        { button: 0, ctrlKey: false },
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: entryLabel }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    }

    it("moves focus from the Artifacts overflow menu into artifact search", async () => {
      seedArtifactTree();

      render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

      await selectOverflowEntry("More artifact actions", "Search artifacts");

      expect(document.activeElement).toBe(
        screen.getByRole("combobox", { name: "Search artifacts" }),
      );
    });
  });

  it("hides artifact selection when there are no artifacts to select", () => {
    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    expect(
      screen
        .getByRole("menuitem", { name: "Select artifacts" })
        .matches(":disabled"),
    ).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Add artifact" }),
    ).not.toBeNull();
  });

  it("exports one artifact from its row actions without a role", () => {
    seedArtifactTree();
    testState.permissionRole = null;

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);
    openRowMore("spec-root");

    fireEvent.click(dropdownItem("export-markdown-spec-root"));

    expect(testState.exportArtifactsMutate).toHaveBeenCalledWith({
      archive: false,
      archiveTitle: null,
      artifacts: [{ id: "spec-root", title: "Root spec" }],
      format: "markdown",
      includeNested: false,
    });
    expect(dropdownItem("rename-spec-root").matches(":disabled")).toBe(true);
    expect(dropdownItem("delete-spec-root").matches(":disabled")).toBe(true);
  });

  it("exports one artifact with everything nested under it from its row actions", () => {
    seedArtifactTree();
    testState.permissionRole = null;

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);
    openRowMore("spec-root");

    fireEvent.click(dropdownItem("export-nested-pdf-spec-root"));

    expect(testState.exportArtifactsMutate).toHaveBeenCalledWith({
      archive: true,
      archiveTitle: "Root spec",
      artifacts: [{ id: "spec-root", title: "Root spec" }],
      format: "pdf",
      includeNested: true,
    });
  });

  it("offers no nested export on a row with nothing under it", () => {
    seedArtifactTree();

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);
    openRowMore("ticket-child");

    expect(
      screen.queryByTestId("epic-sidebar-export-nested-pdf-ticket-child"),
    ).toBeNull();
  });

  it("bulk-exports every selected visible artifact, including descendants", () => {
    seedArtifactTree();
    testState.permissionRole = null;

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
    fireEvent.click(screen.getByTestId("epic-sidebar-select-spec-root"));
    expect(
      screen
        .getByTestId("epic-sidebar-export-selected-markdown")
        .matches(":disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByTestId("epic-sidebar-select-ticket-child"));
    expect(
      screen
        .getByTestId("epic-sidebar-export-selected-markdown")
        .matches(":disabled"),
    ).toBe(false);
    fireEvent.click(
      screen.getByTestId("epic-sidebar-export-selected-markdown"),
    );

    expect(testState.exportArtifactsMutate).toHaveBeenCalledWith({
      archive: true,
      archiveTitle: "Test epic",
      artifacts: [
        { id: "spec-root", title: "Root spec" },
        { id: "ticket-child", title: "Child ticket" },
      ],
      format: "markdown",
      includeNested: false,
    });
    expect(
      screen
        .getByTestId("epic-sidebar-delete-selected-artifacts")
        .matches(":disabled"),
    ).toBe(true);
  });

  it("selects artifact rows explicitly and bulk-deletes topmost selected artifacts", async () => {
    seedArtifactTree();
    const submittedDeletes: TestDeleteArtifactVariables[] = [];
    testState.deleteArtifactMutation = {
      mutateAsync: (variables) => {
        submittedDeletes.push(variables);
        return Promise.resolve({ deleted: true });
      },
    };

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
    expect(
      screen.getByTestId("epic-sidebar-item-ticket-child").style.paddingLeft,
    ).toBe(`${INDENT_PX + BASE_PAD_LEFT}px`);
    expect(
      screen
        .getByTestId("epic-sidebar-delete-selected-artifacts")
        .matches(":disabled"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => expect(submittedDeletes).toHaveLength(1));
    expect(submittedDeletes).toEqual([SPEC_ROOT_DELETE]);
  });

  describe("an open bulk delete confirmation when the task's records change", () => {
    const STATE_1: ArtifactRecordMode = {
      pair: "state1",
      authorityEpoch: "epoch-1",
      replicaGeneration: 1,
      cycle: 1,
    };
    const STATE_2: ArtifactRecordMode = {
      ...STATE_1,
      pair: "state2Index1",
      cycle: 2,
    };

    function openConfirmation() {
      taskStateSelection.supported = true;
      seedArtifactTree();
      testState.installedArm = "lanes";
      testState.artifactRecordMode = STATE_1;
      testState.artifactRecordDisplayMode = STATE_1;
      const submittedDeletes: TestDeleteArtifactVariables[] = [];
      testState.deleteArtifactMutation = {
        mutateAsync: (variables) => {
          submittedDeletes.push(variables);
          return Promise.resolve({ deleted: true });
        },
      };
      const view = render(
        <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />,
      );
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Select artifacts" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));
      fireEvent.click(
        screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
      );
      return {
        submittedDeletes,
        confirm: screen.getByTestId("confirm-action"),
        rerender: () =>
          view.rerender(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />),
      };
    }

    it.each([
      { name: "after the next render", rerender: true },
      { name: "without a render", rerender: false },
    ])(
      "keeps the confirmation and blocks a held-list delete $name",
      async ({ rerender }) => {
        const opened = openConfirmation();

        testState.artifactRecordMode = null;
        if (rerender) {
          opened.rerender();
          expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
          expect(
            screen.getByTestId("epic-sidebar-item-ticket-child"),
          ).toBeTruthy();
          expect(screen.getByTestId("confirm-action")).toBe(opened.confirm);
        }
        fireEvent.click(opened.confirm);
        expect(opened.submittedDeletes).toEqual([]);

        testState.artifactRecordMode = STATE_1;
        opened.rerender();
        fireEvent.click(opened.confirm);
        await waitFor(() =>
          expect(opened.submittedDeletes).toEqual([SPEC_ROOT_DELETE]),
        );
      },
    );

    it.each([
      { name: "on the next render", rerender: true },
      { name: "when confirm is clicked without a render", rerender: false },
    ])(
      "withdraws the confirmation, deleting nothing, once the task reads its artifacts through the index $name",
      async ({ rerender }) => {
        const opened = openConfirmation();

        testState.artifactRecordMode = STATE_2;
        testState.artifactRecordDisplayMode = STATE_2;
        if (rerender) opened.rerender();
        else fireEvent.click(opened.confirm);

        await waitFor(() =>
          expect(screen.queryByTestId("confirm-action")).toBeNull(),
        );
        expect(opened.submittedDeletes).toEqual([]);
        expect(testState.deleteArtifactMutateAsync).not.toHaveBeenCalled();
      },
    );
  });

  it("submits the bulk delete witness for a pool parent with an optimistically moved child", async () => {
    const parentId = "spec-root";
    const sourceId = "spec-source";
    const childId = "ticket-child";
    const predecessorReply = Promise.withResolvers<{
      readonly hostId: string;
    }>();
    const predecessorStarted = Promise.withResolvers<void>();
    const fixture = openPoolWriteAdoptionFixture({
      epoch: "bulk-confirmation",
      epicId: EPIC_ID,
      userId: "test-user",
      artifactIds: [parentId, sourceId, childId],
      initialParents: { [childId]: sourceId },
      write: (_commandId, intent) => {
        if (
          intent.kind === "reparent-artifact" &&
          intent.artifactId === childId
        ) {
          predecessorStarted.resolve();
          return predecessorReply.promise;
        }
        return Promise.resolve({ hostId: POOL_HOST_ID });
      },
    });
    handleHostIds.set(fixture.handle, POOL_HOST_ID);
    useAuthStore.getState().setSignedIn(
      {
        userId: "test-user",
        userName: "Test viewer",
        email: "viewer@example.com",
      },
      { userId: "test-user", username: "test-viewer" },
      [],
    );

    try {
      const moveSubmission = fixture.handle.store
        .getState()
        .submitWriteCommand({
          kind: "reparent-artifact",
          artifactId: childId,
          parentId,
        });
      if (moveSubmission === "busy")
        throw new Error("the fixture unexpectedly occupied its child move");
      const moveId = await moveSubmission;
      if (moveId === null)
        throw new Error("the fixture refused its child move");
      await predecessorStarted.promise;
      await waitFor(() => {
        expect(
          fixture.handle.store.getState().artifacts.byId[childId]?.parentId,
        ).toBe(parentId);
      });

      const parent = {
        ...treeNode(parentId, null, "Root spec", "spec"),
        createdAt: 10,
      };
      const child = {
        ...treeNode(childId, parentId, "Child spec", "spec"),
        createdAt: 10,
      };
      const source = {
        ...treeNode(sourceId, null, "Source spec", "spec"),
        createdAt: 10,
      };
      testState.expandedIds = new Set([parentId]);
      testState.tree = {
        rootIds: [parentId, sourceId],
        childrenByParent: { [parentId]: [childId] },
        nodeById: { [parentId]: parent, [childId]: child, [sourceId]: source },
      };
      testState.records = [parent, child, source].map(recordFromNode);
      testState.realOpenEpicHandle = fixture.handle;

      const actualNodeMutations = await vi.importActual<
        typeof import("@/hooks/epic/use-epic-node-mutations")
      >("@/hooks/epic/use-epic-node-mutations");
      const hookWrapper = ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <EpicSessionContext.Provider value={fixture.handle}>
            {children}
          </EpicSessionContext.Provider>
        </QueryClientProvider>
      );
      const { result } = renderHook(
        () => actualNodeMutations.useEpicDeleteArtifactInBatch(),
        { wrapper: hookWrapper },
      );
      testState.deleteArtifactMutation = result.current;

      render(
        <EpicSessionContext.Provider value={fixture.handle}>
          <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
        </EpicSessionContext.Provider>,
      );
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Select artifacts" }),
      );
      expect(screen.getByTestId(`epic-sidebar-item-${childId}`)).toBeTruthy();
      fireEvent.click(screen.getByTestId(`epic-sidebar-select-${parentId}`));
      fireEvent.click(
        screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
      );
      expect(
        await screen.findByTestId("confirm-destructive-dialog"),
      ).toBeTruthy();
      fireEvent.click(screen.getByTestId("confirm-action"));

      let submittedDelete = fixture.handle.store
        .getState()
        .writeCommands.find(
          (command) => command.intent.kind === "delete-artifact",
        );
      await waitFor(() => {
        submittedDelete = fixture.handle.store
          .getState()
          .writeCommands.find(
            (command) => command.intent.kind === "delete-artifact",
          );
        expect(submittedDelete).toBeDefined();
      });
      if (
        submittedDelete === undefined ||
        submittedDelete.intent.kind !== "delete-artifact"
      ) {
        throw new Error("the confirmed bulk delete was not submitted locally");
      }
      expect(submittedDelete.intent.confirmedWitness).toEqual({
        kind: "delete-artifact",
        taskId: EPIC_ID,
        artifact: { id: parentId, kind: "spec", createdAt: 10 },
        parentId: null,
        descendants: [
          {
            artifact: { id: childId, kind: "spec", createdAt: 10 },
            parentId,
          },
        ],
      });

      predecessorReply.resolve({ hostId: POOL_HOST_ID });
      const [moveOutcome, deleteOutcome] = await Promise.all([
        fixture.handle.store.getState().waitForWriteCommand(moveId),
        fixture.handle.store
          .getState()
          .waitForWriteCommand(submittedDelete.commandId),
      ]);
      expect(moveOutcome.state).toBe("committed");
      expect(deleteOutcome.state).toBe("committed");
    } finally {
      predecessorReply.resolve({ hostId: POOL_HOST_ID });
      fixture.handle.dispose();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("reports one notice for a bulk artifact delete in which every delete failed", async () => {
    const specA = treeNode("spec-a", null, "Spec A", "spec");
    const specB = treeNode("spec-b", null, "Spec B", "spec");
    testState.expandedIds = new Set();
    testState.tree = {
      rootIds: ["spec-a", "spec-b"],
      childrenByParent: {},
      nodeById: { "spec-a": specA, "spec-b": specB },
    };
    testState.records = [specA, specB].map(recordFromNode);
    const toastError = vi.spyOn(toast, "error");
    testState.deleteArtifactMutateAsync.mockImplementation(() =>
      Promise.reject(new Error("write rejected")),
    );

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "Couldn't delete any of the 2 selected artifacts.",
        expect.anything(),
      );
    });
    expect(toastError).toHaveBeenCalledTimes(1);
    toastError.mockRestore();
  });

  it.each([
    "before resume",
    "after resume",
    "during refresh",
    "without a list",
  ] as const)("finishes a bulk delete on records refusal %s", async (order) => {
    const rows = [
      treeNode("spec-one", null, "One", "spec"),
      treeNode("spec-two", null, "Two", "spec"),
    ];
    testState.tree = {
      rootIds: rows.map(({ id }) => id),
      childrenByParent: {},
      nodeById: Object.fromEntries(rows.map((row) => [row.id, row])),
    };
    testState.records = rows.map(recordFromNode);
    testState.installedArm = "lanes";
    testState.artifactRecordMode = WHOLE_LIST_MODE;
    testState.artifactRecordDisplayMode = WHOLE_LIST_MODE;
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const prior = Promise.withResolvers<{ hostId: string }>();
    const send = vi.fn(() => prior.promise);
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: lanes.factories,
      writeCommand: send,
    });
    try {
      await handle.flush();
      if (order !== "without a list")
        lanes.serve(
          laneTask({
            artifactRecords: rows.map(({ id, title }) =>
              laneArtifactRecord({
                id,
                title,
                kind: "spec",
                parentId: null,
                revision: 1,
              }),
            ),
          }),
        );
      await handle.flush();
      const retained = lanes.stateCallbacks();
      if (order !== "without a list") {
        const id = await handle.store.getState().enqueueWriteCommand({
          kind: "update-epic-title",
          title: "In flight",
          updatedAt: 5,
        });
        expect(id).not.toBeNull();
        await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      }
      const resume = () => {
        retained.onConnectionStatus("reconnecting", null, null, "held");
        retained.onNegotiatedMajor?.(1);
        retained.onConnectionStatus("open", null, null, "held");
        retained.onResumed({
          kind: "resumed",
          hasBinaryPayload: false,
          authorityEpoch: "epoch-1",
          position: 0,
          reconciledWithCloud: true,
        });
      };
      testState.realOpenEpicHandle = handle;
      const actual = await vi.importActual<
        typeof import("@/hooks/epic/use-epic-node-mutations")
      >("@/hooks/epic/use-epic-node-mutations");
      const { result } = renderHook(
        () => actual.useEpicDeleteArtifactInBatch(),
        {
          wrapper: ({ children }: { readonly children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>
              <EpicSessionContext.Provider value={handle}>
                {children}
              </EpicSessionContext.Provider>
            </QueryClientProvider>
          ),
        },
      );
      testState.deleteArtifactMutation = result.current;
      const toastError = vi.spyOn(toast, "error");
      render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Select artifacts" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));
      fireEvent.click(
        screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
      );
      fireEvent.click(screen.getByTestId("confirm-action"));
      if (order !== "without a list") {
        await waitFor(() =>
          expect(
            handle.store
              .getState()
              .writeCommands.filter(
                ({ intent }) => intent.kind === "delete-artifact",
              ),
          ).toHaveLength(2),
        );
      }

      if (order === "before resume") {
        retained.onConnectionStatus("reconnecting", null, null, "held");
      } else if (order !== "without a list") {
        resume();
      }
      await handle.flush();
      if (order === "during refresh") {
        prior.resolve({ hostId: "computer" });
        await act(() => handle.flush());
      }
      const fresh = lanes.stateCallbacks();
      if (order === "during refresh") expect(fresh).not.toBe(retained);
      await act(async () => {
        fresh.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: STATE_STREAM_VERSION_UNAVAILABLE,
              reason: "Unavailable",
              retryable: false,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
        await handle.flush();
      });
      await waitFor(() =>
        expect(toastError).toHaveBeenCalledExactlyOnceWith(
          "Couldn't delete any of the 2 selected artifacts.",
          expect.anything(),
        ),
      );
      expect(screen.getByText("2 selected")).toBeTruthy();
      prior.resolve({ hostId: "computer" });
      await handle.flush();
      expect(send).toHaveBeenCalledTimes(order === "without a list" ? 0 : 1);
    } finally {
      handle.dispose();
    }
  });

  it.each([
    {
      restore: "before",
      title:
        "preserves a restored artifact when it comes back before the batch ends",
    },
    {
      restore: "after",
      title:
        "preserves a restored artifact when it comes back after the batch ends",
    },
    {
      restore: "notice after restore",
      title:
        "notifies about a later removal after the bulk Delete was restored before its reply",
    },
    {
      restore: "notice",
      title:
        "keeps the group Delete silent when the list changes before either reply",
    },
  ] as const)("$title", async ({ restore }) => {
    const first = {
      ...treeNode(`spec-one-${restore}`, null, "One", "spec"),
      createdAt: 1000,
    };
    const second = {
      ...treeNode(`spec-two-${restore}`, null, "Two", "spec"),
      createdAt: 1000,
    };
    testState.tree = {
      rootIds: [first.id, second.id],
      childrenByParent: {},
      nodeById: { [first.id]: first, [second.id]: second },
    };
    testState.records = [first, second].map(recordFromNode);
    testState.installedArm = "lanes";
    testState.artifactRecordMode = WHOLE_LIST_MODE;
    testState.artifactRecordDisplayMode = WHOLE_LIST_MODE;
    const firstReply = Promise.withResolvers<{ deleted: boolean }>();
    const secondReply = Promise.withResolvers<{ deleted: boolean }>();
    const replies = new Map([
      [first.id, firstReply],
      [second.id, secondReply],
    ]);
    testState.deleteArtifactMutateAsync.mockImplementation(
      ({ artifactId }: { readonly artifactId: string }) => {
        const reply = replies.get(artifactId);
        if (reply === undefined) throw new Error("unexpected bulk target");
        return reply.promise;
      },
    );

    const { useEpicCanvasStore: canvas, findOpenArtifactInTab } =
      await vi.importActual<typeof import("@/stores/epics/canvas/store")>(
        "@/stores/epics/canvas/store",
      );
    const canvasState = vi
      .spyOn(useEpicCanvasStore, "getState")
      .mockImplementation(canvas.getState);
    const tabId = canvas.getState().openEpicTab(EPIC_ID, "Task");
    const tile = (instanceId: string) =>
      ({
        id: first.id,
        instanceId,
        type: "spec",
        name: first.title,
        hostId: "computer",
      }) as const;
    const oldTile = tile("deleted-tab");
    const restoredTile = tile("restored-tab");
    const historyKeys: string[] = [];
    const openAndClose = (ref: typeof oldTile): string => {
      canvas.getState().openTileInTab(tabId, ref);
      const paneId = canvas.getState().canvasByTabId[tabId]?.activePaneId;
      if (paneId === null || paneId === undefined)
        throw new Error("no active pane");
      canvas.getState().closeCanvasTab(tabId, paneId, ref.instanceId);
      return paneId;
    };
    const goBackTo = (paneId: string, instanceId: string): void => {
      const windowId = `bulk-${restore}-${instanceId}`;
      const historyKey = `traycer-gui-app:last-route:${windowId}`;
      historyKeys.push(historyKey);
      const base = `/epics/${EPIC_ID}/${tabId}`;
      window.localStorage.setItem(
        historyKey,
        JSON.stringify({
          entries: [
            `${base}?focusPaneId=${paneId}&focusTileInstanceId=${instanceId}`,
            base,
          ],
          index: 1,
        }),
      );
      const history = createPersistentMemoryHistory(null, windowId);
      act(() => goBack({ history }));
    };

    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: lanes.factories,
      writeCommand: null,
    });
    try {
      canvas.getState().openTileInTab(tabId, oldTile);
      const target = findOpenArtifactInTab(tabId, oldTile.id);
      if (target === null) throw new Error("Expected the real artifact tab");
      testState.openArtifactById = { [oldTile.id]: target };
      testState.closeCanvasTab.mockImplementation(
        canvas.getState().closeCanvasTab,
      );
      const openInstance = (instanceId: string) =>
        canvas.getState().canvasByTabId[tabId]?.tilesByInstanceId[instanceId];
      const records = [first, second].map(({ id, title }) =>
        laneArtifactRecord({
          id,
          title,
          kind: "spec",
          parentId: null,
          revision: 1,
        }),
      );
      await handle.flush();
      lanes.serve(laneTask({ artifactRecords: records }));
      await handle.flush();
      testState.realOpenEpicHandle = handle;
      render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={tabId} />);
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Select artifacts" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));
      fireEvent.click(
        screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
      );
      fireEvent.click(screen.getByTestId("confirm-action"));
      await waitFor(() =>
        expect(testState.deleteArtifactMutateAsync).toHaveBeenCalledTimes(2),
      );

      await act(async () => {
        lanes.deliverStateDelta({
          ...NO_LANE_STATE_CHANGES,
          artifactTombstones: [
            {
              kind: "spec",
              id: first.id,
              title: first.title,
              deletedAt: "2026-12-27T15:00:00.000Z",
              revision: 2,
            },
          ],
        });
        await handle.flush();
      });
      expect(handle.store.getState().deletedArtifacts.allIds).toContain(
        first.id,
      );
      expect(openInstance(oldTile.instanceId)).toEqual(oldTile);

      const restoreFirst = () =>
        act(async () => {
          lanes.serve(
            laneTask({
              authorityEpoch: "restored-epoch",
              artifactRecords: [{ ...records[0], revision: 3 }],
            }),
          );
          await handle.flush();
          expect(handle.store.getState().artifacts.byId[first.id]?.id).toBe(
            first.id,
          );
        });
      const noticeSweep = () => {
        const state = canvas.getState();
        const openCanvas = state.canvasByTabId[tabId];
        if (!openCanvas) throw new Error("Expected an open task canvas");
        const { artifacts, deletedArtifacts } = handle.store.getState();
        const liveIds = new Set(artifacts.allIds);
        forgetNotifiedRemovedArtifacts(EPIC_ID, liveIds);
        takeRestoredOwnDeletions(
          EPIC_ID,
          state.selfDeletedArtifactIds,
          liveIds,
          deletedArtifacts.byId,
        ).forEach(state.unmarkArtifactSelfDeleted);
        const notify = vi.fn();
        const close = vi.fn(state.closeCanvasTab);
        sweepRemovedCanvasTabs({
          epicId: EPIC_ID,
          tabId,
          canvas: openCanvas,
          indexSessionActive: false,
          keepsTile: (tile) => liveIds.has(tile.id),
          hasLiveRecord: (id) => liveIds.has(id),
          liveArtifactsById: artifacts.byId,
          deletedById: deletedArtifacts.byId,
          selfDeletedIds: canvas.getState().selfDeletedArtifactIds,
          ownArtifactDeletionTabs: state.ownArtifactDeletionTabs,
          removalNoticesSupported: true,
          viewerUserId: "editor",
          resolvePerson: () => null,
          closeCanvasTab: close,
          replaceArtifactTileInTab: vi.fn(),
          createInstanceId: () => "replacement",
          notify,
        });
        return { close, notify };
      };

      if (restore === "notice" || restore === "notice after restore") {
        expect(canvas.getState().selfDeletedArtifactIds.has(first.id)).toBe(
          false,
        );
        const { close, notify } = noticeSweep();
        expect(close).toHaveBeenCalledWith(
          tabId,
          expect.any(String),
          oldTile.instanceId,
        );
        expect(notify).not.toHaveBeenCalled();
        if (restore === "notice after restore") {
          await restoreFirst();
          expect(noticeSweep().notify).not.toHaveBeenCalled();
        }
        await act(async () => {
          firstReply.resolve({ deleted: true });
          secondReply.resolve({ deleted: false });
          await handle.flush();
        });
        expect(canvas.getState().selfDeletedArtifactIds.has(second.id)).toBe(
          false,
        );
        if (restore === "notice after restore") {
          canvas.getState().openTileInTab(tabId, restoredTile);
          await act(async () => {
            lanes.serve(
              laneTask({
                authorityEpoch: "removed-again-epoch",
                deletedArtifacts: [
                  {
                    id: first.id,
                    title: first.title,
                    kind: "spec",
                    deletedAt: "2026-12-27T15:01:00.000Z",
                    revision: 4,
                  },
                ],
              }),
            );
            await handle.flush();
          });
          expect(handle.store.getState().deletedArtifacts.allIds).toContain(
            first.id,
          );
          expect(noticeSweep().notify).toHaveBeenCalledExactlyOnceWith(
            "One was removed",
          );
        }
        return;
      }

      await act(async () => {
        firstReply.resolve({ deleted: true });
        await handle.flush();
      });

      if (restore === "before") await restoreFirst();
      await act(async () => {
        secondReply.resolve({ deleted: true });
        await handle.flush();
      });
      await waitFor(() => expect(screen.queryByText("2 selected")).toBeNull());
      if (restore === "after") {
        expect(openInstance(oldTile.instanceId)).toBeUndefined();
        await restoreFirst();
      } else {
        expect(openInstance(oldTile.instanceId)).toEqual(oldTile);
      }
      const liveTile = restore === "before" ? oldTile : restoredTile;
      const restoredPane = openAndClose(liveTile);
      goBackTo(restoredPane, liveTile.instanceId);
      expect(openInstance(liveTile.instanceId)).toEqual(liveTile);
      expect(testState.markArtifactSelfDeleted).not.toHaveBeenCalled();
    } finally {
      handle.dispose();
      for (const key of historyKeys) window.localStorage.removeItem(key);
      canvas.getState().discardTabState(tabId);
      canvas.getState().unmarkArtifactSelfDeleted(first.id);
      canvas.getState().unmarkArtifactSelfDeleted(second.id);
      testState.closeCanvasTab.mockReset();
      canvasState.mockRestore();
    }
  });

  it("counts one applied, one refused, and one expired delete as distinct batch results", async () => {
    const specA = treeNode("spec-applied", null, "Applied", "spec");
    const specB = treeNode("spec-expired", null, "Expired", "spec");
    const specC = treeNode("spec-refused", null, "Refused", "spec");
    testState.expandedIds = new Set();
    testState.tree = {
      rootIds: [specA.id, specB.id, specC.id],
      childrenByParent: {},
      nodeById: {
        [specA.id]: specA,
        [specB.id]: specB,
        [specC.id]: specC,
      },
    };
    testState.records = [specA, specB, specC].map(recordFromNode);
    const toastError = vi.spyOn(toast, "error");
    const toastMessage = vi.spyOn(toast, "message");
    testState.deleteArtifactMutateAsync.mockImplementation(
      (input: { readonly artifactId: string }) => {
        if (input.artifactId === specA.id) {
          vanishRecord(specA.id);
          return Promise.resolve({ deleted: true });
        }
        if (input.artifactId === specB.id) {
          return Promise.reject(new ExpiredEpicWriteOutcomeError());
        }
        return Promise.reject(forbidden("epic.deleteArtifact"));
      },
    );

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(testState.deleteArtifactMutateAsync).toHaveBeenCalledTimes(3);
      expect(toastError).toHaveBeenCalledWith(
        "Couldn't confirm all 3 selected artifacts were deleted. Check them and delete any that weren't. You don't have permission to do that.",
        expect.anything(),
      );
    });
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastMessage).not.toHaveBeenCalled();
    expect(testState.pruneRecoveryTiles).not.toHaveBeenCalled();
    toastError.mockRestore();
    toastMessage.mockRestore();
  });

  it("counts a locally abandoned selected subtree once and keeps unknown rows unconfirmed", async () => {
    const applied = treeNode(
      "spec-applied-replacement",
      null,
      "Applied",
      "spec",
    );
    const abandoned = treeNode(
      "spec-abandoned-replacement",
      null,
      "Abandoned",
      "spec",
    );
    const abandonedChild = treeNode(
      "ticket-abandoned-child-replacement",
      abandoned.id,
      "Covered child",
      "ticket",
    );
    const unknown = treeNode(
      "spec-unknown-replacement",
      null,
      "Unknown",
      "spec",
    );
    testState.expandedIds = new Set([abandoned.id]);
    testState.tree = {
      rootIds: [applied.id, abandoned.id, unknown.id],
      childrenByParent: { [abandoned.id]: [abandonedChild.id] },
      nodeById: {
        [applied.id]: applied,
        [abandoned.id]: abandoned,
        [abandonedChild.id]: abandonedChild,
        [unknown.id]: unknown,
      },
    };
    testState.records = [applied, abandoned, abandonedChild, unknown].map(
      recordFromNode,
    );
    const toastError = vi.spyOn(toast, "error");
    const toastMessage = vi.spyOn(toast, "message");
    testState.deleteArtifactMutateAsync.mockImplementation(
      (input: { readonly artifactId: string }) => {
        if (input.artifactId === applied.id) {
          vanishRecord(applied.id);
          return Promise.resolve({ deleted: true });
        }
        if (input.artifactId === unknown.id) {
          return Promise.reject(new ExpiredEpicWriteOutcomeError());
        }
        return Promise.reject(new PoolReplacementAbandonedWriteError());
      },
    );

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(testState.deleteArtifactMutateAsync).toHaveBeenCalledTimes(3);
      expect(toastError).toHaveBeenCalledWith(
        "Couldn't confirm all 4 selected artifacts were deleted. Check them and delete any that weren't.",
        expect.objectContaining({
          description: undefined,
        }),
      );
    });
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastMessage).not.toHaveBeenCalled();
    expect(testState.pruneRecoveryTiles).not.toHaveBeenCalled();
    toastError.mockRestore();
    toastMessage.mockRestore();
  });

  // Thread taF0r: a row confirmed in the dialog can vanish before the delete
  // is sent, and no request then stands for it. It stays in the count the
  // dialog showed, never as deleted and never as failed: unconfirmed.
  function vanishRecord(id: string): void {
    const { [id]: _vanished, ...remainingNodes } = testState.tree.nodeById;
    testState.tree = {
      rootIds: testState.tree.rootIds.filter((rootId) => rootId !== id),
      childrenByParent: Object.fromEntries(
        Object.entries(testState.tree.childrenByParent).map(
          ([parentId, childIds]) => [
            parentId,
            childIds.filter((childId) => childId !== id),
          ],
        ),
      ),
      nodeById: remainingNodes,
    };
    testState.records = testState.records.filter((record) => record.id !== id);
  }

  function forbidden(method: string): HostRpcError {
    return new HostRpcError({
      code: "FORBIDDEN",
      message: "refused",
      requestId: "req-forbidden",
      method,
      fatalDetails: null,
    });
  }

  it("keeps a selected descendant that vanished under a selected artifact in the dialog's count, unconfirmed", async () => {
    seedArtifactTree();
    const toastError = vi.spyOn(toast, "error");
    testState.deleteArtifactMutateAsync.mockImplementation(() =>
      Promise.reject(forbidden("epic.deleteArtifact")),
    );

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    expect(screen.getByText("Delete 2 selected artifacts?")).toBeTruthy();
    act(() => {
      vanishRecord("ticket-child");
      const snapshot = handleState();
      for (const listener of storeListeners) listener(snapshot);
    });
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledTimes(1);
    });
    expect(toastError.mock.calls[0]?.[0]).toBe(
      "Couldn't confirm all 2 selected artifacts were deleted. Check them and delete any that weren't. You don't have permission to do that.",
    );
    toastError.mockRestore();
  });

  it("enters artifact selection mode from cmd-click on a row", () => {
    seedArtifactTree();

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);

    expect(screen.queryByTestId("epic-sidebar-select-spec-root")).toBeNull();

    fireEvent.click(screen.getByTestId("epic-sidebar-item-spec-root"), {
      metaKey: true,
    });

    expect(
      screen.getByTestId("epic-sidebar-select-spec-root").matches(":checked"),
    ).toBe(true);
    expect(
      screen
        .getByTestId("epic-sidebar-delete-selected-artifacts")
        .matches(":disabled"),
    ).toBe(false);
  });

  /** Enter select mode, check `ids`, open the artifact delete dialog. */
  function openArtifactDeleteDialog(ids: readonly string[]): void {
    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Select artifacts" }));
    for (const id of ids) {
      fireEvent.click(screen.getByTestId(`epic-sidebar-select-${id}`));
    }
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
  }

  /**
   * The artifact half of the same disagreement: ONE selected spec, two routes
   * to delete it, and select mode said only "This action cannot be undone."
   * while the row menu beside it named the ticket. Asserted as the identical
   * paragraph rather than as two similar strings, because "reads the same" is
   * the claim.
   */
  it("gives one selected artifact the cascade count its own row menu gives", async () => {
    seedArtifactTree();

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);
    fireEvent.click(dropdownItem("delete-spec-root"));
    const fromRowMenu = within(
      await screen.findByTestId("confirm-destructive-dialog"),
    ).getByTestId("confirm-cascade-meta").textContent;
    cleanup();

    openArtifactDeleteDialog(["spec-root"]);

    expect(
      within(
        await screen.findByTestId("confirm-destructive-dialog"),
      ).getByTestId("confirm-cascade-meta").textContent,
    ).toBe(fromRowMenu);
    expect(fromRowMenu).toBe("This will also delete 1 ticket nested under it.");
  });

  /**
   * Both routes, because each reads the host's restore support through its
   * own hook, and the row menu and select mode must not disagree about it.
   */
  it("offers the restore from both routes where the host serves it", async () => {
    seedArtifactTree();
    testState.deletedArtifactsAvailable = true;
    const expected =
      "You can bring it back from Deleted artifacts. Artifacts nested under it come back separately.";

    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);
    fireEvent.click(dropdownItem("delete-spec-root"));
    expect(
      within(await screen.findByTestId("confirm-destructive-dialog")).getByText(
        expected,
      ),
    ).toBeTruthy();
    cleanup();

    openArtifactDeleteDialog(["spec-root"]);
    expect(
      within(await screen.findByTestId("confirm-destructive-dialog")).getByText(
        expected,
      ),
    ).toBeTruthy();
  });

  /**
   * An artifact's subtree is doc-sourced, so the chat record list's readiness
   * does not withhold the count.
   */
  it("states the artifact count while the chat list has not answered", async () => {
    seedArtifactTree();
    testState.chatRecordListAuthoritative = false;

    openArtifactDeleteDialog(["spec-root"]);
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    expect(within(dialog).getByTestId("confirm-cascade-meta").textContent).toBe(
      "This will also delete 1 ticket nested under it.",
    );
    expect(dialog.textContent).not.toContain("Anything nested under");
  });
});

function seedArtifactTree(): void {
  const specRoot = treeNode("spec-root", null, "Root spec", "spec");
  const ticketChild = treeNode(
    "ticket-child",
    "spec-root",
    "Child ticket",
    "ticket",
  );
  testState.expandedIds = new Set(["spec-root"]);
  testState.tree = {
    rootIds: ["spec-root"],
    childrenByParent: { "spec-root": ["ticket-child"] },
    nodeById: {
      "spec-root": specRoot,
      "ticket-child": ticketChild,
    },
  };
  testState.records = [specRoot, ticketChild].map(recordFromNode);
}

function treeNode(
  id: string,
  parentId: string | null,
  title: string,
  type: TestTreeNode["type"],
): TestTreeNode {
  return {
    id,
    parentId,
    title,
    type,
    status: type === "ticket" ? 0 : null,
    createdAt: 1,
    updatedAt: 2,
  };
}

function recordFromNode(node: TestTreeNode): TestRecord {
  return {
    id: node.id,
    parentId: node.parentId,
    name: node.title,
    type: node.type,
    status: node.status,
    createdAt: node.createdAt,
    hostId: "host-1",
  };
}

describe("tree rows whose drag is off", () => {
  afterEach(cleanup);

  it("are not announced as disabled: an artifact row in selection mode", () => {
    seedArtifactTree();
    render(<EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />);
    const row = screen.getByTestId("epic-sidebar-item-spec-root");
    fireEvent.click(row, { metaKey: true });
    expect(
      screen.getByTestId("epic-sidebar-select-spec-root").matches(":checked"),
    ).toBe(true);

    expect(row.hasAttribute("aria-disabled")).toBe(false);
  });
});

/**
 * The artifact tree on the phone's task drawer, through the real tree and the
 * real tile-open seam: the harness above is what standing it up costs.
 */
describe("artifact tree on a mounting surface", () => {
  afterEach(cleanup);
  beforeEach(() => {
    testState.preparedOpenRefs = [];
  });

  function mountedArtifactSurface(
    overrides: Partial<ArtifactTreeSurface>,
  ): ArtifactTreeSurface {
    return {
      onRowActivated: () => undefined,
      revealRowControls: true,
      ...overrides,
    };
  }

  function renderArtifactsOnSurface(surface: ArtifactTreeSurface | null) {
    seedArtifactTree();
    return render(
      <ArtifactTreeSurfaceContext.Provider value={surface}>
        <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
      </ArtifactTreeSurfaceContext.Provider>,
    );
  }

  it("opens the artifact and then hands the surface its tap", () => {
    const onRowActivated = vi.fn();
    renderArtifactsOnSurface(mountedArtifactSurface({ onRowActivated }));

    fireEvent.click(screen.getByTestId("epic-sidebar-item-spec-root"));

    expect(testState.preparedOpenRefs.map((ref) => ref.id)).toEqual([
      "spec-root",
    ]);
    expect(onRowActivated).toHaveBeenCalledOnce();
  });

  it("hands the surface the tap of the artifact already in front too", () => {
    testState.activeArtifactId = "spec-root";
    const onRowActivated = vi.fn();
    renderArtifactsOnSurface(mountedArtifactSurface({ onRowActivated }));

    fireEvent.click(screen.getByTestId("epic-sidebar-item-spec-root"));

    expect(onRowActivated).toHaveBeenCalledOnce();
  });

  it("opens an artifact on the desktop column, which mounts no surface", () => {
    renderArtifactsOnSurface(null);

    fireEvent.click(screen.getByTestId("epic-sidebar-item-spec-root"));

    expect(testState.preparedOpenRefs.map((ref) => ref.id)).toEqual([
      "spec-root",
    ]);
  });

  it("shows the row's controls with their own hit area when the surface reveals them", () => {
    renderArtifactsOnSurface(mountedArtifactSurface({}));

    const more = screen.getByTestId("epic-sidebar-more-spec-root");
    expect(more.hasAttribute("data-row-press-trigger")).toBe(true);
    expect(more.querySelector("svg")).toBeNull();

    const add = screen.getByTestId("epic-sidebar-add-spec-root");
    expect(add.className).not.toContain("opacity-0");
    expect(add.hasAttribute("data-own-hit-area")).toBe(true);
  });

  it("keeps the controls hover-revealed and compact when the surface does not reveal them", () => {
    renderArtifactsOnSurface(
      mountedArtifactSurface({ revealRowControls: false }),
    );

    for (const id of [
      "epic-sidebar-more-spec-root",
      "epic-sidebar-add-spec-root",
    ]) {
      const control = screen.getByTestId(id);
      expect(control.className).toContain("opacity-0");
      expect(control.className).not.toContain("before:inset-x-[calc(");
      expect(control.hasAttribute("data-own-hit-area")).toBe(false);
    }
  });

  it("opens a finger's long press as the row's own … menu", async () => {
    vi.useFakeTimers();
    renderArtifactsOnSurface(mountedArtifactSurface({}));
    const expanded = (): string | null =>
      screen
        .getByTestId("epic-sidebar-more-spec-root")
        .getAttribute("aria-expanded");
    expect(expanded()).toBe("false");

    fireEvent.pointerDown(screen.getByTestId("epic-sidebar-item-spec-root"), {
      pointerType: "touch",
      isPrimary: true,
      clientX: 60,
      clientY: 120,
    });
    act(() => {
      vi.advanceTimersByTime(700);
    });
    vi.useRealTimers();

    // The trigger is replaced by the real one as the menu mounts.
    await waitFor(() => {
      expect(expanded()).toBe("true");
    });
    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
    // A menu abandoned open under fake timers would corrupt the next test's.
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  describe("a pen's long press and contextmenu", () => {
    /** A `contextmenu` the way a browser reports who made it. */
    function contextMenuBy(target: HTMLElement, pointerType: "pen"): void {
      const event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 50,
        clientY: 60,
      });
      Object.defineProperty(event, "pointerType", { value: pointerType });
      fireEvent(target, event);
    }

    /** The x of every `contextmenu` that reached something other than the row. */
    function forwardedPoints(row: HTMLElement): {
      stop: () => void;
      xs: number[];
    } {
      const xs: number[] = [];
      const listener = (event: MouseEvent): void => {
        if (event.target !== row) xs.push(event.clientX);
      };
      document.addEventListener("contextmenu", listener, true);
      return {
        xs,
        stop: () => document.removeEventListener("contextmenu", listener, true),
      };
    }

    it("opens a pen's long press as the context menu at the pen, not the …", () => {
      vi.useFakeTimers();
      renderArtifactsOnSurface(mountedArtifactSurface({}));
      const row = screen.getByTestId("epic-sidebar-item-spec-root");
      const forwarded = forwardedPoints(row);
      try {
        fireEvent.pointerDown(row, {
          pointerType: "pen",
          isPrimary: true,
          clientX: 60,
          clientY: 120,
        });
        act(() => {
          vi.advanceTimersByTime(700);
        });

        expect(forwarded.xs).toEqual([60]);
        expect(
          screen
            .getByTestId("epic-sidebar-more-spec-root")
            .getAttribute("aria-expanded"),
        ).toBe("false");
      } finally {
        forwarded.stop();
        vi.useRealTimers();
      }
    });

    it("opens a pen's contextmenu as the context menu at the pen", () => {
      renderArtifactsOnSurface(mountedArtifactSurface({}));
      const row = screen.getByTestId("epic-sidebar-item-spec-root");
      const forwarded = forwardedPoints(row);
      try {
        contextMenuBy(row, "pen");

        expect(forwarded.xs).toEqual([50]);
        expect(
          screen
            .getByTestId("epic-sidebar-more-spec-root")
            .getAttribute("aria-expanded"),
        ).toBe("false");
      } finally {
        forwarded.stop();
      }
    });
  });

  it("opens a mouse right-click as the context menu at the pointer", () => {
    renderArtifactsOnSurface(mountedArtifactSurface({}));
    const rowButton = screen.getByTestId("epic-sidebar-item-spec-root");
    const forwarded: number[] = [];
    const onContextMenu = (event: MouseEvent): void => {
      if (event.target !== rowButton) forwarded.push(event.clientX);
    };
    document.addEventListener("contextmenu", onContextMenu, true);
    try {
      fireEvent.contextMenu(rowButton, { clientX: 50, clientY: 60 });

      expect(forwarded).toEqual([50]);
      expect(
        screen
          .getByTestId("epic-sidebar-more-spec-root")
          .getAttribute("aria-expanded"),
      ).toBe("false");
    } finally {
      document.removeEventListener("contextmenu", onContextMenu, true);
    }
  });

  it("folds a branch from the finger chevron without opening the row", () => {
    rowRenderMode.stable = true;
    STABLE_EXPANSION_ACTIONS.collapse.mockClear();
    try {
      renderArtifactsOnSurface(mountedArtifactSurface({}));

      fireEvent.click(screen.getByTestId("tree-finger-chevron"));

      expect(STABLE_EXPANSION_ACTIONS.collapse).toHaveBeenCalledOnce();
      expect(testState.preparedOpenRefs).toEqual([]);
    } finally {
      rowRenderMode.stable = false;
    }
  });
});
