import "@/components/layout/shell/__tests__/row-menu-list-host-stubs";

/**
 * `SideTabStrip`, the vertical presentation of the task tabs, mounted over the
 * real controller, the real per-tab hook and the real row kit. It pins what
 * the strip owes the shell: it never disappears (the top block and the foot
 * stand with no tabs and before hydration), one presentation registers the
 * strip's keybindings exactly once, the rows carry every per-tab behaviour
 * (leader badges, reveal, rename, menu, the waiting chip), the rail swaps rows
 * for tiles, a split is one joined pair, there is no hidden-tabs menu, and the
 * macOS title row appears only when the strip owns the title bar.
 */
import { useEffect } from "react";
import userEvent from "@testing-library/user-event";
import {
  customTaskLabel,
  labelledOrganization,
  labelsView,
  organizationContextOf,
  ownTaskLabel,
  systemTaskLabel,
} from "@/__tests__/organization-label-fixtures";
import { OrganizationContext } from "@/hooks/organization/organization-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useNavigate,
  type RouterHistory,
} from "@tanstack/react-router";
import "fake-indexeddb/auto";
import {
  createChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";
import {
  openSentDraft,
  closeSentDraft,
} from "@/stores/epics/initial-chat-handoff-store";
import { pointerEvent } from "@/components/epic-canvas/canvas/__tests__/test-pointer-events";
import { useLandingPaneAnchorStore } from "@/components/home/terminal-panel/landing-pane-anchor-store";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { TaskListInDrawerContext } from "@/components/layout/tabs/side-strip/task-list-in-drawer";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { useStripDisclosureStore } from "@/components/layout/tabs/side-strip/strip-disclosure";
import { stripTaskRowId } from "@/components/layout/tabs/side-strip/strip-task-group";
import {
  chatProjection,
  coolAllEpics,
  titleWarmEpic,
  warmEpic,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  MobileSidebarRoomContext,
  MobileStripFormContext,
  type MobileSidebarRoom,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { SheetJoinScope } from "@/components/layout/tabs/sheet-join";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  SIDE_STRIP_RAIL_WIDTH_PX,
  SIDE_STRIP_SNAP_TO_RAIL_BELOW_PX,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { EpicWaitingReason } from "@/hooks/epic/use-epic-activity-status";
import type { TaskPinnedState } from "@/hooks/epic/use-epic-task-pinned-states-query";
import type { StripTabItemInput } from "@/components/layout/tabs/use-strip-tab-item";
import { TASK_PIN_VIEWER } from "@/components/layout/__tests__/task-pin-host-fixture";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { getDefaultBindings, type ActionId } from "@/lib/keybindings/actions";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import type {
  HostNotificationEntryV23,
  HostNotificationsCloudFeedRowV112,
} from "@traycer/protocol/host/notifications/contracts";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { registerNewTaskTarget } from "@/components/task-bots/new-conversation-actions";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { cloudRow } from "@/components/layout/tabs/side-strip/__tests__/strip-sections-fixture";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { usePaneEmphasisStore } from "@/stores/epics/canvas/pane-emphasis-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { HEADER_TAB_DND_TYPE } from "@/components/layout/tabs/header-tab-dnd";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useDockedSidebarStore } from "@/stores/layout/docked-sidebar-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import {
  openHeldHistoryTab,
  openHeldSettingsTab,
} from "@/stores/tabs/__tests__/system-tab-test-support";
import { executeTabSplitCommand } from "@/stores/tabs/tab-split-commands";
import { useTitleBarDragStore } from "@/stores/layout/title-bar-drag-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import type { TabRef } from "@/stores/tabs/types";
import {
  listTaskLightSchema,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { TASK_LIST_SECTION_ROWS_CLASS } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  holdChatSession,
  pendingApproval,
} from "@/stores/chats/test-support/held-chat-session";

// The foot's account row shows a signed-in user (never `SignInButton`, which
// reaches `useAuthService` and throws outside a `<HostRuntimeProvider>` this
// harness does not mount - the strip's own render is what every case here is
// about).
const AUTH_PROFILE = {
  userId: "u-1",
  userName: "Ada",
  email: "ada@example.com",
  avatarUrl: null,
};

const needsYouRenderProbe = vi.hoisted(
  (): { rowCalls: Record<string, number>; countMapCalls: number } => ({
    rowCalls: {},
    countMapCalls: 0,
  }),
);

vi.mock(
  "@/components/layout/tabs/side-strip/task-needs-you-reading",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/layout/tabs/side-strip/task-needs-you-reading")
      >();
    return {
      ...actual,
      useTaskNeedsYouReading: (
        epicId: string | null,
        indicator: Parameters<typeof actual.useTaskNeedsYouReading>[1],
      ) => {
        if (epicId !== null) {
          needsYouRenderProbe.rowCalls[epicId] =
            (needsYouRenderProbe.rowCalls[epicId] ?? 0) + 1;
        }
        return actual.useTaskNeedsYouReading(epicId, indicator);
      },
    };
  },
);

vi.mock(
  "@/components/layout/tabs/side-strip/task-needs-you-counts",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/layout/tabs/side-strip/task-needs-you-counts")
      >();
    return {
      ...actual,
      useTaskNeedsYouCounts: (
        ancestries: Parameters<typeof actual.useTaskNeedsYouCounts>[0],
      ) => {
        needsYouRenderProbe.countMapCalls += 1;
        return actual.useTaskNeedsYouCounts(ancestries);
      },
    };
  },
);

/** Live registrations per action id, and the most ever live at once. */
const registrations = vi.hoisted(
  (): {
    readonly live: Map<string, number>;
    readonly peak: Map<string, number>;
  } => ({ live: new Map(), peak: new Map() }),
);

vi.mock("@/lib/keybindings/dispatch", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/keybindings/dispatch")>();
  return {
    ...actual,
    registerDynamicActionHandler: (
      id: ActionId,
      handler: () => void,
    ): (() => void) => {
      const live = (registrations.live.get(id) ?? 0) + 1;
      registrations.live.set(id, live);
      registrations.peak.set(
        id,
        Math.max(live, registrations.peak.get(id) ?? 0),
      );
      const unregister = actual.registerDynamicActionHandler(id, handler);
      return () => {
        registrations.live.set(id, (registrations.live.get(id) ?? 1) - 1);
        unregister();
      };
    },
  };
});

vi.mock(
  "@/hooks/notifications/use-host-notification-indicators-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/notifications/use-host-notification-indicators-query")
    >()),
    useHostNotificationIndicators: () => ({
      data: { epics: {}, chats: {} },
      copy: { kind: "released" as const },
      isPending: false,
      isFetching: false,
      error: null,
      refetch: () => Promise.resolve(),
    }),
  }),
);

// The hosts' answers about the chats the strip asks of them: none, so no host
// counts as fresh, unless a case says the hosts have answered.
const hostsAnswered = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    answers: new Map<string, unknown>(),
    pending: new Set<string>(),
    version: 0,
  };
  return {
    state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    changed: () => {
      state.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("@/hooks/notifications/use-fleet-notification-indicators", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useFleetNotificationIndicators: (input: {
      readonly scopes: ReadonlyArray<{
        readonly hostId: string;
        readonly chatIds: ReadonlyArray<string>;
      }>;
      readonly unaskedHostIds: ReadonlySet<string>;
    }) => {
      useSyncExternalStore(
        hostsAnswered.subscribe,
        () => hostsAnswered.state.version,
        () => hostsAnswered.state.version,
      );
      return input.scopes.map((scope) => {
        const pending = hostsAnswered.state.pending.has(scope.hostId);
        return {
          hostId: scope.hostId,
          chatIds: scope.chatIds,
          asked: !input.unaskedHostIds.has(scope.hostId),
          dead: false,
          reachable: true,
          data: hostsAnswered.state.answers.get(scope.hostId) ?? {
            epics: {},
            chats: {},
            complete: true,
          },
          hasAnswer: !pending,
          isPending: pending,
          error: null,
        };
      });
    },
  };
});

// The strip's indicator batch, per epic.
const indicatorState = vi.hoisted(
  (): { value: SurfaceNotificationIndicators } => ({
    value: { epics: {}, chats: {} },
  }),
);
vi.mock(
  "@/hooks/notifications/use-notification-indicators-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/notifications/use-notification-indicators-query")
      >();
    return { ...actual, useNotificationIndicators: () => indicatorState.value };
  },
);

// The cloud listing the task list groups: empty unless a case lists tasks.
// `setListing` pushes a new one to the mounted list.
const listing = vi.hoisted(
  (): {
    tasks: ListTaskLight[];
    viewerId: string | null;
    readonly listeners: Set<() => void>;
  } => ({ tasks: [], viewerId: null, listeners: new Set() }),
);
function setListing(tasks: ListTaskLight[]): void {
  act(() => {
    listing.tasks = tasks;
    listing.listeners.forEach((listener) => {
      listener();
    });
  });
}
const LISTING_VIEWER = "user-1";
const LISTING_OTHER = "user-2";

/** A cloud task listed as `owner`'s, with a direct permission for `permissionUserId`, if any. */
function listedCloudTask(
  id: string,
  owner: string,
  permissionUserId: string | null,
): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title: id,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: owner,
        version: "1.0.0",
      },
      permission:
        permissionUserId === null
          ? {
              role: "owner",
              accessType: "direct",
              userId: owner,
              grantedBy: owner,
              grantedAt: 0,
            }
          : {
              role: "editor",
              accessType: "direct",
              userId: permissionUserId,
              grantedBy: owner,
              grantedAt: 0,
            },
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    home: "cloud",
  };
}

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void): (() => void) => {
    listing.listeners.add(listener);
    return () => {
      listing.listeners.delete(listener);
    };
  };
  return {
    ...(await importOriginal<
      typeof import("@/hooks/epics/use-cloud-epic-tasks-query")
    >()),
    useCloudEpicTasksQuery: () => ({
      tasks: useSyncExternalStore(subscribe, () => listing.tasks),
      currentUserId: listing.viewerId,
      hostId: null,
    }),
  };
});

// Motion is off in jsdom (no pane visibility); the easing case turns it on.
const motion = vi.hoisted((): { enabled: boolean } => ({ enabled: false }));
vi.mock("@/lib/animation/use-motion-enabled", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/animation/use-motion-enabled")>();
  return {
    ...actual,
    useMotionEnabled: () => motion.enabled,
    useMotionPreference: () => motion.enabled,
  };
});

/**
 * The host's side of `epic.getTaskContexts`. `live` runs the strip over the
 * real pin hooks, reading through this; every other case has no readings.
 */
const taskContextsTestState = vi.hoisted(
  (): { live: boolean; readonly pinned: Set<string> } => ({
    live: false,
    pinned: new Set(),
  }),
);

vi.mock(
  "@/hooks/epic/use-epic-task-pinned-states-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/epic/use-epic-task-pinned-states-query")
      >();
    const none = new Map<string, TaskPinnedState>();
    const useNoStates = () => none;
    return {
      ...actual,
      useEpicTaskPinnedStates: (epicIds: ReadonlyArray<string>) => {
        const useStates = taskContextsTestState.live
          ? actual.useEpicTaskPinnedStates
          : useNoStates;
        return useStates(epicIds);
      },
    };
  },
);

// A passthrough over the real hook, which every tab row calls once per render:
// it records which tabs rendered.
const stripTabRenders = vi.hoisted((): string[] => []);
vi.mock(
  "@/components/layout/tabs/use-strip-tab-item",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/layout/tabs/use-strip-tab-item")
      >();
    return {
      ...actual,
      useStripTabItem: (input: StripTabItemInput) => {
        stripTabRenders.push(input.tab.id);
        return actual.useStripTabItem(input);
      },
    };
  },
);

// The tab menu's pin row asks the epic's host; no host transport is mounted.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/epic/use-epic-pin-local-home-support", () => ({
  useEpicPinLocalHomeSupported: () => false,
}));

// The pin dispatch reads `useHostClient()`, and the foot's method-version
// reads subscribe to it; no host runtime is mounted here.
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const { taskPinHostClient } =
    await import("@/components/layout/__tests__/task-pin-host-fixture");
  const hostClient = {
    ...taskPinHostClient("host-a", taskContextsTestState.pinned),
    onChange: () => () => undefined,
  };
  return {
    ...actual,
    useHostClient: () => hostClient,
  };
});

/** A warm chat session's gate facts, per epic: what the waiting chip names. */
const waitingState = vi.hoisted(
  (): { readonly byEpicId: Map<string, EpicWaitingReason> } => ({
    byEpicId: new Map(),
  }),
);
vi.mock("@/hooks/epic/use-epic-activity-status", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-activity-status")
    >();
  return {
    ...actual,
    useEpicWaitingReason: (epicId: string | null) =>
      epicId === null ? null : (waitingState.byEpicId.get(epicId) ?? null),
  };
});

// An owner's local-homed epic, so its title is editable with no session.
vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    useRegisteredEpicPermissionRole: () => "owner",
    useRegisteredEpicLocalHome: () => true,
  };
});

// The list asks which computer a new task starts on; the real hook needs the
// runner host and readiness providers.
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);

// The foot's controls each bring a host, auth or runner dependency of their
// own; what this suite asks of the foot is that it stands, in order.
vi.mock("@/components/layout/header/header-actions", () => ({
  HeaderUsageRegion: () => <span data-testid="foot-usage" />,
  HeaderResourceRegion: () => <span data-testid="foot-resource" />,
  HeaderNotificationsBell: () => <span data-testid="top-bell" />,
}));
vi.mock("@/components/layout/header/app-update-button", () => ({
  AppUpdateHeaderButton: () => <span data-testid="foot-update" />,
}));

// The Notifications nav row (top block) and the foot's account row both reach a host
// directory entry through `<HostRuntimeProvider>`, which this harness does not
// mount - this suite is about the strip's own structure, not host content.
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-entry")
    >();
  return { ...actual, useHostDirectoryEntry: () => null };
});
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => null,
  useNotificationResolveHost: () => ({ hostId: null, client: null }),
}));

// The notification's activation pipeline is `useNotificationActivation`'s own
// suite; a cold task's needs-you row only has to hand its row to it.
const activateSpy = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/notifications/use-notification-activation", () => ({
  useNotificationActivation: () => ({ activate: activateSpy }),
}));

// The account row's real `UserMenu` reaches `useRunnerHost()`, which this
// harness does not provide - this suite only needs the account row to stand,
// not the menu's own behaviour (covered by `user-menu.test.tsx`).
vi.mock("@/components/auth/user-menu", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/auth/user-menu")>();
  return {
    ...actual,
    UserMenu: () => <span data-testid="foot-account" />,
  };
});

installTabSyncCoordinator({ readyPromise: Promise.resolve() });

// Dynamic-handler dispatch never touches the router, so every field is a no-op.
const NOOP_ROUTER: KeybindingRouter = {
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
};

/** Dispatches the strip's collapse action as the keyboard would. */
function collapseViaKeyboard(): boolean {
  let fired = false;
  act(() => {
    fired = dispatchAction("app.tabs.vertical.collapse", NOOP_ROUTER);
  });
  return fired;
}

const STRIP_KEYBINDING_IDS: ReadonlyArray<ActionId> = [
  "tab.split.add",
  "tab.split.swap",
  "tab.split.separate",
  "tab.split.close-left",
  "tab.split.close-right",
  "epic.close",
];

// The shipped arrangement keeps both readings in the status bar, so the
// readings row stands empty (and hidden) between the update row and the account.
const FOOT_ORDER = ["foot-update", "side-strip-readings", "foot-account"];

/** A host indicator with nothing lit. */
const NO_FLAGS = {
  pendingApproval: false,
  pendingInterview: false,
  pendingFork: false,
  unreadFailure: false,
  unreadDone: false,
  unreadCount: 0,
  unreadWorthReading: false,
};

let queryClient: QueryClient;

interface StripOptions {
  readonly edge: EdgeSide;
  readonly ownsTitleBar: boolean;
  readonly hydrated: boolean;
  /**
   * The phone shell's form around the strip; `null` for a desktop window. The
   * expanded form always has room for the expanded strip; a rail has it only
   * where the person collapsed a strip that fits, and then offers the toggle.
   */
  readonly phoneForm: "expanded" | "hidden" | null;
  /** The sidebar's width and room, which the shell answers with its form. */
  readonly phoneRoom: MobileSidebarRoom | null;
}

const LEFT_STRIP: StripOptions = {
  edge: "left",
  ownsTitleBar: false,
  hydrated: true,
  phoneForm: null,
  phoneRoom: null,
};

/** The phone shell's sidebar beside the content, which lists the task history. */
const PHONE_EXPANDED_STRIP: StripOptions = {
  ...LEFT_STRIP,
  phoneForm: "expanded",
  phoneRoom: { widthPx: 240, contentWidth: 868, tiles: 1 },
};

/** Test-only drawer form of the task list; production uses a separate phone drawer. */
const drawer = { value: false };

const phone = vi.hoisted(() => ({ viewport: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return {
    ...actual,
    isMobileViewport: () => phone.viewport,
    useIsMobileViewport: () => phone.viewport,
    useIsMobileViewportWhen: (enabled: boolean) => enabled && phone.viewport,
  };
});

// The phone strip lists History's tasks: here, one row for each task that has
// a tab, plus whatever a case lists without one.
const historyRows = vi.hoisted(
  (): { unopened: ReadonlyArray<string>; queries: number } => ({
    unopened: [],
    queries: 0,
  }),
);
vi.mock("@/hooks/home/use-history-query", async () => {
  const { useMemo } = await import("react");
  const { historyItem } =
    await import("@/components/epics/__tests__/history-item-fixture");
  const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
  return {
    useHistoryQuery: () => {
      historyRows.queries += 1;
      const tabsById = useEpicCanvasStore((state) => state.tabsById);
      const data = useMemo(() => {
        const open = Object.values(tabsById).flatMap((tab) =>
          tab === undefined ? [] : [{ id: tab.epicId, title: tab.name }],
        );
        const listed = [
          ...open,
          ...historyRows.unopened.map((id) => ({ id, title: id })),
        ];
        return {
          items: listed.map((task) =>
            historyItem({ id: task.id, epicId: task.id, title: task.title }),
          ),
          hostRequiresCloudToList: false,
        };
      }, [tabsById]);
      return {
        data,
        sort: "recent",
        createdSortAvailable: true,
        isPending: false,
        cloudPagePending: false,
        isFetching: false,
        error: null,
        refetch: () => Promise.resolve(),
        refetchOnScreen: () => Promise.resolve(),
        refetchTasks: () => Promise.resolve(),
        fetchNextPage: () => undefined,
        hasNextPage: false,
        isFetchingNextPage: false,
        currentUserId: "u1",
        activityRefreshScope: "fixture",
        hostId: null,
      };
    },
  };
});

/** The navigation a new task opens with, as the app shell's `NewTaskActionHost` publishes it. */
function NewTaskTarget(): null {
  const navigate = useNavigate();
  useEffect(() => registerNewTaskTarget({ navigate }), [navigate]);
  return null;
}

let organization = labelledOrganization();

function buildRouter(
  initialPath: string,
  strip: StripOptions,
  history: RouterHistory | undefined,
) {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <OrganizationContext value={organization.context}>
          <NewTaskTarget />
          <TooltipProvider>
            <WindowsBridgeContext.Provider
              value={{ bridge: null, hasHydrated: strip.hydrated }}
            >
              <SheetJoinScope>
                <MobileStripFormContext.Provider value={strip.phoneForm}>
                  <MobileSidebarRoomContext value={strip.phoneRoom}>
                    <TaskListInDrawerContext.Provider value={drawer.value}>
                      <SideTabStrip
                        edge={strip.edge}
                        ownsTitleBar={strip.ownsTitleBar}
                      />
                    </TaskListInDrawerContext.Provider>
                  </MobileSidebarRoomContext>
                </MobileStripFormContext.Provider>
              </SheetJoinScope>
            </WindowsBridgeContext.Provider>
          </TooltipProvider>
        </OrganizationContext>
      </QueryClientProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const epicTabRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => null,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId",
    component: () => null,
  });
  const elsewhereRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/elsewhere",
    component: () => null,
  });
  const historyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    component: () => null,
  });
  // New Task navigates to a fresh draft; this route is what its
  // navigation resolves to, mirroring `tab-strip.test.tsx`'s own draft route.
  const draftRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/draft/$draftId",
    component: () => null,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$section",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      epicTabRoute,
      epicRoute,
      elsewhereRoute,
      historyRoute,
      draftRoute,
      settingsRoute,
    ]),
    history: history ?? createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

/** Settles a router navigation issued through the tab-navigation coordinator. */
async function flushNav(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function renderStrip(
  initialPath: string,
  strip: StripOptions,
): Promise<HTMLElement> {
  render(
    <RouterProvider router={buildRouter(initialPath, strip, undefined)} />,
  );
  return screen.findByTestId("side-tab-strip");
}

async function renderCloudPhoneStrip(
  strip: StripOptions,
): Promise<HTMLElement> {
  render(
    <NotificationFeedModeContext.Provider value="cloud">
      <RouterProvider router={buildRouter("/elsewhere", strip, undefined)} />
    </NotificationFeedModeContext.Provider>,
  );
  return screen.findByTestId("side-tab-strip");
}

/**
 * The shipped layout with the sidebar open in a new tab - the join cases hold
 * a task's pane with its panel open as well as collapsed - and with bots and
 * threads listed under their tasks, which the nested-row cases read.
 */
const OPEN_SIDEBAR_SNAPSHOT: LayoutSnapshot = {
  ...DEFAULT_LAYOUT_SNAPSHOT,
  arrangement: {
    ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
    sidebarStartCollapsed: false,
    sideTabView: "bots",
  },
};

/** Lists no bots or threads under tasks, so a task's row says all its marks. */
function listNothingUnderTasks(): void {
  useLayoutStore.setState((state) => ({
    arrangement: { ...state.arrangement, sideTabView: "tabs" },
  }));
}

function resetStores(): void {
  useMobileNavStore.setState({ open: false });
  historyRows.unopened = [];
  historyRows.queries = 0;
  useCloudNotificationsStore.getState().reset();
  __resetTabNavigationControllerForTesting();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().clearAllTitleGenerationPending();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useLandingPaneAnchorStore.setState(
    useLandingPaneAnchorStore.getInitialState(),
    true,
  );
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicDndStore.setState(useEpicDndStore.getInitialState(), true);
  useSideTabStripStore.setState({
    widthPx: 240,
    mobileWidthPx: 240,
    collapsed: false,
    dragCollapsed: null,
    groupBy: "kind",
  });
  useAuthStore.setState({ status: "signed-in", profile: AUTH_PROFILE });
  useDockedSidebarStore.setState(useDockedSidebarStore.getInitialState(), true);
}

/** Opens one epic tab per name, the first one active. */
function openEpicTabs(names: ReadonlyArray<string>): ReadonlyArray<TabRef> {
  const refs = names.map((name): TabRef => {
    const id = `e-${name.toLowerCase().replaceAll(" ", "-")}`;
    useEpicCanvasStore.getState().seedEpic(id, { tabId: id, name }, []);
    return { kind: "epic", id };
  });
  const firstRef = refs.at(0);
  useTabsStore.setState({
    version: 2,
    items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
    activeItemId: firstRef === undefined ? null : tabItemId(firstRef),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
  return refs;
}

/** The task history's row for the task open in tab `tabId`. */
function historyRowOfTab(tabId: string): HTMLElement {
  const row = screen
    .getAllByRole("button")
    .find((node) => node.id === stripTaskRowId(tabId));
  if (row === undefined) throw new Error(`no history row for ${tabId}`);
  return row;
}

/** Writes the arrangement's `sidebarSide` alone, leaving every other field. */
function setSidebarSide(side: EdgeSide): void {
  useLayoutStore.setState({
    arrangement: {
      ...useLayoutStore.getState().arrangement,
      sidebarSide: side,
    },
  });
}

function openSplitPair(focusedSide: "left" | "right"): void {
  const left: TabRef = { kind: "epic", id: "e-alpha" };
  const right: TabRef = { kind: "epic", id: "e-beta" };
  useEpicCanvasStore
    .getState()
    .seedEpic(left.id, { tabId: left.id, name: "Alpha" }, []);
  useEpicCanvasStore
    .getState()
    .seedEpic(right.id, { tabId: right.id, name: "Beta" }, []);
  useTabsStore.setState({
    version: 2,
    items: [
      {
        kind: "split",
        id: "split-a",
        left: { kind: "tab", ref: left },
        right: { kind: "tab", ref: right },
        focusedSide,
        routeBackingSide: focusedSide,
        leftRatio: 0.5,
      },
    ],
    activeItemId: "split-a",
    stripOrder: [left, right],
    systemTabs: { history: null, settings: null },
  });
}

function expectTopBlockAndFoot(): void {
  expect(screen.getByTestId("side-strip-top-block")).toBeDefined();
  expect(screen.getByTestId("history-button")).toBeDefined();
  expect(screen.getByTestId("side-tab-strip-collapse")).toBeDefined();
  const foot = screen.getByTestId("side-strip-foot");
  expect(
    Array.from(foot.querySelectorAll("[data-testid]")).map((node) =>
      node.getAttribute("data-testid"),
    ),
  ).toEqual(FOOT_ORDER);
}

interface RevealShim {
  readonly scrolled: () => number;
  readonly reads: () => number;
  readonly resetReads: () => void;
  readonly restore: () => void;
}

/**
 * jsdom has no layout: the scroller shows 0..300 on y, the member (the row
 * holding the selection, a child of the scroller or of an environment's
 * section) takes `memberBox()`, the section it is in runs from 0 to 200px past
 * it, and `scrollTop` keeps what is written. The reveal's decision is not
 * shimmed.
 */
function installRevealGeometry(
  memberBox: (member: HTMLElement) => {
    readonly top: number;
    readonly bottom: number;
  },
): RevealShim {
  const realRect = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "getBoundingClientRect",
  );
  const realScrollTop = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollTop",
  );
  const isScroller = (node: Element | null): boolean =>
    node !== null && node.hasAttribute("data-layout-passive-members");
  const isSection = (node: Element | null): boolean =>
    node !== null && node.hasAttribute("data-strip-section");
  let reads = 0;
  HTMLElement.prototype.getBoundingClientRect = function boxFor(
    this: HTMLElement,
  ): DOMRect {
    if (isScroller(this)) {
      return new DOMRect(0, 0, 200, 300);
    }
    const holdsSelection =
      this.querySelector('[aria-selected="true"]') !== null ||
      this.getAttribute("aria-selected") === "true";
    const isRow = this.hasAttribute("data-strip-item-id");
    // A row keeps its box when another one takes the selection.
    if (!holdsSelection && !isRow) return new DOMRect(0, 0, 0, 0);
    if (holdsSelection && (isRow || isSection(this))) reads += 1;
    const box = memberBox(this);
    if (isSection(this)) return new DOMRect(0, 0, 200, box.bottom + 200);
    if (!isScroller(this.parentElement) && !isSection(this.parentElement)) {
      return new DOMRect(0, 0, 0, 0);
    }
    return new DOMRect(0, box.top - scrolled, 200, box.bottom - box.top);
  };
  let scrolled = 0;
  Object.defineProperty(Element.prototype, "scrollTop", {
    configurable: true,
    get: () => scrolled,
    set: (value: number) => {
      scrolled = value;
    },
  });
  return {
    scrolled: () => scrolled,
    reads: () => reads,
    resetReads: () => {
      reads = 0;
    },
    restore: () => {
      // jsdom defines the method on `Element`, so without an own descriptor
      // the override is the one own property to remove.
      if (realRect === undefined) {
        Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
      } else {
        Object.defineProperty(
          HTMLElement.prototype,
          "getBoundingClientRect",
          realRect,
        );
      }
      if (realScrollTop === undefined) {
        Reflect.deleteProperty(Element.prototype, "scrollTop");
      } else {
        Object.defineProperty(Element.prototype, "scrollTop", realScrollTop);
      }
    },
  };
}

/**
 * A tab's colours as the account holds them: one label of each colour on the
 * tab's task, named in the order given so the strip lists them that way.
 */
function seedTabColors(ref: TabRef, colors: ReadonlyArray<string>): void {
  organization.setTaskLabels(
    ref.id,
    colors.map((color, index) => ownTaskLabel(`Label ${String(index)}`, color)),
  );
}

const BAR_COLORS = ["#111111", "#222222", "#333333", "#444444", "#555555"];

/**
 * What a row's bar draws for 0, 1, 2, 3 and 5 labels: one piece per colour up
 * to three, and past three the first two pieces and the three dots.
 */
const BAR_CASES = [
  { labels: 0, pieces: [], dots: 0 },
  { labels: 1, pieces: BAR_COLORS.slice(0, 1), dots: 0 },
  { labels: 2, pieces: BAR_COLORS.slice(0, 2), dots: 0 },
  { labels: 3, pieces: BAR_COLORS.slice(0, 3), dots: 0 },
  { labels: 5, pieces: BAR_COLORS.slice(0, 2), dots: 3 },
];

/** A desktop task-list row's own box: its colour bar sits beside the tab it frames. */
function taskListRowOf(epicId: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-task-list-row="${epicId}"]`,
  );
  if (row === null) throw new Error(`no task-list row for ${epicId}`);
  return row;
}

/** What an expanded row's accent bar draws: its pieces' colours and its dots. */
interface RowBar {
  readonly accent: string | undefined;
  readonly pieces: ReadonlyArray<string>;
  readonly dots: number;
}

function barOf(row: HTMLElement): RowBar {
  const bar = within(row).getByTestId("side-tab-accent");
  return {
    accent: bar.dataset.accent,
    pieces: Array.from(
      bar.querySelectorAll<HTMLElement>("[data-accent-piece]"),
      (piece) => piece.style.getPropertyValue("--side-tab-accent"),
    ),
    dots: bar.querySelector("[data-accent-more]")?.children.length ?? 0,
  };
}

describe("<SideTabStrip />", () => {
  beforeEach(() => {
    organization = labelledOrganization();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    registrations.live.clear();
    registrations.peak.clear();
    waitingState.byEpicId.clear();
    indicatorState.value = { epics: {}, chats: {} };
    listing.tasks = [];
    listing.viewerId = null;
    motion.enabled = false;
    useLayoutStore.setState({ ...OPEN_SIDEBAR_SNAPSHOT });
    resetStores();
  });

  afterEach(() => {
    cleanup();
    delete (window as { runnerHost?: unknown }).runnerHost;
    queryClient.clear();
    useLayoutStore.setState({ ...OPEN_SIDEBAR_SNAPSHOT });
    resetStores();
  });

  it("keeps the top block and the foot with no tabs, on the landing route", async () => {
    const strip = await renderStrip("/", LEFT_STRIP);

    expect(strip.getAttribute("data-edge")).toBe("left");
    expect(strip.getAttribute("data-collapsed")).toBe("false");
    expectTopBlockAndFoot();
    const scroller = screen.getByTestId("header-tab-strip-scroll");
    expect(scroller.querySelectorAll("[data-strip-item-id]")).toHaveLength(0);
    // The drag spacer is the nav's own child, between the rows and the foot.
    const spacer = screen.getByTestId("side-strip-drag-spacer");
    expect(spacer.parentElement).toBe(strip);
    expect(spacer.nextElementSibling).toBe(
      screen.getByTestId("side-strip-foot"),
    );
  });

  describe("a task-list row's colour bar", () => {
    it.each(BAR_CASES)(
      "draws a task with $labels labels as $pieces.length pieces, in label order, and dots only past three",
      async ({ labels, pieces, dots }) => {
        const [alpha] = openEpicTabs(["Alpha", "Beta"]);
        seedTabColors(alpha, BAR_COLORS.slice(0, labels));
        await renderStrip("/elsewhere", LEFT_STRIP);

        expect(barOf(taskListRowOf("e-alpha"))).toEqual({
          accent: String(labels > 0),
          pieces,
          dots,
        });
      },
    );

    it("lists a team's labels by name ignoring case, and skips a system label and a label with no colour", async () => {
      const [alpha] = openEpicTabs(["Alpha", "Beta"]);
      const teamLabel = (name: string, color: string | null) =>
        customTaskLabel({ ownerId: "team-1", name, color });
      organization.setTaskLabels(alpha.id, [
        teamLabel("Zebra", "#333333"),
        systemTaskLabel("imported"),
        teamLabel("Mango", "#222222"),
        teamLabel("Plain", null),
        teamLabel("apple", "#111111"),
      ]);
      await renderStrip("/elsewhere", LEFT_STRIP);

      expect(barOf(taskListRowOf("e-alpha"))).toEqual({
        accent: "true",
        pieces: ["#111111", "#222222", "#333333"],
        dots: 0,
      });
    });

    it("redraws a mounted row as a label is added, recoloured and removed", async () => {
      const [alpha] = openEpicTabs(["Alpha", "Beta"]);
      await renderStrip("/elsewhere", LEFT_STRIP);
      const bar = (): RowBar => barOf(taskListRowOf("e-alpha"));
      const setLabels = (colors: ReadonlyArray<readonly [string, string]>) => {
        act(() => {
          organization.setTaskLabels(
            alpha.id,
            colors.map(([name, color]) => ownTaskLabel(name, color)),
          );
        });
      };
      expect(bar()).toEqual({ accent: "false", pieces: [], dots: 0 });

      setLabels([["Ant", "#111111"]]);
      expect(bar()).toEqual({ accent: "true", pieces: ["#111111"], dots: 0 });

      setLabels([
        ["Ant", "#111111"],
        ["Bee", "#222222"],
      ]);
      expect(bar().pieces).toEqual(["#111111", "#222222"]);

      setLabels([
        ["Ant", "#333333"],
        ["Bee", "#222222"],
      ]);
      expect(bar().pieces).toEqual(["#333333", "#222222"]);

      setLabels([["Bee", "#222222"]]);
      expect(bar().pieces).toEqual(["#222222"]);

      setLabels([]);
      expect(bar()).toEqual({ accent: "false", pieces: [], dots: 0 });
    });

    it("draws nothing of a personal appearance an older host still sends: no bar colour and no icon", async () => {
      const [alpha] = openEpicTabs(["Alpha", "Beta"]);
      organization = {
        ...organization,
        context: organizationContextOf({
          ...labelsView({}),
          appearances: [
            { taskId: alpha.id, version: "1", color: "#12ab34", icon: "🚀" },
          ],
        }),
      };
      await renderStrip("/elsewhere", LEFT_STRIP);

      const row = taskListRowOf("e-alpha");
      expect(barOf(row)).toEqual({ accent: "false", pieces: [], dots: 0 });
      expect(row.textContent).not.toContain("🚀");
    });
  });

  describe("the collapsed rail's tile", () => {
    it("draws the ring in the first colour alone", async () => {
      const [alpha] = openEpicTabs(["Alpha", "Beta"]);
      seedTabColors(alpha, BAR_COLORS.slice(0, 3));
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/elsewhere", LEFT_STRIP);

      const ring = within(screen.getByTestId("tab-epic-e-alpha")).getByTestId(
        "side-tab-accent",
      );
      expect(ring.style.getPropertyValue("--side-tab-accent")).toBe("#111111");
      expect(ring.querySelector("[data-accent-piece]")).toBeNull();
    });

    it("shows the title's initials, whatever icon a personal appearance an older host still sends names", async () => {
      const [fixLogin] = openEpicTabs(["Fix login", "Beta"]);
      organization = {
        ...organization,
        context: organizationContextOf({
          ...labelsView({}),
          appearances: [
            { taskId: fixLogin.id, version: "1", color: "#12ab34", icon: "🚀" },
          ],
        }),
      };
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/elsewhere", LEFT_STRIP);

      const tile = screen.getByTestId("tab-epic-e-fix-login");
      expect(
        within(tile).getByTestId("side-tab-monogram-chip").textContent,
      ).toBe("FL");
      expect(within(tile).getByTestId("side-tab-accent").dataset.accent).toBe(
        "false",
      );
    });
  });

  describe("in the phone shell's expanded strip", () => {
    it("lists History's tasks, open in a tab or not, and no open-tab rows", async () => {
      openEpicTabs(["Alpha"]);
      historyRows.unopened = ["Never opened"];
      await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

      expect(
        screen
          .getAllByRole("button")
          .filter((node) => node.dataset.testid === "mobile-nav-task-row")
          .map((row) => row.textContent),
      ).toEqual([
        expect.stringContaining("Alpha"),
        expect.stringContaining("Never opened"),
      ]);
      expect(screen.queryByRole("tab")).toBeNull();
    });

    it("asks History for nothing until the slid-over sidebar first comes on, then keeps the list", async () => {
      openEpicTabs(["Alpha"]);
      await renderStrip("/elsewhere", { ...LEFT_STRIP, phoneForm: "hidden" });

      expect(historyRows.queries).toBe(0);
      expect(screen.queryByTestId("sidebar-task-history")).toBeNull();

      act(() => {
        useMobileNavStore.getState().setOpen(true);
      });
      expect(screen.getByTestId("sidebar-task-history")).toBeTruthy();

      act(() => {
        useMobileNavStore.getState().setOpen(false);
      });
      expect(screen.getByTestId("sidebar-task-history")).toBeTruthy();
    });

    it.each<[string, StripOptions, string, ReadonlyArray<string>]>([
      [
        "docked",
        {
          ...PHONE_EXPANDED_STRIP,
          phoneRoom: { widthPx: 300, contentWidth: 868, tiles: 1 },
        },
        "300px",
        ["phone-strip-resize-handle"],
      ],
      [
        "off screen",
        {
          ...PHONE_EXPANDED_STRIP,
          phoneForm: "hidden",
          phoneRoom: { widthPx: 300, contentWidth: 868, tiles: 1 },
        },
        "100%",
        [],
      ],
      ["on a desktop", LEFT_STRIP, "240px", ["side-tab-strip-resize-handle"]],
    ])(
      "draws its width and its own resize handle: %s",
      async (_where, options, width, handles) => {
        const strip = await renderStrip("/elsewhere", options);

        expect(strip.style.width).toBe(width);
        expect(
          within(strip)
            .queryAllByRole("slider", { name: /resize/i })
            .map((handle) => handle.dataset.testid),
        ).toEqual(handles);
      },
    );

    it.each([
      { contentWidth: 868, widthPx: 240, nudged: 264 },
      // One pane keeps 384 of 700, so the sidebar stops at 316.
      { contentWidth: 700, widthPx: 300, nudged: 316 },
    ])(
      "widens from $widthPx to $nudged on ArrowRight in a $contentWidth shell",
      async ({ contentWidth, widthPx, nudged }) => {
        await renderStrip("/elsewhere", {
          ...PHONE_EXPANDED_STRIP,
          phoneRoom: { widthPx, contentWidth, tiles: 1 },
        });

        fireEvent.keyDown(
          screen.getByRole("slider", { name: "Resize sidebar" }),
          { key: "ArrowRight" },
        );

        expect(useSideTabStripStore.getState().mobileWidthPx).toBe(nudged);
      },
    );

    it.each([
      {
        how: "is cancelled",
        end: (_handle: HTMLElement): void => {
          fireEvent.keyDown(window, { key: "Escape" });
        },
      },
      {
        how: "is released where it began",
        end: (handle: HTMLElement): void => {
          fireEvent(
            handle,
            pointerEvent("pointerup", {
              pointerId: 3,
              clientX: 316,
              clientY: 10,
              button: 0,
            }),
          );
        },
      },
    ])(
      "keeps the person's wider width when a press on the handle $how",
      async ({ end }) => {
        useSideTabStripStore.setState({ mobileWidthPx: 400 });
        const strip = await renderStrip("/elsewhere", {
          ...PHONE_EXPANDED_STRIP,
          phoneRoom: { widthPx: 316, contentWidth: 700, tiles: 1 },
        });
        // The room has cut the person's width, so the strip measures the cut.
        vi.spyOn(strip, "getBoundingClientRect").mockReturnValue(
          new DOMRect(0, 0, 316, 800),
        );

        const handle = screen.getByRole("slider", { name: "Resize sidebar" });
        fireEvent(
          handle,
          pointerEvent("pointerdown", {
            pointerId: 3,
            clientX: 316,
            clientY: 10,
            button: 0,
          }),
        );
        end(handle);

        expect(useSideTabStripStore.getState().mobileWidthPx).toBe(400);
      },
    );

    function phonePointer(
      type: "pointerdown" | "pointermove" | "pointerup",
      clientX: number,
    ): Event {
      return pointerEvent(type, {
        pointerId: 3,
        clientX,
        clientY: 10,
        button: 0,
      });
    }
    /** A press on the docked sidebar's handle at 240px, with room to grow. */
    async function pressPhoneHandle(): Promise<HTMLElement> {
      const strip = await renderStrip("/elsewhere", {
        ...PHONE_EXPANDED_STRIP,
        phoneRoom: { widthPx: 240, contentWidth: 868, tiles: 1 },
      });
      vi.spyOn(strip, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 240, 800),
      );
      const handle = screen.getByRole("slider", { name: "Resize sidebar" });
      fireEvent(handle, phonePointer("pointerdown", 240));
      return handle;
    }

    it("stores the width of the release, not of the last move before it", async () => {
      const handle = await pressPhoneHandle();

      fireEvent(handle, phonePointer("pointermove", 250));
      fireEvent(handle, phonePointer("pointerup", 260));

      expect(useSideTabStripStore.getState().mobileWidthPx).toBe(260);
    });

    it("keeps the width it began with when a drag past the column's room comes back to it", async () => {
      const handle = await pressPhoneHandle();

      // 868 leaves the column no room beside a 300px sidebar, so this frame
      // stores its width for the column to make way.
      fireEvent(handle, phonePointer("pointermove", 300));
      expect(useSideTabStripStore.getState().mobileWidthPx).toBe(300);
      fireEvent(handle, phonePointer("pointerup", 240));

      expect(useSideTabStripStore.getState().mobileWidthPx).toBe(240);
    });

    it("puts the sidebar away on a release far past the minimum, keeping the person's width", async () => {
      useDockedSidebarStore.setState({ docked: true });
      const handle = await pressPhoneHandle();
      const strip = screen.getByTestId("side-tab-strip");

      // A frame on the way stores its width, which the release must undo.
      fireEvent(handle, phonePointer("pointermove", 300));
      fireEvent(handle, phonePointer("pointermove", 40));
      expect(strip.style.opacity).toBe("0.5");
      fireEvent(handle, phonePointer("pointerup", 40));

      expect(useDockedSidebarStore.getState().docked).toBe(false);
      expect(useSideTabStripStore.getState().mobileWidthPx).toBe(240);
      expect(strip.style.opacity).toBe("");
      expect(strip.style.width).toBe("240px");
    });

    it("clears the dim when the finger comes back, and keeps the sidebar at its minimum", async () => {
      useDockedSidebarStore.setState({ docked: true });
      const handle = await pressPhoneHandle();
      const strip = screen.getByTestId("side-tab-strip");

      fireEvent(handle, phonePointer("pointermove", 100));
      expect(strip.style.opacity).toBe("0.5");
      expect(strip.style.width).toBe("192px");
      fireEvent(handle, phonePointer("pointermove", 150));
      expect(strip.style.opacity).toBe("");
      fireEvent(handle, phonePointer("pointerup", 150));

      expect(useDockedSidebarStore.getState().docked).toBe(true);
      expect(useSideTabStripStore.getState().mobileWidthPx).toBe(192);
    });

    it("puts nothing away when Escape cancels a dimmed drag", async () => {
      useDockedSidebarStore.setState({ docked: true });
      const handle = await pressPhoneHandle();
      const strip = screen.getByTestId("side-tab-strip");

      fireEvent(handle, phonePointer("pointermove", 40));
      expect(strip.style.opacity).toBe("0.5");
      fireEvent.keyDown(window, { key: "Escape" });

      expect(strip.style.opacity).toBe("");
      expect(strip.style.width).toBe("240px");
      expect(useDockedSidebarStore.getState().docked).toBe(true);
      expect(useSideTabStripStore.getState().mobileWidthPx).toBe(240);
    });
  });

  it("reserves skeleton rows before hydration while the top block and the foot stay live", async () => {
    openEpicTabs(["Alpha", "Beta"]);
    await renderStrip("/elsewhere", { ...LEFT_STRIP, hydrated: false });

    expect(screen.getAllByTestId("side-strip-skeleton-row")).toHaveLength(2);
    expect(screen.queryByTestId("header-tab-strip-scroll")).toBeNull();
    expectTopBlockAndFoot();
  });

  describe("with task-pin readings from the host", () => {
    /** Runs what is due now: the host's answers and the query notifications. */
    const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

    async function renderAnsweredStrip(): Promise<void> {
      openEpicTabs(["1", "2", "3", "4"]);
      const router = buildRouter("/elsewhere", LEFT_STRIP, undefined);
      render(<RouterProvider router={router} />);
      await act(() => router.load());
      await settle();
    }

    function pinMenuLabel(tabId: string): string | null {
      fireEvent.contextMenu(screen.getByTestId(`tab-epic-${tabId}`));
      const label = screen.getByTestId(`tab-pin-history-${tabId}`).textContent;
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      return label;
    }

    beforeEach(() => {
      vi.useFakeTimers();
      taskContextsTestState.live = true;
      taskContextsTestState.pinned.add("e-2");
      useAuthStore
        .getState()
        .setSignedIn(TASK_PIN_VIEWER.profile, TASK_PIN_VIEWER.context, []);
    });

    afterEach(() => {
      cleanup();
      useAuthStore.getState().setSignedOut();
      taskContextsTestState.live = false;
      taskContextsTestState.pinned.clear();
      vi.useRealTimers();
    });

    it("does not re-render the rows already open when another task opens", async () => {
      await renderAnsweredStrip();
      expect(pinMenuLabel("e-2")).toBe("Unpin");
      await settle();
      stripTabRenders.length = 0;

      const added: TabRef = { kind: "epic", id: "e-5" };
      act(() => {
        useEpicCanvasStore
          .getState()
          .seedEpic(added.id, { tabId: added.id, name: "5" }, []);
        useTabsStore.setState((state) => ({
          items: [
            ...state.items,
            { kind: "tab", id: tabItemId(added), ref: added },
          ],
          stripOrder: [...state.stripOrder, added],
        }));
      });
      await settle();

      expect(stripTabRenders).toContain("e-5");
      expect(stripTabRenders).not.toContain("e-2");
      expect(stripTabRenders).not.toContain("e-3");
    });

    it("re-renders only the row whose reading changed", async () => {
      await renderAnsweredStrip();
      expect(pinMenuLabel("e-2")).toBe("Unpin");
      await settle();
      stripTabRenders.length = 0;

      taskContextsTestState.pinned.delete("e-2");
      await act(async () => {
        const refetched = queryClient.refetchQueries();
        await vi.advanceTimersByTimeAsync(0);
        await refetched;
      });
      await settle();

      expect(new Set(stripTabRenders)).toEqual(new Set(["e-2"]));
      expect(pinMenuLabel("e-2")).toBe("Pin");
    });
  });

  it("registers tab.split.* and epic.close exactly once", async () => {
    openEpicTabs(["Alpha"]);
    await renderStrip("/elsewhere", LEFT_STRIP);

    for (const id of STRIP_KEYBINDING_IDS) {
      expect(registrations.live.get(id)).toBe(1);
      expect(registrations.peak.get(id)).toBe(1);
    }
    // The placement toggle is the shell's, mounted once for both placements.
    expect(registrations.peak.get("app.tabs.vertical.toggle")).toBeUndefined();
  });

  describe("app.tabs.vertical.collapse (L-165)", () => {
    it("collapses and expands via the keyboard action, never carrying the easing class", async () => {
      openEpicTabs(["Alpha"]);
      const strip = await renderStrip("/elsewhere", LEFT_STRIP);
      expect(strip.getAttribute("data-collapsed")).toBe("false");

      expect(collapseViaKeyboard()).toBe(true);
      expect(strip.getAttribute("data-collapsed")).toBe("true");
      expect(strip.className).not.toContain("transition-[width]");

      expect(collapseViaKeyboard()).toBe(true);
      expect(strip.getAttribute("data-collapsed")).toBe("false");
      expect(strip.className).not.toContain("transition-[width]");
    });

    it("registers exactly once while mounted, and unregisters on unmount", async () => {
      const router = buildRouter("/elsewhere", LEFT_STRIP, undefined);
      const { unmount } = render(<RouterProvider router={router} />);
      await screen.findByTestId("side-tab-strip");

      expect(registrations.live.get("app.tabs.vertical.collapse")).toBe(1);
      expect(registrations.peak.get("app.tabs.vertical.collapse")).toBe(1);

      unmount();

      expect(registrations.live.get("app.tabs.vertical.collapse")).toBe(0);
      expect(collapseViaKeyboard()).toBe(false);
      expect(useSideTabStripStore.getState().collapsed).toBe(false);
    });
  });

  it("shows the collapse button's chord in its tooltip, and drops it once the binding is cleared", async () => {
    await renderStrip("/", LEFT_STRIP);
    const toggle = screen.getByTestId("side-tab-strip-collapse");
    const chord =
      useKeybindingStore.getState().bindings["app.tabs.vertical.collapse"];
    if (chord === null) throw new Error("expected a default binding");

    try {
      fireEvent.pointerMove(toggle);
      const tooltip = await screen.findByRole("tooltip");
      expect(tooltip.textContent).toBe(
        `Hide the task list (${formatChordForDisplay(chord)})`,
      );

      act(() => {
        useKeybindingStore
          .getState()
          .clearBinding("app.tabs.vertical.collapse");
      });
      await waitFor(() => {
        expect(screen.getByRole("tooltip").textContent).toBe(
          "Hide the task list",
        );
      });
    } finally {
      useKeybindingStore.setState({ bindings: getDefaultBindings() });
    }
  });

  it("stamps the vertical drag contract on the scroller", async () => {
    openEpicTabs(["Alpha"]);
    await renderStrip("/elsewhere", { ...LEFT_STRIP, edge: "right" });

    const scroller = screen.getByTestId("header-tab-strip-scroll");
    expect(scroller.getAttribute("data-strip-axis")).toBe("y");
    expect(scroller.getAttribute("data-strip-edge")).toBe("right");
    const frame = screen
      .getByTestId("tab-epic-e-alpha")
      .closest("[data-strip-item-id]");
    expect(frame?.getAttribute("data-strip-item-id")).toBe(
      tabItemId({ kind: "epic", id: "e-alpha" }),
    );
    expect(frame?.getAttribute("data-strip-item-mergeable")).toBe("true");
  });

  it("shows the Alt-digit badges in leader mode", async () => {
    openEpicTabs(["Alpha", "Beta"]);
    const router = buildRouter("/elsewhere", LEFT_STRIP, undefined);
    render(
      <KeybindingProvider router={router}>
        <RouterProvider router={router} />
      </KeybindingProvider>,
    );
    await screen.findByTestId("tab-epic-e-alpha");

    vi.useFakeTimers();
    try {
      expect(screen.queryByTestId("tab-digit-1")).toBeNull();
      fireEvent.keyDown(window, {
        code: "MetaLeft",
        key: "Meta",
        metaKey: true,
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      const alpha = screen.getByTestId("tab-epic-e-alpha");
      expect(within(alpha).getByTestId("tab-digit-1")).toBeDefined();
      expect(
        within(screen.getByTestId("tab-epic-e-beta")).getByTestId(
          "tab-digit-2",
        ),
      ).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("scrolls a row that becomes active while clipped into view once the page is laid out", async () => {
    const refs = openEpicTabs(["Alpha", "Beta"]);
    let selected = { top: 0, bottom: 32 };
    const geometry = installRevealGeometry(() => selected);
    DeliverableResizeObserver.instances.clear();
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
    try {
      await renderStrip("/elsewhere", LEFT_STRIP);
      await screen.findByTestId("tab-epic-e-beta");
      expect(geometry.scrolled()).toBe(0);
      act(() => DeliverableResizeObserver.deliver());

      // Beta's row sits 100px past the scroller's 300px bottom edge.
      selected = { top: 368, bottom: 400 };
      const beta = refs.at(1);
      if (beta === undefined) throw new Error("expected two tabs");
      geometry.resetReads();
      act(() => {
        useTabsStore.setState({ activeItemId: tabItemId(beta) });
      });
      // The commit that switches also builds the arriving tile: nothing is
      // measured in it.
      expect(geometry.reads()).toBe(0);
      expect(geometry.scrolled()).toBe(0);

      act(() => DeliverableResizeObserver.deliver());
      expect(geometry.reads()).toBeGreaterThan(0);
      expect(geometry.scrolled()).toBe(100);

      geometry.resetReads();
      act(() => DeliverableResizeObserver.deliver());
      expect(geometry.reads()).toBe(0);
      expect(geometry.scrolled()).toBe(100);
    } finally {
      geometry.restore();
      DeliverableResizeObserver.instances.clear();
      vi.unstubAllGlobals();
    }
  });

  it("skips selected geometry when an activated row fits in the scroller", async () => {
    const refs = openEpicTabs(["Alpha", "Beta"]);
    const selected = { top: 40, bottom: 72 };
    const geometry = installRevealGeometry(() => selected);
    DeliverableResizeObserver.instances.clear();
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
    try {
      await renderStrip("/elsewhere", LEFT_STRIP);
      const scroller = screen.getByTestId("header-tab-strip-scroll");
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, value: 300 },
        scrollHeight: { configurable: true, value: 300 },
      });
      const beta = refs.at(1);
      if (beta === undefined) throw new Error("expected two tabs");
      geometry.resetReads();

      act(() => {
        useTabsStore.setState({ activeItemId: tabItemId(beta) });
      });
      act(() => DeliverableResizeObserver.deliver());

      expect(geometry.reads()).toBe(0);
      expect(geometry.scrolled()).toBe(0);
    } finally {
      geometry.restore();
      DeliverableResizeObserver.instances.clear();
      vi.unstubAllGlobals();
    }
  });

  it.each(["observer", "next activation"])(
    "leaves a clipped row alone when a drag starts before the %s",
    async (delivery) => {
      const refs = openEpicTabs(["Alpha", "Beta"]);
      const alpha = refs.at(0);
      const beta = refs.at(1);
      if (alpha === undefined || beta === undefined)
        throw new Error("expected two tabs");
      let selected = { top: 0, bottom: 32 };
      const geometry = installRevealGeometry(() => selected);
      DeliverableResizeObserver.instances.clear();
      vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
      try {
        await renderStrip("/elsewhere", LEFT_STRIP);
        act(() => DeliverableResizeObserver.deliver());
        selected = { top: 368, bottom: 400 };
        act(() => {
          useTabsStore.setState({ activeItemId: tabItemId(beta) });
        });
        act(() => {
          useEpicDndStore.getState().headerTabDragStarted(
            {
              kind: HEADER_TAB_DND_TYPE,
              stripItemId: tabItemId(alpha),
              tabKind: "epic",
              tabId: alpha.id,
              index: 0,
            },
            null,
            null,
            null,
          );
        });
        if (delivery === "next activation") {
          act(() => {
            useTabsStore.setState({ activeItemId: tabItemId(alpha) });
          });
        }
        act(() => DeliverableResizeObserver.deliver());
        expect(geometry.scrolled()).toBe(0);
      } finally {
        geometry.restore();
        DeliverableResizeObserver.instances.clear();
        vi.unstubAllGlobals();
      }
    },
  );

  it("keeps the reveal position across two activations before observer delivery", async () => {
    const refs = openEpicTabs(["Alpha", "Beta"]);
    const alpha = refs.at(0);
    const beta = refs.at(1);
    if (alpha === undefined || beta === undefined)
      throw new Error("expected two tabs");
    const geometry = installRevealGeometry((row) =>
      row.dataset.stripItemId === tabItemId(alpha)
        ? { top: 260, bottom: 292 }
        : { top: 292, bottom: 324 },
    );
    DeliverableResizeObserver.instances.clear();
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
    try {
      await renderStrip("/elsewhere", LEFT_STRIP);
      const scroller = screen.getByTestId("header-tab-strip-scroll");
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, value: 300 },
        scrollHeight: { configurable: true, value: 600 },
      });

      act(() => {
        useTabsStore.setState({ activeItemId: tabItemId(beta) });
      });
      act(() => {
        useTabsStore.setState({ activeItemId: tabItemId(alpha) });
      });
      act(() => DeliverableResizeObserver.deliver());
      // Beta's reveal, then Alpha's from there: Alpha alone would stay at 0.
      expect(geometry.scrolled()).toBe(24);
    } finally {
      geometry.restore();
      DeliverableResizeObserver.instances.clear();
      vi.unstubAllGlobals();
    }
  });

  it("reveals after an inactive close before focus recovery, without a second observer read", async () => {
    const refs = openEpicTabs(["Alpha", "Beta", "Gamma"]);
    const inactive = refs[1];
    const selected = refs[2];
    let member = { top: 368, bottom: 400 };
    const geometry = installRevealGeometry(() => member);
    DeliverableResizeObserver.instances.clear();
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
    let recoveryScrollTop: number | null = null;
    const onFocus = (event: FocusEvent): void => {
      if (
        event.target instanceof HTMLElement &&
        event.target.matches(
          '[data-section-fold], [data-testid="task-list-new-task"]',
        )
      )
        recoveryScrollTop = geometry.scrolled();
    };
    try {
      act(() => {
        useTabsStore.getState().focusRef(selected);
      });
      await renderStrip("/elsewhere", LEFT_STRIP);
      const scroller = screen.getByTestId("header-tab-strip-scroll");
      act(() => DeliverableResizeObserver.deliver());
      expect(geometry.scrolled()).toBe(100);

      // The user has scrolled away from the selected row. Removing the
      // inactive row before it moves the still selected row up by one line.
      scroller.scrollTop = 0;
      member = { top: 336, bottom: 368 };
      const focusedInactive = screen.getByTestId("tab-epic-e-beta");
      act(() => focusedInactive.focus());
      expect(document.activeElement).toBe(focusedInactive);
      document.addEventListener("focusin", onFocus);
      geometry.resetReads();

      act(() => {
        useTabsStore.getState().dropRef(inactive);
      });
      expect(useTabsStore.getState().activeItemId).toBe(tabItemId(selected));
      await waitFor(() => {
        expect(recoveryScrollTop).not.toBeNull();
      });

      expect(recoveryScrollTop).toBe(68);
      expect(geometry.reads()).toBeGreaterThan(0);
      expect(geometry.scrolled()).toBe(68);

      geometry.resetReads();
      act(() => DeliverableResizeObserver.deliver());

      expect(geometry.reads()).toBe(0);
      expect(geometry.scrolled()).toBe(68);
    } finally {
      document.removeEventListener("focusin", onFocus);
      geometry.restore();
      DeliverableResizeObserver.instances.clear();
      vi.unstubAllGlobals();
    }
  });

  it("renames a row from its context menu", async () => {
    openEpicTabs(["Alpha"]);
    await renderStrip("/elsewhere", LEFT_STRIP);

    fireEvent.contextMenu(screen.getByTestId("tab-epic-e-alpha"));
    expect(await screen.findByText("Close Other Tabs")).toBeDefined();
    fireEvent.click(screen.getByText("Edit Title"));

    const input = await screen.findByTestId("tab-title-input-epic-e-alpha");
    expect((input as HTMLInputElement).value).toBe("Alpha");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("tab-title-input-epic-e-alpha")).toBeNull();
  });

  it("renders a split as one row named for its halves, left half first, the split icon its actions button", async () => {
    openSplitPair("left");
    await renderStrip("/elsewhere", LEFT_STRIP);

    const pair = screen.getByRole("group", {
      name: "Split view: Alpha and Beta",
    });
    expect(pair.getAttribute("data-side-split-pair")).toBe("expanded");
    const members = within(pair).getAllByRole("tab");
    expect(members.map((node) => node.getAttribute("data-testid"))).toEqual([
      "tab-epic-e-alpha",
      "tab-epic-e-beta",
    ]);
    expect(members.map((node) => node.getAttribute("aria-selected"))).toEqual([
      "true",
      "false",
    ]);
    expect(
      pair
        .closest("[data-strip-item-id]")
        ?.getAttribute("data-strip-item-mergeable"),
    ).toBe("false");
    // The top bar's own control: one icon, one behaviour, in both strips.
    expect(
      within(pair).getByRole("button", {
        name: "Split view actions, left view focused",
      }),
    ).toBe(screen.getByTestId("split-quick-actions-split-a"));
  });

  describe("Fixed system tabs over the task list", () => {
    it("shows the held Settings row selected on its route and closes it from the strip", async () => {
      openHeldSettingsTab();
      await renderStrip("/settings/general", LEFT_STRIP);

      const row = screen.getByTestId("tab-settings-settings");
      expect(row.getAttribute("aria-selected")).toBe("true");
      fireEvent.click(screen.getByTestId("tab-close-settings-settings"));

      await waitFor(() => {
        expect(screen.queryByTestId("tab-settings-settings")).toBeNull();
        expect(useTabsStore.getState().systemTabs.settings).toBeNull();
      });
    });

    it("closes the Settings tab by keyboard and returns focus to the task tablist", async () => {
      openHeldSettingsTab();
      await renderStrip("/", LEFT_STRIP);
      const user = userEvent.setup();
      const row = screen.getByTestId("tab-settings-settings");
      expect(row.closest('[role="tablist"]')).not.toBeNull();
      const close = screen.getByTestId("tab-close-settings-settings");
      close.focus();
      await user.keyboard("{Enter}");

      await waitFor(() => {
        expect(useTabsStore.getState().systemTabs.settings).toBeNull();
        expect(screen.queryByTestId("tab-settings-settings")).toBeNull();
      });
      expect(document.activeElement).toBe(
        screen.getByTestId("header-tab-strip-scroll"),
      );
    });

    it("does not show a Settings row for a flag-less system tab", async () => {
      useTabsStore.getState().openSystemTab({
        kind: "settings",
        name: "Settings",
        lastPath: "/settings/general",
      });
      await renderStrip("/settings/general", LEFT_STRIP);

      expect(screen.queryByTestId("tab-settings-settings")).toBeNull();
    });

    it("keeps the fixed Settings tile outside the draggable task list in the rail", async () => {
      openEpicTabs(["Alpha", "Beta"]);
      openHeldSettingsTab();
      useSideTabStripStore.setState({ collapsed: true });
      const stripOrderBefore = useTabsStore.getState().stripOrder;
      await renderStrip("/", LEFT_STRIP);

      const tiles = screen.getAllByTestId("tab-settings-settings");
      expect(tiles).toHaveLength(1);
      expect(tiles[0]?.getAttribute("draggable")).toBeNull();
      expect(tiles[0]?.closest("[data-strip-item-id]")).toBeNull();
      expect(useTabsStore.getState().stripOrder).toEqual(stripOrderBefore);
    });

    it("keeps a held Settings split beside an empty side in the fixed row", async () => {
      openHeldSettingsTab();
      const settings = { kind: "settings" as const, id: "settings" };
      useTabsStore.getState().createEmptySplit({
        ref: settings,
        splitId: "split-settings-empty",
        populatedSide: "left",
        focusedSide: "left",
        leftRatio: 0.5,
      });
      await renderStrip("/", LEFT_STRIP);

      const row = screen.getByRole("tab", { name: "Settings" });
      expect(screen.getByTestId("side-strip-fixed-tabs").contains(row)).toBe(
        true,
      );
      fireEvent.click(row);
      await waitFor(() =>
        expect(
          screen
            .getByRole("tab", { name: "Settings" })
            .getAttribute("aria-selected"),
        ).toBe("true"),
      );
      fireEvent.click(screen.getByTestId("tab-close-settings-settings"));
      await waitFor(() => {
        expect(useTabsStore.getState().systemTabs.settings).toBeNull();
        expect(screen.queryByRole("tab", { name: "Settings" })).toBeNull();
      });
    });

    it("focuses an empty split half without activating it until Enter", async () => {
      const [alpha, beta] = openEpicTabs(["Alpha", "Beta"]);
      useTabsStore.getState().createEmptySplit({
        ref: beta,
        splitId: "split-empty-focus",
        populatedSide: "right",
        focusedSide: "right",
        leftRatio: 0.5,
      });
      useTabsStore.setState({ activeItemId: tabItemId(alpha) });
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/", LEFT_STRIP);

      const alphaTab = screen.getByRole("tab", { name: "Alpha" });
      alphaTab.focus();
      fireEvent.keyDown(alphaTab, { key: "ArrowDown" });
      const emptySide = screen.getByTestId("split-tab-placeholder-left");
      expect(document.activeElement).toBe(emptySide);
      expect(useTabsStore.getState().activeItemId).toBe(tabItemId(alpha));

      fireEvent.keyDown(emptySide, { key: "Enter" });
      expect(useTabsStore.getState().activeItemId).toBe("split-empty-focus");
    });

    it("draws one fixed Settings tile for a split beside an empty side", async () => {
      openHeldSettingsTab();
      useTabsStore.getState().createEmptySplit({
        ref: { kind: "settings", id: "settings" },
        splitId: "split-settings-empty",
        populatedSide: "left",
        focusedSide: "left",
        leftRatio: 0.5,
      });
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/", LEFT_STRIP);

      const tiles = screen.getAllByRole("tab", { name: "Settings" });
      expect(tiles).toHaveLength(1);
      expect(tiles[0]?.getAttribute("draggable")).toBeNull();
      expect(tiles[0]?.closest("[data-strip-item-id]")).toBeNull();
    });

    it("keeps Settings and History reachable as fixed rows when split together", async () => {
      openHeldSettingsTab();
      openHeldHistoryTab();
      const settings = { kind: "settings" as const, id: "settings" };
      const history = { kind: "history" as const, id: "history" };
      useTabsStore.setState((state) => ({
        ...state,
        items: [
          {
            kind: "split",
            id: "split-system-tabs",
            left: { kind: "tab", ref: settings },
            right: { kind: "tab", ref: history },
            focusedSide: "left",
            routeBackingSide: "left",
            leftRatio: 0.5,
          },
        ],
        activeItemId: "split-system-tabs",
        stripOrder: [settings, history],
      }));
      await renderStrip("/settings/general", LEFT_STRIP);

      const settingsRow = screen.getByRole("tab", { name: "Settings" });
      const historyRow = screen.getByRole("tab", { name: "History" });
      const fixedRows = screen.getByTestId("side-strip-fixed-tabs");
      expect(fixedRows.contains(settingsRow)).toBe(true);
      expect(fixedRows.contains(historyRow)).toBe(true);
      expect(
        (settingsRow.compareDocumentPosition(historyRow) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0,
      ).toBe(true);
      expect(
        within(screen.getByTestId("header-tab-strip-scroll")).queryAllByRole(
          "tab",
        ),
      ).toHaveLength(0);
      fireEvent.click(historyRow);
      await waitFor(() =>
        expect(
          screen
            .getByRole("tab", { name: "History" })
            .getAttribute("aria-selected"),
        ).toBe("true"),
      );
    });

    it("draws a History tab not opened as a tab as a fixed row beside the person's Settings in a split", async () => {
      const [alpha] = openEpicTabs(["Alpha"]);
      openHeldSettingsTab();
      useTabsStore.getState().openSystemTab({
        kind: "history",
        name: "History",
        lastPath: "/epics",
      });
      expect(useTabsStore.getState().systemTabs.history?.openedAsTab).toBe(
        undefined,
      );
      const settings = { kind: "settings" as const, id: "settings" };
      const history = { kind: "history" as const, id: "history" };
      useTabsStore.setState((state) => ({
        ...state,
        items: [
          { kind: "tab", id: tabItemId(alpha), ref: alpha },
          {
            kind: "split",
            id: "split-system-tabs",
            left: { kind: "tab", ref: settings },
            right: { kind: "tab", ref: history },
            focusedSide: "left",
            routeBackingSide: "left",
            leftRatio: 0.5,
          },
        ],
        stripOrder: [alpha, settings, history],
      }));
      await renderStrip("/settings/general", LEFT_STRIP);

      const settingsRow = screen.getByRole("tab", { name: "Settings" });
      const historyRow = screen.getByRole("tab", { name: "History" });
      const fixedRows = screen.getByTestId("side-strip-fixed-tabs");
      expect(fixedRows.contains(settingsRow)).toBe(true);
      expect(fixedRows.contains(historyRow)).toBe(true);
      expect(
        (settingsRow.compareDocumentPosition(historyRow) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0,
      ).toBe(true);
      expect(
        within(screen.getByTestId("header-tab-strip-scroll")).getAllByRole(
          "tab",
        ),
      ).toEqual([screen.getByRole("tab", { name: "Alpha" })]);
      fireEvent.click(historyRow);
      await waitFor(() =>
        expect(
          screen
            .getByRole("tab", { name: "History" })
            .getAttribute("aria-selected"),
        ).toBe("true"),
      );
    });

    it("returns to the task and restores focus after closing Settings from its split by keyboard", async () => {
      openEpicTabs(["Alpha"]);
      openHeldSettingsTab();
      expect(executeTabSplitCommand("add", null)).toBe(true);
      const router = buildRouter("/settings/general", LEFT_STRIP, undefined);
      render(<RouterProvider router={router} />);

      const alpha = await screen.findByRole("tab", { name: "Alpha" });
      fireEvent.click(alpha);
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/epics/e-alpha/e-alpha"),
      );
      const settings = screen.getByRole("tab", { name: "Settings" });
      fireEvent.click(settings);
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/settings/general"),
      );
      const close = screen.getByTestId("tab-close-settings-settings");
      close.focus();
      await userEvent.setup().keyboard("{Enter}");

      await waitFor(() => {
        expect(useTabsStore.getState().systemTabs.settings).toBeNull();
        expect(router.state.location.pathname).toBe("/epics/e-alpha/e-alpha");
        expect(
          screen
            .getByRole("tab", { name: "Alpha" })
            .getAttribute("aria-selected"),
        ).toBe("true");
      });
      expect(document.activeElement).toBe(
        screen.getByTestId("header-tab-strip-scroll"),
      );
    });

    it.each(["settings-first", "history-first"] as const)(
      "pins Settings before History after opening %s and closes only History",
      async (openingOrder) => {
        if (openingOrder === "settings-first") {
          openHeldSettingsTab();
          openHeldHistoryTab();
        } else {
          openHeldHistoryTab();
          openHeldSettingsTab();
        }
        await renderStrip("/epics", LEFT_STRIP);

        const settings = screen.getByRole("tab", { name: "Settings" });
        const history = screen.getByRole("tab", { name: "History" });
        expect(settings.closest('[role="tablist"]')).not.toBeNull();
        expect(history.closest('[role="tablist"]')).not.toBeNull();
        expect(
          (settings.compareDocumentPosition(history) &
            Node.DOCUMENT_POSITION_FOLLOWING) !==
            0,
        ).toBe(true);
        expect(history.getAttribute("aria-selected")).toBe("true");
        settings.focus();
        fireEvent.keyDown(settings, { key: "ArrowDown" });
        expect(document.activeElement).toBe(history);
        fireEvent.click(screen.getByTestId("tab-close-history-history"));

        await waitFor(() => {
          expect(useTabsStore.getState().systemTabs.history).toBeNull();
          expect(screen.queryByTestId("tab-history-history")).toBeNull();
        });
        expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
          openedAsTab: true,
        });
      },
    );

    it("draws one fixed History tile outside the draggable task list in the rail", async () => {
      openEpicTabs(["Alpha", "Beta"]);
      openHeldHistoryTab();
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/", LEFT_STRIP);

      const tiles = screen.getAllByRole("tab", { name: "History" });
      expect(tiles).toHaveLength(1);
      expect(tiles[0]?.getAttribute("draggable")).toBeNull();
      expect(tiles[0]?.closest("[data-strip-item-id]")).toBeNull();
    });

    it("draws an end drop after the last task when held History is last in the rail", async () => {
      const [alpha] = openEpicTabs(["Alpha", "Beta"]);
      openHeldHistoryTab();
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/epics", LEFT_STRIP);

      const betaTile = screen.getByTestId("tab-epic-e-beta");
      useEpicDndStore.getState().headerTabDragStarted(
        {
          kind: HEADER_TAB_DND_TYPE,
          stripItemId: tabItemId(alpha),
          tabKind: "epic",
          tabId: alpha.id,
          index: 0,
        },
        null,
        null,
        null,
      );
      useEpicDndStore.getState().headerStripDropIndexChanged(2);

      await waitFor(() => {
        expect(
          within(betaTile)
            .getByTestId("tab-drop-indicator")
            .getAttribute("data-side"),
        ).toBe("after");
      });
    });

    it("anchors an end drop before a held History tab when dragging the last rail task", async () => {
      const [, beta] = openEpicTabs(["Alpha", "Beta"]);
      openHeldHistoryTab();
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/epics", LEFT_STRIP);

      const alphaTile = screen.getByTestId("tab-epic-e-alpha");
      const betaTile = screen.getByTestId("tab-epic-e-beta");
      useEpicDndStore.getState().headerTabDragStarted(
        {
          kind: HEADER_TAB_DND_TYPE,
          stripItemId: tabItemId(beta),
          tabKind: "epic",
          tabId: beta.id,
          index: 1,
        },
        null,
        null,
        null,
      );
      useEpicDndStore.getState().headerStripDropIndexChanged(2);

      await waitFor(() => {
        expect(
          within(alphaTile)
            .getByTestId("tab-drop-indicator")
            .getAttribute("data-side"),
        ).toBe("after");
        expect(within(betaTile).queryByTestId("tab-drop-indicator")).toBeNull();
      });
    });

    it("keeps a split tile and the following task's drop slot after fixed History", async () => {
      const [alpha, beta, gamma] = openEpicTabs(["Alpha", "Beta", "Gamma"]);
      openHeldHistoryTab();
      const history = { kind: "history" as const, id: "history" };
      const split = {
        kind: "split" as const,
        id: "split-after-history",
        left: { kind: "tab" as const, ref: beta },
        right: { kind: "tab" as const, ref: gamma },
        focusedSide: "left" as const,
        routeBackingSide: "left" as const,
        leftRatio: 0.5,
      };
      useTabsStore.setState((state) => ({
        ...state,
        items: [
          { kind: "tab", id: tabItemId(history), ref: history },
          split,
          { kind: "tab", id: tabItemId(alpha), ref: alpha },
        ],
        activeItemId: tabItemId(alpha),
        stripOrder: [history, beta, gamma, alpha],
      }));
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/epics", LEFT_STRIP);

      const splitTile = screen.getByTestId(
        "split-tab-group-split-after-history",
      );
      expect(splitTile).toBeDefined();
      useEpicDndStore.getState().headerTabDragStarted(
        {
          kind: HEADER_TAB_DND_TYPE,
          stripItemId: tabItemId(alpha),
          tabKind: "epic",
          tabId: alpha.id,
          index: 2,
        },
        null,
        null,
        null,
      );
      useEpicDndStore.getState().headerStripDropIndexChanged(2);

      await waitFor(() => {
        expect(
          within(splitTile)
            .getByTestId("tab-drop-indicator")
            .getAttribute("data-side"),
        ).toBe("after");
      });
    });

    it("shows and selects the held Settings row, then closes its tab", async () => {
      openHeldSettingsTab();
      await renderStrip("/", LEFT_STRIP);

      const row = screen.getByTestId("tab-settings-settings");
      expect(row.getAttribute("aria-selected")).toBe("false");
      fireEvent.click(row);
      await waitFor(() => {
        expect(
          screen
            .getByTestId("tab-settings-settings")
            .getAttribute("aria-selected"),
        ).toBe("true");
      });
      fireEvent.click(screen.getByTestId("tab-close-settings-settings"));
      await waitFor(() => {
        expect(screen.queryByTestId("tab-settings-settings")).toBeNull();
        expect(useTabsStore.getState().systemTabs.settings).toBeNull();
      });

      useTabsStore.getState().openSystemTab({
        kind: "settings",
        name: "Settings",
        lastPath: "/settings/general",
      });
      await waitFor(() => {
        expect(screen.queryByTestId("tab-settings-settings")).toBeNull();
      });
    });
  });

  it("leaves Enter and Space on a row's close button to the button, never activating the row", async () => {
    openEpicTabs(["Alpha", "Beta"]);
    await renderStrip("/elsewhere", LEFT_STRIP);

    const beta = screen.getByTestId("tab-epic-e-beta");
    const close = within(beta).getByTestId("tab-close-epic-e-beta");
    const enter = fireEvent.keyDown(close, { key: "Enter" });
    const space = fireEvent.keyDown(close, { key: " " });
    await flushNav();

    // Not cancelled, so the button still synthesizes its own click.
    expect(enter).toBe(true);
    expect(space).toBe(true);
    expect(beta.getAttribute("aria-selected")).toBe("false");
  });

  describe("the Activity view's nested agents (D9)", () => {
    beforeEach(() => {
      activateSpy.mockClear();
    });

    afterEach(() => {
      coolAllEpics();
      __resetAgentActivityStoreForTests();
      __resetHostNotificationsStoreForTests();
      act(() => {
        useAppLocalNotificationsStore.getState().reset();
        useAppLocalNotificationsStore.getState().deactivateIdentity();
      });
      useStripDisclosureStore.setState({ expanded: {} });
      indicatorState.value = { epics: {}, chats: {} };
      useLayoutStore.setState({ ...OPEN_SIDEBAR_SNAPSHOT });
      useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
      usePaneEmphasisStore.setState({ outlinedInstanceId: null, flash: null });
    });

    function busy(epicId: string, turn: ReadonlyArray<string>): void {
      __setAgentActivityStateForTests(
        { [epicId]: { working: [...turn], turn: [...turn] } },
        "local",
        "connected",
      );
    }

    function agentIds(group: HTMLElement): ReadonlyArray<string | null> {
      return Array.from(
        group.querySelectorAll('[data-testid^="strip-agent-"]'),
      ).map((node) => node.getAttribute("data-testid"));
    }

    function seedApproval(epicId: string, chatId: string): void {
      const entry: HostNotificationEntryV23 = {
        id: "approval-0",
        updatedAt: 10,
        readAt: null,
        kind: "approval.requested",
        sourceRef: "approval-0",
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId,
        chatId,
        payload: {
          kind: "approval",
          epicId,
          chatId,
          chatTitle: "Deploy agent",
          taskTitle: "Task",
          approvalId: "approval-0",
        },
      };
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [entry], nextCursor: null },
          recent: { entries: [entry], nextCursor: null },
          summary: { unreadCount: 1, attentionCount: 1 },
        });
      });
    }

    it("counts on the desktop task's row only the failed bot behind Show more", async () => {
      // Six failed bots, latest first, so c-6 is the one row past the cut.
      const bots = [1, 2, 3, 4, 5, 6].map((n) => `c-${n}`);
      openEpicTabs(["Alpha"]);
      warmEpic(
        "e-alpha",
        bots.map((id, index) =>
          chatProjection(id, { chatKind: "bot", updatedAt: 60 - index }),
        ),
      );
      // Dropped connections: unread failures the rows and the count both read.
      act(() => {
        const local = useAppLocalNotificationsStore.getState();
        local.activateIdentity("viewer");
        for (const id of bots) {
          local.upsert({
            id: `failed-${id}`,
            originHostId: "host-a",
            updatedAt: 10,
            readAt: null,
            kind: "stream.transport.error",
            sourceRef: null,
            payload: { kind: "chat", epicId: "e-alpha", chatId: id },
            message: "The connection to the chat dropped",
            detail: null,
          });
        }
      });
      await renderStrip("/elsewhere", LEFT_STRIP);
      // A complete chat list settles the reading, so the task counts its bots.
      act(() => {
        __getOpenEpicRegistryForTests()
          .peek("e-alpha")
          ?.store.setState({ chatRecordListAuthoritative: true });
      });

      expect(agentIds(screen.getByTestId("strip-agent-group"))).toEqual([
        ...bots.slice(0, 5).map((id) => `strip-agent-${id}`),
        "strip-agent-show-more",
      ]);
      const ping = within(taskListRowOf("e-alpha")).getByTestId(
        "task-row-failed-ping",
      );
      expect(ping.textContent).toBe("11 failed");
    });

    describe("in the phone shell's expanded strip", () => {
      it("nests nothing until bots and threads are chosen", async () => {
        useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
        openEpicTabs(["Alpha"]);
        warmEpic("e-alpha", [chatProjection("c-run", { title: "Runs" })]);
        busy("e-alpha", ["c-run"]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const row = historyRowOfTab("e-alpha");
        expect(within(row).getByTestId("side-tab-meter")).toBeTruthy();
        expect(screen.queryByTestId("strip-agent-group")).toBeNull();
      });

      it("leaves the open task's working meter and wait to its nested rows", async () => {
        openEpicTabs(["Alpha"]);
        warmEpic("e-alpha", [
          chatProjection("c-run", { title: "Runs" }),
          chatProjection("c-wait", { title: "Waits" }),
        ]);
        busy("e-alpha", ["c-run"]);
        const waiting = { ...NO_FLAGS, pendingApproval: true };
        indicatorState.value = {
          epics: { "e-alpha": waiting },
          chats: { "c-wait": waiting },
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const row = historyRowOfTab("e-alpha");
        expect(
          within(screen.getByTestId("strip-agent-c-wait")).getByTestId(
            "bot-needs-you-label",
          ),
        ).toBeTruthy();
        expect(within(row).queryByTestId("side-tab-meter")).toBeNull();
        expect(
          within(row).queryByTestId("mobile-nav-task-needs-you-ping"),
        ).toBeNull();
      });

      it("keeps the task's flag when no nested row says Needs you", async () => {
        openEpicTabs(["Alpha"]);
        warmEpic("e-alpha", [chatProjection("c-run", { title: "Runs" })]);
        busy("e-alpha", ["c-run"]);
        indicatorState.value = {
          epics: { "e-alpha": { ...NO_FLAGS, pendingApproval: true } },
          chats: {},
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const row = historyRowOfTab("e-alpha");
        expect(agentIds(screen.getByTestId("strip-agent-group"))).toEqual([
          "strip-agent-c-run",
        ]);
        expect(
          within(row).getByTestId("mobile-nav-task-needs-you-ping"),
        ).toBeTruthy();
      });

      it("keeps the task's meter for a working agent that no nested row lists", async () => {
        openEpicTabs(["Alpha"]);
        warmEpic("e-alpha", [chatProjection("c-run", { title: "Runs" })]);
        busy("e-alpha", ["c-run", "c-elsewhere"]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const row = historyRowOfTab("e-alpha");
        expect(agentIds(screen.getByTestId("strip-agent-group"))).toEqual([
          "strip-agent-c-run",
        ]);
        expect(within(row).getByTestId("side-tab-meter")).toBeTruthy();
      });

      it.each([
        { workingUnder: "c-1", where: "drawn", meterKept: false },
        { workingUnder: "c-6", where: "beyond the cut", meterKept: true },
      ])(
        "keeps the task's meter only for work in a row that is not drawn: working row $where",
        async ({ workingUnder, meterKept }) => {
          // Six failed bots, latest first, so c-6 is the one row past the cut.
          const bots = [1, 2, 3, 4, 5, 6].map((n) => `c-${n}`);
          openEpicTabs(["Alpha"]);
          warmEpic("e-alpha", [
            ...bots.map((id, index) =>
              chatProjection(id, { updatedAt: 60 - index }),
            ),
            chatProjection("c-worker", { parentId: workingUnder }),
          ]);
          busy("e-alpha", ["c-worker"]);
          indicatorState.value = {
            epics: {},
            chats: Object.fromEntries(
              bots.map((id) => [id, { ...NO_FLAGS, unreadFailure: true }]),
            ),
          };
          await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

          const row = historyRowOfTab("e-alpha");
          expect(agentIds(screen.getByTestId("strip-agent-group"))).toEqual([
            ...bots.slice(0, 5).map((id) => `strip-agent-${id}`),
            "strip-agent-show-more",
          ]);
          expect(within(row).queryByTestId("side-tab-meter") !== null).toBe(
            meterKept,
          );
        },
      );

      it("marks an unread running agent without changing its status or order, then clears the cue", async () => {
        openEpicTabs(["Alpha"]);
        warmEpic("e-alpha", [
          chatProjection("c-radar", { title: "Radar", updatedAt: 10 }),
          chatProjection("c-echo", { title: "Echo", updatedAt: 5 }),
        ]);
        busy("e-alpha", ["c-radar", "c-echo"]);
        indicatorState.value = {
          epics: {},
          chats: { "c-radar": { ...NO_FLAGS, unreadDone: true } },
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const group = screen.getByTestId("strip-agent-group");
        const orderBefore = agentIds(group);
        expect(orderBefore).toEqual([
          "strip-agent-c-radar",
          "strip-agent-c-echo",
        ]);
        const radar = screen.getByTestId("strip-agent-c-radar");
        const name = radar.querySelector("span.truncate");
        expect(name?.className).toContain("font-bold");
        expect(name?.className).not.toContain("font-semibold");
        expect(radar.getAttribute("aria-label")).toBe("Radar, unread, working");
        expect(radar.dataset.status).toBe("turn");
        expect(radar.querySelector(".working-dots")).not.toBeNull();

        indicatorState.value = {
          epics: {},
          chats: { "c-radar": { ...NO_FLAGS, unreadDone: false } },
        };
        cleanup();
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const rerenderedGroup = screen.getByTestId("strip-agent-group");
        const rerenderedRadar = screen.getByTestId("strip-agent-c-radar");
        const rerenderedName = rerenderedRadar.querySelector("span.truncate");
        expect(agentIds(rerenderedGroup)).toEqual(orderBefore);
        expect(rerenderedName?.className).not.toContain("font-bold");
        expect(rerenderedName?.className).not.toContain("font-semibold");
        expect(rerenderedRadar.getAttribute("aria-label")).toBe(
          "Radar, working",
        );
        expect(rerenderedRadar.dataset.status).toBe("turn");
        expect(rerenderedRadar.querySelector(".working-dots")).not.toBeNull();
      });

      it("nests a warm task's agents, the waiting ones first, in a group its row names", async () => {
        openEpicTabs(["Alpha"]);
        warmEpic("e-alpha", [
          chatProjection("c-run", { title: "Runs", updatedAt: 1 }),
          chatProjection("c-wait", { title: "Waits", updatedAt: 2 }),
          chatProjection("c-bg", { title: "Watches", updatedAt: 3 }),
        ]);
        __setAgentActivityStateForTests(
          { "e-alpha": { working: ["c-run", "c-bg"], turn: ["c-run"] } },
          "local",
          "connected",
        );
        indicatorState.value = {
          epics: {},
          chats: { "c-wait": { ...NO_FLAGS, pendingApproval: true } },
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const row = historyRowOfTab("e-alpha");
        const group = screen.getByTestId("strip-agent-group");
        expect(group.getAttribute("role")).toBe("group");
        expect(group.getAttribute("aria-labelledby")).toBe(row.id);
        // The open task shows all of them.
        expect(agentIds(group)).toEqual([
          "strip-agent-c-wait",
          "strip-agent-c-run",
          "strip-agent-c-bg",
        ]);
        // Agents are plain buttons in a tablist that still holds only tabs.
        expect(within(group).queryAllByRole("tab")).toHaveLength(0);
        expect(group.querySelector("[aria-selected]")).toBeNull();
      });

      it("names an agent titled like its task by its own title, in normal text", async () => {
        openEpicTabs(["Alpha"]);
        // The task's title was taken from its first agent's.
        warmEpic("e-alpha", [chatProjection("c-run", { title: "Alpha" })]);
        titleWarmEpic("e-alpha", "Alpha");
        __setAgentActivityStateForTests(
          { "e-alpha": { working: ["c-run"], turn: ["c-run"] } },
          "local",
          "connected",
        );
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const name = screen
          .getByTestId("strip-agent-c-run")
          .querySelector("span.truncate");
        if (name === null) throw new Error("expected agent row title text");
        expect(name.textContent).toBe("Alpha");
        expect(name.className).not.toContain("text-muted-foreground");
      });

      it("gives a cold task only its needs-you row, opened through the notification's activation", async () => {
        openEpicTabs(["Alpha"]);
        seedApproval("e-alpha", "chat-cold");
        busy("e-alpha", ["agent-1"]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const group = screen.getByTestId("strip-agent-group");
        expect(agentIds(group)).toEqual(["strip-agent-host:approval-0"]);
        const needsYou = within(group).getByTestId(
          "strip-agent-host:approval-0",
        );
        expect(needsYou.getAttribute("data-status")).toBe("waiting");
        expect(
          within(needsYou).getByTestId("bot-needs-you-label"),
        ).toBeTruthy();
        expect(needsYou.getAttribute("aria-label")).toContain(
          "needs you: approve an action",
        );

        fireEvent.click(needsYou);

        expect(activateSpy).toHaveBeenCalledTimes(1);
        expect(activateSpy.mock.calls[0][0]).toMatchObject({
          feedId: "host:approval-0",
        });
      });

      it("puts a slid-over sidebar away as an agent is picked from it", async () => {
        openEpicTabs(["Alpha"]);
        warmEpic("e-alpha", [chatProjection("a-1", { title: "Alpha agent" })]);
        busy("e-alpha", ["a-1"]);
        useMobileNavStore.setState({ open: true });
        await renderStrip("/elsewhere", {
          ...LEFT_STRIP,
          phoneForm: "hidden",
        });

        fireEvent.click(screen.getByTestId("strip-agent-a-1"));

        expect(useMobileNavStore.getState().open).toBe(false);
      });

      it("shows five agents, then Show N more, which expands the rest in place", async () => {
        openEpicTabs(["Alpha"]);
        const ids = ["a1", "a2", "a3", "a4", "a5", "a6", "a7"];
        warmEpic(
          "e-alpha",
          ids.map((id, index) =>
            chatProjection(id, { title: id, updatedAt: index }),
          ),
        );
        busy("e-alpha", ids);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const group = screen.getByTestId("strip-agent-group");
        expect(agentIds(group)).toHaveLength(6);
        expect(within(group).getAllByRole("button")).toHaveLength(6);
        const more = within(group).getByTestId("strip-agent-show-more");
        expect(more.textContent).toBe("Show 2 more");

        fireEvent.click(more);

        const rest = screen.getByTestId("strip-agent-group");
        expect(within(rest).queryByTestId("strip-agent-show-more")).toBeNull();
        expect(within(rest).getAllByRole("button")).toHaveLength(7);
      });

      it("nests only the waiting agents of a task that is not in front, even one the person expanded elsewhere", async () => {
        openEpicTabs(["Alpha", "Beta"]);
        warmEpic("e-beta", [
          chatProjection("b-run", { title: "Runs", updatedAt: 1 }),
          chatProjection("b-wait", { title: "Waits", updatedAt: 2 }),
        ]);
        __setAgentActivityStateForTests(
          { "e-beta": { working: ["b-run"], turn: ["b-run"] } },
          "local",
          "connected",
        );
        indicatorState.value = {
          epics: {},
          chats: { "b-wait": { ...NO_FLAGS, pendingApproval: true } },
        };
        useStripDisclosureStore.setState({ expanded: { "e-beta": true } });
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const group = screen.getByTestId("strip-agent-group");
        expect(agentIds(group)).toEqual(["strip-agent-b-wait"]);
        expect(within(group).queryByTestId("strip-agent-show-more")).toBeNull();
      });

      it("opens an agent's chat in its task's canvas, activating the task first when it is not in front", async () => {
        openEpicTabs(["Alpha", "Beta"]);
        warmEpic("e-alpha", [chatProjection("a-1", { title: "Alpha agent" })]);
        warmEpic("e-beta", [chatProjection("b-1", { title: "Beta agent" })]);
        __setAgentActivityStateForTests(
          {
            "e-alpha": { working: ["a-1"], turn: ["a-1"] },
            "e-beta": { working: ["b-1"], turn: ["b-1"] },
          },
          "local",
          "connected",
        );
        // A task that is not in front nests only the agents waiting on you.
        indicatorState.value = {
          epics: {},
          chats: { "b-1": { ...NO_FLAGS, pendingApproval: true } },
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);
        const tilesOf = (tabId: string): ReadonlyArray<string | undefined> =>
          Object.values(
            useEpicCanvasStore.getState().canvasByTabId[tabId]
              ?.tilesByInstanceId ?? {},
          ).map((tile) => tile?.id);

        fireEvent.click(screen.getByTestId("strip-agent-a-1"));
        expect(tilesOf("e-alpha")).toContain("a-1");

        fireEvent.click(screen.getByTestId("strip-agent-b-1"));
        await flushNav();

        expect(tilesOf("e-beta")).toContain("b-1");
        await waitFor(() => {
          expect(useTabsStore.getState().activeItemId).toBe(
            tabItemId({ kind: "epic", id: "e-beta" }),
          );
        });
      });

      describe("where the chat is, and what a click does", () => {
        const HOST_ID = "host-a";
        const IDS = ["c-focused", "c-side", "c-back", "c-closed"];

        function chatTile(id: string): EpicCanvasTileRef {
          return {
            id,
            instanceId: `tile-${id}`,
            type: "chat",
            name: id,
            hostId: HOST_ID,
          };
        }

        /** Each pane of `tabId`'s canvas by the chats in it: the one in front, then all. */
        function panesOf(tabId: string): ReadonlyArray<{
          readonly id: string;
          readonly front: string | undefined;
          readonly chats: ReadonlyArray<string | undefined>;
        }> {
          const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
          const chatOf = (instanceId: string | null): string | undefined =>
            instanceId === null
              ? undefined
              : canvas?.tilesByInstanceId[instanceId]?.id;
          return collectPanes(canvas?.root ?? null).map((pane) => ({
            id: pane.id,
            front: chatOf(pane.activeTabId),
            chats: pane.tabInstanceIds.map(chatOf),
          }));
        }

        /**
         * Two panes side by side, the left one focused: `c-focused` is in front
         * in the left pane with `c-back` behind it, `c-side` is in front in the
         * right pane, and `c-closed` is not open at all.
         */
        function seedTwoPanes(tabId: string): void {
          const canvas = useEpicCanvasStore.getState();
          act(() => {
            canvas.openTileInTab(tabId, chatTile("c-back"));
            canvas.openTileInTab(tabId, chatTile("c-focused"));
          });
          const leftPaneId = panesOf(tabId)[0].id;
          act(() => {
            canvas.splitPaneWithNode(
              tabId,
              leftPaneId,
              "right",
              chatTile("c-side"),
            );
            canvas.setActiveTilePane(tabId, leftPaneId);
          });
        }

        function focusedPaneOf(tabId: string): "left" | "right" {
          const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
          return canvas?.activePaneId === panesOf(tabId)[0].id
            ? "left"
            : "right";
        }

        async function renderAlphaWithChats(): Promise<void> {
          openEpicTabs(["Alpha"]);
          warmEpic(
            "e-alpha",
            IDS.map((id) => chatProjection(id, { title: id })),
          );
          busy("e-alpha", IDS);
          await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);
        }

        const rowOf = (id: string): HTMLElement =>
          screen.getByTestId(`strip-agent-${id}`);
        // The row's two states: a chat on screen (any pane) reads in full-strength
        // text and says so in its name; one that is not stays muted.
        const isOnScreen = (id: string): boolean =>
          rowOf(id).classList.contains("text-foreground");
        const namedOnScreen = (id: string): boolean =>
          (rowOf(id).getAttribute("aria-label") ?? "").endsWith(", on screen");

        it.each([
          { device: "desktop", strip: LEFT_STRIP },
          { device: "phone", strip: PHONE_EXPANDED_STRIP },
        ])(
          "marks the new bot on screen before its draft tab changes on $device",
          async ({ strip }) => {
            const epicId = "e-alpha";
            const userId = AUTH_PROFILE.userId;
            const chatId = "prestarted-bot";
            const draft = await createChatDraft(
              {
                userId,
                epicId,
                hostId: HOST_ID,
                thread: null,
                fork: null,
                anchorTitle: null,
                anchorText: null,
                startMessage: null,
              },
              null,
            );
            const instanceId = "draft-in-front";
            phone.viewport = strip.phoneForm !== null;
            try {
              openEpicTabs(["Alpha"]);
              warmEpic(epicId, [
                chatProjection(chatId, { userId, chatKind: "bot" }),
              ]);
              busy(epicId, [chatId]);
              const canvas = useEpicCanvasStore.getState();
              canvas.openBotsPaneTileInTab(epicId, {
                type: "chat-draft",
                id: draft.id,
                instanceId,
                hostId: HOST_ID,
                name: "New bot",
              });
              await renderStrip("/elsewhere", strip);
              expect(isOnScreen(chatId)).toBe(false);
              const send = () =>
                openSentDraft({
                  draftId: draft.id,
                  userId,
                  epicId,
                  hostId: HOST_ID,
                  chatId,
                  messageId: draft.messageId,
                  clientActionId: draft.clientActionId,
                  content: draft.content,
                  browserAnnotations: [],
                  createdAt: 1,
                  worktreeIntent: null,
                  settings: {
                    harnessId: "claude",
                    model: "claude-sonnet",
                    permissionMode: "supervised",
                    reasoningEffort: null,
                    serviceTier: null,
                    agentMode: "regular",
                    profileId: null,
                    ultracode: false,
                  },
                });
              act(send);
              expect(isOnScreen(chatId)).toBe(true);
              expect(namedOnScreen(chatId)).toBe(true);
              act(() => closeSentDraft(draft.id));
              expect(isOnScreen(chatId)).toBe(false);
              act(send);
              act(() => canvas.openBotsPaneTileInTab(epicId, chatTile(chatId)));
              expect(isOnScreen(chatId)).toBe(true);
              act(() =>
                canvas.openBotsPaneTileInTab(epicId, chatTile("other")),
              );
              expect(isOnScreen(chatId)).toBe(false);
            } finally {
              phone.viewport = false;
              act(() => {
                closeSentDraft(draft.id);
                useChatDrafts.setState(new Map(), true);
              });
            }
          },
        );

        it("reads a chat on screen in any pane as on screen, the focused pane's like the other, and leaves one behind a tab or not open muted", async () => {
          await renderAlphaWithChats();
          seedTwoPanes("e-alpha");

          for (const id of ["c-focused", "c-side"]) {
            expect(isOnScreen(id)).toBe(true);
            expect(namedOnScreen(id)).toBe(true);
            expect(rowOf(id).hasAttribute("aria-current")).toBe(false);
          }
          // Focus is no third state: the focused pane's row is the other's twin.
          expect(rowOf("c-focused").className).toBe(rowOf("c-side").className);
          // In a background tab of a pane, or not open: not on screen.
          for (const id of ["c-back", "c-closed"]) {
            expect(isOnScreen(id)).toBe(false);
            expect(namedOnScreen(id)).toBe(false);
          }
        });

        it("counts the split partner's canvas as on screen, and a task that is not in front as not", async () => {
          openSplitPair("left");
          warmEpic("e-alpha", []);
          warmEpic("e-beta", [
            chatProjection("s-right", { title: "Right agent" }),
          ]);
          act(() => {
            useEpicCanvasStore
              .getState()
              .openTileInTab("e-beta", chatTile("s-right"));
          });
          indicatorState.value = {
            epics: {},
            chats: { "s-right": { ...NO_FLAGS, pendingApproval: true } },
          };
          await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

          expect(isOnScreen("s-right")).toBe(true);

          // Un-pair: the same tile in a task that is no longer showing.
          cleanup();
          coolAllEpics();
          openEpicTabs(["Alpha", "Beta"]);
          warmEpic("e-beta", [
            chatProjection("s-right", { title: "Right agent" }),
          ]);
          act(() => {
            useEpicCanvasStore
              .getState()
              .openTileInTab("e-beta", chatTile("s-right"));
          });
          await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

          expect(rowOf("s-right")).toBeTruthy();
          expect(isOnScreen("s-right")).toBe(false);
        });

        const SIDE_PANE = { front: "c-side", chats: ["c-side"] };
        it.each([
          {
            state: "not open",
            chat: "c-closed",
            left: {
              front: "c-closed",
              chats: ["c-back", "c-focused", "c-closed"],
            },
            focused: "left",
            flashes: false,
          },
          {
            state: "in a background tab",
            chat: "c-back",
            left: { front: "c-back", chats: ["c-back", "c-focused"] },
            focused: "left",
            flashes: false,
          },
          {
            state: "on screen, not focused",
            chat: "c-side",
            left: { front: "c-focused", chats: ["c-back", "c-focused"] },
            focused: "right",
            flashes: true,
          },
          {
            state: "in the focused pane",
            chat: "c-focused",
            left: { front: "c-focused", chats: ["c-back", "c-focused"] },
            focused: "left",
            flashes: false,
          },
        ])(
          "takes a click on a chat $state to where it is live: focus, a flash only when it was on screen elsewhere, then its live point",
          async ({ chat, left, focused, flashes }) => {
            await renderAlphaWithChats();
            seedTwoPanes("e-alpha");

            fireEvent.click(rowOf(chat));

            const [leftPane, rightPane] = panesOf("e-alpha");
            expect({ front: leftPane.front, chats: leftPane.chats }).toEqual(
              left,
            );
            expect({ front: rightPane.front, chats: rightPane.chats }).toEqual(
              SIDE_PANE,
            );
            expect(focusedPaneOf("e-alpha")).toBe(focused);
            const flash = usePaneEmphasisStore.getState().flash;
            expect(flash?.instanceId).toBe(flashes ? "tile-c-side" : undefined);
            const canvas =
              useEpicCanvasStore.getState().canvasByTabId["e-alpha"];
            const pane = collectPanes(canvas?.root ?? null).find(
              ({ id }) => id === canvas?.activePaneId,
            );
            const instanceId = pane?.activeTabId;
            if (instanceId === null || instanceId === undefined)
              throw new Error("expected the receiving tab");
            const pending =
              useChatTranscriptJumpStore.getState().requestsByTileId;
            expect(Object.keys(pending)).toEqual([instanceId]);
            expect(pending[instanceId]?.target).toEqual({ kind: "end" });
          },
        );

        it("outlines the pane of a chat that is on screen while its row is hovered, and no pane for one that is not", async () => {
          await renderAlphaWithChats();
          seedTwoPanes("e-alpha");
          const outlined = () =>
            usePaneEmphasisStore.getState().outlinedInstanceId;

          fireEvent.pointerEnter(rowOf("c-back"));
          expect(outlined()).toBeNull();

          fireEvent.pointerEnter(rowOf("c-side"));
          expect(outlined()).toBe("tile-c-side");
          fireEvent.pointerLeave(rowOf("c-side"));
          expect(outlined()).toBeNull();
        });

        it("sends a waiting agent's click through its prompt's activation, which lands on the pending card, and still flashes a pane on screen elsewhere", async () => {
          seedApproval("e-alpha", "c-side");
          indicatorState.value = {
            epics: {},
            chats: { "c-side": { ...NO_FLAGS, pendingApproval: true } },
          };
          await renderAlphaWithChats();
          seedTwoPanes("e-alpha");

          fireEvent.click(rowOf("c-side"));

          expect(activateSpy).toHaveBeenCalledTimes(1);
          expect(activateSpy.mock.calls[0][0]).toMatchObject({
            feedId: "host:approval-0",
          });
          expect(usePaneEmphasisStore.getState().flash?.instanceId).toBe(
            "tile-c-side",
          );
          // The prompt's own landing is the live point: nothing parks an end jump.
          expect(
            useChatTranscriptJumpStore.getState().requestsByTileId,
          ).toEqual({});
        });
      });
    });

    it("lists each busy half's agents under the pair, the left half's first, each under a caption naming its half", async () => {
      openSplitPair("left");
      warmEpic("e-alpha", [chatProjection("s-left", { title: "Left agent" })]);
      warmEpic("e-beta", [chatProjection("s-right", { title: "Right agent" })]);
      __setAgentActivityStateForTests(
        { "e-alpha": { working: ["s-left"], turn: ["s-left"] } },
        "local",
        "connected",
      );
      // The unfocused half is collapsed, so only its waiting agent shows.
      indicatorState.value = {
        epics: {},
        chats: { "s-right": { ...NO_FLAGS, pendingApproval: true } },
      };
      await renderStrip("/elsewhere", LEFT_STRIP);

      const pair = screen.getByTestId("split-tab-group-split-a");
      const leftRow = within(pair).getByTestId("tab-epic-e-alpha");
      const rightRow = within(pair).getByTestId("tab-epic-e-beta");
      const leftAgent = screen.getByTestId("strip-agent-s-left");
      const rightAgent = screen.getByTestId("strip-agent-s-right");
      const leftGroup = leftAgent.closest<HTMLElement>('[role="group"]');
      const rightGroup = rightAgent.closest<HTMLElement>('[role="group"]');
      if (leftGroup === null || rightGroup === null)
        throw new Error("no group");
      expect(leftGroup.getAttribute("aria-labelledby")).toBe(leftRow.id);
      expect(rightGroup.getAttribute("aria-labelledby")).toBe(rightRow.id);
      const leftCaption = within(leftGroup).getByTestId(
        "split-half-caption-left",
      );
      const rightCaption = within(rightGroup).getByTestId(
        "split-half-caption-right",
      );
      expect(leftCaption.textContent).toBe("Alpha");
      expect(rightCaption.textContent).toBe("Beta");
      // Under the pair's row, not inside it: the row stays one line of two halves.
      expect(pair.contains(leftAgent)).toBe(false);
      const follows = (a: HTMLElement, b: HTMLElement): boolean =>
        (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      expect(follows(rightRow, leftCaption)).toBe(true);
      expect(follows(leftCaption, leftAgent)).toBe(true);
      expect(follows(leftAgent, rightCaption)).toBe(true);
      expect(follows(rightCaption, rightAgent)).toBe(true);
    });

    it("names no half over its agents when only one half lists any", async () => {
      openSplitPair("left");
      warmEpic("e-alpha", [chatProjection("s-left", { title: "Left agent" })]);
      __setAgentActivityStateForTests(
        { "e-alpha": { working: ["s-left"], turn: ["s-left"] } },
        "local",
        "connected",
      );
      await renderStrip("/elsewhere", LEFT_STRIP);

      expect(screen.getByTestId("strip-agent-s-left")).toBeTruthy();
      expect(screen.queryByTestId("split-half-caption-left")).toBeNull();
      expect(screen.queryByTestId("split-half-caption-right")).toBeNull();
    });
  });

  it("has no hidden-tabs menu, however many rows there are", async () => {
    openEpicTabs(["One", "Two", "Three", "Four", "Five", "Six", "Seven"]);
    await renderStrip("/elsewhere", LEFT_STRIP);

    expect(screen.getAllByRole("tab")).toHaveLength(7);
    expect(document.querySelector("[data-hidden-tabs-control]")).toBeNull();
  });

  it("adds the traffic-light title row only when the strip owns the title bar", async () => {
    await renderStrip("/", { ...LEFT_STRIP, ownsTitleBar: true });

    const titleRow = screen.getByTestId("side-strip-title-row");
    expect(titleRow.className).toContain("h-10");
    expect(titleRow.className).toContain(
      "wco:pl-[var(--window-leading-inset)]",
    );
    // The collapse toggle and History live in the title row; the bell does
    // too, once signed in.
    for (const id of ["side-tab-strip-collapse", "history-button"]) {
      expect(titleRow.contains(screen.getByTestId(id))).toBe(true);
    }
    cleanup();

    await renderStrip("/", LEFT_STRIP);
    expect(screen.queryByTestId("side-strip-title-row")).toBeNull();
  });

  it("keeps the rail no narrower than the traffic lights when it owns the title bar", async () => {
    useSideTabStripStore.setState({ collapsed: true });
    const strip = await renderStrip("/", {
      ...LEFT_STRIP,
      ownsTitleBar: true,
    });

    expect(strip.style.width).toBe("60px");
    expect(strip.className).toContain(
      "wco:min-w-[var(--window-leading-inset)]",
    );
  });

  it("collapses to the 60px rail with no macOS inset floor when it does not own the title bar", async () => {
    useSideTabStripStore.setState({ collapsed: true });
    const strip = await renderStrip("/", LEFT_STRIP);

    expect(strip.style.width).toBe("60px");
    expect(strip.className).not.toContain(
      "wco:min-w-[var(--window-leading-inset)]",
    );
  });

  it("keeps the expanded strip wide enough for the title row only when it owns the title bar", async () => {
    // The traffic lights' inset while the window shows them, the row's own
    // 0.5rem in full screen.
    const titleRowFloors = [
      "min-w-[calc(0.5rem_+_max(232px,_12.875rem_+_26px))]",
      "wco:min-w-[calc(var(--window-leading-inset)_+_max(232px,_12.875rem_+_26px))]",
    ];
    const owning = await renderStrip("/", {
      ...LEFT_STRIP,
      ownsTitleBar: true,
    });
    for (const floor of titleRowFloors) {
      expect(owning.className).toContain(floor);
    }
    expect(owning.className).toContain("max-w-[40vw]");
    cleanup();

    const notOwning = await renderStrip("/", LEFT_STRIP);
    for (const floor of titleRowFloors) {
      expect(notOwning.className).not.toContain(floor);
    }
    cleanup();

    useSideTabStripStore.setState({ collapsed: true });
    const rail = await renderStrip("/", { ...LEFT_STRIP, ownsTitleBar: true });
    for (const floor of titleRowFloors) {
      expect(rail.className).not.toContain(floor);
    }
    expect(rail.className).not.toContain("max-w-[40vw]");
  });

  it("drops the window drag region while a row's menu is open", async () => {
    // A frameless desktop window.
    (window as { runnerHost?: unknown }).runnerHost = {};
    openEpicTabs(["Alpha"]);
    const strip = await renderStrip("/elsewhere", LEFT_STRIP);
    expect(strip.className).toContain("[-webkit-app-region:drag]");

    fireEvent.contextMenu(screen.getByTestId("tab-epic-e-alpha"));
    await screen.findByText("Close Other Tabs");

    expect(strip.className).toContain("[-webkit-app-region:no-drag]");
    expect(strip.className).not.toContain("[-webkit-app-region:drag]");
    expect(useTitleBarDragStore.getState().suppressors.size).toBe(1);

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await vi.waitFor(() => {
      expect(strip.className).toContain("[-webkit-app-region:drag]");
    });
  });

  it("eases the width only for the collapse toggle, until that transition ends", async () => {
    motion.enabled = true;
    openEpicTabs(["Alpha"]);
    const strip = await renderStrip("/elsewhere", LEFT_STRIP);
    const easingClass = "transition-[width]";
    expect(strip.className).not.toContain(easingClass);

    fireEvent.click(screen.getByTestId("side-tab-strip-collapse"));
    expect(strip.getAttribute("data-collapsed")).toBe("true");
    expect(strip.className).toContain(easingClass);
    endWidthTransition(strip);
    expect(strip.className).not.toContain(easingClass);

    // Out of the rail through the handle, then a nudge: neither eases.
    const handle = screen.getByTestId("side-tab-strip-resize-handle");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(strip.getAttribute("data-collapsed")).toBe("false");
    expect(strip.className).not.toContain(easingClass);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(useSideTabStripStore.getState().widthPx).toBe(264);
    expect(strip.className).not.toContain(easingClass);
  });

  it("clears the easing class synchronously when the keyboard action fires right after a click", async () => {
    motion.enabled = true;
    openEpicTabs(["Alpha"]);
    const strip = await renderStrip("/elsewhere", LEFT_STRIP);
    const easingClass = "transition-[width]";

    fireEvent.click(screen.getByTestId("side-tab-strip-collapse"));
    expect(strip.getAttribute("data-collapsed")).toBe("true");
    expect(strip.className).toContain(easingClass);

    expect(collapseViaKeyboard()).toBe(true);

    expect(strip.getAttribute("data-collapsed")).toBe("false");
    expect(strip.className).not.toContain(easingClass);
  });

  describe("the Activity view's sections", () => {
    const MINUTE_MS = 60_000;

    beforeEach(() => {
      activateSpy.mockClear();
    });

    afterEach(() => {
      coolAllEpics();
      __resetAgentActivityStoreForTests();
      __resetHostNotificationsStoreForTests();
      useStripDisclosureStore.setState({ expanded: {} });
      indicatorState.value = { epics: {}, chats: {} };
      useLayoutStore.setState({ ...OPEN_SIDEBAR_SNAPSHOT });
    });

    interface Prompt {
      readonly id: string;
      readonly epicId: string;
      readonly chatId: string;
      readonly agentTitle: string;
      readonly taskTitle: string;
      readonly minutesAgo: number;
    }

    /** Approvals waiting on the person, as the host's feed files them. */
    function seedPrompts(prompts: ReadonlyArray<Prompt>): void {
      const entries = prompts.map((prompt): HostNotificationEntryV23 => ({
        id: prompt.id,
        updatedAt: Date.now() - prompt.minutesAgo * MINUTE_MS,
        readAt: null,
        kind: "approval.requested",
        sourceRef: prompt.id,
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId: prompt.epicId,
        chatId: prompt.chatId,
        payload: {
          kind: "approval",
          epicId: prompt.epicId,
          chatId: prompt.chatId,
          chatTitle: prompt.agentTitle,
          taskTitle: prompt.taskTitle,
          approvalId: prompt.id,
        },
      }));
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries, nextCursor: null },
          recent: { entries, nextCursor: null },
          summary: {
            unreadCount: entries.length,
            attentionCount: entries.length,
          },
        });
      });
    }

    function isWorking(epicId: string, chatId: string): void {
      __setAgentActivityStateForTests(
        { [epicId]: { working: [chatId], turn: [chatId] } },
        "local",
        "connected",
      );
    }

    it("keeps the task after a fixed Settings split in the right activity section and close range", async () => {
      const [alpha, beta, gamma] = openEpicTabs(["Alpha", "Beta", "Gamma"]);
      openHeldSettingsTab();
      const settings = { kind: "settings" as const, id: "settings" };
      indicatorState.value = {
        epics: { "e-beta": { ...NO_FLAGS, pendingApproval: true } },
        chats: {},
      };
      const alphaItem = {
        kind: "tab" as const,
        id: tabItemId(alpha),
        ref: alpha,
      };
      const betaItem = { kind: "tab" as const, id: tabItemId(beta), ref: beta };
      const gammaItem = {
        kind: "tab" as const,
        id: tabItemId(gamma),
        ref: gamma,
      };
      useTabsStore.getState().createEmptySplit({
        ref: settings,
        splitId: "split-settings-empty",
        populatedSide: "left",
        focusedSide: "left",
        leftRatio: 0.5,
      });
      const split = useTabsStore
        .getState()
        .items.find((item) => item.kind === "split");
      if (split === undefined) {
        throw new Error("expected the Settings split");
      }
      useTabsStore.setState((state) => ({
        ...state,
        items: [alphaItem, split, betaItem, gammaItem],
        activeItemId: alphaItem.id,
        stripOrder: [alpha, settings, beta, gamma],
      }));
      useSideTabStripStore.setState({ collapsed: true });

      const router = buildRouter(
        "/epics/e-alpha/e-alpha",
        LEFT_STRIP,
        undefined,
      );
      render(
        <KeybindingProvider router={router}>
          <RouterProvider router={router} />
        </KeybindingProvider>,
      );
      await screen.findByTestId("tab-epic-e-beta");
      // Beta's run, under the beaded Needs you hairline, then Alpha and Gamma
      // under Idle.
      const [needsYou] = screen.getAllByTestId(
        "side-strip-rail-section-separator",
      );
      expect(
        within(needsYou).getByTestId("side-strip-rail-needs-you-dot"),
      ).toBeTruthy();
      expect(listed()).toEqual([
        "side-strip-rail-section-separator",
        "tab-epic-e-beta",
        "side-strip-rail-section-separator",
        "tab-epic-e-alpha",
        "tab-epic-e-gamma",
      ]);

      fireEvent.contextMenu(screen.getByTestId("tab-epic-e-alpha"));
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Close Tabs Below" }),
      );
      await waitFor(() => {
        expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
          alpha.id,
          beta.id,
        ]);
        expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(
          gamma.id,
        );
      });
      expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
        openedAsTab: true,
      });
    });

    it.each([
      { surface: "expanded list", collapsed: false },
      { surface: "collapsed rail", collapsed: true },
    ])(
      "Alt+2 opens the second drawn task in the $surface with a fixed Settings split",
      async ({ collapsed }) => {
        const [alpha, beta, gamma] = openEpicTabs(["Alpha", "Beta", "Gamma"]);
        openHeldSettingsTab();
        const settings = { kind: "settings" as const, id: "settings" };
        useTabsStore.getState().createEmptySplit({
          ref: settings,
          splitId: "split-settings-empty",
          populatedSide: "left",
          focusedSide: "left",
          leftRatio: 0.5,
        });
        const split = useTabsStore
          .getState()
          .items.find((item) => item.kind === "split");
        if (split === undefined) throw new Error("expected the Settings split");
        useTabsStore.setState((state) => ({
          ...state,
          items: [
            { kind: "tab", id: tabItemId(alpha), ref: alpha },
            split,
            { kind: "tab", id: tabItemId(beta), ref: beta },
            { kind: "tab", id: tabItemId(gamma), ref: gamma },
          ],
          activeItemId: tabItemId(alpha),
          stripOrder: [alpha, settings, beta, gamma],
        }));
        indicatorState.value = {
          epics: { "e-beta": { ...NO_FLAGS, pendingApproval: true } },
          chats: {},
        };
        useSideTabStripStore.setState({ collapsed });
        const router = buildRouter(
          "/epics/e-alpha/e-alpha",
          LEFT_STRIP,
          undefined,
        );
        render(
          <KeybindingProvider router={router}>
            <RouterProvider router={router} />
          </KeybindingProvider>,
        );
        if (collapsed) {
          await screen.findByTestId("tab-epic-e-beta");
        } else {
          await screen.findByRole("tab", { name: "Beta" });
        }
        const taskNames = ["Alpha", "Beta", "Gamma"] as const;
        const tasks = taskNames
          .map((name) =>
            collapsed
              ? screen.getByTestId(`tab-epic-e-${name.toLowerCase()}`)
              : screen.getByRole("tab", { name }),
          )
          .sort((left, right) =>
            left.compareDocumentPosition(right) &
            Node.DOCUMENT_POSITION_FOLLOWING
              ? -1
              : 1,
          );
        const secondTask = tasks.at(1);
        if (secondTask === undefined)
          throw new Error("expected a second task row");
        const targetName = taskNames.find((name) =>
          collapsed
            ? screen.getByTestId(`tab-epic-e-${name.toLowerCase()}`) ===
              secondTask
            : screen.getByRole("tab", { name }) === secondTask,
        );
        if (targetName === undefined)
          throw new Error("expected the second task name");

        fireEvent.keyDown(window, { code: "Digit2", key: "2", altKey: true });
        await waitFor(() =>
          expect(router.state.location.pathname).toBe(
            `/epics/e-${targetName.toLowerCase()}/e-${targetName.toLowerCase()}`,
          ),
        );
      },
    );

    /**
     * Alpha and Zeta are idle, Beta is running, Gamma is waiting on an
     * approval, Delta finished and Epsilon failed, both unread.
     */
    function openSectionedTasks(): void {
      openEpicTabs(["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"]);
      isWorking("e-beta", "c-beta");
      indicatorState.value = {
        epics: {
          "e-gamma": { ...NO_FLAGS, pendingApproval: true },
          "e-delta": { ...NO_FLAGS, unreadDone: true },
          "e-epsilon": { ...NO_FLAGS, unreadFailure: true },
        },
        chats: {},
      };
    }

    it("weights each split half from that task's unread reply alone", async () => {
      openSplitPair("left");
      indicatorState.value = {
        epics: {
          "e-alpha": { ...NO_FLAGS, unreadFailure: true },
          "e-beta": { ...NO_FLAGS, pendingApproval: true },
        },
        chats: {},
      };
      await renderStrip("/elsewhere", LEFT_STRIP);
      const titleOf = (epic: string): HTMLElement =>
        within(screen.getByTestId(`tab-epic-${epic}`)).getByTestId(
          "side-tab-title",
        );
      expect(titleOf("e-alpha").className).not.toContain("font-bold");
      expect(titleOf("e-alpha").className).not.toContain("font-semibold");
      expect(titleOf("e-beta").className).not.toContain("font-bold");
      expect(titleOf("e-beta").className).not.toContain("font-semibold");

      indicatorState.value = {
        epics: {
          "e-alpha": { ...NO_FLAGS, unreadFailure: true, unreadDone: true },
          "e-beta": { ...NO_FLAGS, pendingApproval: true, unreadDone: true },
        },
        chats: {},
      };
      act(() => {
        useTabsStore.setState({
          activeItemId: tabItemId({ kind: "epic", id: "e-alpha" }),
        });
      });
      for (const epic of ["e-alpha", "e-beta"]) {
        expect(titleOf(epic).className).toContain("font-bold");
        expect(titleOf(epic).className).not.toContain("font-semibold");
        expect(titleOf(epic).textContent.match(/, unread/g)).toHaveLength(1);
      }
      indicatorState.value = {
        epics: {
          "e-alpha": { ...NO_FLAGS, unreadFailure: true },
          "e-beta": { ...NO_FLAGS, pendingApproval: true },
        },
        chats: {},
      };
      act(() => {
        useTabsStore.setState({
          activeItemId: tabItemId({ kind: "epic", id: "e-beta" }),
        });
      });
      for (const epic of ["e-alpha", "e-beta"]) {
        expect(titleOf(epic).className).not.toContain("font-bold");
        expect(titleOf(epic).className).not.toContain("font-semibold");
        expect(titleOf(epic).textContent).not.toContain(", unread");
      }
    });

    /** The scroller's children in order: section headers and the tabs under them. */
    function listed(): ReadonlyArray<string | null> {
      return Array.from(
        screen.getByTestId("header-tab-strip-scroll").children,
      ).map(
        (child) =>
          child.getAttribute("data-testid") ??
          child
            .querySelector("[data-strip-section]")
            ?.getAttribute("data-testid") ??
          child.querySelector('[role="tab"]')?.getAttribute("data-testid") ??
          null,
      );
    }

    // The sections are off on the phone for now, see useSectionedStrip.
    describe("in the phone shell's expanded strip", () => {
      it("clears the answered chat from nested agents and the task count", async () => {
        openEpicTabs(["Alpha"]);
        useCloudNotificationsStore.getState().reset();
        warmEpic("e-alpha", [
          chatProjection("chat-live-a", { chatKind: "bot", title: "Bot A" }),
          chatProjection("chat-waiting-b", {
            chatKind: "bot",
            title: "Bot B",
          }),
          chatProjection("chat-secret-c", {
            chatKind: "bot",
            title: "Secret C",
          }),
        ]);
        const secret: HostNotificationsCloudFeedRowV112 = {
          entryId: "secret-c",
          originHostId: "host-a",
          coalesceKey: "request.opened:chat-secret-c:secret-c",
          entry: {
            id: "secret-c",
            updatedAt: 998,
            readAt: null,
            sourceRef: "secret-c",
            epicId: "e-alpha",
            chatId: "chat-secret-c",
            kind: "request.opened",
            severity: "needs_action",
            outcome: null,
            resolvedAt: null,
            payload: {
              kind: "agent_request",
              epicId: "e-alpha",
              chatId: "chat-secret-c",
              chatTitle: "Secret C",
              taskTitle: "Alpha",
              requestId: "secret-c",
              requestKind: "secret",
            },
          },
          presentation: { epicTitle: "Alpha", chatTitle: "Secret C" },
        };
        useCloudNotificationsStore.getState().applySnapshot({
          rows: [
            cloudRow({
              entryId: "live-a",
              at: 1000,
              epicId: "e-alpha",
              entry: { kind: "approval.requested", agentTitle: "Bot A" },
            }),
            cloudRow({
              entryId: "waiting-b",
              at: 999,
              epicId: "e-alpha",
              entry: { kind: "approval.requested", agentTitle: "Bot B" },
            }),
            secret,
          ],
          summary: { totalCount: 3, unreadCount: 3, attentionCount: 3 },
          version: 1,
        });
        useCloudNotificationsStore.setState({ connectionState: "connected" });
        indicatorState.value = {
          epics: { "e-alpha": { ...NO_FLAGS, pendingApproval: true } },
          chats: {},
        };
        const answered = holdChatSession({
          epicId: "e-alpha",
          chatId: "chat-live-a",
          connectionStatus: "open",
          pendingApprovals: [pendingApproval("approval-a")],
        });
        holdChatSession({
          epicId: "e-alpha",
          chatId: "chat-waiting-b",
          connectionStatus: "open",
          pendingApprovals: [pendingApproval("approval-b")],
        });

        try {
          await renderCloudPhoneStrip(PHONE_EXPANDED_STRIP);
          const group = screen.getByTestId("strip-agent-group");
          const answeredAgent = within(group).getByTestId(
            "strip-agent-chat-live-a",
          );
          expect(answeredAgent.getAttribute("aria-label")).toContain(
            "needs you: approve an action",
          );

          act(() => answered.store.setState({ pendingApprovals: [] }));

          await waitFor(() => {
            const liveAgent = within(
              screen.getByTestId("strip-agent-group"),
            ).queryByTestId("strip-agent-chat-live-a");
            expect(
              liveAgent === null ||
                !liveAgent.getAttribute("aria-label")?.includes("needs you"),
            ).toBe(true);
          });
          const row = historyRowOfTab("e-alpha");
          // The rows still waiting say so, with or without a loaded prompt.
          for (const chatId of ["chat-secret-c", "chat-waiting-b"]) {
            expect(
              within(screen.getByTestId(`strip-agent-${chatId}`)).getByTestId(
                "bot-needs-you-label",
              ),
            ).toBeTruthy();
          }
          expect(
            within(row).queryByTestId("mobile-nav-task-needs-you-ping"),
          ).toBeNull();
          act(() => listNothingUnderTasks());
          const ping = within(row).getByTestId(
            "mobile-nav-task-needs-you-ping",
          );
          expect(ping.dataset["pingCount"]).toBe("2");
          expect(ping.querySelector("[aria-hidden]")?.textContent).toBe("2");
          expect(ping.querySelector(".sr-only")?.textContent).toBe(
            "2 need you",
          );
          expect(screen.getByRole("button", { name: /2 need you/ })).toBe(row);
        } finally {
          disposeAllChatSessions();
          coolAllEpics();
          useCloudNotificationsStore.getState().reset();
        }
      });

      it("follows flat strip order for Alt-digit and next/previous navigation", async () => {
        openEpicTabs(["Alpha", "Beta", "Gamma"]);
        useKeybindingStore.setState({
          bindings: {
            ...getDefaultBindings(),
            "epic.next": "alt+j",
            "epic.prev": "alt+k",
          },
        });
        try {
          const router = buildRouter(
            "/elsewhere",
            PHONE_EXPANDED_STRIP,
            undefined,
          );
          render(
            <KeybindingProvider router={router}>
              <RouterProvider router={router} />
            </KeybindingProvider>,
          );
          await screen.findByTestId("sidebar-task-history");

          fireEvent.keyDown(window, { code: "Digit2", key: "2", altKey: true });
          await waitFor(() =>
            expect(router.state.location.pathname).toContain("e-beta"),
          );

          fireEvent.keyDown(window, { code: "KeyJ", key: "j", altKey: true });
          await waitFor(() =>
            expect(router.state.location.pathname).toContain("e-gamma"),
          );

          fireEvent.keyDown(window, { code: "KeyK", key: "k", altKey: true });
          await waitFor(() =>
            expect(router.state.location.pathname).toContain("e-beta"),
          );
        } finally {
          useKeybindingStore.setState({ bindings: getDefaultBindings() });
        }
      });

      it("keeps a waiting task's agents nested under its row", async () => {
        openSectionedTasks();
        warmEpic("e-gamma", [
          chatProjection("c-gamma", { title: "Deploy agent" }),
        ]);
        seedPrompts([
          {
            id: "approval-gamma",
            epicId: "e-gamma",
            chatId: "c-gamma",
            agentTitle: "Deploy agent",
            taskTitle: "Gamma",
            minutesAgo: 2,
          },
        ]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const gamma = historyRowOfTab("e-gamma");
        // Its drawn agent says it waits, so the task's row does not count it.
        expect(
          within(gamma).queryByTestId("mobile-nav-task-needs-you-ping"),
        ).toBeNull();
        expect(
          screen
            .getByTestId("strip-agent-group")
            .parentElement?.contains(gamma),
        ).toBe(true);
        expect(
          within(screen.getByTestId("strip-agent-c-gamma")).getByTestId(
            "bot-needs-you-label",
          ),
        ).toBeTruthy();

        act(() => listNothingUnderTasks());

        expect(
          within(historyRowOfTab("e-gamma")).getByTestId(
            "mobile-nav-task-needs-you-ping",
          ),
        ).toBeTruthy();
      });
    });

    describe("the collapsed rail", () => {
      beforeEach(() => {
        useSideTabStripStore.setState({ collapsed: true });
      });

      describe("on desktop with the collapsed rail", () => {
        it("runs the tiles in the sections, a hairline before each run and Needs you's beaded", async () => {
          openSectionedTasks();
          await renderStrip("/elsewhere", LEFT_STRIP);

          expect(listed()).toEqual([
            "side-strip-rail-section-separator",
            "tab-epic-e-gamma",
            "side-strip-rail-section-separator",
            "tab-epic-e-delta",
            "tab-epic-e-epsilon",
            "side-strip-rail-section-separator",
            "tab-epic-e-beta",
            "side-strip-rail-section-separator",
            "tab-epic-e-alpha",
            "tab-epic-e-zeta",
          ]);
          // Needs you's mark sits on its own run's hairline, as every run's
          // does; that first hairline divides the tiles from New Task.
          const [first] = screen.getAllByTestId(
            "side-strip-rail-section-separator",
          );
          expect(
            within(first).getByTestId("side-strip-rail-needs-you-dot"),
          ).toBeTruthy();
          expect(screen.queryByTestId("side-strip-rail-divider")).toBeNull();
        });
      });

      it("has the digit shortcut and next-tab follow the order the rail draws", async () => {
        openEpicTabs(["Alpha", "Beta", "Gamma"]);
        isWorking("e-beta", "c-beta");
        useKeybindingStore.setState({
          bindings: { ...getDefaultBindings(), "epic.next": "alt+j" },
        });
        try {
          const router = buildRouter("/elsewhere", LEFT_STRIP, undefined);
          render(
            <KeybindingProvider router={router}>
              <RouterProvider router={router} />
            </KeybindingProvider>,
          );
          await screen.findByTestId("tab-epic-e-alpha");
          // Beta is drawn first, under Working, then Alpha and Gamma under Idle.
          fireEvent.keyDown(window, { code: "Digit1", key: "1", altKey: true });
          await flushNav();
          expect(router.state.location.pathname).toContain("e-beta");

          fireEvent.keyDown(window, { code: "KeyJ", key: "j", altKey: true });
          await flushNav();

          expect(router.state.location.pathname).toContain("e-alpha");
        } finally {
          useKeybindingStore.setState({ bindings: getDefaultBindings() });
        }
      });

      it("opens a card on a Needs you or To review tile with the row's second line and the wait, and on the others the card it always had", async () => {
        openSectionedTasks();
        seedPrompts([
          {
            id: "approval-gamma",
            epicId: "e-gamma",
            chatId: "c-gamma",
            agentTitle: "Deploy agent",
            taskTitle: "Gamma",
            minutesAgo: 2,
          },
        ]);
        await renderStrip("/elsewhere", LEFT_STRIP);
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const cardOf = (epic: string): HTMLElement => {
          const tile = screen.getByTestId(`tab-epic-${epic}`);
          fireEvent.pointerEnter(tile, { pointerType: "mouse" });
          fireEvent.mouseEnter(tile);
          act(() => {
            vi.advanceTimersByTime(1000);
          });
          const card = document.querySelector<HTMLElement>(
            '[data-slot="hover-card-content"]',
          );
          if (card === null) throw new Error(`no card opened for ${epic}`);
          return card;
        };
        const secondLine = (card: HTMLElement): string | null =>
          card.querySelector('[data-testid="side-tab-section-detail"]')
            ?.textContent ?? null;
        const close = (epic: string): void => {
          const tile = screen.getByTestId(`tab-epic-${epic}`);
          fireEvent.pointerLeave(tile, { pointerType: "mouse" });
          fireEvent.mouseLeave(tile);
          act(() => {
            vi.advanceTimersByTime(1000);
          });
        };

        const gamma = cardOf("e-gamma");
        expect(gamma.textContent).toContain("Gamma");
        expect(secondLine(gamma)).toBe("Approve · Deploy agent");
        expect(
          gamma.querySelector('[data-testid="side-tab-hover-card-time"]')
            ?.textContent,
        ).toBe("2m");
        close("e-gamma");

        const deltaCard = cardOf("e-delta");
        expect(secondLine(deltaCard)).toBe("Done");
        close("e-delta");
        expect(secondLine(cardOf("e-epsilon"))).toBe("Failed");
        expect(
          within(screen.getByTestId("tab-epic-e-epsilon")).queryByTestId(
            "side-tab-failed-ping",
          ),
        ).toBeNull();
        close("e-epsilon");

        // A Working task keeps the card it had: its state and counts.
        const beta = cardOf("e-beta");
        expect(secondLine(beta)).toBeNull();
        expect(
          beta.querySelector('[data-testid="side-tab-hover-card-state"]'),
        ).not.toBeNull();
      });
    });
  });

  describe("the rail tile's unread mark", () => {
    afterEach(() => {
      __resetAgentActivityStoreForTests();
      indicatorState.value = { epics: {}, chats: {} };
    });

    it("marks an unread rail tile with bold monogram letters while its meter counts agents", async () => {
      openEpicTabs(["Alpha", "Beta"]);
      indicatorState.value = {
        epics: { "e-beta": { ...NO_FLAGS, unreadDone: true } },
        chats: {},
      };
      __setAgentActivityStateForTests(
        { "e-beta": { working: ["t0", "b0"], turn: ["t0"] } },
        "local",
        "connected",
      );
      await renderStrip("/elsewhere", LEFT_STRIP);

      act(() => {
        useSideTabStripStore.setState({ collapsed: true });
      });
      const tile = screen.getByTestId("tab-epic-e-beta");
      const unreadLetters = within(tile).getByTestId(
        "side-tab-monogram-chip",
      ).firstElementChild;
      expect(unreadLetters?.classList.contains("font-bold")).toBe(true);
      expect(unreadLetters?.classList.contains("text-foreground")).toBe(true);
      expect(
        Array.from(
          within(tile)
            .getByTestId("side-tab-meter")
            .querySelectorAll("[data-pip]"),
        ).map((pip) => pip.getAttribute("data-pip")),
      ).toEqual(["turn", "background"]);
    });
  });

  describe("the joined active row (D3)", () => {
    it("keeps the join on the collapsed tile", async () => {
      setSidebarSide("left");
      openEpicTabs(["Alpha"]);
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/elsewhere", LEFT_STRIP);

      expect(
        screen
          .getByTestId("tab-epic-e-alpha")
          .getAttribute("data-sheet-joined"),
      ).toBe("left");
    });

    it("joins the split pair container, on its strip-side epic member, and never a member row", async () => {
      setSidebarSide("right");
      openSplitPair("left");
      await renderStrip("/elsewhere", LEFT_STRIP);

      const pair = screen.getByTestId("split-tab-group-split-a");
      expect(pair.getAttribute("data-sheet-joined")).toBe("left");
      expect(
        screen
          .getByTestId("tab-epic-e-alpha")
          .getAttribute("data-sheet-joined"),
      ).toBeNull();
      expect(
        screen.getByTestId("tab-epic-e-beta").getAttribute("data-sheet-joined"),
      ).toBeNull();
      // The pair publishes for the strip's one bridge, not each member.
      expect(
        document
          .querySelector('[data-sheet-join-bridge="left"]')
          ?.hasAttribute("data-join-active"),
      ).toBe(true);
    });

    it("clears the bridge when no tab is active (activeItemId null)", async () => {
      setSidebarSide("right");
      openEpicTabs(["Alpha"]);
      await renderStrip("/elsewhere", LEFT_STRIP);
      const bridge = document.querySelector('[data-sheet-join-bridge="left"]');
      expect(bridge?.hasAttribute("data-join-active")).toBe(true);

      act(() => {
        useTabsStore.setState({ activeItemId: null });
      });

      expect(bridge?.hasAttribute("data-join-active")).toBe(false);
      expect(bridge?.hasAttribute("data-join-pane")).toBe(false);
    });

    // A pair joins as one unit but takes its FILL from one member: the one on
    // the strip's own edge (`memberTab(item[edge])`), because that is the
    // member whose sheet borders the strip. The retired sheet-join browser
    // driver walked this per split variant; which pane a pair meets is
    // decided here.
    describe("the split pair's pane (D3)", () => {
      const pairPane = (): string | null =>
        screen
          .getByTestId("split-tab-group-split-a")
          .getAttribute("data-join-pane");
      const collapse = (tabId: string): void => {
        act(() => {
          useLeftPanelStore.setState({
            mainCollapsedByTabId: { [tabId]: true },
          });
        });
      };
      afterEach(() => {
        act(() => {
          useLeftPanelStore.setState({ mainCollapsedByTabId: {} });
        });
      });

      it.each(["left", "right"] as const)(
        "meets the task's ground with its panel on the %s, open or collapsed",
        async (side) => {
          setSidebarSide(side);
          openSplitPair("left");
          await renderStrip("/elsewhere", LEFT_STRIP);

          expect(pairPane()).toBe("task");
          collapse("e-alpha");
          expect(pairPane()).toBe("task");
        },
      );

      // Beside an empty slot the two edges meet different panes, so the strip
      // has to read its own edge's member: the slot chooser paints none.
      it.each([
        { edge: "left", pane: "task" },
        { edge: "right", pane: "canvas" },
      ] as const)(
        "reads the member on its own edge: beside an empty right slot, the $edge strip meets the $pane pane",
        async ({ edge, pane }) => {
          openSplitPair("left");
          act(() => {
            useTabsStore.setState((state) => ({
              items: state.items.map((item) =>
                item.kind === "split"
                  ? { ...item, right: { kind: "empty" } }
                  : item,
              ),
              stripOrder: [{ kind: "epic", id: "e-alpha" }],
            }));
          });
          await renderStrip("/elsewhere", { ...LEFT_STRIP, edge });

          expect(pairPane()).toBe(pane);
        },
      );
    });
  });

  describe("the task list's state marks, as a screen reader hears them", () => {
    beforeEach(() => {
      listNothingUnderTasks();
    });

    /** No notification and no agent at work, as a case starts. */
    function quiet(): void {
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: { entries: [], nextCursor: null },
          summary: { unreadCount: 0, attentionCount: 0 },
        });
      });
      __setAgentActivityStateForTests({}, "local", "connected");
      indicatorState.value = { epics: {}, chats: {} };
    }

    afterEach(() => {
      drawer.value = false;
      useSideTabStripStore.setState({
        foldedSectionKeys: [],
        collapsed: false,
      });
      quiet();
    });

    function approvalOn(
      epicId: string,
      chatId: string,
    ): HostNotificationEntryV23 {
      const approvalId = `approval-${chatId}`;
      return {
        id: approvalId,
        updatedAt: 10,
        readAt: null,
        kind: "approval.requested",
        sourceRef: approvalId,
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId,
        chatId,
        payload: {
          kind: "approval",
          epicId,
          chatId,
          chatTitle: "Deploy agent",
          taskTitle: "Task",
          approvalId,
        },
      };
    }

    /** Beta waits on the person and Gamma works; Alpha is selected. */
    function markTasks(alphaToo: boolean): void {
      const entries = [approvalOn("e-beta", "c-beta")];
      if (alphaToo) entries.push(approvalOn("e-alpha", "c-alpha"));
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries, nextCursor: null },
          recent: { entries, nextCursor: null },
          summary: { unreadCount: entries.length, attentionCount: 0 },
        });
      });
      __setAgentActivityStateForTests(
        { "e-gamma": { working: ["c-gamma"], turn: ["c-gamma"] } },
        "local",
        "connected",
      );
    }

    const tab = (id: string): HTMLElement =>
      screen.getByTestId(`tab-epic-${id}`);

    /** Each tab's accessible name, by its test id, as the role query computes it. */
    function tabNames(): ReadonlyMap<string, string> {
      const names = new Map<string, string>();
      screen.queryAllByRole("tab", {
        name: (name, element) => {
          names.set(element.getAttribute("data-testid") ?? "", name);
          return true;
        },
      });
      return names;
    }

    /** `element`'s accessible description, as the role query computes it. */
    function descriptionOf(
      role: "tab" | "button",
      element: HTMLElement,
    ): string {
      let found = "";
      screen.queryAllByRole(role, {
        description: (description, candidate) => {
          if (candidate === element) found = description;
          return true;
        },
      });
      return found;
    }

    it("describes an unselected row's tab by its marks, keeping the tab's name", async () => {
      openEpicTabs(["Alpha", "Beta", "Gamma"]);
      await renderStrip("/elsewhere", LEFT_STRIP);
      const before = tabNames();
      expect(descriptionOf("tab", tab("e-beta"))).toBe("");
      cleanup();

      markTasks(false);
      await renderStrip("/elsewhere", LEFT_STRIP);

      const after = tabNames();
      // The row's marks are read once, in its name, never again as a
      // description.
      expect(after.get("tab-epic-e-beta")).toBe(
        `${before.get("tab-epic-e-beta") ?? ""}1 needs you`,
      );
      expect(after.get("tab-epic-e-gamma")).toContain(
        before.get("tab-epic-e-gamma") ?? "",
      );
      expect(after.get("tab-epic-e-gamma")).toContain("1 running");
      expect(descriptionOf("tab", tab("e-beta"))).toBe("");
      expect(descriptionOf("tab", tab("e-gamma"))).toBe("");
    });

    it("reads the selected row's state once, in its words, with no description", async () => {
      openEpicTabs(["Alpha", "Beta", "Gamma"]);
      markTasks(true);
      await renderStrip("/elsewhere", LEFT_STRIP);

      const alpha = tab("e-alpha");
      expect(alpha.getAttribute("aria-selected")).toBe("true");
      expect(descriptionOf("tab", alpha)).toBe("");
      const name = tabNames().get("tab-epic-e-alpha") ?? "";
      expect(name.match(/needs? you/gi)).toHaveLength(1);
    });

    it("describes a folded section's toggle by the mark its hidden rows show", async () => {
      openEpicTabs(["Alpha", "Beta", "Gamma"]);
      markTasks(false);
      // Alpha is the person's own and open; the other two sit under Shared, so
      // the environment grouping has a heading to fold them under.
      listing.viewerId = LISTING_VIEWER;
      listing.tasks = [
        listedCloudTask("e-alpha", LISTING_VIEWER, null),
        listedCloudTask("e-beta", LISTING_OTHER, LISTING_OTHER),
        listedCloudTask("e-gamma", LISTING_OTHER, LISTING_OTHER),
      ];
      useSideTabStripStore.setState({
        groupBy: "environment",
        foldedSectionKeys: ["shared"],
      });
      await renderStrip("/elsewhere", LEFT_STRIP);

      const toggle = screen.getByRole("button", { name: "Shared, 2" });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(descriptionOf("button", toggle)).toBe("Needs you");
    });

    /**
     * What a row's marks say to a screen reader: their text with the words
     * of the meter and any other labelled mark, read from the element the
     * row's tab or opener points at.
     */
    function marksWords(describer: HTMLElement): string {
      const id = describer.getAttribute("aria-describedby");
      const marks = id === null ? null : document.getElementById(id);
      if (marks === null) return "";
      // The out-of-sight copies the marks measure themselves by are not read.
      const read = marks.cloneNode(true);
      if (!(read instanceof HTMLElement)) return "";
      for (const hidden of read.querySelectorAll("[aria-hidden='true']")) {
        hidden.remove();
      }
      const labels = [...read.querySelectorAll("[aria-label]")].map(
        (node) => node.getAttribute("aria-label") ?? "",
      );
      return [read.textContent, ...labels].join(" ").trim();
    }

    /** The card opener in `id`'s drawer row: its name and description. */
    function openerOf(id: string): {
      readonly name: string;
      readonly description: string;
    } {
      const opener = within(tab(id)).getByRole("button", {
        name: "Show its card",
      });
      return {
        name: "Show its card",
        description: marksWords(opener),
      };
    }

    it("in the task list's drawer form (not mounted in production), describes each unselected row's card opener by its ping words, keeping its name", async () => {
      drawer.value = true;
      openEpicTabs(["Alpha", "Beta", "Gamma", "Delta"]);
      markTasks(false);
      indicatorState.value = {
        epics: { "e-delta": { ...NO_FLAGS, unreadFailure: true } },
        chats: {},
      };
      await renderStrip("/elsewhere", LEFT_STRIP);

      expect(openerOf("e-beta").description).toBe("1 needs you");
      expect(openerOf("e-gamma").description).toBe("");
      expect(openerOf("e-delta").description).toBe("Failed");
      // The opener says it; the tab around it does not say it again.
      for (const id of ["e-beta", "e-gamma", "e-delta"]) {
        expect(descriptionOf("tab", tab(id))).toBe("");
      }
    });

    it("in the task list's drawer form (not mounted in production), describes the selected row's card opener by ping words and leaves out its meter", async () => {
      drawer.value = true;
      openEpicTabs(["Alpha", "Beta"]);
      act(() => {
        const entries = [approvalOn("e-alpha", "c-alpha")];
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries, nextCursor: null },
          recent: { entries, nextCursor: null },
          summary: { unreadCount: 1, attentionCount: 0 },
        });
      });
      await renderStrip("/elsewhere", LEFT_STRIP);
      expect(tab("e-alpha").getAttribute("aria-selected")).toBe("true");
      // This test-only drawer form has not listed the task's chats yet.
      expect(openerOf("e-alpha").description).toBe("1 needs you");
      cleanup();
      quiet();

      openEpicTabs(["Alpha", "Beta"]);
      __setAgentActivityStateForTests(
        { "e-alpha": { working: ["c-alpha"], turn: ["c-alpha"] } },
        "local",
        "connected",
      );
      await renderStrip("/elsewhere", LEFT_STRIP);
      // Its meter has its own name.
      expect(openerOf("e-alpha").description).toBe("");
      cleanup();
      quiet();

      openEpicTabs(["Alpha", "Beta"]);
      indicatorState.value = {
        epics: { "e-alpha": { ...NO_FLAGS, unreadFailure: true } },
        chats: {},
      };
      await renderStrip("/elsewhere", LEFT_STRIP);
      expect(openerOf("e-alpha").description).toBe("Failed");
    });

    it("on the desktop, gives the selected row's meter its own name and no worker count", async () => {
      openEpicTabs(["Alpha", "Beta"]);
      __setAgentActivityStateForTests(
        { "e-alpha": { working: ["c-alpha"], turn: ["c-alpha"] } },
        "local",
        "connected",
      );
      await renderStrip("/elsewhere", LEFT_STRIP);

      const alpha = tab("e-alpha");
      expect(alpha.querySelector(".working-dots")).toBeNull();
      expect(
        within(alpha).getByTestId("side-tab-meter").getAttribute("aria-label"),
      ).toBe("1 running");
      expect(alpha.textContent).not.toMatch(/worker/i);
    });

    it("leaves the collapsed strip's tabs undescribed", async () => {
      openEpicTabs(["Alpha", "Beta", "Gamma"]);
      markTasks(false);
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/elsewhere", LEFT_STRIP);

      for (const rail of screen.getAllByRole("tab")) {
        expect(descriptionOf("tab", rail)).toBe("");
      }
    });
  });

  describe("the task list's panel toggle", () => {
    afterEach(() => {
      drawer.value = false;
      phone.viewport = false;
      useMobileTaskPanelStore.setState({ openTabId: null });
      useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
    });

    /** The task whose row is selected, with its column open on Artifacts. */
    function selectAlphaWithArtifactsOpen(): void {
      openEpicTabs(["Alpha", "Beta"]);
      useEpicCanvasStore.setState({ activeTabId: "e-alpha" });
      useLeftPanelStore
        .getState()
        .setActivePanelIdAndExpand("e-alpha", "artifacts");
    }

    function panelToggle(): HTMLElement {
      // Only the selected row carries it.
      return screen.getByTestId("task-row-panel-toggle");
    }

    it("on the wide desktop leaves the selected row without a panel toggle", async () => {
      selectAlphaWithArtifactsOpen();
      await renderStrip("/elsewhere", LEFT_STRIP);

      const selected = document.querySelector(
        '[data-task-list-row="e-alpha"][data-selected]',
      );
      expect(selected).not.toBeNull();
      expect(
        selected?.querySelector('[data-testid="task-row-panel-toggle"]'),
      ).toBeNull();
    });

    it("in the task list's drawer form (not mounted in production), opens the task on its bots instead of toggling", async () => {
      drawer.value = true;
      phone.viewport = true;
      selectAlphaWithArtifactsOpen();
      await renderStrip("/elsewhere", LEFT_STRIP);

      fireEvent.click(panelToggle());

      expect(useMobileTaskPanelStore.getState().openTabId).toBe("e-alpha");
      expect(useLeftPanelStore.getState().activePanelIdByTabId["e-alpha"]).toBe(
        "bots",
      );
    });
  });

  describe("the task list's panel toggle in a narrow window that keeps its menu row", () => {
    afterEach(() => {
      phone.viewport = false;
      useMobileTaskPanelStore.setState({ openTabId: null });
      useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
    });

    it("opens the task's bots while the panel is collapsed, with no drawer form", async () => {
      phone.viewport = true;
      openEpicTabs(["Alpha", "Beta"]);
      useEpicCanvasStore.setState({ activeTabId: "e-alpha" });
      useLeftPanelStore
        .getState()
        .setActivePanelIdAndExpand("e-alpha", "artifacts");
      useLeftPanelStore.getState().setMainCollapsed("e-alpha", true);
      await renderStrip("/elsewhere", LEFT_STRIP);

      fireEvent.click(screen.getByTestId("task-row-panel-toggle"));

      expect(useMobileTaskPanelStore.getState().openTabId).toBe("e-alpha");
      expect(useLeftPanelStore.getState().activePanelIdByTabId["e-alpha"]).toBe(
        "bots",
      );
    });
  });

  describe("the desktop task list's selected row", () => {
    beforeEach(() => {
      listNothingUnderTasks();
    });

    afterEach(() => {
      disposeAllChatSessions();
      coolAllEpics();
      __resetAgentActivityStoreForTests();
      __resetHostNotificationsStoreForTests();
      indicatorState.value = { epics: {}, chats: {} };
      hostsAnswered.state.pending.clear();
      hostsAnswered.state.answers.clear();
      hostsAnswered.changed();
    });

    /**
     * Settles a warm task's per-chat reading: its chat list is complete and
     * every host has answered, so the task's own chats decide its Failed.
     */
    function settleChats(
      epicId: string,
      failedChats: ReadonlyArray<string>,
    ): void {
      const handle = __getOpenEpicRegistryForTests().peek(epicId);
      if (handle === null) throw new Error(`${epicId} has no session`);
      act(() => {
        hostsAnswered.state.pending.delete("host-a");
        hostsAnswered.state.answers.set("host-a", {
          epics: {},
          chats: Object.fromEntries(
            failedChats.map((chatId) => [
              chatId,
              { ...NO_FLAGS, unreadFailure: true },
            ]),
          ),
          complete: true,
        });
        hostsAnswered.changed();
        handle.store.setState({ chatRecordListAuthoritative: true });
        useCloudNotificationsStore.setState({ connectionState: "connected" });
      });
    }

    const BOT = chatProjection("c-bot", {
      title: "Builder",
      parentId: null,
      chatKind: "bot",
    });
    const AGENT = chatProjection("c-agent", {
      title: "Helper",
      parentId: "c-bot",
      chatKind: "agent",
    });
    const OTHER_BOT = chatProjection("c-other", {
      title: "Other",
      parentId: null,
      chatKind: "bot",
    });
    const ARCHIVED_BOT = { ...BOT, archivedAt: 5 };

    function approvalEntry(
      approvalId: string,
      chatId: string,
    ): HostNotificationEntryV23 {
      return {
        id: approvalId,
        updatedAt: 10,
        readAt: null,
        kind: "approval.requested",
        sourceRef: approvalId,
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId: "e-alpha",
        chatId,
        payload: {
          kind: "approval",
          epicId: "e-alpha",
          chatId,
          chatTitle: "Deploy agent",
          taskTitle: "Task",
          approvalId,
        },
      };
    }

    function seedNotifications(
      entries: ReadonlyArray<HostNotificationEntryV23>,
    ): void {
      act(() => {
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries, nextCursor: null },
          recent: { entries, nextCursor: null },
          summary: { unreadCount: entries.length, attentionCount: 0 },
        });
      });
    }

    async function selectedRow(): Promise<HTMLElement> {
      await renderStrip("/elsewhere", LEFT_STRIP);
      return screen.getByTestId("tab-epic-e-alpha");
    }

    it.each([
      { surface: "desktop collapsed rail", strip: LEFT_STRIP, collapsed: true },
      {
        surface: "phone task history",
        strip: PHONE_EXPANDED_STRIP,
        collapsed: false,
      },
      { surface: "desktop expanded list", strip: LEFT_STRIP, collapsed: false },
    ])(
      "keeps the focused task node on $surface as its session and statuses arrive",
      async ({ strip, collapsed }) => {
        useSideTabStripStore.setState({ collapsed });
        openEpicTabs(["Alpha", "Beta"]);
        await renderStrip("/elsewhere", strip);

        const row =
          strip.phoneForm === null
            ? screen.getByTestId("tab-epic-e-alpha")
            : historyRowOfTab("e-alpha");
        row.focus();
        expect(document.activeElement).toBe(row);

        warmEpic("e-alpha", [BOT]);
        await waitFor(() => {
          expect(row.isConnected).toBe(true);
          expect(document.activeElement).toBe(row);
        });

        indicatorState.value = {
          epics: {
            "e-alpha": {
              ...NO_FLAGS,
              pendingApproval: true,
              unreadFailure: true,
            },
          },
          chats: {},
        };
        seedNotifications([approvalEntry("approval-focus", BOT.id)]);
        await waitFor(() => {
          expect(row.isConnected).toBe(true);
          expect(document.activeElement).toBe(row);
        });
      },
    );

    /** The host's answer for the task, with an unread failure or not. */
    function taskFailure(unread: boolean): void {
      indicatorState.value = {
        epics: { "e-alpha": { ...NO_FLAGS, unreadFailure: unread } },
        chats: {},
      };
    }

    function tilePingReading(
      row: HTMLElement,
      testId: string,
    ): { readonly count: number; readonly words: string } | null {
      const ping = within(row).queryByTestId(testId);
      if (ping === null) return null;
      const count = ping.dataset["pingCount"];
      if (count === undefined) throw new Error(`${testId} has no count`);
      return {
        count: Number(count),
        words: ping.querySelector(".sr-only")?.textContent ?? "",
      };
    }

    function expectTilePingReadings(
      row: HTMLElement,
      needsYou: { readonly count: number; readonly words: string } | null,
      failed: { readonly count: number; readonly words: string } | null,
    ): void {
      expect(tilePingReading(row, "side-tab-tile-needs-you-ping")).toEqual(
        needsYou,
      );
      expect(tilePingReading(row, "side-tab-tile-failed-ping")).toEqual(failed);
    }

    it.each(["host-a", "host-b"] as const)(
      "updates desktop rail counts when tab host is %s and chats are on host-a",
      async (tabHostId) => {
        useSideTabStripStore.setState({ collapsed: true });
        openEpicTabs(["Alpha"]);
        warmEpicAtHost("e-alpha", [BOT, OTHER_BOT], tabHostId);
        indicatorState.value = {
          epics: {
            "e-alpha": {
              ...NO_FLAGS,
              pendingApproval: true,
              unreadFailure: true,
            },
          },
          chats: {},
        };
        hostsAnswered.state.pending.add("host-a");
        hostsAnswered.changed();

        await renderStrip("/elsewhere", LEFT_STRIP);
        const desktopTile = screen.getByTestId("tab-epic-e-alpha");
        await waitFor(() => {
          expectTilePingReadings(desktopTile, null, {
            count: 1,
            words: "Failed",
          });
        });

        settleChats("e-alpha", [BOT.id, OTHER_BOT.id]);
        await waitFor(() => {
          expectTilePingReadings(desktopTile, null, {
            count: 2,
            words: "2 failed",
          });
        });

        settleChats("e-alpha", []);
        await waitFor(() => {
          expectTilePingReadings(desktopTile, null, null);
        });
      },
    );

    it("shows the Failed ping while a task without a session has an unread failure, and not once it is read", async () => {
      openEpicTabs(["Alpha"]);
      taskFailure(true);
      const row = await selectedRow();
      const failed = within(row).getByTestId("task-row-failed-ping");
      expect(failed.dataset["pingCount"]).toBe("1");
      expect(failed.querySelector("[aria-hidden]")?.textContent).toBe("1");
      expect(failed.querySelector(".sr-only")?.textContent).toBe("Failed");
      expect(row.textContent).not.toContain("Stopped");
      cleanup();

      taskFailure(false);
      const read = await selectedRow();
      expect(within(read).queryByTestId("task-row-failed-ping")).toBeNull();
      expect(read.textContent).not.toContain("Stopped");
    });

    it("shows the Failed ping beside the meter while an agent works and the failure is unread", async () => {
      openEpicTabs(["Alpha"]);
      __setAgentActivityStateForTests(
        { "e-alpha": { working: ["c-bot"], turn: ["c-bot"] } },
        "local",
        "connected",
      );
      taskFailure(true);

      const row = await selectedRow();

      expect(within(row).getByTestId("task-row-failed-ping")).toBeTruthy();
      expect(within(row).getByTestId("side-tab-meter")).toBeTruthy();
      expect(row.querySelector(".working-dots")).toBeNull();
      expect(row.textContent).not.toContain("Stopped");
    });

    it("reads a task with a session by its chats: the tab's own failure shows no chip while no bot, thread or worker failed", async () => {
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [BOT]);
      settleChats("e-alpha", []);
      taskFailure(true);

      const row = await selectedRow();

      expect(within(row).queryByTestId("task-row-failed-ping")).toBeNull();
    });

    it("says who needs the person beside the meter, and no Failed ping while no chat of the task failed", async () => {
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [BOT]);
      __setAgentActivityStateForTests(
        { "e-alpha": { working: ["c-bot"], turn: ["c-bot"] } },
        "local",
        "connected",
      );
      seedNotifications([approvalEntry("approval-1", "c-bot")]);
      settleChats("e-alpha", []);
      taskFailure(true);

      const row = await selectedRow();

      expect(row.textContent).toContain("1 needs you");
      expect(within(row).getByTestId("side-tab-meter")).toBeTruthy();
      expect(within(row).queryByTestId("task-row-failed-ping")).toBeNull();
      expect(row.querySelector(".working-dots")).toBeNull();
    });

    it("shows the Failed ping on a row that is not selected", async () => {
      openEpicTabs(["Alpha", "Beta"]);
      indicatorState.value = {
        epics: { "e-beta": { ...NO_FLAGS, unreadFailure: true } },
        chats: {},
      };
      await renderStrip("/elsewhere", LEFT_STRIP);

      const beta = screen.getByTestId("tab-epic-e-beta");
      expect(beta.getAttribute("aria-selected")).not.toBe("true");
      expect(within(beta).getByTestId("task-row-failed-ping")).toBeTruthy();
      expect(
        within(screen.getByTestId("tab-epic-e-alpha")).queryByTestId(
          "task-row-failed-ping",
        ),
      ).toBeNull();
    });

    it("counts no request from an agent of an archived bot", async () => {
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [ARCHIVED_BOT, AGENT, OTHER_BOT]);
      seedNotifications([approvalEntry("approval-1", "c-agent")]);

      const row = await selectedRow();

      expect(row.textContent).not.toContain("need");
    });

    it("counts an archived bot's agent in the meter", async () => {
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [ARCHIVED_BOT, AGENT, OTHER_BOT]);
      __setAgentActivityStateForTests(
        { "e-alpha": { working: ["c-agent"], turn: ["c-agent"] } },
        "local",
        "connected",
      );

      const row = await selectedRow();

      expect(row.querySelectorAll("[data-pip]")).toHaveLength(1);
      expect(row.querySelector(".working-dots")).toBeNull();
    });

    it("recounts a bot and its waiting worker as one conversation once the task's chats load", async () => {
      openEpicTabs(["Alpha"]);
      seedNotifications([
        approvalEntry("approval-1", "c-bot"),
        approvalEntry("approval-2", "c-agent"),
      ]);
      const row = await selectedRow();
      expect(row.textContent).toContain("2 need you");

      warmEpic("e-alpha", [BOT, AGENT]);

      await waitFor(() =>
        expect(
          document.querySelector('[data-task-list-row="e-alpha"]')?.textContent,
        ).toContain("1 needs you"),
      );
    });

    it("counts two unplaced waiting chats before they load and two bots after", async () => {
      openEpicTabs(["Alpha"]);
      seedNotifications([
        approvalEntry("approval-1", "c-bot"),
        approvalEntry("approval-2", "c-other"),
      ]);
      const row = await selectedRow();
      expect(row.textContent).toContain("2 need you");

      warmEpic("e-alpha", [BOT, OTHER_BOT]);

      expect(row.textContent).toContain("2 need you");
      expect(row.textContent).not.toContain("1 needs you");
    });

    it("leaves a waiting bot's request to its drawn row, and counts it once nothing is listed under the task", async () => {
      useLayoutStore.setState({ ...OPEN_SIDEBAR_SNAPSHOT });
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [BOT]);
      seedNotifications([approvalEntry("approval-1", "c-bot")]);

      const row = await selectedRow();

      expect(
        within(screen.getByTestId("strip-agent-c-bot")).getByTestId(
          "bot-needs-you-label",
        ),
      ).toBeTruthy();
      expect(row.textContent).not.toContain("needs you");

      act(() => listNothingUnderTasks());

      expect(screen.getByTestId("tab-epic-e-alpha").textContent).toContain(
        "1 needs you",
      );
    });

    it("leaves a failed bot to its drawn row, and pings it once nothing is listed under the task", async () => {
      useLayoutStore.setState({ ...OPEN_SIDEBAR_SNAPSHOT });
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [BOT]);
      indicatorState.value = {
        epics: { "e-alpha": { ...NO_FLAGS, unreadFailure: true } },
        chats: { "c-bot": { ...NO_FLAGS, unreadFailure: true } },
      };
      settleChats("e-alpha", ["c-bot"]);

      const row = await selectedRow();

      expect(
        within(screen.getByTestId("strip-agent-c-bot")).getByTestId(
          "bot-failed-ping",
        ),
      ).toBeTruthy();
      expect(within(row).queryByTestId("task-row-failed-ping")).toBeNull();

      act(() => listNothingUnderTasks());

      await waitFor(() =>
        expect(
          within(screen.getByTestId("tab-epic-e-alpha")).getByTestId(
            "task-row-failed-ping",
          ),
        ).toBeTruthy(),
      );
    });

    it("shows a worker as active through both stages of an Auto approval", async () => {
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [BOT, AGENT]);
      __setAgentActivityStateForTests(
        { "e-alpha": { working: ["c-agent"], turn: ["c-agent"] } },
        "local",
        "connected",
      );
      const approval = pendingApproval("approval-1");
      const worker = holdChatSession({
        epicId: "e-alpha",
        chatId: "c-agent",
        connectionStatus: "open",
        pendingApprovals: [],
      });
      const row = within(await selectedRow());

      for (const reviewing of ["checking", "reviewing"] as const) {
        act(() =>
          worker.store.setState({
            pendingApprovals: [{ ...approval, reviewing }],
          }),
        );
        expect(row.getByTestId("side-tab-meter")).toBeTruthy();
        expect(row.queryByTestId("task-row-needs-you-ping")).toBeNull();
      }
      act(() => worker.store.setState({ pendingApprovals: [] }));
      expect(row.queryByTestId("task-row-needs-you-ping")).toBeNull();
    });

    it("pings for a human approval beside a check and once when the check escalates", async () => {
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [BOT, AGENT]);
      const approval = pendingApproval("approval-1");
      const reviewing = { ...approval, reviewing: "reviewing" as const };
      const worker = holdChatSession({
        epicId: "e-alpha",
        chatId: "c-agent",
        connectionStatus: "open",
        pendingApprovals: [reviewing],
      });
      const row = within(await selectedRow());
      expect(row.queryByTestId("task-row-needs-you-ping")).toBeNull();

      act(() =>
        worker.store.setState({
          pendingApprovals: [reviewing, pendingApproval("approval-2")],
        }),
      );
      expect(row.getByText("1 needs you")).toBeTruthy();

      act(() => worker.store.setState({ pendingApprovals: [reviewing] }));
      expect(row.queryByTestId("task-row-needs-you-ping")).toBeNull();

      act(() => worker.store.setState({ pendingApprovals: [approval] }));
      expect(row.getByText("1 needs you")).toBeTruthy();
      act(() => worker.store.setState({ pendingApprovals: [] }));
      expect(row.queryByTestId("task-row-needs-you-ping")).toBeNull();
    });

    it("shows an approval its chat's live session holds while no notification says so", async () => {
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [BOT]);
      holdChatSession({
        epicId: "e-alpha",
        chatId: "c-bot",
        connectionStatus: "open",
        pendingApprovals: [pendingApproval("approval-1")],
      });

      const row = await selectedRow();

      expect(row.textContent).toContain("1 needs you");
    });

    it("drops an approval answered elsewhere once the chat's live session holds none", async () => {
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [BOT]);
      seedNotifications([approvalEntry("approval-1", "c-bot")]);
      holdChatSession({
        epicId: "e-alpha",
        chatId: "c-bot",
        connectionStatus: "open",
        pendingApprovals: [],
      });

      const row = await selectedRow();

      expect(row.textContent).not.toContain("need");
    });

    it("keeps the notification's approval while the chat's session is not connected", async () => {
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [BOT]);
      seedNotifications([approvalEntry("approval-1", "c-bot")]);
      holdChatSession({
        epicId: "e-alpha",
        chatId: "c-bot",
        connectionStatus: "reconnecting",
        pendingApprovals: [],
      });

      const row = await selectedRow();

      expect(row.textContent).toContain("1 needs you");
    });
  });

  describe("New Task and the collapsed rail (F1, F7)", () => {
    describe("the task list's drawer form (not mounted in production): environment headings", () => {
      const EMPTY_COMPUTER_LIST = "empty-computer-list";

      afterEach(() => {
        useHostLocalTasksStore
          .getState()
          .forgetLocalGroupHosts(EMPTY_COMPUTER_LIST);
      });

      /** Alpha in Personal and an empty computer group, with Beta open too. */
      async function renderPersonalAlpha(): Promise<HTMLElement> {
        useHostLocalTasksStore
          .getState()
          .reportLocalGroupHosts(EMPTY_COMPUTER_LIST, ["host-empty"]);
        listing.viewerId = LISTING_VIEWER;
        listing.tasks = [listedCloudTask("e-alpha", LISTING_VIEWER, null)];
        openEpicTabs(["Alpha", "Beta"]);
        return renderStrip("/elsewhere", LEFT_STRIP);
      }

      const betaShared = [
        listedCloudTask("e-alpha", LISTING_VIEWER, null),
        listedCloudTask("e-beta", LISTING_OTHER, LISTING_OTHER),
      ];
      const betaPersonal = [
        listedCloudTask("e-alpha", LISTING_VIEWER, null),
        listedCloudTask("e-beta", LISTING_VIEWER, null),
      ];

      it("keeps the focused section heading stable as a second section comes and goes", async () => {
        phone.viewport = true;
        useSideTabStripStore.setState({ groupBy: "environment" });
        listing.viewerId = LISTING_VIEWER;
        listing.tasks = betaShared;
        openEpicTabs(["Alpha", "Beta"]);
        await renderStrip("/elsewhere", LEFT_STRIP);
        const sections = (): NodeListOf<Element> =>
          document.querySelectorAll("[data-task-list-section]");
        const personalFold = (): HTMLElement | null =>
          document.querySelector<HTMLElement>('[data-section-fold="personal"]');
        expect(sections()).toHaveLength(2);
        const heading = personalFold();
        expect(heading).not.toBeNull();
        act(() => heading?.focus());
        expect(document.activeElement).toBe(heading);

        setListing(betaPersonal);
        await waitFor(() => {
          expect(sections()).toHaveLength(1);
        });
        expect(personalFold()).toBe(heading);
        expect(document.activeElement).toBe(heading);

        setListing(betaShared);
        await waitFor(() => {
          expect(sections()).toHaveLength(2);
        });
        expect(personalFold()).toBe(heading);
        expect(document.activeElement).toBe(heading);
        phone.viewport = false;
      });

      it("builds fixtures the protocol accepts", () => {
        expect(
          listTaskLightSchema.safeParse(
            listedCloudTask("e-a", LISTING_VIEWER, null),
          ).success,
        ).toBe(true);
        expect(
          listTaskLightSchema.safeParse(
            listedCloudTask("e-b", LISTING_OTHER, LISTING_OTHER),
          ).success,
        ).toBe(true);
      });

      it("draws tasks grouped by Task / Factory under their own heading", async () => {
        const strip = await renderPersonalAlpha();

        const tablist = within(strip).getByRole("tablist", {
          name: "Open tabs",
        });
        expect(within(tablist).getAllByRole("tab")).toHaveLength(2);
        const rows = screen
          .getByTestId("tab-epic-e-alpha")
          .closest("[data-strip-section]");
        expect(
          within(tablist).getByRole("button", { name: "Tasks, 2" }),
        ).toBeTruthy();
        expect(
          screen
            .getByTestId("tab-epic-e-alpha")
            .closest("[data-task-list-section]")
            ?.getAttribute("data-task-list-section"),
        ).toBe("tasks");
        expect(rows?.className).toBe(TASK_LIST_SECTION_ROWS_CLASS);
      });

      it("adds a Shared section, after every environment holding a row, once a task sits in it", async () => {
        useSideTabStripStore.setState({ groupBy: "environment" });
        const strip = await renderPersonalAlpha();
        setListing(betaShared);

        const tablist = within(strip).getByRole("tablist", {
          name: "Open tabs",
        });
        expect(
          await within(tablist).findByRole("button", {
            name: "Shared, 1",
          }),
        ).toBeTruthy();
        // The computer's group holds no row, so it has no heading.
        expect(
          Array.from(tablist.querySelectorAll("[data-task-list-section]")).map(
            (section) => section.getAttribute("data-task-list-section"),
          ),
        ).toEqual(["personal", "shared"]);
        expect(
          Array.from(tablist.querySelectorAll("[data-strip-section]")).map(
            (rows) => rows.className,
          ),
        ).toEqual([TASK_LIST_SECTION_ROWS_CLASS, TASK_LIST_SECTION_ROWS_CLASS]);
      });

      it("numbers the Alt-digit badges in the order Environment draws the rows, and the digit, next and previous land on them", async () => {
        // Strip order is Alpha, Beta, Gamma; Environment draws Beta under
        // Personal, then Alpha and Gamma under Shared.
        openEpicTabs(["Alpha", "Beta", "Gamma"]);
        listing.viewerId = LISTING_VIEWER;
        listing.tasks = [
          listedCloudTask("e-alpha", LISTING_OTHER, LISTING_OTHER),
          listedCloudTask("e-beta", LISTING_VIEWER, null),
          listedCloudTask("e-gamma", LISTING_OTHER, LISTING_OTHER),
        ];
        useSideTabStripStore.setState({ groupBy: "environment" });
        useKeybindingStore.setState({
          bindings: {
            ...getDefaultBindings(),
            "epic.next": "alt+j",
            "epic.prev": "alt+k",
          },
        });
        try {
          const router = buildRouter("/elsewhere", LEFT_STRIP, undefined);
          render(
            <KeybindingProvider router={router}>
              <RouterProvider router={router} />
            </KeybindingProvider>,
          );
          await screen.findByRole("button", { name: "Shared, 2" });

          vi.useFakeTimers();
          try {
            fireEvent.keyDown(window, {
              code: "MetaLeft",
              key: "Meta",
              metaKey: true,
            });
            act(() => {
              vi.advanceTimersByTime(300);
            });
            for (const [epic, digit] of [
              ["e-beta", "1"],
              ["e-alpha", "2"],
              ["e-gamma", "3"],
            ]) {
              expect(
                within(screen.getByTestId(`tab-epic-${epic}`)).getByTestId(
                  `tab-digit-${digit}`,
                ),
              ).toBeDefined();
            }
          } finally {
            vi.useRealTimers();
          }
          fireEvent.keyUp(window, { code: "MetaLeft", key: "Meta" });

          // The first digit is the first row drawn, where the strip's first is Alpha.
          fireEvent.keyDown(window, { code: "Digit1", key: "1", altKey: true });
          await flushNav();
          expect(router.state.location.pathname).toContain("e-beta");

          // The row drawn below Beta, where the strip's next is Gamma.
          fireEvent.keyDown(window, { code: "KeyJ", key: "j", altKey: true });
          await flushNav();
          expect(router.state.location.pathname).toContain("e-alpha");

          // The row drawn above Alpha is Beta again, where the strip has none before it.
          fireEvent.keyDown(window, { code: "KeyK", key: "k", altKey: true });
          await flushNav();
          expect(router.state.location.pathname).toContain("e-beta");
        } finally {
          useKeybindingStore.setState({ bindings: getDefaultBindings() });
        }
      });

      // A second group coming or going changes what the list draws, never the
      // rows under the first: the same node keeps its focus and its rename.
      // Under Environment the first group is a lone "Personal" heading, which
      // keeps its key as the Shared heading comes beside it.
      describe.each([
        {
          groupBy: "kind",
          headingsAlone: 1,
          extraSection: () => null,
        },
        {
          groupBy: "environment",
          headingsAlone: 1,
          extraSection: () =>
            document.querySelector('[data-task-list-section="shared"]'),
        },
      ] as const)(
        "with the stored grouping $groupBy",
        ({ groupBy, headingsAlone, extraSection }) => {
          beforeEach(() => {
            useSideTabStripStore.setState({ groupBy });
          });

          it("keeps a focused row, and its node, as a second group comes and goes", async () => {
            await renderPersonalAlpha();
            expect(
              document.querySelectorAll("[data-task-list-section-headed]"),
            ).toHaveLength(headingsAlone);
            const alpha = screen.getByTestId("tab-epic-e-alpha");
            act(() => {
              alpha.focus();
            });
            expect(document.activeElement).toBe(alpha);

            setListing(betaShared);
            await waitFor(() => {
              if (groupBy === "environment") {
                expect(extraSection()).not.toBeNull();
              }
            });
            expect(screen.getByTestId("tab-epic-e-alpha")).toBe(alpha);
            expect(document.activeElement).toBe(alpha);

            setListing(betaPersonal);
            await waitFor(() => {
              if (groupBy === "environment") {
                expect(extraSection()).toBeNull();
              }
            });
            expect(screen.getByTestId("tab-epic-e-alpha")).toBe(alpha);
            expect(document.activeElement).toBe(alpha);
          });

          it("keeps a rename in progress, its input and its text, as a second group comes and goes", async () => {
            await renderPersonalAlpha();
            fireEvent.contextMenu(screen.getByTestId("tab-epic-e-alpha"));
            fireEvent.click(await screen.findByText("Edit Title"));
            const input = await screen.findByTestId(
              "tab-title-input-epic-e-alpha",
            );
            fireEvent.change(input, { target: { value: "Alpha renamed" } });
            act(() => {
              input.focus();
            });
            expect(document.activeElement).toBe(input);

            setListing(betaShared);
            await waitFor(() => {
              if (groupBy === "environment") {
                expect(extraSection()).not.toBeNull();
              }
            });
            expect(screen.getByTestId("tab-title-input-epic-e-alpha")).toBe(
              input,
            );
            expect(document.activeElement).toBe(input);
            expect((input as HTMLInputElement).value).toBe("Alpha renamed");

            setListing(betaPersonal);
            await waitFor(() => {
              if (groupBy === "environment") {
                expect(extraSection()).toBeNull();
              }
            });
            expect(screen.getByTestId("tab-title-input-epic-e-alpha")).toBe(
              input,
            );
            expect(document.activeElement).toBe(input);
            expect((input as HTMLInputElement).value).toBe("Alpha renamed");
          });
        },
      );
    });

    it("starts a new task from the list's + button, as every New task control does", async () => {
      openEpicTabs(["Alpha"]);
      const router = buildRouter("/elsewhere", LEFT_STRIP, undefined);
      render(<RouterProvider router={router} />);
      await screen.findByTestId("side-tab-strip");
      const plus = await screen.findByRole("button", { name: "New task" });

      fireEvent.click(plus);
      expect(screen.queryByRole("menu")).toBeNull();
      await flushNav();

      expect(router.state.location.pathname).toMatch(/^\/draft\//);
      expect(
        useLandingDraftStore.getState().drafts.map((draft) => draft.intro),
      ).toMatchObject([{ kind: "task" }]);
    });

    it("draws no history-nav arrows in the collapsed rail, even with a real history stack", async () => {
      useSideTabStripStore.setState({ collapsed: true });
      const router = buildRouter(
        "/",
        LEFT_STRIP,
        createPersistentMemoryHistory(
          "/",
          "side-tab-strip-rail-history-nav-collapsed",
        ),
      );
      render(<RouterProvider router={router} />);
      await screen.findByTestId("side-tab-strip");

      expect(screen.queryByTestId("history-nav-back")).toBeNull();
      expect(screen.queryByTestId("history-nav-forward")).toBeNull();
      cleanup();

      // Sanity: the same kind of available history DOES draw the arrows once
      // expanded, so the absence above is a real one and not an artifact of
      // history availability in this harness.
      useSideTabStripStore.setState({ collapsed: false });
      const expandedRouter = buildRouter(
        "/",
        LEFT_STRIP,
        createPersistentMemoryHistory(
          "/",
          "side-tab-strip-rail-history-nav-expanded",
        ),
      );
      render(<RouterProvider router={expandedRouter} />);
      await screen.findByTestId("side-tab-strip");
      expect(screen.getByTestId("history-nav-back")).toBeDefined();
    });

    it("opens a new draft tab from the phone shell's New Task", async () => {
      const router = buildRouter("/", PHONE_EXPANDED_STRIP, undefined);
      render(<RouterProvider router={router} />);

      fireEvent.click(await screen.findByTestId("side-strip-new-task"));
      await flushNav();

      expect(router.state.location.pathname).toMatch(/^\/draft\//);
    });
  });

  describe("the resize handle drags the live collapsed layout (F9)", () => {
    const RESIZE_POINTER_ID = 41;
    const DRAG_ANCHOR_X = 500;
    const START_WIDTH = 240; // matches resetStores' default widthPx
    /** The collapse toggle's name, which says which form the top block draws. */
    const toggleLabel = (): string | null =>
      screen.getByTestId("side-tab-strip-collapse").getAttribute("aria-label");
    /** Comfortably on either side of the snap point, and past the minimum. */
    const UNDER_SNAP_WIDTH = SIDE_STRIP_SNAP_TO_RAIL_BELOW_PX - 26;
    const OVER_SNAP_WIDTH = SIDE_STRIP_SNAP_TO_RAIL_BELOW_PX + 174;

    /** The strip's own rect, tracking whatever width it is currently drawn at. */
    function stubStripRect(strip: HTMLElement): void {
      vi.spyOn(strip, "getBoundingClientRect").mockImplementation(() => {
        const width = Number.parseFloat(strip.style.width);
        return new DOMRect(0, 0, Number.isNaN(width) ? 0 : width, 800);
      });
    }

    function downHandle(handle: HTMLElement, atX: number): void {
      fireEvent(
        handle,
        pointerEvent("pointerdown", {
          pointerId: RESIZE_POINTER_ID,
          clientX: atX,
          clientY: 10,
          button: 0,
        }),
      );
    }
    /** Moves the pointer so the strip previews `targetWidth`, from `fromWidth`. */
    function moveTo(
      handle: HTMLElement,
      fromWidth: number,
      targetWidth: number,
    ): number {
      const clientX = DRAG_ANCHOR_X + (targetWidth - fromWidth);
      fireEvent(
        handle,
        pointerEvent("pointermove", {
          pointerId: RESIZE_POINTER_ID,
          clientX,
          clientY: 10,
          button: 0,
        }),
      );
      return clientX;
    }
    function releaseHandle(handle: HTMLElement, clientX: number): void {
      fireEvent(
        handle,
        pointerEvent("pointerup", {
          pointerId: RESIZE_POINTER_ID,
          clientX,
          clientY: 10,
          button: 0,
        }),
      );
    }
    function cancelHandle(handle: HTMLElement): void {
      fireEvent(
        handle,
        pointerEvent("pointercancel", {
          pointerId: RESIZE_POINTER_ID,
          clientX: 0,
          clientY: 10,
          button: 0,
        }),
      );
    }

    /** `moveTo`, mirrored for a right-edge strip (its drag delta is negated). */
    function crossTo(
      handle: HTMLElement,
      edge: EdgeSide,
      fromWidth: number,
      targetWidth: number,
    ): number {
      return edge === "right"
        ? moveTo(handle, targetWidth, fromWidth)
        : moveTo(handle, fromWidth, targetWidth);
    }

    describe("width easing on a crossing (L-165)", () => {
      it.each([{ edge: "left" as const }, { edge: "right" as const }])(
        "eases only the frames that cross the snap point, either direction ($edge)",
        async ({ edge }) => {
          motion.enabled = true;
          const easingClass = "transition-[width]";
          const strip = await renderStrip("/", { ...LEFT_STRIP, edge });
          stubStripRect(strip);
          const handle = screen.getByTestId("side-tab-strip-resize-handle");

          downHandle(handle, DRAG_ANCHOR_X);
          expect(strip.className).not.toContain(easingClass);

          // Stays on the expanded side: no crossing, no ease.
          crossTo(handle, edge, START_WIDTH, START_WIDTH - 20);
          expect(strip.className).not.toContain(easingClass);

          // Crosses under the snap point: this frame eases.
          crossTo(handle, edge, START_WIDTH, UNDER_SNAP_WIDTH);
          expect(strip.getAttribute("data-collapsed")).toBe("true");
          expect(strip.className).toContain(easingClass);

          // Crossing back over the snap point, in the same drag, eases too.
          const releaseX = crossTo(handle, edge, START_WIDTH, OVER_SNAP_WIDTH);
          expect(strip.getAttribute("data-collapsed")).toBe("false");
          expect(strip.className).toContain(easingClass);

          releaseHandle(handle, releaseX);
          expect(strip.className).not.toContain(easingClass);
        },
      );

      it("leaves no easing class after a cancelled crossing, and a drag's start stops the toggle's running ease", async () => {
        motion.enabled = true;
        const easingClass = "transition-[width]";
        const strip = await renderStrip("/", LEFT_STRIP);
        stubStripRect(strip);
        const handle = screen.getByTestId("side-tab-strip-resize-handle");

        downHandle(handle, DRAG_ANCHOR_X);
        moveTo(handle, START_WIDTH, UNDER_SNAP_WIDTH);
        expect(strip.className).toContain(easingClass);

        cancelHandle(handle);
        expect(strip.className).not.toContain(easingClass);

        // The collapse toggle's ease is still running when a drag starts:
        // the pickup lands instantly rather than easing toward the pointer.
        fireEvent.click(screen.getByTestId("side-tab-strip-collapse"));
        expect(strip.className).toContain(easingClass);
        const resting = screen.getByTestId("side-tab-strip-resize-handle");
        downHandle(resting, DRAG_ANCHOR_X);
        expect(strip.className).not.toContain(easingClass);
        cancelHandle(resting);
      });
    });

    it("draws the live collapsed rail once a drag crosses under the snap point, before anything is stored", async () => {
      const strip = await renderStrip("/", LEFT_STRIP);
      stubStripRect(strip);
      const handle = screen.getByTestId("side-tab-strip-resize-handle");
      expect(toggleLabel()).toBe("Hide the task list");

      downHandle(handle, DRAG_ANCHOR_X);
      const releaseX = moveTo(handle, START_WIDTH, UNDER_SNAP_WIDTH);

      expect(strip.getAttribute("data-collapsed")).toBe("true");
      expect(toggleLabel()).toBe("Show the task list");
      // Held below the snap point, the rail's own width is drawn flat -
      // never the tracked pointer position.
      expect(strip.style.width).toBe(`${SIDE_STRIP_RAIL_WIDTH_PX}px`);
      expect(useSideTabStripStore.getState()).toMatchObject({
        collapsed: false,
        dragCollapsed: true,
      });

      releaseHandle(handle, releaseX);
    });

    it("returns to the expanded layout once the drag re-crosses back over the snap point", async () => {
      const strip = await renderStrip("/", LEFT_STRIP);
      stubStripRect(strip);
      const handle = screen.getByTestId("side-tab-strip-resize-handle");

      downHandle(handle, DRAG_ANCHOR_X);
      moveTo(handle, START_WIDTH, UNDER_SNAP_WIDTH);
      expect(strip.getAttribute("data-collapsed")).toBe("true");

      const releaseX = moveTo(handle, START_WIDTH, OVER_SNAP_WIDTH);

      expect(strip.getAttribute("data-collapsed")).toBe("false");
      expect(toggleLabel()).toBe("Hide the task list");
      // Above the snap point, the width tracks the pointer again (at least
      // the minimum), not the rail's flat width.
      expect(strip.style.width).toBe(`${OVER_SNAP_WIDTH}px`);
      expect(useSideTabStripStore.getState().dragCollapsed).toBeNull();

      releaseHandle(handle, releaseX);
      expect(useSideTabStripStore.getState()).toMatchObject({
        collapsed: false,
        widthPx: OVER_SNAP_WIDTH,
      });
    });

    it("commits the rail on release under the snap point, keeping the stored width", async () => {
      const strip = await renderStrip("/", LEFT_STRIP);
      stubStripRect(strip);
      const handle = screen.getByTestId("side-tab-strip-resize-handle");

      downHandle(handle, DRAG_ANCHOR_X);
      const releaseX = moveTo(handle, START_WIDTH, UNDER_SNAP_WIDTH);
      releaseHandle(handle, releaseX);

      expect(useSideTabStripStore.getState()).toMatchObject({
        collapsed: true,
        dragCollapsed: null,
        widthPx: START_WIDTH,
      });
      // Settled explicitly to the rail width (F9): after a crossing React may
      // not rewrite an inline value it already rendered.
      expect(strip.style.width).toBe(`${SIDE_STRIP_RAIL_WIDTH_PX}px`);
    });

    it("expands from the rail once a drag out passes the snap point, and stores the width", async () => {
      useSideTabStripStore.setState({ collapsed: true });
      const strip = await renderStrip("/", LEFT_STRIP);
      stubStripRect(strip);
      const handle = screen.getByTestId("side-tab-strip-resize-handle");
      const fromWidth = SIDE_STRIP_RAIL_WIDTH_PX;

      downHandle(handle, DRAG_ANCHOR_X);
      const releaseX = moveTo(handle, fromWidth, OVER_SNAP_WIDTH);
      releaseHandle(handle, releaseX);

      expect(useSideTabStripStore.getState()).toMatchObject({
        collapsed: false,
        dragCollapsed: null,
        widthPx: OVER_SNAP_WIDTH,
      });
    });

    it("pointercancel mid-drag after a crossing restores the starting layout and stores nothing", async () => {
      const strip = await renderStrip("/", LEFT_STRIP);
      stubStripRect(strip);
      const handle = screen.getByTestId("side-tab-strip-resize-handle");

      downHandle(handle, DRAG_ANCHOR_X);
      moveTo(handle, START_WIDTH, UNDER_SNAP_WIDTH);
      expect(strip.getAttribute("data-collapsed")).toBe("true");

      cancelHandle(handle);

      expect(strip.getAttribute("data-collapsed")).toBe("false");
      expect(strip.style.width).toBe(`${START_WIDTH}px`);
      expect(useSideTabStripStore.getState()).toMatchObject({
        collapsed: false,
        dragCollapsed: null,
        widthPx: START_WIDTH,
      });
    });

    it("blur mid-drag after a crossing restores the starting layout and stores nothing", async () => {
      const strip = await renderStrip("/", LEFT_STRIP);
      stubStripRect(strip);
      const handle = screen.getByTestId("side-tab-strip-resize-handle");

      downHandle(handle, DRAG_ANCHOR_X);
      moveTo(handle, START_WIDTH, UNDER_SNAP_WIDTH);
      expect(strip.getAttribute("data-collapsed")).toBe("true");

      fireEvent(window, new Event("blur"));

      expect(strip.getAttribute("data-collapsed")).toBe("false");
      expect(strip.style.width).toBe(`${START_WIDTH}px`);
      expect(useSideTabStripStore.getState()).toMatchObject({
        collapsed: false,
        dragCollapsed: null,
        widthPx: START_WIDTH,
      });
    });
  });

  it.each([
    { surface: "expanded list", collapsed: false },
    { surface: "collapsed rail", collapsed: true },
  ])(
    "keeps Alt+7 and Next on tasks in the $surface with History held",
    async ({ collapsed }) => {
      openEpicTabs([
        "Alpha",
        "Beta",
        "Gamma",
        "Delta",
        "Epsilon",
        "Zeta",
        "Golf",
      ]);
      openHeldHistoryTab();
      useSideTabStripStore.setState({ collapsed });
      useKeybindingStore.setState({
        bindings: { ...getDefaultBindings(), "epic.next": "alt+j" },
      });
      const router = buildRouter(
        "/epics/e-alpha/e-alpha",
        LEFT_STRIP,
        undefined,
      );
      try {
        render(
          <KeybindingProvider router={router}>
            <RouterProvider router={router} />
          </KeybindingProvider>,
        );
        await screen.findByTestId("tab-epic-e-golf");
        const firstVisibleTask = screen
          .getAllByTestId(/^tab-epic-/)[0]
          ?.getAttribute("data-testid")
          ?.replace("tab-epic-", "");
        expect(firstVisibleTask).toBeDefined();

        fireEvent.keyDown(window, {
          code: "Digit7",
          key: "7",
          altKey: true,
        });
        await waitFor(() =>
          expect(router.state.location.pathname).toBe("/epics/e-golf/e-golf"),
        );

        await act(() => router.navigate({ to: "/epics" }));
        await waitFor(() =>
          expect(router.state.location.pathname).toBe("/epics"),
        );
        fireEvent.keyDown(window, { code: "KeyJ", key: "j", altKey: true });
        await waitFor(() =>
          expect(router.state.location.pathname).toContain(firstVisibleTask),
        );
      } finally {
        useKeybindingStore.setState({ bindings: getDefaultBindings() });
      }
    },
  );
});

/** The nav's own width transition finishing, as the browser reports it. */
function endWidthTransition(strip: HTMLElement): void {
  const event = createEvent.transitionEnd(strip);
  Object.defineProperty(event, "propertyName", { value: "width" });
  fireEvent(strip, event);
}
