/**
 * The desktop app keeps task screens mounted while another is shown. The rule
 * this holds: a subscription's value changes only when something the component
 * draws changes. So a screen that is hidden before and after a step must not
 * perform React work while its DOM stays as it was.
 *
 * The real tab host, task surfaces, hosted chat bodies, chat tiles and message
 * boxes, compiled as shipped (`vitest.hidden-screens.config.ts`). Only the
 * host, the cloud and the streams are faked.
 */
import {
  isScreenTestId,
  takeScreenWork,
  type RenderCause,
  type ScreenRender,
} from "./commit-census";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { LazyMotion, domAnimation } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  HostRpcError,
  type HostRequestOptions,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { defaultFactoryDashboard } from "@/lib/factory-dashboard/dashboard-tabs";
import { CompilerHarnessProbe } from "@/__tests__/react-compiler-harness-probe";
import {
  advanceLegendListTime,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  setLegendListScrollContainerScrollHeightOverride,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { TopLevelTabHost } from "@/components/layout/top-level-tab-host";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  hostBucket,
  response as usageSummary,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { AuthService } from "@/lib/auth/auth-service";
import { BRANCH_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { okResult } from "@/lib/factory-dashboard/__tests__/factory-work-fixtures";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { createAppQueryClient } from "@/lib/query-client";
import { sampledMinuteNow } from "@/lib/relative-time";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { makeDashboardTileRef } from "@/stores/epics/canvas/tile-schema/dashboard-tile";
import { taskDashboardTile } from "@/components/late-parts";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  preloadDraftSurfaceProvider,
  preloadLandingDraftSurface,
} from "@/stores/tabs/kinds/draft";
import { preloadEpicSurface } from "@/stores/tabs/kinds/epic";

// No socket exists in this run: the task sessions are driven at the worker
// seam, and the other streams have no client.
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  const { opener } = fakeDurableStreamTransports();
  const settle = (): Promise<"settled"> => Promise.resolve("settled");
  return {
    useDurableStreamTransportFactory: () => opener,
    useSharedSessionAttempt: () => settle,
  };
});
vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientFor: () => null,
  useHostStreamClientBindingFor: () => null,
}));

// Here rather than in the test: compiling them takes most of its time budget.
await Promise.all([
  preloadEpicSurface(),
  preloadLandingDraftSurface(),
  preloadDraftSurfaceProvider(),
  taskDashboardTile.preload(),
]);

const OWNER_ID = "owner-1";
const LOCAL_HOST = "host-local";
/** Listed as connectable, but every read sent to it fails. */
const UNREACHABLE_HOST = "host-unreachable";
/** Offline, so its row words when it was last seen. */
const OFFLINE_HOST = "host-offline";
const TASKS = ["a", "b", "c", "d"].map((letter) => ({
  epicId: `epic-${letter}`,
  tabId: `tab-${letter}`,
  chatId: `chat-${letter}`,
  instanceId: `chat-${letter}-instance`,
}));
/** The last one is opened for the first time while measuring. */
const KEPT_TASKS = TASKS.slice(0, -1);
/** Each shows its dashboard, in front of a chat its lists never name. */
const DASHBOARD_TASKS = [
  { report: "Work", widget: "factory-widget-headlineDeliveries" },
  { report: "Usage", widget: "factory-widget-modelCost" },
].map(({ report, widget }) => ({
  epicId: `epic-${report}`,
  tabId: `tab-${report}`,
  chatId: `unlisted-${report}`,
  instanceId: `unlisted-${report}-instance`,
  report,
  widget,
}));
/** The picture a chat's tab was saved with. */
const SAVED_LOOK: ChatAppearance = {
  mark: null,
  color: "violet",
  eyewear: null,
  accessory: null,
  createdColor: null,
};

function registryItem(
  hostId: string,
  connectivity: "connectable" | "offline",
  lastSeenAt: string,
): HostListItem {
  return {
    hostId,
    displayName: hostId,
    platform: "linux",
    kind: "personal",
    publicKey: "AAAA",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity,
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt,
    },
  };
}

function directoryEntry(hostId: string): HostDirectoryEntry {
  return {
    hostId,
    label: hostId,
    kind: "remote",
    websocketUrl: `ws://${hostId}.test.invalid/rpc`,
    version: "2.0.0",
    transportDialability: "dialable",
  };
}

class FleetMessenger extends MockHostMessenger<HostRpcRegistry> {
  override request<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    const local = options.authority.endpoint.hostId === LOCAL_HOST;
    if (local && ANSWERED.has(method)) {
      return super.request(method, params, options);
    }
    if (local || method !== "environment.status") {
      // Never settles: a read this fake has no answer for stands still.
      return new Promise(() => undefined);
    }
    // A refusal takes a moment, as a dial does, so "being asked" is drawn.
    return new Promise((_resolve, reject) => {
      setTimeout(
        () =>
          reject(
            new HostRpcError({
              code: "RPC_ERROR",
              message: "unreachable",
              requestId: "unreachable",
              method,
              fatalDetails: null,
            }),
          ),
        20,
      );
    });
  }
}

const HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "environment.status": () => environmentStatusFixture({}),
  "host.notifications.indicatorState": () => ({
    epics: {},
    chats: {},
    complete: true,
    copyDelta: null,
  }),
  "epic.getTaskContexts": () => ({ tasks: {} }),
  "terminal.list": () => ({ sessions: [], homeCwd: "/home/fixture" }),
  "host.factory.dashboard.get": ({ epicId }) => defaultFactoryDashboard(epicId),
  "host.factory.metrics": ({ epicId, queries }) => ({
    epicId,
    window: usageSummary({ servedBy: "local", hostBuckets: [] }).summary.window,
    asOfAt: 1,
    results: queries.map(({ queryId }) => ({
      ...okResult({ rows: [], total: { count: 4, denominator: 8 } }),
      queryId,
    })),
  }),
  "host.work.items.list": () => ({
    items: [],
    nextCursor: null,
    counts: { all: 0, revised: 0, openDefects: 0, fixedDefects: 0 },
  }),
  "host.usage.summary": () =>
    usageSummary({
      servedBy: "local",
      hostBuckets: [hostBucket(LOCAL_HOST, 1)],
    }),
};
const ANSWERED: ReadonlySet<string> = new Set(Object.keys(HANDLERS));

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new FleetMessenger({
    registry,
    requestId: () => `hidden-screens-${String(++requestCounter)}`,
    handlers: HANDLERS,
  });

const chatStreams = new Map<string, ChatStreamCallbacks>();

function sendSnapshot(
  task: (typeof TASKS)[number],
  texts: ReadonlyArray<string>,
): void {
  const callbacks = chatStreams.get(task.chatId);
  if (callbacks === undefined) throw new Error(`no stream for ${task.chatId}`);
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: task.epicId,
    chatId: task.chatId,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: task.chatId,
        parentId: null,
        userId: OWNER_ID,
        hostId: LOCAL_HOST,
        title: task.chatId,
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: texts.map((text, index) => ({
          role: "user",
          messageId: `${task.chatId}-message-${String(index)}`,
          sender: { type: "user", userId: OWNER_ID },
          message: {
            kind: "user",
            content: {
              type: "doc",
              content: [
                { type: "paragraph", content: [{ type: "text", text }] },
              ],
            },
            browserAnnotations: [],
          },
          timestamp: index + 1,
          sessionAnchor: null,
        })),
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      turnInProgress: false,
      sendWouldQueue: false,
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: { entries: [] },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

export function RequestContext(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

function mountApp(): App {
  const queryClient = createAppQueryClient();
  const runnerHost = new MockRunnerHost({
    signInUrl: "http://127.0.0.1:9/sign-in",
    authnBaseUrl: "http://127.0.0.1:9",
    localHost: {
      hostId: LOCAL_HOST,
      websocketUrl: "ws://127.0.0.1:9/rpc",
      version: "2.0.0",
      pid: 1,
      systemHostName: "fixture",
      displayName: "This computer",
      availability: "available",
    },
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: true,
    traycerCli: undefined,
  });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({
                kind: "hosts",
                entries: [
                  directoryEntry(UNREACHABLE_HOST),
                  directoryEntry(OFFLINE_HOST),
                ],
              })
            }
            fallback={null}
          >
            <WindowsBridgeContext.Provider
              value={{ bridge: null, hasHydrated: true }}
            >
              <ThemeProvider>
                <RequestContext>
                  <LazyMotion features={domAnimation}>
                    <TooltipProvider>
                      <EpicSessionControllerBridge />
                      <DndContext>
                        <TopLevelTabHost />
                      </DndContext>
                    </TooltipProvider>
                  </LazyMotion>
                </RequestContext>
              </ThemeProvider>
            </WindowsBridgeContext.Provider>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  const routes = ["/", "/task/$epicId/$tabId", "/draft/$draftId"].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  return { queryClient, router, authority: runnerHost.selectionAuthority };
}

interface App {
  readonly queryClient: QueryClient;
  readonly router: { readonly navigate: (to: object) => Promise<void> };
  readonly authority: MockRunnerHost["selectionAuthority"];
}

const settle = (): Promise<void> => advanceLegendListTime(2_000);

function addTab(
  task: Pick<
    (typeof TASKS)[number],
    "epicId" | "tabId" | "chatId" | "instanceId"
  >,
): void {
  const canvas = useEpicCanvasStore.getState();
  canvas.openEpicTabWithId(task.tabId, task.epicId, task.epicId);
  canvas.openTileInTab(task.tabId, {
    id: task.chatId,
    instanceId: task.instanceId,
    type: "chat",
    name: task.chatId,
    hostId: LOCAL_HOST,
    chatMark: { kind: "bot", appearance: SAVED_LOOK },
  });
  useTabsStore.getState().ensurePresent({ kind: "epic", id: task.tabId });
}

async function openTask(
  app: App,
  task: Pick<(typeof TASKS)[number], "epicId" | "tabId">,
): Promise<void> {
  await act(async () => {
    tabCommandCoordinator.activateTab({
      kind: "ref",
      ref: { kind: "epic", id: task.tabId },
    });
    await app.router.navigate({
      to: "/task/$epicId/$tabId",
      params: { epicId: task.epicId, tabId: task.tabId },
    });
  });
}

type AcceptedWork =
  | {
      /** `null` for a clock, whose minute can end during any step. */
      readonly step: string | null;
      readonly component: string;
      /** Identify a shared clock by its snapshot, independent of caller order. */
      readonly reader: string | typeof sampledMinuteNow;
    }
  | {
      readonly step: string;
      readonly component: string;
      /** Props its outside-screen parent recreates with the same meaning. */
      readonly allowedProps: readonly string[];
    };

const TAB_SWITCH_STEPS = [
  "open another task",
  "return",
  "open a start page",
  "leave the start page",
  "open a task for the first time",
  "close its tab",
] as const;

/** Known work of a hidden screen that draws nothing. Anything else fails. */
const ACCEPTED: readonly AcceptedWork[] = [
  // The step asks every read at once, which the app does not.
  {
    step: "every read answered or refused again",
    component: "ChatIndicatorHostScopes",
    reader: "useFleetNotificationIndicators",
  },
  // This host sends no news of changes, so an answer is stale after a minute.
  {
    step: "61 seconds pass",
    component: "ChatIndicatorHostScopes",
    reader: "useChatIndicatorHostScopes",
  },
  // Which chats are open decides which drafts it lists. One small button.
  {
    step: "open a task for the first time",
    component: "ComposerDraftsControlImpl",
    reader: "useOpenChatDraftKeys",
  },
  {
    step: "close its tab",
    component: "ComposerDraftsControlImpl",
    reader: "useOpenChatDraftKeys",
  },
  // The row can show an age. One short line a minute.
  { step: null, component: "TaskBotRowLine", reader: sampledMinuteNow },
  // The list of computers carries a clock. Once a minute.
  ...[
    "ChatHostPicker",
    "ActiveHostWorkspaceControls",
    "ComputerLandingComposer",
    "HomeHero",
    "HomeSurface",
    "LandingComposer",
  ].map((component) => ({ step: null, component, reader: "useNowMs" })),
  // The dashboard checks whether the calendar day rolled over once a minute.
  { step: null, component: "OpenDashboard", reader: "useNowMs" },
  // The dashboard's tabs and widgets: not measured.
  { step: null, component: "TabTrigger", reader: "useSortable" },
  ...[
    "DashboardUsageWidget",
    "UsageWidgetState",
    "UsageWidgetFigure",
    "DashboardAgentsWidget",
    "AgentsState",
  ].map((component) => ({
    step: null,
    component,
    reader: "useDashboardTabScope",
  })),
  ...["FactoryWidgetFrame", "PickChart", "ChartControls"].map((component) => ({
    step: null,
    component,
    reader: "context",
  })),

  // Dropped sources: measured with 12 kept screens (18 pairs), no gain shown.

  // Tab host activity and hidden placement objects: measured, no gain shown
  // (act -155 ms, 90% CI -441 to +132, leaned to a gain, not shown;
  // pos -45 ms, 90% CI -280 to +189).
  ...[...TAB_SWITCH_STEPS, "close Settings"].map((step) => ({
    step,
    component: "TabSurfaceActivityProvider",
    allowedProps: ["activity", "children"],
  })),
  // Active task route match moving to or from a draft (#7689 narrowed task-to-task):
  // measured, no gain shown (+16 ms, 90% CI -220 to +252).
  ...["open a start page", "leave the start page"].map((step) => ({
    step,
    component: "EpicSurfaceRoute",
    reader: "useMatch",
  })),
  // Settings/History overlay flag: measured, no gain shown (cannot show in task opens).
  ...["open Settings over it", "close Settings"].flatMap((step) => [
    { step, component: "LandingDraftSurface", reader: "useRouterState" },
    {
      step,
      component: "ChatTileSessionViewBody",
      reader: "useAnySystemOverlayActive",
    },
  ]),
  // Three small renders (host list poll, courier date clock, thread focus count):
  // measured, no gain shown (-22 ms, 90% CI -258 to +213).
  {
    step: "window focus",
    component: "ThreadStartTileScope",
    reader: "useThreadStartReasks",
  },
  ...["every read answered or refused again", "61 seconds pass"].map(
    (step) => ({
      step,
      component: "WorkspaceHostSwitcher",
      reader: "useRegisteredHostsPollLiveness",
    }),
  ),
  { step: null, component: "ThreadMarks", reader: sampledMinuteNow },
];

/**
 * A query result is replaced without waking its reader when a field the reader
 * does not use changes. The next render then shows it beside the real cause.
 */
function isQueryResult(cause: RenderCause): boolean {
  return cause.hooks[0] === "useBaseQuery" || cause.hooks[0] === "useQueries";
}

function isAccepted(render: ScreenRender, entry: AcceptedWork): boolean {
  if (render.component !== entry.component) return false;
  if ("allowedProps" in entry) {
    return (
      render.causes.length === 0 &&
      render.newProps !== null &&
      render.newProps.every((prop) => entry.allowedProps.includes(prop))
    );
  }
  const known = (cause: RenderCause) =>
    typeof entry.reader === "string"
      ? cause.hooks.includes(entry.reader)
      : cause.getSnapshot === entry.reader;
  return (
    render.causes.some(known) &&
    render.causes.every((cause) => known(cause) || isQueryResult(cause))
  );
}

function hiddenScreens(): Map<string, Element> {
  const screens = new Map<string, Element>();
  for (const element of document.querySelectorAll("[data-testid]")) {
    const testId = element.getAttribute("data-testid") ?? "";
    if (!isScreenTestId(testId)) continue;
    if (element.getAttribute("aria-hidden") === "true") {
      screens.set(testId, element);
    }
  }
  return screens;
}

function find(root: ParentNode | undefined, selector: string): HTMLElement {
  const element = root?.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`expected ${selector}`);
  return element;
}

/** Woke itself, or was given something new from outside its screen. */
function hasItsOwnReason(render: ScreenRender): boolean {
  return (
    render.beganHere ||
    !render.followedItsParent ||
    !render.causes.every(isQueryResult)
  );
}

/**
 * Runs `step` and returns one line per screen, hidden before and after it, with
 * the components that rendered for a reason of their own. No step changes what
 * a hidden screen shows, so all of that is work for nothing.
 */
async function idleWork(name: string, step: () => unknown): Promise<string[]> {
  const before = hiddenScreens();
  takeScreenWork();
  await step();
  await settle();
  const work = takeScreenWork();
  const after = hiddenScreens();
  const accepted = ACCEPTED.filter(
    (entry) => entry.step === null || entry.step === name,
  );
  return [...before].flatMap(([testId, screen]) => {
    const current = after.get(testId);
    if (current === undefined) return [];
    // A hidden landing toolbar must stay idle even when it only follows
    // its parent. Changing only the Send handler still costs a render.
    const hiddenDraft = testId.startsWith("top-level-surface-draft-");
    const labels = (work.get(testId) ?? [])
      .filter(
        (render) =>
          (hasItsOwnReason(render) ||
            (hiddenDraft && render.component === "ComposerToolbarView")) &&
          !accepted.some((entry) => isAccepted(render, entry)),
      )
      .map((render) => render.label);
    if (current !== screen) labels.unshift("replaced screen element");
    if (labels.length === 0) return [];
    return [`${name} | ${testId} | ${labels.join("; ")}`];
  });
}

afterEach(() => {
  cleanup();
  __setChatStreamClientFactoryForTests(null);
  Reflect.deleteProperty(HTMLElement.prototype, "isContentEditable");
});

describe("hidden task screens", () => {
  it("run compiled: a component that returns JSX is skipped for unchanged props", () => {
    const onChildCommit = vi.fn();
    const probe = () => (
      <CompilerHarnessProbe label="probe" onChildCommit={onChildCommit} />
    );
    const { rerender } = render(probe());
    rerender(probe());
    expect(onChildCommit).toHaveBeenCalledTimes(1);
  });

  it("do no work while nothing they draw changes", async () => {
    // jsdom lacks it, and without it the message box is no text entry, so the
    // keyboard focus owner would never move.
    Object.defineProperty(HTMLElement.prototype, "isContentEditable", {
      configurable: true,
      get(this: HTMLElement) {
        return this.closest('[contenteditable="true"]') !== null;
      },
    });
    installLegendListViewportMetrics();
    // Each chat's few messages fit its viewport. The stand-in's default claims
    // a long list, so the list would never reach its end and would keep asking.
    setLegendListScrollContainerScrollHeightOverride(700);
    installLegendListTestClock();
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: OWNER_ID, userName: "Owner", email: "owner@example.com" },
        { userId: OWNER_ID, username: "Owner" },
        [],
      );
    const lastSeenAt = new Date(Date.now() - 5 * 60_000).toISOString();
    vi.spyOn(AuthService.prototype, "currentAuthEra").mockReturnValue({
      identity: OWNER_ID,
      credentialGeneration: 0,
    });
    // The other cloud reads stand still too.
    for (const read of [
      "listEnvironments",
      "taskMove",
      "listTeamComputers",
      "listSandboxes",
      "getSandboxCosts",
      "getSandboxCatalogue",
      "readHostOwnership",
    ] as const) {
      vi.spyOn(AuthService.prototype, read).mockImplementation(
        () => new Promise<never>(() => undefined),
      );
    }
    vi.spyOn(AuthService.prototype, "fetchRegisteredHosts").mockImplementation(
      () =>
        Promise.resolve({
          hosts: [
            registryItem(LOCAL_HOST, "connectable", lastSeenAt),
            registryItem(UNREACHABLE_HOST, "connectable", lastSeenAt),
            registryItem(OFFLINE_HOST, "offline", lastSeenAt),
          ],
        }),
    );
    recordNegotiatedHostMethods(LOCAL_HOST, [
      ...BRANCH_COMPUTER_METHODS,
      "host.factory.dashboard.get",
      "host.factory.metrics",
      "host.work.items.list",
    ]);
    __setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
      chatStreams.set(chatId, callbacks);
      const task = TASKS.find((candidate) => candidate.chatId === chatId);
      setTimeout(() => {
        if (task !== undefined) sendSnapshot(task, [`Hello from ${chatId}`]);
      }, 0);
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        queuedWorktreeIntentProtocolSupported: () => true,
        accessPublicationProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    });
    __setEpicRuntimeWorkerFactoryForTests(() => {
      let opened: (epicId: string) => void = () => undefined;
      const taskId = new Promise<string>((resolve) => {
        opened = resolve;
      });
      const driver = createLaneSessionDriver({
        unaries: {
          ...absentLaneUnaries(),
          getWorkspaceContext: () =>
            taskId.then((epicId) =>
              emptyWorkspaceContext({
                epicId,
                title: epicId,
                permissionRole: "editor",
              }),
            ),
        },
        onLanesOpened: (epicId) => {
          opened(epicId);
          setTimeout(() => driver.serve(laneTask({ title: epicId })), 0);
        },
      });
      return createInProcessEpicRuntimeWorker(driver.factories).createWorker();
    });
    for (const task of [...KEPT_TASKS, ...DASHBOARD_TASKS]) addTab(task);
    const [first, second, third, late] = TASKS;
    for (const { epicId, tabId, report } of DASHBOARD_TASKS) {
      useEpicCanvasStore.getState().openTileInTab(
        tabId,
        makeDashboardTileRef({
          epicId,
          hostId: LOCAL_HOST,
          dashboardTabId: report.toLowerCase(),
        }),
      );
    }

    const app = mountApp();
    await settle();
    // The local host's transport reports a session, so its lease is ready.
    await act(() =>
      app.authority.reportEvidence({
        kind: "session",
        hostId: LOCAL_HOST,
        sessionId: "local-session",
        transition: "established",
        transportKind: "local-ws",
        at: Date.now(),
      }),
    );
    await settle();
    for (const task of DASHBOARD_TASKS) {
      await openTask(app, task);
      await settle();
      find(
        document,
        `[data-testid="${task.widget}"] [data-testid="factory-stat-value"]`,
      );
    }
    for (const task of KEPT_TASKS) {
      await openTask(app, task);
      await settle();
      const session = getOpenEpicRegistry().get(task.epicId);
      if (session === null) throw new Error(`no session for ${task.epicId}`);
      act(() => {
        session.store.getState().applyChatRecords(
          [
            {
              ...listedChatRecord({
                chatId: task.chatId,
                title: task.chatId,
                parentChatId: null,
                ownerUserId: OWNER_ID,
                originHostId: LOCAL_HOST,
                docResident: false,
              }),
              chatKind: "bot",
              oldHistory: { version: 1, state: "new" },
            },
          ],
          null,
        );
      });
      await settle();
    }
    // The preconditions the measure rests on: two hidden dashboards, one on each
    // report, and two hidden tasks, each with its surface, its chat body and a
    // loaded chat with a real message box.
    const mounted = hiddenScreens();
    expect([...mounted.keys()].sort()).toEqual(
      [first, second, ...DASHBOARD_TASKS]
        .flatMap((task) => [
          `stable-tile-surface-record-${task.instanceId}`,
          `top-level-surface-epic-${task.tabId}`,
        ])
        .sort(),
    );
    for (const { tabId, report } of DASHBOARD_TASKS) {
      const tab = find(
        mounted.get(`top-level-surface-epic-${tabId}`),
        '[data-testid="task-dashboard-tile"] [role="tab"][aria-selected="true"]',
      );
      expect(tab.textContent).toBe(report);
    }
    for (const task of [first, second]) {
      const body = mounted.get(`stable-tile-surface-record-${task.instanceId}`);
      expect(body?.textContent).toContain(`Hello from ${task.chatId}`);
      find(body, '[data-testid="composer-editor"]');
      find(body, '[data-testid="settings-host-switcher"]');
    }

    const failures: string[] = [];
    const measure = async (
      name: string,
      step: () => unknown,
    ): Promise<void> => {
      failures.push(...(await idleWork(name, step)));
    };

    await measure("nothing happens", () => Promise.resolve());
    await measure("open another task", () => openTask(app, first));
    await measure("return", () => openTask(app, third));
    const draftId = useLandingDraftStore.getState().createDraft(null);
    await measure("open a start page", async () => {
      await act(async () => {
        useTabsStore.getState().ensurePresent({ kind: "draft", id: draftId });
        tabCommandCoordinator.activateTab({
          kind: "ref",
          ref: { kind: "draft", id: draftId },
        });
        await app.router.navigate({
          to: "/draft/$draftId",
          params: { draftId },
        });
      });
    });
    await measure("leave the start page", () => openTask(app, third));
    expect([...hiddenScreens().keys()]).toContain(
      `top-level-surface-draft-${draftId}`,
    );
    await measure("open Settings over it", async () => {
      await act(() =>
        app.router.navigate({
          to: ".",
          replace: true,
          search: { settingsOverlay: true },
        }),
      );
    });
    await measure("close Settings", () => openTask(app, third));
    await measure("window blur", () => {
      act(() => {
        fireEvent.blur(window);
      });
    });
    await measure("window focus", () => {
      act(() => {
        fireEvent.focus(window);
      });
    });
    await measure("window resize", () => {
      act(() => {
        window.innerWidth -= 40;
        fireEvent(window, new Event("resize"));
      });
    });
    const shownBody = find(
      document,
      `[data-testid="stable-tile-surface-record-${third.instanceId}"]`,
    );
    const box = find(shownBody, '[data-testid="composer-editor"]');
    const button = find(shownBody, "button");
    await measure("focus the message box", () => {
      act(() => box.focus());
    });
    await measure("move focus to a button", () => {
      act(() => button.focus());
    });
    await measure("every read answered or refused again", async () => {
      await act(async () => {
        void app.queryClient.refetchQueries({ type: "active" });
        await vi.advanceTimersByTimeAsync(100);
      });
    });
    await measure("61 seconds pass", () => advanceLegendListTime(61_000));
    await measure("a message arrives in the visible chat", () => {
      act(() => {
        sendSnapshot(third, [`Hello from ${third.chatId}`, "One more"]);
      });
    });
    await measure("open a task for the first time", async () => {
      act(() => addTab(late));
      await openTask(app, late);
    });
    find(
      document,
      `[data-testid="stable-tile-surface-record-${late.instanceId}"]`,
    );
    await measure("close its tab", async () => {
      act(() => {
        tabCommandCoordinator.closeRef({ kind: "epic", id: late.tabId });
      });
      await openTask(app, third);
    });

    // A real change still reaches a hidden chat, and it is there on the first
    // frame the chat is shown.
    const arrival = "A message that arrives while hidden";
    act(() => {
      sendSnapshot(first, [`Hello from ${first.chatId}`, arrival]);
    });
    await settle();
    expect(
      hiddenScreens().get(`stable-tile-surface-record-${first.instanceId}`)
        ?.textContent,
    ).toContain(arrival);
    await openTask(app, first);
    expect(
      find(
        document,
        `[data-testid="stable-tile-surface-record-${first.instanceId}"]`,
      ).textContent,
    ).toContain(arrival);

    expect(failures).toEqual([]);
  });
});
