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
import { pointerEvent } from "@/components/epic-canvas/canvas/__tests__/test-pointer-events";
import { useLandingPaneAnchorStore } from "@/components/home/terminal-panel/landing-pane-anchor-store";
import { SampleSceneContext } from "@/components/sample-workspace/sample-scene-context";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { TaskListInDrawerContext } from "@/components/layout/tabs/side-strip/task-list-in-drawer";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { useStripDisclosureStore } from "@/components/layout/tabs/side-strip/strip-disclosure";
import {
  chatProjection,
  coolAllEpics,
  titleWarmEpic,
  warmEpic,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  MobileExpandedStripFitsContext,
  MobileStripFormContext,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { SheetJoinScope } from "@/components/layout/tabs/sheet-join";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  SIDE_STRIP_RAIL_WIDTH_PX,
  SIDE_STRIP_SNAP_TO_RAIL_BELOW_PX,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import {
  NotificationIndicatorIcon,
  type IndicatorRunningKind,
} from "@/components/notifications/notification-indicator-icon";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { EpicWaitingReason } from "@/hooks/epic/use-epic-activity-status";
import type { TaskPinnedState } from "@/hooks/epic/use-epic-task-pinned-states-query";
import type { StripTabItemInput } from "@/components/layout/tabs/use-strip-tab-item";
import { TASK_PIN_VIEWER } from "@/components/layout/__tests__/task-pin-host-fixture";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { getDefaultBindings, type ActionId } from "@/lib/keybindings/actions";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import type {
  NotificationIndicatorState,
  SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";
import type {
  HostNotificationEntryV23,
  HostNotificationsCloudFeedRowV112,
} from "@traycer/protocol/host/notifications/contracts";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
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
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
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
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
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
          ? null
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
  return { ...actual, useMotionEnabled: () => motion.enabled };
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

vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-pinned-mutation")
    >();
  // One value each, as the real hooks return: every row is keyed on them.
  const setPinned = { mutate: vi.fn() };
  const pending = new Set<string>();
  return {
    ...actual,
    useEpicSetPinned: () => setPinned,
    usePendingSetPinnedEpicIds: () => pending,
  };
});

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
  readonly phoneForm: "expanded" | "rail" | "rail-with-room" | null;
}

const LEFT_STRIP: StripOptions = {
  edge: "left",
  ownsTitleBar: false,
  hydrated: true,
  phoneForm: null,
};

/** The phone shell's open-tab rows, at a width that fits the expanded strip. */
const PHONE_EXPANDED_STRIP: StripOptions = {
  ...LEFT_STRIP,
  phoneForm: "expanded",
};

/** The phone shell's rail, where the expanded strip has no room. */
const PHONE_RAIL_STRIP: StripOptions = { ...LEFT_STRIP, phoneForm: "rail" };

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
  const phoneForm =
    strip.phoneForm === "rail-with-room" ? "rail" : strip.phoneForm;
  const expandedFits =
    strip.phoneForm === "expanded" || strip.phoneForm === "rail-with-room";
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
                <MobileStripFormContext.Provider value={phoneForm}>
                  <MobileExpandedStripFitsContext.Provider value={expandedFits}>
                    <TaskListInDrawerContext.Provider value={drawer.value}>
                      <SideTabStrip
                        edge={strip.edge}
                        ownsTitleBar={strip.ownsTitleBar}
                      />
                    </TaskListInDrawerContext.Provider>
                  </MobileExpandedStripFitsContext.Provider>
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
 * a task's pane with its panel open as well as collapsed -
 * and the strip in Tabs only, the view the row cases are written about;
 * `setSideStripView` picks the one listing the agents.
 */
const OPEN_SIDEBAR_SNAPSHOT: LayoutSnapshot = {
  ...DEFAULT_LAYOUT_SNAPSHOT,
  arrangement: {
    ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
    sidebarStartCollapsed: false,
    sideStripView: "layered",
  },
};

function setHomeTabEnabled(enabled: boolean): void {
  useLayoutStore.setState({ ...OPEN_SIDEBAR_SNAPSHOT });
  useLayoutStore
    .getState()
    .setRegionValues("homeTab", { shown: enabled ? "shown" : "hidden" });
}

function resetStores(): void {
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
    collapsed: false,
    dragCollapsed: null,
    groupBy: "none",
  });
  useAuthStore.setState({ status: "signed-in", profile: AUTH_PROFILE });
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

/** Sets the strip vertical (required for `useLiveAgentsInStrip`) and its
 * view, leaving every other arrangement field. */
function setSideStripView(view: "layered" | "activity"): void {
  useLayoutStore.setState({
    arrangement: {
      ...useLayoutStore.getState().arrangement,
      tabStripPlacement: "left",
      sideStripView: view,
    },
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
  memberBox: () => { readonly top: number; readonly bottom: number },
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
    if (!holdsSelection) return new DOMRect(0, 0, 0, 0);
    if (this.hasAttribute("data-strip-item-id") || isSection(this)) reads += 1;
    const box = memberBox();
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
    setHomeTabEnabled(false);
    resetStores();
  });

  afterEach(() => {
    cleanup();
    delete (window as { runnerHost?: unknown }).runnerHost;
    queryClient.clear();
    setHomeTabEnabled(false);
    resetStores();
  });

  it("keeps the top block and the foot with no tabs, Home off, on the landing route", async () => {
    const strip = await renderStrip("/", LEFT_STRIP);

    expect(strip.getAttribute("data-edge")).toBe("left");
    expect(strip.getAttribute("data-collapsed")).toBe("false");
    expectTopBlockAndFoot();
    expect(screen.queryByTestId("tab-home")).toBeNull();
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

    it("lists the person's own labels by name ignoring case before other people's, and skips a system label and a label with no colour", async () => {
      const [alpha] = openEpicTabs(["Alpha", "Beta"]);
      organization.setTaskLabels(alpha.id, [
        customTaskLabel({
          ownerId: "user-bbb",
          name: "Aardvark",
          color: "#333333",
        }),
        systemTaskLabel("imported"),
        ownTaskLabel("Zebra", "#222222"),
        ownTaskLabel("Plain", null),
        ownTaskLabel("apple", "#111111"),
      ]);
      await renderStrip("/elsewhere", LEFT_STRIP);

      expect(barOf(taskListRowOf("e-alpha"))).toEqual({
        accent: "true",
        pieces: ["#111111", "#222222", "#333333"],
        dots: 0,
      });
    });

    it("lists other people's labels by owner id, then by name", async () => {
      const [alpha] = openEpicTabs(["Alpha", "Beta"]);
      organization.setTaskLabels(alpha.id, [
        customTaskLabel({
          ownerId: "user-bbb",
          name: "Aardvark",
          color: "#333333",
        }),
        customTaskLabel({
          ownerId: "user-aaa",
          name: "Zulu",
          color: "#222222",
        }),
        ownTaskLabel("Zebra", "#111111"),
      ]);
      await renderStrip("/elsewhere", LEFT_STRIP);

      expect(barOf(taskListRowOf("e-alpha")).pieces).toEqual([
        "#111111",
        "#222222",
        "#333333",
      ]);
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
    it("draws Home in the top block when it is shown", async () => {
      setHomeTabEnabled(true);
      await renderStrip("/", PHONE_EXPANDED_STRIP);

      const home = screen.getByTestId("tab-home");
      expect(home.getAttribute("role")).toBe("tab");
      expect(home.getAttribute("aria-selected")).toBe("true");
      expect(screen.getByTestId("side-strip-top-block").contains(home)).toBe(
        true,
      );
    });

    it("shows a one-count needs-you ping from an interview flag without a waiting conversation", async () => {
      openEpicTabs(["Alpha", "Beta"]);
      waitingState.byEpicId.set("e-beta", "reply");
      await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

      const beta = screen.getByTestId("tab-epic-e-beta");
      const needs = within(beta).getByTestId("side-tab-needs-you-ping");
      expect(needs.dataset["pingCount"]).toBe("1");
      expect(needs.querySelector(".sr-only")?.textContent).toBe("Needs you");
      expect(within(beta).queryByTestId("side-tab-waiting-chip")).toBeNull();
    });

    it("shows an amber flag when the indicator says a request waits but no prompt can be counted", async () => {
      openEpicTabs(["Alpha"]);
      indicatorState.value = {
        epics: { "e-alpha": { ...NO_FLAGS, pendingApproval: true } },
        chats: {},
      };
      await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

      const row = screen.getByTestId("tab-epic-e-alpha");
      const needs = within(row).getByTestId("side-tab-needs-you-ping");
      expect(needs.querySelector("[aria-hidden]")?.textContent).toBe("1");
      expect(needs.querySelector(".sr-only")?.textContent).toBe("Needs you");
    });

    it("does not show a stale indicator request once its live chat answers", async () => {
      openEpicTabs(["Alpha"]);
      useCloudNotificationsStore.getState().reset();
      const chatId = "chat-live-alpha";
      warmEpic("e-alpha", [chatProjection(chatId, { chatKind: "bot" })]);
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudRow({
            entryId: "live-alpha",
            at: 1000,
            epicId: "e-alpha",
            entry: { kind: "approval.requested", agentTitle: "Alpha agent" },
          }),
        ],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });
      indicatorState.value = {
        epics: { "e-alpha": { ...NO_FLAGS, pendingApproval: true } },
        chats: {},
      };
      holdChatSession({
        epicId: "e-alpha",
        chatId,
        connectionStatus: "open",
        pendingApprovals: [],
      });
      try {
        await renderCloudPhoneStrip(PHONE_EXPANDED_STRIP);
        const row = screen.getByTestId("tab-epic-e-alpha");
        expect(within(row).queryByTestId("side-tab-needs-you-ping")).toBeNull();
      } finally {
        disposeAllChatSessions();
        coolAllEpics();
      }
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

  it("scrolls a row that becomes active while clipped into view", async () => {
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

      expect(geometry.reads()).toBe(0);
      expect(geometry.scrolled()).toBe(0);
    } finally {
      geometry.restore();
      DeliverableResizeObserver.instances.clear();
      vi.unstubAllGlobals();
    }
  });

  it("keeps the reveal position across two activations before observer delivery", async () => {
    const refs = openEpicTabs(["Alpha", "Beta"]);
    const alpha = refs.at(0);
    const beta = refs.at(1);
    if (alpha === undefined || beta === undefined)
      throw new Error("expected two tabs");
    const geometry = installRevealGeometry(() =>
      useTabsStore.getState().activeItemId === tabItemId(alpha)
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
      expect(geometry.scrolled()).toBe(24);

      act(() => {
        useTabsStore.setState({ activeItemId: tabItemId(alpha) });
      });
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

  describe("Home's fixed row over the task list (Home on)", () => {
    const follows = (earlier: HTMLElement, later: HTMLElement): boolean =>
      (earlier.compareDocumentPosition(later) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
      0;

    beforeEach(() => {
      setHomeTabEnabled(true);
    });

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

    it.each(["layered", "activity"] as const)(
      "keeps the fixed Settings tile outside the draggable task list in the %s rail",
      async (view) => {
        openEpicTabs(["Alpha", "Beta"]);
        openHeldSettingsTab();
        setSideStripView(view);
        useSideTabStripStore.setState({ collapsed: true });
        const stripOrderBefore = useTabsStore.getState().stripOrder;
        await renderStrip("/", LEFT_STRIP);

        const tiles = screen.getAllByTestId("tab-settings-settings");
        expect(tiles).toHaveLength(1);
        expect(tiles[0]?.getAttribute("draggable")).toBeNull();
        expect(tiles[0]?.closest("[data-strip-item-id]")).toBeNull();
        expect(useTabsStore.getState().stripOrder).toEqual(stripOrderBefore);
      },
    );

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

    it.each(["layered", "activity"] as const)(
      "draws one fixed History tile outside the draggable task list in the %s rail",
      async (view) => {
        openEpicTabs(["Alpha", "Beta"]);
        openHeldHistoryTab();
        setSideStripView(view);
        useSideTabStripStore.setState({ collapsed: true });
        await renderStrip("/", LEFT_STRIP);

        const tiles = screen.getAllByRole("tab", { name: "History" });
        expect(tiles).toHaveLength(1);
        expect(tiles[0]?.getAttribute("draggable")).toBeNull();
        expect(tiles[0]?.closest("[data-strip-item-id]")).toBeNull();
      },
    );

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
      useEpicDndStore.getState().headerStripDropIndexChanged(3);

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
      useEpicDndStore.getState().headerStripDropIndexChanged(3);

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
      useEpicDndStore.getState().headerStripDropIndexChanged(3);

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

    it("draws one row in the top block, under the controls and above the list, selected only while no task is in front", async () => {
      await renderStrip("/", LEFT_STRIP);

      const home = screen.getByTestId("tab-home");
      expect(screen.getAllByTestId("tab-home")).toHaveLength(1);
      expect(home.getAttribute("role")).toBe("tab");
      expect(home.getAttribute("aria-label")).toBe("Home");
      expect(screen.getByTestId("side-strip-top-block").contains(home)).toBe(
        true,
      );
      expect(
        follows(screen.getByTestId("side-strip-list-controls"), home),
      ).toBe(true);
      expect(follows(home, screen.getByTestId("header-tab-strip-scroll"))).toBe(
        true,
      );
      expect(home.getAttribute("aria-selected")).toBe("true");
      cleanup();

      openEpicTabs(["Alpha"]);
      await renderStrip("/elsewhere", LEFT_STRIP);
      expect(screen.getByTestId("tab-home").getAttribute("aria-selected")).toBe(
        "false",
      );
    });

    it.each([
      { how: "a click", act: (home: HTMLElement) => fireEvent.click(home) },
      {
        how: "Enter",
        act: (home: HTMLElement) =>
          fireEvent.keyDown(home, { key: "Enter", code: "Enter" }),
      },
    ])("opens Home on $how", async ({ act }) => {
      openEpicTabs(["Alpha"]);
      const router = buildRouter("/elsewhere", LEFT_STRIP, undefined);
      render(<RouterProvider router={router} />);
      const home = await screen.findByTestId("tab-home");
      expect(router.state.location.pathname).toBe("/elsewhere");

      act(home);
      await flushNav();

      expect(router.state.location.pathname).toBe("/home");
    });

    it("keeps the row out of the macOS title row and after it", async () => {
      await renderStrip("/", { ...LEFT_STRIP, ownsTitleBar: true });

      const home = screen.getByTestId("tab-home");
      const titleRow = screen.getByTestId("side-strip-title-row");
      expect(titleRow.contains(home)).toBe(false);
      expect(follows(titleRow, home)).toBe(true);
    });

    it("draws the rail's divider and then Home's tile, above the rail's list", async () => {
      useSideTabStripStore.setState({ collapsed: true });
      openEpicTabs(["Alpha"]);
      await renderStrip("/", LEFT_STRIP);

      const toggle = screen.getByTestId("side-tab-strip-collapse");
      const divider = screen.getByTestId("side-strip-rail-divider");
      const home = screen.getByTestId("tab-home");
      expect(follows(toggle, divider)).toBe(true);
      expect(follows(divider, home)).toBe(true);
      expect(follows(home, screen.getByTestId("header-tab-strip-scroll"))).toBe(
        true,
      );
    });

    it("draws neither the rail's divider nor Home's tile on the desktop with Home off", async () => {
      setHomeTabEnabled(false);
      useSideTabStripStore.setState({ collapsed: true });
      await renderStrip("/", LEFT_STRIP);

      expect(screen.queryByTestId("tab-home")).toBeNull();
      expect(screen.queryByTestId("side-strip-rail-divider")).toBeNull();
    });

    it.each([
      { label: "expanded", strip: PHONE_EXPANDED_STRIP, collapsed: false },
      { label: "rail", strip: PHONE_RAIL_STRIP, collapsed: true },
    ])(
      "draws Home once in the phone's $label strip",
      async ({ strip, collapsed }) => {
        useSideTabStripStore.setState({ collapsed });
        await renderStrip("/", strip);

        expect(screen.getAllByTestId("tab-home")).toHaveLength(1);
      },
    );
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
      setSideStripView("activity");
      activateSpy.mockClear();
    });

    afterEach(() => {
      coolAllEpics();
      __resetAgentActivityStoreForTests();
      __resetHostNotificationsStoreForTests();
      useStripDisclosureStore.setState({ expanded: {} });
      indicatorState.value = { epics: {}, chats: {} };
      useLayoutStore.setState({ ...OPEN_SIDEBAR_SNAPSHOT });
      useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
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

    /** The glyph a row draws, by the `StatusGlyph` kind it carries. */
    function glyphKindOf(row: HTMLElement): string | null {
      return (
        row
          .querySelector("[data-status-glyph]")
          ?.getAttribute("data-status-glyph") ?? null
      );
    }

    /** The glyph the Agents panel's own icon draws for a chat in this state. */
    function panelGlyphKind(
      state: NotificationIndicatorState,
      running: IndicatorRunningKind,
    ): string | null {
      const { container, unmount } = render(
        <TooltipProvider>
          <NotificationIndicatorIcon
            state={state}
            running={running}
            activityCoverage="indeterminate"
            subjectId="panel"
            testIdPrefix="panel"
            className={undefined}
            style={undefined}
            runningTitle="Running"
            defaultIcon={null}
            agentSurface="gui"
            presentation="glyph"
          />
        </TooltipProvider>,
      );
      const kind = glyphKindOf(container);
      unmount();
      return kind;
    }

    describe("in the phone shell's expanded strip", () => {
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
        const name = radar.querySelector(".header-tab-title-text");
        expect(name?.className).toContain("font-bold");
        expect(name?.className).not.toContain("font-semibold");
        expect(radar.getAttribute("aria-label")).toBe("Radar, unread, running");
        expect(radar.dataset.status).toBe("turn");
        expect(
          radar.querySelector('[data-status-glyph="running"]'),
        ).not.toBeNull();

        indicatorState.value = {
          epics: {},
          chats: { "c-radar": { ...NO_FLAGS, unreadDone: false } },
        };
        cleanup();
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const rerenderedGroup = screen.getByTestId("strip-agent-group");
        const rerenderedRadar = screen.getByTestId("strip-agent-c-radar");
        const rerenderedName = rerenderedRadar.querySelector(
          ".header-tab-title-text",
        );
        expect(agentIds(rerenderedGroup)).toEqual(orderBefore);
        expect(rerenderedName?.className).not.toContain("font-bold");
        expect(rerenderedName?.className).not.toContain("font-semibold");
        expect(rerenderedRadar.getAttribute("aria-label")).toBe(
          "Radar, running",
        );
        expect(rerenderedRadar.dataset.status).toBe("turn");
        expect(
          rerenderedRadar.querySelector('[data-status-glyph="running"]'),
        ).not.toBeNull();
      });

      it("nests a warm task's agents in a group its row names, and the chevron folds it to the agents waiting on you", async () => {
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

        const row = screen.getByTestId("tab-epic-e-alpha");
        const group = screen.getByTestId("strip-agent-group");
        expect(group.getAttribute("role")).toBe("group");
        expect(group.getAttribute("aria-labelledby")).toBe(row.id);
        expect(row.getAttribute("aria-controls")).toBe(group.id);
        // The active task opens expanded.
        expect(row.getAttribute("aria-expanded")).toBe("true");
        expect(agentIds(group)).toEqual([
          "strip-agent-c-wait",
          "strip-agent-c-run",
          "strip-agent-c-bg",
        ]);
        // Agents are plain buttons in a tablist that still holds only tabs.
        expect(within(group).queryAllByRole("tab")).toHaveLength(0);
        expect(group.querySelector("[aria-selected]")).toBeNull();

        fireEvent.click(within(row).getByTestId("side-tab-disclosure"));

        expect(row.getAttribute("aria-expanded")).toBe("false");
        expect(agentIds(screen.getByTestId("strip-agent-group"))).toEqual([
          "strip-agent-c-wait",
        ]);
      });

      it("is the installed app's one view, whatever the arrangement stores, since it offers no row or editor to choose another", async () => {
        setSideStripView("layered");
        setPhoneLayoutOnly(true);
        try {
          openEpicTabs(["Alpha"]);
          warmEpic("e-alpha", [
            chatProjection("c-run", { title: "Runs", updatedAt: 1 }),
          ]);
          busy("e-alpha", ["c-run"]);
          await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

          const group = screen.getByTestId("strip-agent-group");
          expect(group.getAttribute("aria-labelledby")).toBe(
            screen.getByTestId("tab-epic-e-alpha").id,
          );
          expect(agentIds(group)).toEqual(["strip-agent-c-run"]);
        } finally {
          setPhoneLayoutOnly(false);
        }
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
          .querySelector(".header-tab-title-text");
        if (name === null) throw new Error("expected agent row title text");
        expect(name.textContent).toBe("Alpha");
        expect(name.className).not.toContain("text-muted-foreground");
      });

      it("draws a running, a waiting and a failed agent with the glyph the Agents panel draws for the same state", async () => {
        openEpicTabs(["Alpha"]);
        warmEpic("e-alpha", [
          chatProjection("c-run", { title: "Runs" }),
          chatProjection("c-wait", { title: "Waits" }),
          chatProjection("c-fail", { title: "Fails" }),
        ]);
        busy("e-alpha", ["c-run"]);
        const waiting = { ...NO_FLAGS, pendingApproval: true };
        const failed = { ...NO_FLAGS, unreadFailure: true };
        indicatorState.value = {
          epics: {},
          chats: { "c-wait": waiting, "c-fail": failed },
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const drawn = ["c-run", "c-wait", "c-fail"].map((id) =>
          glyphKindOf(screen.getByTestId(`strip-agent-${id}`)),
        );

        expect(drawn).toEqual([
          panelGlyphKind(NO_FLAGS, "turn"),
          panelGlyphKind(waiting, false),
          panelGlyphKind(failed, false),
        ]);
        // Three states, three shapes: the parity is not two nulls agreeing.
        expect(new Set(drawn).size).toBe(3);
        expect(drawn).not.toContain(null);
      });

      it("toggles another task's agents from its chevron without activating the task, on Enter as on a click, the rows taking the meter's place and giving it back", async () => {
        openEpicTabs(["Alpha", "Beta"]);
        warmEpic("e-beta", [
          // The task's title was taken from its first agent's.
          chatProjection("b-run", { title: "Beta" }),
          chatProjection("b-run-2", { title: "B runs too" }),
        ]);
        titleWarmEpic("e-beta", "Beta");
        busy("e-beta", ["b-run", "b-run-2"]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const beta = screen.getByTestId("tab-epic-e-beta");
        const chevron = within(beta).getByTestId("side-tab-disclosure");
        expect(beta.getAttribute("aria-expanded")).toBe("false");
        // Collapsed with nobody waiting: the group it controls is hidden.
        expect(screen.getByTestId("strip-agent-group").hidden).toBe(true);
        expect(within(beta).getByTestId("side-tab-meter")).toBeTruthy();

        // The row activates on Enter; the chevron inside it must not.
        fireEvent.keyDown(chevron, { key: "Enter" });
        await flushNav();
        expect(beta.getAttribute("aria-selected")).toBe("false");

        fireEvent.click(chevron);
        await flushNav();

        expect(beta.getAttribute("aria-expanded")).toBe("true");
        expect(beta.getAttribute("aria-selected")).toBe("false");
        expect(screen.getByTestId("strip-agent-group").hidden).toBe(false);
        // Expanded agents remain nested while the task keeps its meter.
        expect(within(beta).getByTestId("side-tab-meter")).toBeTruthy();
        expect(beta.querySelector("[data-status-glyph]")).toBeNull();

        fireEvent.click(chevron);
        await flushNav();

        expect(within(beta).getByTestId("side-tab-meter")).toBeTruthy();
      });

      it("puts the chevron at the trailing edge, before a yielding glyph's cell and before the close, on a Needs you row as on a Working one", async () => {
        openEpicTabs(["Alpha", "Beta", "Gamma"]);
        warmEpic("e-beta", [chatProjection("b-wait", { title: "B waits" })]);
        warmEpic("e-gamma", [chatProjection("g-run", { title: "G runs" })]);
        busy("e-gamma", ["g-run"]);
        indicatorState.value = {
          epics: { "e-beta": { ...NO_FLAGS, pendingApproval: true } },
          chats: { "b-wait": { ...NO_FLAGS, pendingApproval: true } },
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const inOrder = (row: HTMLElement): ReadonlyArray<string> =>
          Array.from(
            within(row)
              .getByTestId("side-tab-trailing")
              .querySelectorAll(
                '[data-testid="side-tab-disclosure"], [data-status-glyph], [data-testid="side-tab-needs-you-ping"], [data-testid^="tab-close-"]',
              ),
          ).map(
            (node) =>
              node.getAttribute("data-status-glyph") ??
              (node.getAttribute("data-testid") === "side-tab-needs-you-ping"
                ? "needs-you"
                : null) ??
              node
                .getAttribute("data-testid")
                ?.replace(/^tab-close-.*/, "close") ??
              "",
          );
        expect(inOrder(screen.getByTestId("tab-epic-e-beta"))).toEqual([
          "needs-you",
          "side-tab-disclosure",
          "close",
        ]);
        expect(inOrder(screen.getByTestId("tab-epic-e-gamma"))).toEqual([
          "side-tab-disclosure",
          "running",
          "close",
        ]);
      });

      it("gives a cold task no chevron, only its needs-you row, opened through the notification's activation", async () => {
        openEpicTabs(["Alpha"]);
        seedApproval("e-alpha", "chat-cold");
        busy("e-alpha", ["agent-1"]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const row = screen.getByTestId("tab-epic-e-alpha");
        expect(within(row).queryByTestId("side-tab-disclosure")).toBeNull();
        expect(row.hasAttribute("aria-expanded")).toBe(false);
        const group = screen.getByTestId("strip-agent-group");
        expect(agentIds(group)).toEqual(["strip-agent-host:approval-0"]);
        const needsYou = within(group).getByTestId(
          "strip-agent-host:approval-0",
        );
        expect(needsYou.getAttribute("data-status")).toBe("waiting");
        expect(glyphKindOf(needsYou)).toBe("approval");

        fireEvent.click(needsYou);

        expect(activateSpy).toHaveBeenCalledTimes(1);
        expect(activateSpy.mock.calls[0][0]).toMatchObject({
          feedId: "host:approval-0",
        });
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
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);
        const tilesOf = (tabId: string): ReadonlyArray<string | undefined> =>
          Object.values(
            useEpicCanvasStore.getState().canvasByTabId[tabId]
              ?.tilesByInstanceId ?? {},
          ).map((tile) => tile?.id);

        fireEvent.click(screen.getByTestId("strip-agent-a-1"));
        expect(tilesOf("e-alpha")).toContain("a-1");

        // Beta is a warm task that is not in front: its group is collapsed
        // until expanded, and opening from it brings its task to the front.
        fireEvent.click(
          within(screen.getByTestId("tab-epic-e-beta")).getByTestId(
            "side-tab-disclosure",
          ),
        );
        fireEvent.click(screen.getByTestId("strip-agent-b-1"));
        await flushNav();

        expect(tilesOf("e-beta")).toContain("b-1");
        await waitFor(() => {
          expect(
            screen.getByTestId("tab-epic-e-beta").getAttribute("aria-selected"),
          ).toBe("true");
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

        function requestedJump(chatId: string) {
          return useChatTranscriptJumpStore.getState().requestsByChatId[
            chatTranscriptJumpKey(HOST_ID, chatId)
          ]?.target;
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
            expect(requestedJump(chat)).toEqual({ kind: "end" });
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
          expect(requestedJump("c-side")).toBeUndefined();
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
      setSideStripView("activity");
      activateSpy.mockClear();
    });

    function freezeClock(): void {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
    }

    afterEach(() => {
      vi.useRealTimers();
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
      ["layered", false],
      ["layered", true],
      ["activity", true],
    ] as const)(
      "Alt+2 opens the second drawn task in the %s %s presentation with a fixed Settings split",
      async (view, collapsed) => {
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
        setSideStripView(view);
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
      await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);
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

    function sectionHeader(section: string): HTMLElement {
      return screen.getByTestId(`side-strip-section-${section}`);
    }

    function sectionSecondLineOf(epic: string): string | null {
      return (
        within(screen.getByTestId(`tab-epic-${epic}`)).queryByTestId(
          "side-tab-section-detail",
        )?.textContent ?? null
      );
    }

    function sectionTrailingOf(agentId: string): ReadonlyArray<string | null> {
      const children = Array.from(
        screen.getByTestId(`strip-agent-${agentId}`).children,
      );
      const nameIndex = children.findIndex((node) =>
        node.classList.contains("header-tab-title-text"),
      );
      if (nameIndex === -1) {
        throw new Error(`expected title text in strip-agent-${agentId}`);
      }
      return children.slice(nameIndex + 1).map((node) => node.textContent);
    }

    // The sections are off on the phone for now, see useSectionedStrip.
    describe.skip("in the phone shell's expanded strip", () => {
      it("lists the tasks under Needs you, To review, Working and Idle, each section in the tab order", async () => {
        openSectionedTasks();
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        expect(listed()).toEqual([
          "side-strip-section-needs-you",
          "tab-epic-e-gamma",
          "side-strip-section-to-review",
          "tab-epic-e-delta",
          "tab-epic-e-epsilon",
          "side-strip-section-working",
          "tab-epic-e-beta",
          "side-strip-section-idle",
          "tab-epic-e-alpha",
          "tab-epic-e-zeta",
        ]);
        expect(
          ["needs-you", "to-review", "working", "idle"].map(
            (section) => sectionHeader(section).textContent,
          ),
        ).toEqual(["Needs you1", "To review2", "Working1", "Idle2"]);
        expect(screen.queryByTestId("side-strip-tasks-label")).toBeNull();
      });

      it("leaves out a section with nothing in it", async () => {
        openEpicTabs(["Alpha", "Beta"]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        expect(listed()).toEqual([
          "side-strip-section-idle",
          "tab-epic-e-alpha",
          "tab-epic-e-beta",
        ]);
      });

      it("draws each header as a button the tablist holds beside its tabs, amber only for Needs you", async () => {
        openSectionedTasks();
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const tablist = screen.getByRole("tablist");
        for (const section of ["needs-you", "to-review", "working", "idle"]) {
          const button = sectionHeader(section);
          expect(button.tagName).toBe("BUTTON");
          // In its sticky row, a plain box with no role of its own.
          const row = button.parentElement;
          expect(row?.parentElement).toBe(tablist);
          expect(row?.getAttribute("role")).toBeNull();
          expect(button.getAttribute("aria-expanded")).toBe("true");
        }
        expect(sectionHeader("needs-you").className).toContain(
          "text-warning-foreground",
        );
        for (const section of ["to-review", "working", "idle"]) {
          expect(sectionHeader(section).className).not.toContain(
            "text-warning-foreground",
          );
        }
        expect(screen.getAllByRole("tab")).toHaveLength(6);
      });

      it("folds and unfolds a section from its header, leaving the others alone", async () => {
        openSectionedTasks();
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        fireEvent.click(sectionHeader("idle"));

        expect(sectionHeader("idle").getAttribute("aria-expanded")).toBe(
          "false",
        );
        // A folded section keeps its header and its whole count, and only its rows go.
        expect(sectionHeader("idle").textContent).toBe("Idle2");
        expect(screen.queryByTestId("tab-epic-e-zeta")).toBeNull();
        expect(screen.getByTestId("tab-epic-e-beta")).toBeTruthy();
        expect(screen.getByTestId("tab-epic-e-gamma")).toBeTruthy();

        fireEvent.click(sectionHeader("idle"));

        expect(sectionHeader("idle").getAttribute("aria-expanded")).toBe(
          "true",
        );
        expect(screen.getByTestId("tab-epic-e-zeta")).toBeTruthy();
      });

      it("keeps the current task's row, and its agents while it is expanded, in a folded section", async () => {
        openEpicTabs(["Alpha", "Beta"]);
        warmEpic("e-alpha", [
          chatProjection("a-run", { title: "Runs" }),
          chatProjection("a-bg", { title: "Watches" }),
        ]);
        __setAgentActivityStateForTests(
          {
            "e-alpha": { working: ["a-run", "a-bg"], turn: ["a-run"] },
            "e-beta": { working: ["b-run"], turn: ["b-run"] },
          },
          "local",
          "connected",
        );
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        fireEvent.click(sectionHeader("working"));
        try {
          // Alpha is in front and expanded; Beta goes, and the count stays whole.
          expect(sectionHeader("working").textContent).toBe("Working2");
          expect(screen.getByTestId("tab-epic-e-alpha")).toBeTruthy();
          expect(screen.getByTestId("strip-agent-a-bg")).toBeTruthy();
          expect(screen.queryByTestId("tab-epic-e-beta")).toBeNull();
        } finally {
          // The fold is kept for the session, so this case hands it back open.
          fireEvent.click(sectionHeader("working"));
        }
      });

      it("keeps a section folded for the session, through a change of view", async () => {
        openSectionedTasks();
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);
        fireEvent.click(sectionHeader("working"));

        act(() => {
          setSideStripView("layered");
        });
        expect(screen.queryByTestId("side-strip-section-working")).toBeNull();
        act(() => {
          setSideStripView("activity");
        });

        expect(sectionHeader("working").getAttribute("aria-expanded")).toBe(
          "false",
        );
        expect(screen.queryByTestId("tab-epic-e-beta")).toBeNull();
        fireEvent.click(sectionHeader("working"));
        expect(screen.getByTestId("tab-epic-e-beta")).toBeTruthy();
      });

      it("names the waiting agent by its chat's own title, not the name its prompt was filed under", async () => {
        openSectionedTasks();
        // The chat was titled after it asked: its prompt still carries the
        // fallback it was filed with.
        warmEpic("e-gamma", [
          chatProjection("c-gamma", { title: "Using Ask Question Tool" }),
        ]);
        seedPrompts([
          {
            id: "approval-gamma",
            epicId: "e-gamma",
            chatId: "c-gamma",
            agentTitle: "Untitled agent",
            taskTitle: "Gamma",
            minutesAgo: 2,
          },
        ]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        expect(sectionSecondLineOf("e-gamma")).toBe(
          "Approve · Using Ask Question Tool",
        );
      });

      it("says only what the person is asked when the waiting agent is named as its task is", async () => {
        openSectionedTasks();
        warmEpic("e-gamma", [chatProjection("c-gamma", { title: "Gamma" })]);
        seedPrompts([
          {
            id: "approval-gamma",
            epicId: "e-gamma",
            chatId: "c-gamma",
            agentTitle: "Untitled agent",
            taskTitle: "Gamma",
            minutesAgo: 2,
          },
        ]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        expect(sectionSecondLineOf("e-gamma")).toBe("Approve");
      });

      it("makes only the unread reply bold, and clears that weight while approval or failure remains", async () => {
        openSectionedTasks();
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const titleOf = (epic: string): HTMLElement =>
          within(screen.getByTestId(`tab-epic-${epic}`)).getByTestId(
            "side-tab-title",
          );
        let activeId = "e-alpha";
        const update = (gammaUnread: boolean, epsilonUnread: boolean): void => {
          indicatorState.value = {
            epics: {
              "e-gamma": {
                ...NO_FLAGS,
                pendingApproval: true,
                unreadDone: gammaUnread,
              },
              "e-delta": { ...NO_FLAGS, unreadDone: true },
              "e-epsilon": {
                ...NO_FLAGS,
                unreadFailure: true,
                unreadDone: epsilonUnread,
              },
            },
            chats: {},
          };
          activeId = activeId === "e-alpha" ? "e-zeta" : "e-alpha";
          act(() => {
            useTabsStore.setState({
              activeItemId: tabItemId({ kind: "epic", id: activeId }),
            });
          });
        };

        expect(titleOf("e-gamma").className).not.toContain("font-bold");
        expect(titleOf("e-epsilon").className).not.toContain("font-bold");
        expect(titleOf("e-gamma").className).not.toContain("font-semibold");
        expect(titleOf("e-epsilon").className).not.toContain("font-semibold");
        expect(titleOf("e-gamma").className).not.toContain("font-semibold");
        expect(titleOf("e-epsilon").className).not.toContain("font-semibold");
        update(true, true);
        for (const epic of ["e-gamma", "e-epsilon"]) {
          expect(titleOf(epic).className).toContain("font-bold");
          expect(titleOf(epic).className).not.toContain("font-semibold");
          expect(titleOf(epic).textContent.match(/, unread/g)).toHaveLength(1);
        }
        update(false, false);
        expect(titleOf("e-gamma").className).not.toContain("font-bold");
        expect(titleOf("e-gamma").className).not.toContain("font-semibold");
        expect(titleOf("e-epsilon").className).not.toContain("font-bold");
        expect(titleOf("e-epsilon").className).not.toContain("font-semibold");
        expect(titleOf("e-gamma").textContent).not.toContain(", unread");
        expect(titleOf("e-epsilon").textContent).not.toContain(", unread");
      });

      it("uses the reply cue once on an unread task and leaves it out of the expanded hover card", async () => {
        openSectionedTasks();
        setSideStripView("layered");
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);
        vi.useFakeTimers({ shouldAdvanceTime: true });

        const row = screen.getByTestId("tab-epic-e-delta");
        const title = within(row).getByTestId("side-tab-title");
        expect(title.textContent.match(/, unread/g)).toHaveLength(1);
        fireEvent.pointerEnter(row, { pointerType: "mouse" });
        fireEvent.mouseEnter(row);
        await act(async () => vi.advanceTimersByTimeAsync(1000));
        const card = document.querySelector<HTMLElement>(
          '[data-slot="hover-card-content"]',
        );
        if (card === null) throw new Error("expanded row card did not open");
        expect(card.textContent).not.toContain("Done, unread");
        expect(card.querySelector('[data-status-glyph="done"]')).toBeNull();
      });

      it("keeps Needs you detail and shows To review detail only for a failure", async () => {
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
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const secondLine = (epic: string): string | null =>
          within(screen.getByTestId(`tab-epic-${epic}`)).queryByTestId(
            "side-tab-section-detail",
          )?.textContent ?? null;
        expect(secondLine("e-gamma")).toBe("Approve · Deploy agent");
        // The header says "to review"; the line says only how it ended.
        expect(secondLine("e-delta")).toBeNull();
        expect(secondLine("e-epsilon")).toBe("Failed");
        expect(secondLine("e-beta")).toBeNull();
        expect(secondLine("e-alpha")).toBeNull();
        // The wait runs from the request, on the title's line, muted amber.
        expect(
          within(screen.getByTestId("tab-epic-e-gamma")).getByTestId(
            "side-tab-section-time",
          ).textContent,
        ).toBe("2m");
        // A two-line row carries no chip: its second line says it.
        expect(screen.queryByTestId("side-tab-waiting-chip")).toBeNull();
        expect(screen.queryByTestId("task-row-failed-ping")).toBeNull();
        expect(screen.queryByTestId("side-tab-failed-ping")).toBeNull();
        // Only the unread reply makes a task title bold; sections keep their
        // own second lines and muted idle tone.
        const title = (epic: string): string =>
          within(screen.getByTestId(`tab-epic-${epic}`)).getByTestId(
            "side-tab-title",
          ).className;
        expect(title("e-gamma")).not.toContain("font-bold");
        expect(title("e-gamma")).not.toContain("font-semibold");
        expect(title("e-delta")).toContain("font-bold");
        expect(title("e-delta")).not.toContain("font-semibold");
        expect(title("e-epsilon")).not.toContain("font-bold");
        expect(title("e-epsilon")).not.toContain("font-semibold");
        expect(title("e-beta")).not.toContain("font-bold");
        expect(title("e-beta")).not.toContain("font-semibold");
        expect(screen.getByTestId("tab-epic-e-zeta").className).toContain(
          "text-muted-foreground",
        );
        expect(screen.getByTestId("tab-epic-e-beta").className).not.toContain(
          "text-muted-foreground",
        );
      });

      it("counts the other requests as +N, and shows no agent, wait or count for a task waiting with no prompt loaded", async () => {
        openEpicTabs(["Alpha", "Beta"]);
        indicatorState.value = {
          epics: {
            "e-alpha": { ...NO_FLAGS, pendingApproval: true },
            "e-beta": { ...NO_FLAGS, pendingInterview: true },
          },
          chats: {},
        };
        seedPrompts([
          {
            id: "approval-1",
            epicId: "e-alpha",
            chatId: "c-1",
            agentTitle: "Deploy agent",
            taskTitle: "Alpha",
            minutesAgo: 5,
          },
          {
            id: "approval-2",
            epicId: "e-alpha",
            chatId: "c-2",
            agentTitle: "Test agent",
            taskTitle: "Alpha",
            minutesAgo: 1,
          },
        ]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const alpha = screen.getByTestId("tab-epic-e-alpha");
        // The oldest request, and the one other behind it.
        expect(
          within(alpha).getByTestId("side-tab-section-detail").textContent,
        ).toBe("Approve · Deploy agent+1");
        expect(
          within(alpha).getByTestId("side-tab-section-time").textContent,
        ).toBe("5m");
        const beta = screen.getByTestId("tab-epic-e-beta");
        expect(
          within(beta).getByTestId("side-tab-section-detail").textContent,
        ).toBe("Reply");
        expect(within(beta).queryByTestId("side-tab-section-time")).toBeNull();
      });

      it("counts tasks in the Needs you header and the Notifications pill alike: a split pair once, a task with several requests once", async () => {
        openSplitPair("left");
        indicatorState.value = {
          epics: {
            "e-alpha": { ...NO_FLAGS, pendingApproval: true },
            "e-beta": { ...NO_FLAGS, pendingApproval: true },
          },
          chats: {},
        };
        const prompt = (id: string, epicId: string): Prompt => ({
          id,
          epicId,
          chatId: `c-${id}`,
          agentTitle: "Deploy agent",
          taskTitle: epicId,
          minutesAgo: 1,
        });
        seedPrompts([
          prompt("alpha-1", "e-alpha"),
          prompt("beta-1", "e-beta"),
          prompt("beta-2", "e-beta"),
          prompt("elsewhere-1", "e-elsewhere"),
        ]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        // The pair and the task with no tab: two tasks, from four requests.
        expect(sectionHeader("needs-you").textContent).toBe("Needs you2");
        expect(screen.getByTestId("side-strip-inbox-count").textContent).toBe(
          "2",
        );
      });

      it("gives a prompt whose task has no tab in the strip a Needs you row of its own, opened through the notification's activation", async () => {
        openSectionedTasks();
        seedPrompts([
          {
            id: "approval-gamma",
            epicId: "e-gamma",
            chatId: "c-gamma",
            agentTitle: "Deploy agent",
            taskTitle: "Gamma",
            minutesAgo: 3,
          },
          {
            id: "approval-elsewhere",
            epicId: "e-elsewhere",
            chatId: "c-elsewhere",
            agentTitle: "Release agent",
            taskTitle: "Release task",
            minutesAgo: 7,
          },
        ]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        // After the strip's own tasks, inside Needs you; the block is gone.
        expect(listed().slice(0, 3)).toEqual([
          "side-strip-section-needs-you",
          "tab-epic-e-gamma",
          "strip-needs-you-prompt",
        ]);
        expect(sectionHeader("needs-you").textContent).toBe("Needs you2");
        expect(screen.queryByTestId("side-strip-needs-you")).toBeNull();
        const prompt = screen.getByTestId("strip-needs-you-prompt");
        expect(prompt.textContent).toContain("Release task");
        expect(
          prompt.querySelector(".header-tab-title-text")?.className,
        ).not.toContain("font-bold");
        expect(
          prompt.querySelector(".header-tab-title-text")?.className,
        ).not.toContain("font-semibold");
        expect(prompt.textContent).toContain("Approve · Release agent");
        expect(prompt.textContent).toContain("7m");

        fireEvent.click(prompt);

        expect(activateSpy).toHaveBeenCalledTimes(1);
        expect(activateSpy.mock.calls[0]?.[0]).toMatchObject({
          feedId: "host:approval-elsewhere",
        });
      });

      it("nests no needs-you rows under a Needs you task and, expanded, lists all its agents with the waiting one first, which then says the request in place of the task's line", async () => {
        openEpicTabs(["Alpha", "Gamma"]);
        warmEpic("e-gamma", [
          chatProjection("c-run", { title: "Runs", updatedAt: 1 }),
          chatProjection("c-wait", { title: "Waits", updatedAt: 2 }),
        ]);
        // The waiting agent's own chat indicator has not arrived, and the
        // activity plane still has it busy in the background: the prompt that
        // names it is what says it waits, as it does for the task's line.
        __setAgentActivityStateForTests(
          { "e-gamma": { working: ["c-run", "c-wait"], turn: ["c-run"] } },
          "local",
          "connected",
        );
        indicatorState.value = {
          epics: { "e-gamma": { ...NO_FLAGS, pendingApproval: true } },
          chats: {},
        };
        seedPrompts([
          {
            id: "approval-gamma",
            epicId: "e-gamma",
            chatId: "c-wait",
            agentTitle: "Waits",
            taskTitle: "Gamma",
            minutesAgo: 1,
          },
        ]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const row = screen.getByTestId("tab-epic-e-gamma");
        // Its second line names the request: nothing is nested under it.
        expect(
          within(row).getByTestId("side-tab-section-detail").textContent,
        ).toBe("Approve · Waits");
        expect(
          within(row).getByTestId("side-tab-section-time").textContent,
        ).toBe("1m");
        expect(screen.getByTestId("strip-agent-group").hidden).toBe(true);
        expect(screen.queryByTestId("strip-agent-c-wait")).toBeNull();
        expect(
          screen.queryByTestId("strip-agent-host:approval-gamma"),
        ).toBeNull();

        fireEvent.click(within(row).getByTestId("side-tab-disclosure"));

        expect(row.getAttribute("aria-expanded")).toBe("true");
        expect(
          Array.from(
            screen
              .getByTestId("strip-agent-group")
              .querySelectorAll('[data-testid^="strip-agent-"]'),
          ).map((node) => node.getAttribute("data-testid")),
        ).toEqual(["strip-agent-c-wait", "strip-agent-c-run"]);
        // The waiting agent says what it asks and how long it has waited, so
        // the task's line and wait go.
        expect(sectionTrailingOf("c-wait")).toEqual(["1m", "Approve"]);
        expect(within(row).queryByTestId("side-tab-section-detail")).toBeNull();
        expect(within(row).queryByTestId("side-tab-section-time")).toBeNull();
      });

      it("has an expanded task's waiting agent ask for a reply, with no line on the task", async () => {
        openEpicTabs(["Alpha", "Gamma"]);
        warmEpic("e-gamma", [chatProjection("c-ask", { title: "Asks" })]);
        indicatorState.value = {
          epics: { "e-gamma": { ...NO_FLAGS, pendingInterview: true } },
          chats: { "c-ask": { ...NO_FLAGS, pendingInterview: true } },
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const row = screen.getByTestId("tab-epic-e-gamma");
        expect(
          within(row).getByTestId("side-tab-section-detail").textContent,
        ).toBe("Reply");

        fireEvent.click(within(row).getByTestId("side-tab-disclosure"));

        // No prompt is loaded, so there is no wait to show.
        expect(sectionTrailingOf("c-ask")).toEqual(["Reply"]);
        expect(within(row).queryByTestId("side-tab-section-detail")).toBeNull();
      });

      it("keeps an expanded task's line for a request no agent below says, naming only that one", async () => {
        openEpicTabs(["Alpha", "Gamma"]);
        warmEpic("e-gamma", [chatProjection("c-wait", { title: "Waits" })]);
        indicatorState.value = {
          epics: { "e-gamma": { ...NO_FLAGS, pendingApproval: true } },
          chats: { "c-wait": { ...NO_FLAGS, pendingApproval: true } },
        };
        seedPrompts([
          {
            id: "approval-wait",
            epicId: "e-gamma",
            chatId: "c-wait",
            agentTitle: "Waits",
            taskTitle: "Gamma",
            minutesAgo: 5,
          },
          {
            id: "approval-gone",
            epicId: "e-gamma",
            chatId: "c-gone",
            agentTitle: "Gone agent",
            taskTitle: "Gamma",
            minutesAgo: 1,
          },
        ]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const row = screen.getByTestId("tab-epic-e-gamma");
        expect(
          within(row).getByTestId("side-tab-section-detail").textContent,
        ).toBe("Approve · Waits+1");
        expect(
          within(row).getByTestId("side-tab-section-time").textContent,
        ).toBe("5m");

        fireEvent.click(within(row).getByTestId("side-tab-disclosure"));

        expect(sectionTrailingOf("c-wait")).toEqual(["5m", "Approve"]);
        // The line and its wait are the request no row below holds.
        expect(
          within(row).getByTestId("side-tab-section-detail").textContent,
        ).toBe("Approve · Gone agent");
        expect(
          within(row).getByTestId("side-tab-section-time").textContent,
        ).toBe("1m");
      });

      it("keeps a two-line row's time, then the chevron, then the close, at the trailing edge", async () => {
        openEpicTabs(["Alpha", "Gamma"]);
        warmEpic("e-gamma", [chatProjection("c-run", { title: "Runs" })]);
        isWorking("e-gamma", "c-run");
        indicatorState.value = {
          epics: {
            "e-gamma": {
              ...NO_FLAGS,
              pendingApproval: true,
            },
          },
          chats: {},
        };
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

        expect(
          Array.from(
            within(screen.getByTestId("tab-epic-e-gamma"))
              .getByTestId("side-tab-trailing")
              .querySelectorAll(
                '[data-status-glyph], [data-testid="side-tab-section-time"], [data-testid="side-tab-disclosure"], [data-testid^="tab-close-"]',
              ),
          ).map(
            (node) =>
              node.getAttribute("data-status-glyph") ??
              (node.getAttribute("data-testid") ?? "").replace(
                /^tab-close-.*/,
                "close",
              ),
          ),
        ).toEqual(["side-tab-section-time", "side-tab-disclosure", "close"]);
      });

      it("lets a one-line row's meter and glyph yield to the chevron and the close, where a chip stayed", async () => {
        openEpicTabs(["Alpha", "Beta", "Gamma"]);
        warmEpic("e-beta", [
          chatProjection("b-1", { title: "One" }),
          chatProjection("b-2", { title: "Two" }),
        ]);
        __setAgentActivityStateForTests(
          {
            "e-beta": { working: ["b-1", "b-2"], turn: ["b-1", "b-2"] },
            "e-gamma": { working: ["g-1"], turn: ["g-1"] },
          },
          "local",
          "connected",
        );
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const yields = (epic: string, status: string): boolean => {
          const trailing = within(
            screen.getByTestId(`tab-epic-${epic}`),
          ).getByTestId("side-tab-trailing");
          const node = trailing.querySelector(status);
          return (
            node
              ?.closest("span.col-start-1")
              ?.className.includes("group-hover/side-tab:opacity-0") ?? false
          );
        };
        expect(yields("e-beta", '[data-testid="side-tab-meter"]')).toBe(true);
        expect(yields("e-gamma", "[data-status-glyph]")).toBe(true);
      });

      it("keeps the current task's tint and its always-shown close in whichever section it is in", async () => {
        openSectionedTasks();
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        // Alpha is in front and idle.
        const alpha = screen.getByTestId("tab-epic-e-alpha");
        expect(alpha.getAttribute("aria-selected")).toBe("true");
        expect(alpha.getAttribute("data-active")).toBe("true");
        expect(alpha.querySelector('[data-revealed="always"]')).not.toBeNull();
        expect(
          screen
            .getByTestId("tab-epic-e-zeta")
            .querySelector('[data-revealed="always"]'),
        ).toBeNull();
      });

      it("moves a task between sections as its state changes, in place of a reorder", async () => {
        openSectionedTasks();
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);
        expect(sectionHeader("working").textContent).toBe("Working1");

        act(() => {
          __setAgentActivityStateForTests(
            {
              "e-beta": { working: ["c-beta"], turn: ["c-beta"] },
              "e-zeta": { working: ["c-zeta"], turn: ["c-zeta"] },
            },
            "local",
            "connected",
          );
        });

        expect(sectionHeader("working").textContent).toBe("Working2");
        expect(sectionHeader("idle").textContent).toBe("Idle1");
        expect(useTabsStore.getState().stripOrder.map((ref) => ref.id)).toEqual(
          ["e-alpha", "e-beta", "e-gamma", "e-delta", "e-epsilon", "e-zeta"],
        );
      });

      it("announces a task arriving in Needs you once, and no other move", async () => {
        openSectionedTasks();
        freezeClock();
        const releasePrompt = (id: string, minutesAgo: number) => ({
          id,
          epicId: "e-release",
          chatId: "c-release",
          agentTitle: "Release agent",
          taskTitle: "Release task",
          minutesAgo,
        });
        const betaPrompt = {
          id: "approval-beta",
          epicId: "e-beta",
          chatId: "c-beta",
          agentTitle: "Beta agent",
          taskTitle: "Beta",
          minutesAgo: 0,
        };
        seedPrompts([
          releasePrompt("approval-first", 7),
          releasePrompt("approval-second", 3),
        ]);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);
        const region = screen.getByTestId("strip-needs-you-announcement");
        const spoken = new MutationObserver(() => undefined);
        spoken.observe(region, { childList: true, subtree: true });
        // Gamma and the tab-less Release task were waiting when the list
        // appeared: nothing to announce.
        expect(region.textContent).toBe("");
        const approval = { ...NO_FLAGS, pendingApproval: true };

        // Beta, which was running, now asks for an approval, a minute on.
        vi.setSystemTime(Date.now() + MINUTE_MS);
        seedPrompts([
          releasePrompt("approval-first", 8),
          releasePrompt("approval-second", 4),
          betaPrompt,
        ]);
        act(() => {
          indicatorState.value = {
            epics: {
              "e-gamma": approval,
              "e-beta": approval,
              "e-delta": { ...NO_FLAGS, unreadDone: true },
              "e-epsilon": { ...NO_FLAGS, unreadFailure: true },
            },
            chats: {},
          };
          // The strip reads its indicators when it renders; a new active tab does.
          useTabsStore.setState({
            activeItemId: tabItemId({ kind: "epic", id: "e-zeta" }),
          });
        });
        expect(sectionHeader("needs-you").textContent).toBe("Needs you3");
        expect(region.textContent).toBe("Beta needs you");
        expect(spoken.takeRecords().length).toBeGreaterThan(0);

        // Delta and Epsilon are read, leaving To review, and Zeta starts working:
        // moves, but not into Needs you.
        act(() => {
          indicatorState.value = {
            epics: { "e-gamma": approval, "e-beta": approval },
            chats: {},
          };
          isWorking("e-zeta", "c-zeta");
          useTabsStore.setState({
            activeItemId: tabItemId({ kind: "epic", id: "e-alpha" }),
          });
        });
        expect(screen.queryByTestId("side-strip-section-to-review")).toBeNull();
        expect(region.textContent).toBe("Beta needs you");
        expect(spoken.takeRecords()).toEqual([]);

        // Release task's oldest prompt is answered and it still waits on the
        // other: the same task, not an arrival.
        seedPrompts([releasePrompt("approval-second", 4), betaPrompt]);
        expect(
          screen.getByTestId("strip-needs-you-prompt").textContent,
        ).toContain("Release task");
        expect(region.textContent).toBe("Beta needs you");
        expect(spoken.takeRecords()).toEqual([]);
        spoken.disconnect();
      });

      it("announces only a task whose request was made after the list appeared, not one the stores were late to fill in", async () => {
        openEpicTabs(["Alpha", "Gamma", "Zeta"]);
        freezeClock();
        const prompt = (epic: string, title: string, minutesAgo: number) => ({
          id: `approval-${epic}`,
          epicId: `e-${epic}`,
          chatId: `c-${epic}`,
          agentTitle: `${title} agent`,
          taskTitle: title,
          minutesAgo,
        });
        const approval = { ...NO_FLAGS, pendingApproval: true };
        const waiting = (
          epics: ReadonlyArray<string>,
          activeEpic: string,
        ): void => {
          act(() => {
            indicatorState.value = {
              epics: Object.fromEntries(epics.map((epic) => [epic, approval])),
              chats: {},
            };
            // The strip reads its indicators when it renders; a new active tab does.
            useTabsStore.setState({
              activeItemId: tabItemId({ kind: "epic", id: activeEpic }),
            });
          });
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);
        const region = screen.getByTestId("strip-needs-you-announcement");
        expect(region.textContent).toBe("");

        // The host's state lands after the list appeared: the session says Gamma
        // waits, then its notification arrives, made four minutes before the
        // list did. The task was waiting already; it is not news.
        waiting(["e-gamma"], "e-zeta");
        seedPrompts([prompt("gamma", "Gamma", 4)]);
        expect(sectionHeader("needs-you").textContent).toBe("Needs you1");
        expect(region.textContent).toBe("");

        // A minute on, the session says Alpha waits: no request time yet, so
        // nothing is said until its notification lands, made after the list
        // appeared, and then it is.
        vi.setSystemTime(Date.now() + MINUTE_MS);
        waiting(["e-gamma", "e-alpha"], "e-alpha");
        expect(sectionHeader("needs-you").textContent).toBe("Needs you2");
        expect(region.textContent).toBe("");
        seedPrompts([prompt("gamma", "Gamma", 5), prompt("alpha", "Alpha", 0)]);
        expect(region.textContent).toBe("Alpha needs you");
      });

      it("numbers the Alt-digit badges in the order the sections draw the tabs, and the digit opens that tab", async () => {
        openEpicTabs(["Alpha", "Beta"]);
        isWorking("e-beta", "c-beta");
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
        await screen.findByTestId("tab-epic-e-alpha");

        // Beta is drawn first, under Working, though Alpha is first in the strip.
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
          expect(
            within(screen.getByTestId("tab-epic-e-beta")).getByTestId(
              "tab-digit-1",
            ),
          ).toBeDefined();
          expect(
            within(screen.getByTestId("tab-epic-e-alpha")).getByTestId(
              "tab-digit-2",
            ),
          ).toBeDefined();
        } finally {
          vi.useRealTimers();
        }
        fireEvent.keyUp(window, { code: "MetaLeft", key: "Meta" });

        fireEvent.keyDown(window, { code: "Digit1", key: "1", altKey: true });
        await flushNav();

        expect(router.state.location.pathname).toContain("e-beta");
      });

      it("steps to the next tab in the order the sections draw them", async () => {
        openEpicTabs(["Alpha", "Beta", "Gamma"]);
        isWorking("e-beta", "c-beta");
        useKeybindingStore.setState({
          bindings: { ...getDefaultBindings(), "epic.next": "alt+j" },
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
          await screen.findByTestId("tab-epic-e-alpha");
          // Beta is drawn first, under Working, then Alpha and Gamma under Idle.
          fireEvent.keyDown(window, { code: "Digit1", key: "1", altKey: true });
          await flushNav();
          expect(router.state.location.pathname).toContain("e-beta");

          fireEvent.keyDown(window, { code: "KeyJ", key: "j", altKey: true });
          await flushNav();

          // The row drawn below Beta, where the strip's own order has Gamma.
          expect(router.state.location.pathname).toContain("e-alpha");
        } finally {
          useKeybindingStore.setState({ bindings: getDefaultBindings() });
        }
      });

      it("leaves the Layered view in the user's tab order, under its Tasks label", async () => {
        openSectionedTasks();
        setSideStripView("layered");
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        expect(screen.queryByTestId(/^side-strip-section-/)).toBeNull();
        expect(screen.getByTestId("side-strip-tasks-label")).toBeTruthy();
        expect(
          screen
            .getAllByRole("tab")
            .map((tab) => tab.getAttribute("data-testid")),
        ).toEqual([
          "tab-epic-e-alpha",
          "tab-epic-e-beta",
          "tab-epic-e-gamma",
          "tab-epic-e-delta",
          "tab-epic-e-epsilon",
          "tab-epic-e-zeta",
        ]);
        // One line at today's 32px, with a waiting chip and a failure ping.
        expect(screen.queryByTestId("side-tab-section-detail")).toBeNull();
        const waiting = screen.getByTestId("side-tab-waiting-chip");
        expect(["Approve", "Reply"]).toContain(waiting.textContent);
        const failed = screen.getByTestId("side-tab-failed-ping");
        expect(failed.dataset["pingCount"]).toBe("1");
        expect(failed.querySelector("[aria-hidden]")?.textContent).toBe("1");
        expect(failed.querySelector(".sr-only")?.textContent).toBe("Failed");
      });

      it("frames the layout editor's sample task as a Needs you row with its agents nested", async () => {
        const real: TabRef = { kind: "epic", id: "e-real" };
        const sample: TabRef = {
          kind: "sample-workspace",
          id: "sample-workspace",
        };
        useEpicCanvasStore
          .getState()
          .seedEpic(real.id, { tabId: real.id, name: "Real task" }, []);
        useTabsStore.setState({
          version: 2,
          items: [real, sample].map((ref) => ({
            kind: "tab",
            id: tabItemId(ref),
            ref,
          })),
          activeItemId: tabItemId(sample),
          stripOrder: [real, sample],
          systemTabs: { history: null, settings: null },
        });
        render(
          <SampleSceneContext.Provider value>
            <RouterProvider
              router={buildRouter(
                "/elsewhere",
                PHONE_EXPANDED_STRIP,
                undefined,
              )}
            />
          </SampleSceneContext.Provider>,
        );
        await screen.findByTestId("side-tab-strip");

        expect(listed()).toEqual([
          "side-strip-section-needs-you",
          "tab-sample-workspace-sample-workspace",
          "side-strip-section-idle",
          "tab-epic-e-real",
        ]);
        expect(
          within(
            screen.getByTestId("tab-sample-workspace-sample-workspace"),
          ).getByTestId("side-tab-section-detail").textContent,
        ).toBe("Reply · Plan the migration");
        expect(
          within(screen.getByTestId("strip-agent-group"))
            .getAllByRole("button")
            .map((agent) => agent.getAttribute("data-status")),
        ).toEqual(["waiting", "failed", "turn"]);
      });
    });

    describe("in the phone shell's expanded strip", () => {
      it("shows tasks in strip order under Tasks, without section headers", async () => {
        openSectionedTasks();
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        expect(screen.queryByTestId(/^side-strip-section-/)).toBeNull();
        expect(screen.getByTestId("side-strip-tasks-label")).toBeTruthy();
        expect(
          screen
            .getAllByRole("tab")
            .map((tab) => tab.getAttribute("data-testid")),
        ).toEqual([
          "tab-epic-e-alpha",
          "tab-epic-e-beta",
          "tab-epic-e-gamma",
          "tab-epic-e-delta",
          "tab-epic-e-epsilon",
          "tab-epic-e-zeta",
        ]);
      });

      it("draws the same needs-you and failed counts on collapsed phone tiles", async () => {
        openEpicTabs(["Alpha", "Beta", "Gamma", "Delta"]);
        useCloudNotificationsStore.getState().reset();
        const rows = [
          cloudRow({
            entryId: "ask-alpha",
            at: 1000,
            epicId: "e-alpha",
            entry: { kind: "approval.requested", agentTitle: "Alpha agent" },
          }),
          cloudRow({
            entryId: "ask-gamma",
            at: 998,
            epicId: "e-gamma",
            entry: { kind: "approval.requested", agentTitle: "Gamma agent" },
          }),
        ];
        useCloudNotificationsStore.getState().applySnapshot({
          rows,
          summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
          version: 1,
        });
        useCloudNotificationsStore.setState({ connectionState: "connected" });
        indicatorState.value = {
          epics: {
            "e-beta": { ...NO_FLAGS, unreadFailure: true },
            "e-gamma": { ...NO_FLAGS, unreadFailure: true },
          },
          chats: {},
        };

        await renderCloudPhoneStrip(PHONE_EXPANDED_STRIP);
        const pills = (id: string) => {
          const row = screen.getByTestId(`tab-epic-${id}`);
          const read = (testId: string) => {
            const pill = within(row).queryByTestId(testId);
            return pill === null
              ? null
              : [
                  pill.querySelector("[aria-hidden]")?.textContent,
                  pill.querySelector(".sr-only")?.textContent,
                ];
          };
          return {
            needs: read("side-tab-needs-you-ping"),
            failed: read("side-tab-failed-ping"),
          };
        };
        expect(pills("e-alpha")).toEqual({
          needs: ["1", "1 needs you"],
          failed: null,
        });
        expect(pills("e-beta")).toEqual({
          needs: null,
          failed: ["1", "Failed"],
        });
        expect(pills("e-gamma")).toEqual({
          needs: ["1", "1 needs you"],
          failed: ["1", "Failed"],
        });
        expect(pills("e-delta")).toEqual({ needs: null, failed: null });

        cleanup();
        await renderCloudPhoneStrip(PHONE_RAIL_STRIP);
        const gammaTile = screen.getByTestId("tab-epic-e-gamma");
        expect(
          within(gammaTile).getByTestId("side-tab-tile-needs-you-ping").dataset[
            "pingCount"
          ],
        ).toBe("1");
        expect(
          within(gammaTile).getByTestId("side-tab-tile-failed-ping").dataset[
            "pingCount"
          ],
        ).toBe("1");
        const deltaTile = screen.getByTestId("tab-epic-e-delta");
        expect(
          within(deltaTile).queryByTestId("side-tab-tile-needs-you-ping"),
        ).toBeNull();
        expect(
          within(deltaTile).queryByTestId("side-tab-tile-failed-ping"),
        ).toBeNull();
      });

      it("leaves a late waiting bit out of a phone row's glyph and meter", async () => {
        openEpicTabs(["Alpha"]);
        useCloudNotificationsStore.getState().reset();
        warmEpic("e-alpha", [
          chatProjection("chat-live-alpha", { chatKind: "bot" }),
          chatProjection("c-alpha-other", { chatKind: "bot" }),
        ]);
        useCloudNotificationsStore.getState().applySnapshot({
          rows: [
            cloudRow({
              entryId: "live-alpha",
              at: 1000,
              epicId: "e-alpha",
              entry: { kind: "approval.requested", agentTitle: "Alpha agent" },
            }),
          ],
          summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
          version: 1,
        });
        useCloudNotificationsStore.setState({ connectionState: "connected" });
        holdChatSession({
          epicId: "e-alpha",
          chatId: "chat-live-alpha",
          connectionStatus: "open",
          pendingApprovals: [],
        });
        indicatorState.value = {
          epics: { "e-alpha": { ...NO_FLAGS, pendingApproval: true } },
          chats: {},
        };
        __setAgentActivityStateForTests(
          {
            "e-alpha": {
              working: ["c-alpha-other"],
              turn: ["c-alpha-other"],
            },
          },
          "local",
          "connected",
        );

        try {
          await renderCloudPhoneStrip(PHONE_EXPANDED_STRIP);
          const alpha = screen.getByTestId("tab-epic-e-alpha");
          expect(
            within(alpha).queryByTestId("side-tab-needs-you-ping"),
          ).toBeNull();
          expect(
            Array.from(alpha.querySelectorAll("[data-pip]"), (pip) =>
              pip.getAttribute("data-pip"),
            ),
          ).toEqual([]);
          expect(
            alpha.querySelector('[data-testid="header-tab-approval-e-alpha"]'),
          ).toBeNull();
          expect(alpha.querySelector('[data-pip="waiting"]')).toBeNull();
        } finally {
          disposeAllChatSessions();
          coolAllEpics();
          __resetAgentActivityStoreForTests();
          useCloudNotificationsStore.getState().reset();
        }
      });

      it("counts a sibling chat when another bot answers live", async () => {
        openEpicTabs(["Alpha"]);
        useCloudNotificationsStore.getState().reset();
        warmEpic("e-alpha", [
          chatProjection("chat-live-a", { chatKind: "bot" }),
          chatProjection("chat-waiting-b", { chatKind: "bot" }),
        ]);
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
          ],
          summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
          version: 1,
        });
        useCloudNotificationsStore.setState({ connectionState: "connected" });
        holdChatSession({
          epicId: "e-alpha",
          chatId: "chat-live-a",
          connectionStatus: "open",
          pendingApprovals: [],
        });
        indicatorState.value = {
          epics: { "e-alpha": { ...NO_FLAGS, pendingApproval: true } },
          chats: {},
        };

        try {
          await renderCloudPhoneStrip(PHONE_EXPANDED_STRIP);
          const ping = within(
            screen.getByTestId("tab-epic-e-alpha"),
          ).getByTestId("side-tab-needs-you-ping");
          expect(ping.dataset["pingCount"]).toBe("1");
          expect(ping.querySelector("[aria-hidden]")?.textContent).toBe("1");
          expect(ping.querySelector(".sr-only")?.textContent).toBe(
            "1 needs you",
          );
        } finally {
          disposeAllChatSessions();
          coolAllEpics();
          useCloudNotificationsStore.getState().reset();
        }
      });

      it("keeps an unreadable sibling request flagged while another bot is live", async () => {
        openEpicTabs(["Alpha"]);
        warmEpic("e-alpha", [
          chatProjection("chat-live-a", { chatKind: "bot" }),
          chatProjection("chat-other-b", { chatKind: "bot" }),
        ]);
        holdChatSession({
          epicId: "e-alpha",
          chatId: "chat-live-a",
          connectionStatus: "open",
          pendingApprovals: [],
        });
        indicatorState.value = {
          epics: { "e-alpha": { ...NO_FLAGS, pendingApproval: true } },
          chats: {},
        };

        try {
          await renderCloudPhoneStrip(PHONE_EXPANDED_STRIP);
          const ping = within(
            screen.getByTestId("tab-epic-e-alpha"),
          ).getByTestId("side-tab-needs-you-ping");
          expect(ping.dataset["pingCount"]).toBe("1");
          expect(ping.querySelector("[aria-hidden]")?.textContent).toBe("1");
          expect(ping.querySelector(".sr-only")?.textContent).toBe("Needs you");
        } finally {
          disposeAllChatSessions();
          coolAllEpics();
          useCloudNotificationsStore.getState().reset();
        }
      });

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
          expect(answeredAgent.getAttribute("aria-label")).toContain("Approve");

          act(() => answered.store.setState({ pendingApprovals: [] }));

          await waitFor(() => {
            const liveAgent = within(
              screen.getByTestId("strip-agent-group"),
            ).queryByTestId("strip-agent-chat-live-a");
            expect(
              liveAgent === null ||
                !liveAgent.getAttribute("aria-label")?.includes("Approve"),
            ).toBe(true);
          });
          const row = screen.getByTestId("tab-epic-e-alpha");
          const ping = within(row).getByTestId("side-tab-needs-you-ping");
          expect(ping.dataset["pingCount"]).toBe("2");
          expect(ping.querySelector("[aria-hidden]")?.textContent).toBe("2");
          expect(ping.querySelector(".sr-only")?.textContent).toBe(
            "2 need you",
          );
          expect(screen.getByRole("tab", { name: /2 need you/ })).toBe(row);
          expect(row.querySelector("[data-status-glyph]")).toBeNull();
          expect(row.querySelectorAll("[data-pip]")).toHaveLength(0);
        } finally {
          disposeAllChatSessions();
          coolAllEpics();
          useCloudNotificationsStore.getState().reset();
        }
      });

      it("leaves a cleared failure bit out of the phone row's glyph", async () => {
        openEpicTabs(["Alpha"]);
        useCloudNotificationsStore.getState().reset();
        useCloudNotificationsStore.getState().applySnapshot({
          rows: [],
          summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
          version: 1,
        });
        useCloudNotificationsStore.setState({ connectionState: "connected" });
        warmEpic("e-alpha", [chatProjection("c-alpha", { chatKind: "bot" })]);
        const handle = __getOpenEpicRegistryForTests().peek("e-alpha");
        if (handle === null) throw new Error("the task session did not open");
        handle.store.setState({ chatRecordListAuthoritative: true });
        hostsAnswered.state.pending.delete("host-a");
        hostsAnswered.state.answers.set("host-a", {
          epics: {},
          chats: {},
          complete: true,
        });
        hostsAnswered.changed();
        indicatorState.value = {
          epics: { "e-alpha": { ...NO_FLAGS, unreadFailure: true } },
          chats: {},
        };

        try {
          await renderCloudPhoneStrip(PHONE_EXPANDED_STRIP);
          const alpha = screen.getByTestId("tab-epic-e-alpha");
          expect(
            within(alpha).queryByTestId("side-tab-failed-ping"),
          ).toBeNull();
          expect(
            alpha.querySelector('[data-status-glyph="failure"]'),
          ).toBeNull();
        } finally {
          disposeAllChatSessions();
          coolAllEpics();
          hostsAnswered.state.answers.delete("host-a");
          hostsAnswered.changed();
        }
      });

      it("keeps a terminal failure on the phone row's glyph", async () => {
        disposeAllChatSessions();
        coolAllEpics();
        useAppLocalNotificationsStore.setState({ byId: {} });
        openEpicTabs(["Alpha"]);
        useCloudNotificationsStore.getState().reset();
        useCloudNotificationsStore.getState().applySnapshot({
          rows: [],
          summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
          version: 1,
        });
        useCloudNotificationsStore.setState({ connectionState: "connected" });
        indicatorState.value = {
          epics: {},
          chats: {},
        };
        useAppLocalNotificationsStore.setState({
          byId: {
            terminal: {
              id: "terminal",
              updatedAt: 1,
              readAt: null,
              kind: "terminal.closed",
              sourceRef: "terminal",
              payload: { kind: "chat", epicId: "e-alpha", chatId: "c-term" },
              message: "Terminal closed",
              detail: null,
              displayedUpdatedAt: null,
            },
          },
        });

        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);
        try {
          const alpha = screen.getByTestId("tab-epic-e-alpha");
          expect(
            within(alpha).queryByTestId("side-tab-failed-ping"),
          ).toBeNull();
          expect(
            alpha.querySelector('[data-status-glyph="failure"]'),
          ).not.toBeNull();
        } finally {
          useAppLocalNotificationsStore.setState({ byId: {} });
        }
      });

      it("does not flag an archived bot worker's known request on the phone row", async () => {
        openEpicTabs(["Alpha"]);
        useCloudNotificationsStore.getState().reset();
        warmEpic("e-alpha", [
          chatProjection("c-archived", {
            chatKind: "bot",
            archivedAt: 1,
          }),
          chatProjection("chat-archived-worker", {
            chatKind: "agent",
            parentId: "c-archived",
          }),
        ]);
        indicatorState.value = {
          epics: { "e-alpha": { ...NO_FLAGS, pendingApproval: true } },
          chats: {},
        };
        useCloudNotificationsStore.getState().applySnapshot({
          rows: [
            cloudRow({
              entryId: "archived-worker",
              at: 1000,
              epicId: "e-alpha",
              entry: {
                kind: "approval.requested",
                agentTitle: "Archived worker",
              },
            }),
          ],
          summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
          version: 1,
        });
        useCloudNotificationsStore.setState({ connectionState: "connected" });

        await renderCloudPhoneStrip(PHONE_EXPANDED_STRIP);

        try {
          const alpha = screen.getByTestId("tab-epic-e-alpha");
          expect(
            within(alpha).queryByTestId("side-tab-needs-you-ping"),
          ).toBeNull();
        } finally {
          coolAllEpics();
          useCloudNotificationsStore.getState().reset();
        }
      });

      it("updates only the phone strip row whose needs-you count changed", async () => {
        openEpicTabs(["Alpha", "Beta"]);
        useCloudNotificationsStore.getState().reset();
        const alphaRequest = cloudRow({
          entryId: "ask-alpha",
          at: 1000,
          epicId: "e-alpha",
          entry: { kind: "approval.requested", agentTitle: "Alpha agent" },
        });
        const betaRequest = cloudRow({
          entryId: "ask-beta",
          at: 999,
          epicId: "e-beta",
          entry: { kind: "approval.requested", agentTitle: "Beta agent" },
        });
        const rows = [betaRequest];
        useCloudNotificationsStore.getState().applySnapshot({
          rows,
          summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
          version: 1,
        });
        useCloudNotificationsStore.setState({ connectionState: "connected" });
        needsYouRenderProbe.rowCalls = {};
        needsYouRenderProbe.countMapCalls = 0;

        await renderCloudPhoneStrip(PHONE_EXPANDED_STRIP);
        const alpha = screen.getByTestId("tab-epic-e-alpha");
        const beta = screen.getByTestId("tab-epic-e-beta");
        const betaPing = within(beta).getByTestId("side-tab-needs-you-ping");
        expect(
          within(alpha).queryByTestId("side-tab-needs-you-ping"),
        ).toBeNull();
        expect(betaPing.querySelector("[aria-hidden]")?.textContent).toBe("1");
        const betaRenders = needsYouRenderProbe.rowCalls["e-beta"] ?? 0;
        const mapCalls = needsYouRenderProbe.countMapCalls;

        act(() => {
          useCloudNotificationsStore.getState().applySnapshot({
            rows: [betaRequest, alphaRequest],
            summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
            version: 2,
          });
        });
        await waitFor(() => {
          expect(
            within(alpha)
              .getByTestId("side-tab-needs-you-ping")
              .querySelector("[aria-hidden]")?.textContent,
          ).toBe("1");
        });
        const alphaRendersAfterAdd =
          needsYouRenderProbe.rowCalls["e-alpha"] ?? 0;
        expect(alphaRendersAfterAdd).toBeGreaterThan(0);
        expect(needsYouRenderProbe.rowCalls["e-beta"] ?? 0).toBe(betaRenders);
        expect(needsYouRenderProbe.countMapCalls - mapCalls).toBe(1);

        const betaRendersAfterAdd = needsYouRenderProbe.rowCalls["e-beta"] ?? 0;
        const mapCallsAfterAdd = needsYouRenderProbe.countMapCalls;
        act(() => {
          useCloudNotificationsStore.getState().applySnapshot({
            rows,
            summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
            version: 3,
          });
        });
        await waitFor(() => {
          expect(
            within(alpha).queryByTestId("side-tab-needs-you-ping"),
          ).toBeNull();
        });
        expect(needsYouRenderProbe.rowCalls["e-alpha"]).toBeGreaterThan(
          alphaRendersAfterAdd,
        );
        expect(needsYouRenderProbe.rowCalls["e-beta"] ?? 0).toBe(
          betaRendersAfterAdd,
        );
        expect(needsYouRenderProbe.countMapCalls - mapCallsAfterAdd).toBe(1);
        expect(betaPing.querySelector("[aria-hidden]")?.textContent).toBe("1");
        expect(alpha.isConnected).toBe(true);
        expect(beta.isConnected).toBe(true);
        cleanup();
        useCloudNotificationsStore.getState().reset();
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
          await screen.findByTestId("tab-epic-e-alpha");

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

        const gamma = screen.getByTestId("tab-epic-e-gamma");
        expect(
          within(gamma).getByTestId("side-tab-needs-you-ping"),
        ).toBeTruthy();
        expect(
          screen
            .getByTestId("strip-agent-group")
            .parentElement?.contains(gamma),
        ).toBe(true);
        expect(screen.getByTestId("strip-agent-c-gamma")).toBeTruthy();
      });

      it("keeps unread reply weight on its task title", async () => {
        openSectionedTasks();
        indicatorState.value = {
          epics: { "e-delta": { ...NO_FLAGS, unreadDone: true } },
          chats: {},
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const title = within(
          screen.getByTestId("tab-epic-e-delta"),
        ).getByTestId("side-tab-title");
        expect(title.className).toContain("font-bold");
        expect(title.className).not.toContain("font-semibold");
        expect(title.textContent.match(/, unread/g)).toHaveLength(1);
      });

      it("clears bold after reading while the failure ping remains", async () => {
        openEpicTabs(["Alpha", "Beta"]);
        indicatorState.value = {
          epics: {
            "e-alpha": {
              ...NO_FLAGS,
              unreadDone: true,
              unreadFailure: true,
            },
          },
          chats: {},
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const alpha = screen.getByTestId("tab-epic-e-alpha");
        const title = within(alpha).getByTestId("side-tab-title");
        expect(title.className).toContain("font-bold");
        expect(title.className).not.toContain("font-semibold");
        expect(within(alpha).getByTestId("side-tab-failed-ping")).toBeTruthy();

        indicatorState.value = {
          epics: { "e-alpha": { ...NO_FLAGS, unreadFailure: true } },
          chats: {},
        };
        act(() => {
          useTabsStore.setState({
            activeItemId: tabItemId({ kind: "epic", id: "e-beta" }),
          });
        });

        expect(title.className).not.toContain("font-bold");
        expect(title.className).not.toContain("font-semibold");
        expect(title.textContent).not.toContain(", unread");
        expect(within(alpha).getByTestId("side-tab-failed-ping")).toBeTruthy();
      });
    });

    describe("the collapsed rail", () => {
      beforeEach(() => {
        useSideTabStripStore.setState({ collapsed: true });
      });

      // The sections are off on the phone for now, see useSectionedStrip.
      describe.skip("in the phone shell's rail", () => {
        it("runs the tiles in the sections, a hairline before each run and Needs you's beaded, and in the tab order in the Layered view", async () => {
          openSectionedTasks();
          await renderStrip("/elsewhere", PHONE_RAIL_STRIP);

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

          act(() => {
            setSideStripView("layered");
          });

          expect(listed()).toEqual([
            "tab-epic-e-alpha",
            "tab-epic-e-beta",
            "tab-epic-e-gamma",
            "tab-epic-e-delta",
            "tab-epic-e-epsilon",
            "tab-epic-e-zeta",
          ]);
        });
      });

      describe("on desktop with the collapsed rail", () => {
        it("shows Activity section separators, then removes them in the Layered view", async () => {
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

          act(() => {
            setSideStripView("layered");
          });

          expect(listed()).toEqual([
            "tab-epic-e-alpha",
            "tab-epic-e-beta",
            "tab-epic-e-gamma",
            "tab-epic-e-delta",
            "tab-epic-e-epsilon",
            "tab-epic-e-zeta",
          ]);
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

  describe("the trailing status and the close", () => {
    interface StatusCase {
      readonly name: string;
      /** The host's flags for the task. */
      readonly flags: Partial<typeof NO_FLAGS>;
      /** An unread failure of the task's terminal, which the app records itself. */
      readonly terminalFailure: boolean;
      readonly turn: number;
      readonly background: number;
      readonly generating: boolean;
      readonly shows: string;
    }

    const NONE = {
      flags: {},
      terminalFailure: false,
      turn: 0,
      background: 0,
      generating: false,
    } as const;

    // The status table, top row first: what each state shows on an inactive
    // row, and the states that a row above it outranks.
    const STATUS_CASES: ReadonlyArray<StatusCase> = [
      {
        ...NONE,
        name: "1 a reply over an approval",
        flags: { pendingInterview: true, pendingApproval: true },
        shows: "Needs you ping",
      },
      {
        ...NONE,
        name: "1 an approval",
        flags: { pendingApproval: true },
        shows: "Needs you ping",
      },
      {
        ...NONE,
        name: "1 an approval over an unread failure",
        flags: { unreadFailure: true, pendingApproval: true },
        shows: "Failed ping",
      },
      {
        ...NONE,
        name: "1 an approval over several agents",
        flags: { pendingApproval: true },
        turn: 2,
        shows: "Needs you ping",
      },
      {
        ...NONE,
        name: "2 an unread failure",
        flags: { unreadFailure: true },
        shows: "Failed ping",
      },
      {
        ...NONE,
        name: "2 an unread failure over several agents",
        flags: { unreadFailure: true },
        turn: 2,
        shows: "Failed ping",
      },
      {
        ...NONE,
        name: "4 several agents",
        turn: 2,
        shows: "meter",
      },
      {
        ...NONE,
        name: "4 a turn and a background agent, over an unread done",
        flags: { unreadDone: true },
        turn: 1,
        background: 1,
        shows: "meter",
      },
      {
        ...NONE,
        name: "5 one agent running a turn",
        turn: 1,
        shows: "running glyph",
      },
      {
        ...NONE,
        name: "5 a running turn over a terminal failure",
        terminalFailure: true,
        turn: 1,
        shows: "running glyph",
      },
      {
        ...NONE,
        name: "6 background work only",
        background: 1,
        shows: "background glyph",
      },
      {
        ...NONE,
        name: "7 an unread done",
        flags: { unreadDone: true },
        shows: "nothing",
      },
      {
        ...NONE,
        name: "7 an unread done over a terminal failure",
        flags: { unreadDone: true },
        terminalFailure: true,
        shows: "failure glyph",
      },
      {
        ...NONE,
        name: "8 a terminal failure",
        terminalFailure: true,
        shows: "failure glyph",
      },
      {
        ...NONE,
        name: "10 a title still generating",
        generating: true,
        shows: "spinner",
      },
      { ...NONE, name: "11 idle, nothing unread", shows: "nothing" },
    ];

    beforeEach(() => {
      setSideStripView("layered");
      openEpicTabs(["Alpha", "Beta"]);
    });

    afterEach(() => {
      __resetAgentActivityStoreForTests();
      useAppLocalNotificationsStore.setState({ byId: {} });
      indicatorState.value = { epics: {}, chats: {} };
      useLayoutStore.setState({ ...OPEN_SIDEBAR_SNAPSHOT });
    });

    function setBeta(input: Omit<StatusCase, "name" | "shows">): void {
      indicatorState.value = {
        epics: { "e-beta": { ...NO_FLAGS, ...input.flags } },
        chats: {},
      };
      if (input.terminalFailure) {
        useAppLocalNotificationsStore.setState({
          byId: {
            terminal: {
              id: "terminal",
              updatedAt: 1,
              readAt: null,
              kind: "terminal.closed",
              sourceRef: "terminal",
              payload: { kind: "chat", epicId: "e-beta", chatId: "c-term" },
              message: "Terminal closed",
              detail: null,
              displayedUpdatedAt: null,
            },
          },
        });
      }
      const turn = Array.from(
        { length: input.turn },
        (_, i) => `t${String(i)}`,
      );
      const background = Array.from(
        { length: input.background },
        (_, i) => `b${String(i)}`,
      );
      __setAgentActivityStateForTests(
        { "e-beta": { working: [...turn, ...background], turn } },
        "local",
        "connected",
      );
      if (input.generating) {
        useEpicCanvasStore.getState().markEpicTitlePending("e-beta", "Beta");
      }
    }

    /** What a row's trailing edge shows, apart from its close. */
    function shownBy(row: HTMLElement): string {
      const slot = within(row).getByTestId("side-tab-trailing");
      if (
        row.querySelector(
          '[data-testid="task-row-failed-ping"], [data-testid="side-tab-failed-ping"]',
        )
      ) {
        return "Failed ping";
      }
      const needs = slot.querySelector(
        '[data-testid="side-tab-needs-you-ping"]',
      );
      if (needs !== null) return "Needs you ping";
      if (slot.querySelector('[data-testid="side-tab-meter"]')) return "meter";
      const glyph = slot.querySelector("[data-status-glyph]");
      if (glyph !== null) {
        return `${glyph.getAttribute("data-status-glyph") ?? ""} glyph`;
      }
      if (slot.querySelector('[data-testid^="header-tab-title-generating"]')) {
        return "spinner";
      }
      return "nothing";
    }

    /** The cell a close button sits in, with whatever yields to it. */
    function pipsOf(node: HTMLElement): ReadonlyArray<string | null> {
      return Array.from(
        within(node)
          .getByTestId("side-tab-meter")
          .querySelectorAll("[data-pip]"),
      ).map((pip) => pip.getAttribute("data-pip"));
    }

    function closeCellOf(row: HTMLElement): HTMLElement {
      const cell = within(row).getByTestId("tab-close-epic-e-beta")
        .parentElement?.parentElement;
      if (cell === null || cell === undefined) throw new Error("no close cell");
      return cell;
    }

    describe("in the phone shell's expanded strip", () => {
      it.each(STATUS_CASES)("$name: shows $shows", async (row) => {
        setBeta(row);
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        expect(shownBy(screen.getByTestId("tab-epic-e-beta"))).toBe(row.shows);
      });

      it("has a glyph yield to the close in the one cell it shares, its label still in the row", async () => {
        setBeta({ ...NONE, turn: 1 });
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const beta = screen.getByTestId("tab-epic-e-beta");
        const glyph = within(beta).getByRole("status", {
          name: "Task activity in progress",
        });
        expect(closeCellOf(beta).contains(glyph)).toBe(true);
        expect(within(beta).getAllByRole("status")).toContain(glyph);
      });

      it("keeps the one-count needs-you flag when the prompt is not available", async () => {
        setBeta({ ...NONE, flags: { pendingApproval: true } });
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const beta = screen.getByTestId("tab-epic-e-beta");
        const needs = within(beta).getByTestId("side-tab-needs-you-ping");
        expect(needs.dataset["pingCount"]).toBe("1");
        expect(needs.querySelector(".sr-only")?.textContent).toBe("Needs you");
        expect(within(beta).queryByTestId("side-tab-waiting-chip")).toBeNull();
      });

      it("keeps the meter, with the close joining after it", async () => {
        setBeta({ ...NONE, turn: 2 });
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const beta = screen.getByTestId("tab-epic-e-beta");
        const meter = within(beta).getByTestId("side-tab-meter");
        expect(closeCellOf(beta).contains(meter)).toBe(false);
        expect(
          meter.compareDocumentPosition(
            within(beta).getByTestId("tab-close-epic-e-beta"),
          ),
        ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      });

      it("keeps the unread title and its accessible word beside the always-revealed close, with no done mark", async () => {
        indicatorState.value = {
          epics: { "e-alpha": { ...NO_FLAGS, unreadDone: true } },
          chats: {},
        };
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        const alpha = screen.getByTestId("tab-epic-e-alpha");
        const title = within(alpha).getByTestId("side-tab-title");
        const close = within(alpha).getByTestId("tab-close-epic-e-alpha");
        expect(title.className).toContain("font-bold");
        expect(title.className).not.toContain("font-semibold");
        expect(title.textContent.match(/, unread/g)).toHaveLength(1);
        expect(close.parentElement?.dataset.revealed).toBe("always");
        expect(alpha.querySelector('[data-status-glyph="done"]')).toBeNull();
      });

      it("gives a rename input the whole row, with no status and no close", async () => {
        setBeta({ ...NONE, flags: { pendingApproval: true } });
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        fireEvent.contextMenu(screen.getByTestId("tab-epic-e-beta"));
        fireEvent.click(await screen.findByText("Edit Title"));

        const beta = screen.getByTestId("tab-epic-e-beta");
        await within(beta).findByTestId("tab-title-input-epic-e-beta");
        expect(within(beta).queryByTestId("side-tab-trailing")).toBeNull();
        expect(within(beta).queryByTestId("side-tab-waiting-chip")).toBeNull();
        expect(within(beta).queryByTestId("tab-close-epic-e-beta")).toBeNull();
      });

      it("omits the unread pip from a row's meter", async () => {
        setBeta({
          ...NONE,
          flags: { unreadDone: true },
          turn: 1,
          background: 1,
        });
        await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

        expect(pipsOf(screen.getByTestId("tab-epic-e-beta"))).toEqual([
          "turn",
          "background",
        ]);
      });
    });

    it("marks an unread rail tile with bold monogram letters while its meter counts agents", async () => {
      setBeta({ ...NONE, flags: { unreadDone: true }, turn: 1, background: 1 });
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
      expect(pipsOf(tile)).toEqual(["turn", "background"]);

      vi.useFakeTimers({ shouldAdvanceTime: true });
      fireEvent.pointerEnter(tile, { pointerType: "mouse" });
      fireEvent.mouseEnter(tile);
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      const card = document.querySelector<HTMLElement>(
        '[data-slot="hover-card-content"]',
      );
      if (card === null) throw new Error("collapsed rail card did not open");
      expect(within(card).getByText("Done, unread")).not.toBeNull();
      expect(card.querySelector('[data-status-glyph="done"]')).not.toBeNull();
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

      const toggle = screen.getByRole("button", { name: "Shared, 2 open" });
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
        surface: "phone plain list",
        strip: PHONE_EXPANDED_STRIP,
        collapsed: false,
      },
      { surface: "desktop expanded list", strip: LEFT_STRIP, collapsed: false },
    ])(
      "keeps the focused task node on $surface as its session and statuses arrive",
      async ({ strip, collapsed }) => {
        setSideStripView("activity");
        useSideTabStripStore.setState({ collapsed });
        openEpicTabs(["Alpha", "Beta"]);
        await renderStrip("/elsewhere", strip);

        const row = screen.getByTestId("tab-epic-e-alpha");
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
      "updates desktop and phone rail counts when tab host is %s and chats are on host-a",
      async (tabHostId) => {
        setSideStripView("activity");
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

        cleanup();
        hostsAnswered.state.pending.add("host-a");
        hostsAnswered.state.answers.delete("host-a");
        hostsAnswered.changed();
        await renderStrip("/elsewhere", PHONE_RAIL_STRIP);
        const phoneTile = screen.getByTestId("tab-epic-e-alpha");
        await waitFor(() => {
          expectTilePingReadings(
            phoneTile,
            { count: 1, words: "Needs you" },
            { count: 1, words: "Failed" },
          );
        });

        settleChats("e-alpha", [BOT.id, OTHER_BOT.id]);
        await waitFor(() => {
          expectTilePingReadings(
            phoneTile,
            { count: 1, words: "Needs you" },
            { count: 2, words: "2 failed" },
          );
        });

        settleChats("e-alpha", []);
        await waitFor(() => {
          expectTilePingReadings(
            phoneTile,
            { count: 1, words: "Needs you" },
            null,
          );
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

    it("updates the mounted phone row from an epic failure flag to host failures and clears it", async () => {
      openEpicTabs(["Alpha"]);
      warmEpic("e-alpha", [BOT, OTHER_BOT]);
      indicatorState.value = {
        epics: { "e-alpha": { ...NO_FLAGS, unreadFailure: true } },
        chats: {},
      };
      hostsAnswered.state.pending.add("host-a");
      hostsAnswered.state.answers.set("host-a", {
        epics: {},
        chats: {},
        complete: true,
      });
      hostsAnswered.changed();
      const handle = __getOpenEpicRegistryForTests().peek("e-alpha");
      if (handle === null) throw new Error("the task session did not open");
      handle.store.setState({ chatRecordListAuthoritative: true });
      await renderStrip("/elsewhere", PHONE_EXPANDED_STRIP);

      const row = screen.getByTestId("tab-epic-e-alpha");
      const pending = within(row).getByTestId("side-tab-failed-ping");
      expect(pending.dataset["pingCount"]).toBe("1");
      expect(pending.querySelector("[aria-hidden]")?.textContent).toBe("1");
      expect(pending.querySelector(".sr-only")?.textContent).toBe("Failed");
      expect(row.isConnected).toBe(true);

      settleChats("e-alpha", [BOT.id, OTHER_BOT.id]);
      await waitFor(() => {
        const settled = within(row).getByTestId("side-tab-failed-ping");
        expect(settled.dataset["pingCount"]).toBe("2");
        expect(settled.querySelector("[aria-hidden]")?.textContent).toBe("2");
        expect(settled.querySelector(".sr-only")?.textContent).toBe("2 failed");
        expect(row.isConnected).toBe(true);
      });

      settleChats("e-alpha", []);
      await waitFor(() => {
        expect(within(row).queryByTestId("side-tab-failed-ping")).toBeNull();
        expect(row.isConnected).toBe(true);
      });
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
    const precedes = (a: HTMLElement, b: HTMLElement): boolean =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

    describe("in the phone shell's rail", () => {
      it("orders the rail: toggle, inbox, all tasks, new task, divider, home", async () => {
        setHomeTabEnabled(true);
        useSideTabStripStore.setState({ collapsed: true });
        // Collapsed where the expanded strip fits: the rail offers the
        // toggle back.
        await renderStrip("/", { ...LEFT_STRIP, phoneForm: "rail-with-room" });

        const toggle = screen.getByTestId("side-tab-strip-collapse");
        const inbox = screen.getByTestId("side-strip-inbox");
        const allTasks = screen.getByTestId("side-strip-all-tasks");
        const newTask = screen.getByTestId("side-strip-new-task");
        const divider = screen.getByTestId("side-strip-rail-divider");
        const home = screen.getByTestId("tab-home");

        expect(precedes(toggle, inbox)).toBe(true);
        expect(precedes(inbox, allTasks)).toBe(true);
        expect(precedes(allTasks, newTask)).toBe(true);
        expect(precedes(newTask, divider)).toBe(true);
        expect(precedes(divider, home)).toBe(true);
      });

      it("shows the rail divider even when Home is not drawn", async () => {
        setHomeTabEnabled(false);
        useSideTabStripStore.setState({ collapsed: true });
        await renderStrip("/", PHONE_RAIL_STRIP);

        expect(screen.getByTestId("side-strip-rail-divider")).toBeDefined();
        expect(screen.queryByTestId("tab-home")).toBeNull();
      });

      it('gives the collapsed New Task tile an aria-label of "New Task"', async () => {
        useSideTabStripStore.setState({ collapsed: true });
        await renderStrip("/", PHONE_RAIL_STRIP);

        expect(
          screen.getByTestId("side-strip-new-task").getAttribute("aria-label"),
        ).toBe("New Task");
      });
    });

    describe("in the phone shell's expanded strip", () => {
      it("orders the expanded rows: all tasks, home, new task, tasks label - never inside the title row", async () => {
        setHomeTabEnabled(true);
        await renderStrip("/", { ...PHONE_EXPANDED_STRIP, ownsTitleBar: true });

        const allTasks = screen.getByTestId("side-strip-all-tasks");
        const home = screen.getByTestId("tab-home");
        const newTask = screen.getByTestId("side-strip-new-task");
        const tasksLabel = screen.getByTestId("side-strip-tasks-label");
        const titleRow = screen.getByTestId("side-strip-title-row");

        expect(precedes(allTasks, home)).toBe(true);
        expect(precedes(home, newTask)).toBe(true);
        expect(precedes(newTask, tasksLabel)).toBe(true);
        expect(titleRow.contains(newTask)).toBe(false);
      });
    });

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

      it.each([
        {
          sections: "the flat list",
          multiple: false,
          recoverySelector: '[data-testid="task-list-new-task"]',
        },
        {
          sections: "multiple sections",
          multiple: true,
          recoverySelector: '[data-section-fold="personal"]',
        },
      ])(
        "recovers a focused panel toggle in $sections after a same-count selection switch",
        async ({ multiple, recoverySelector }) => {
          phone.viewport = true;
          if (multiple) {
            useSideTabStripStore.setState({ groupBy: "environment" });
          }
          listing.viewerId = LISTING_VIEWER;
          listing.tasks = multiple
            ? betaShared
            : [
                listedCloudTask("e-alpha", LISTING_VIEWER, null),
                listedCloudTask("e-beta", LISTING_VIEWER, null),
              ];
          const selected = openEpicTabs(["Alpha", "Beta"])[1];

          let member = { top: 0, bottom: 32 };
          const geometry = installRevealGeometry(() => member);
          DeliverableResizeObserver.instances.clear();
          vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
          let recoveryScrollTop: number | null = null;
          let recoveryControl: HTMLElement | null = null;
          const onFocus = (event: FocusEvent): void => {
            if (
              event.target instanceof HTMLElement &&
              event.target.matches(recoverySelector)
            ) {
              recoveryControl = event.target;
              recoveryScrollTop = geometry.scrolled();
            }
          };
          document.addEventListener("focusin", onFocus);
          try {
            await renderStrip("/elsewhere", LEFT_STRIP);
            act(() => DeliverableResizeObserver.deliver());
            expect(geometry.scrolled()).toBe(0);

            // Personal and Shared.
            expect(
              document.querySelectorAll("[data-task-list-section]"),
            ).toHaveLength(multiple ? 2 : 1);
            const focusedToggle = screen.getByTestId("task-row-panel-toggle");
            act(() => focusedToggle.focus());
            expect(document.activeElement).toBe(focusedToggle);
            member = { top: 368, bottom: 400 };
            geometry.resetReads();

            act(() => {
              useTabsStore.getState().focusRef(selected);
            });
            expect(useTabsStore.getState().items).toHaveLength(2);
            expect(useTabsStore.getState().activeItemId).toBe(
              tabItemId(selected),
            );
            await waitFor(() => {
              expect(recoveryControl).not.toBeNull();
            });

            expect(document.activeElement).toBe(recoveryControl);
            expect(recoveryScrollTop).toBe(100);
            expect(geometry.reads()).toBeGreaterThan(0);
            expect(geometry.scrolled()).toBe(100);

            geometry.resetReads();
            act(() => DeliverableResizeObserver.deliver());

            expect(geometry.reads()).toBe(0);
            expect(geometry.scrolled()).toBe(100);
            expect(document.activeElement).toBe(recoveryControl);
          } finally {
            phone.viewport = false;
            document.removeEventListener("focusin", onFocus);
            geometry.restore();
            DeliverableResizeObserver.instances.clear();
            vi.unstubAllGlobals();
          }
        },
      );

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

      it("draws one run of rows, under no heading, while the grouping is None", async () => {
        const strip = await renderPersonalAlpha();

        const tablist = within(strip).getByRole("tablist", {
          name: "Open tabs",
        });
        expect(within(tablist).getAllByRole("tab")).toHaveLength(2);
        expect(
          within(tablist).queryByRole("button", { name: /, \d+ open$/ }),
        ).toBeNull();
        const rows = screen
          .getByTestId("tab-epic-e-alpha")
          .closest("[data-strip-section]");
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
            name: "Shared, 1 open",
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
          await screen.findByRole("button", { name: "Shared, 2 open" });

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
          groupBy: "none",
          headingsAlone: 0,
          shown: () => screen.queryByTestId("task-list-row-people"),
        },
        {
          groupBy: "environment",
          headingsAlone: 1,
          shown: () => screen.queryByRole("button", { name: "Shared, 1 open" }),
        },
      ] as const)(
        "with the stored grouping $groupBy",
        ({ groupBy, headingsAlone, shown }) => {
          beforeEach(() => {
            useSideTabStripStore.setState({ groupBy });
          });

          it("keeps a focused row, and its node, as a second group comes and goes", async () => {
            await renderPersonalAlpha();
            expect(
              screen.queryAllByRole("button", { name: /, \d+ open$/ }),
            ).toHaveLength(headingsAlone);
            const alpha = screen.getByTestId("tab-epic-e-alpha");
            act(() => {
              alpha.focus();
            });
            expect(document.activeElement).toBe(alpha);

            setListing(betaShared);
            await waitFor(() => {
              expect(shown()).not.toBeNull();
            });
            expect(screen.getByTestId("tab-epic-e-alpha")).toBe(alpha);
            expect(document.activeElement).toBe(alpha);

            setListing([listedCloudTask("e-alpha", LISTING_VIEWER, null)]);
            await waitFor(() => {
              expect(shown()).toBeNull();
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
              expect(shown()).not.toBeNull();
            });
            expect(screen.getByTestId("tab-title-input-epic-e-alpha")).toBe(
              input,
            );
            expect(document.activeElement).toBe(input);
            expect((input as HTMLInputElement).value).toBe("Alpha renamed");

            setListing([listedCloudTask("e-alpha", LISTING_VIEWER, null)]);
            await waitFor(() => {
              expect(shown()).toBeNull();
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

    describe("in the phone shell's expanded strip and its rail", () => {
      it.each([
        { collapsed: false, label: "expanded", strip: PHONE_EXPANDED_STRIP },
        { collapsed: true, label: "collapsed", strip: PHONE_RAIL_STRIP },
      ])(
        "$label: clicking New Task opens a new draft tab",
        async ({ collapsed, strip }) => {
          useSideTabStripStore.setState({ collapsed });
          const router = buildRouter("/", strip, undefined);
          render(<RouterProvider router={router} />);
          await screen.findByTestId("side-strip-new-task");

          fireEvent.click(screen.getByTestId("side-strip-new-task"));
          await flushNav();

          expect(router.state.location.pathname).toMatch(/^\/draft\//);
        },
      );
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
    ): void {
      fireEvent(
        handle,
        pointerEvent("pointermove", {
          pointerId: RESIZE_POINTER_ID,
          clientX: DRAG_ANCHOR_X + (targetWidth - fromWidth),
          clientY: 10,
          button: 0,
        }),
      );
    }
    function releaseHandle(handle: HTMLElement): void {
      fireEvent(
        handle,
        pointerEvent("pointerup", {
          pointerId: RESIZE_POINTER_ID,
          clientX: 0,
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
    ): void {
      if (edge === "right") moveTo(handle, targetWidth, fromWidth);
      else moveTo(handle, fromWidth, targetWidth);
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
          crossTo(handle, edge, START_WIDTH, OVER_SNAP_WIDTH);
          expect(strip.getAttribute("data-collapsed")).toBe("false");
          expect(strip.className).toContain(easingClass);

          releaseHandle(handle);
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
      moveTo(handle, START_WIDTH, UNDER_SNAP_WIDTH);

      expect(strip.getAttribute("data-collapsed")).toBe("true");
      expect(toggleLabel()).toBe("Show the task list");
      // Held below the snap point, the rail's own width is drawn flat -
      // never the tracked pointer position.
      expect(strip.style.width).toBe(`${SIDE_STRIP_RAIL_WIDTH_PX}px`);
      expect(useSideTabStripStore.getState()).toMatchObject({
        collapsed: false,
        dragCollapsed: true,
      });

      releaseHandle(handle);
    });

    it("returns to the expanded layout once the drag re-crosses back over the snap point", async () => {
      const strip = await renderStrip("/", LEFT_STRIP);
      stubStripRect(strip);
      const handle = screen.getByTestId("side-tab-strip-resize-handle");

      downHandle(handle, DRAG_ANCHOR_X);
      moveTo(handle, START_WIDTH, UNDER_SNAP_WIDTH);
      expect(strip.getAttribute("data-collapsed")).toBe("true");

      moveTo(handle, START_WIDTH, OVER_SNAP_WIDTH);

      expect(strip.getAttribute("data-collapsed")).toBe("false");
      expect(toggleLabel()).toBe("Hide the task list");
      // Above the snap point, the width tracks the pointer again (at least
      // the minimum), not the rail's flat width.
      expect(strip.style.width).toBe(`${OVER_SNAP_WIDTH}px`);
      expect(useSideTabStripStore.getState().dragCollapsed).toBeNull();

      releaseHandle(handle);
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
      moveTo(handle, START_WIDTH, UNDER_SNAP_WIDTH);
      releaseHandle(handle);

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
      moveTo(handle, fromWidth, OVER_SNAP_WIDTH);
      releaseHandle(handle);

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
    ["layered", false],
    ["layered", true],
    ["activity", true],
  ] as const)(
    "keeps Alt+7 and Next on tasks in the %s %s view with History held",
    async (view, collapsed) => {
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
      setSideStripView(view);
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
