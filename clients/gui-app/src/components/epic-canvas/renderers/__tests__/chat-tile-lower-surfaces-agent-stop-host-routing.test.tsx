import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { stopAgentRequestSchema } from "@traycer/protocol/host/agent/shared";
import type {
  BackgroundItem,
  ChatApprovalState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { expectScrollableDialogLayout } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";

/**
 * The composer's cascade-stop dialog must send "Stop all" to the tab's own
 * host, even when the app's selected host differs. Production routing
 * (`useTabHostClient` -> `useHostClientForHostId` -> `resolveNamedHostClient`)
 * and a real `HostClient` run unmocked; only provider-boundary hooks supply
 * host identities in place of a real `<HostRuntimeProvider>`.
 */

vi.mock("@/components/courier/worker-models", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/courier/worker-models")
  >()),
  WorkerModelsReader: () => null,
}));

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  useStreamMethodSupport: () => "supported",
  useStreamMethodSchemaVersion: () => null,
}));

// What each host answers about its chats is the host's to say.
vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: () => [],
}));

// Stopping a worker is the host's call; most cases stub it, while the Stop all
// parity and pending cases turn on the real AgentStopButton.
const useRealStopButton = vi.hoisted(() => ({ current: false }));
vi.mock("@/components/chat/agent-stop-button", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/chat/agent-stop-button")
    >();
  return {
    AgentStopButton: (props: {
      readonly epicId: string;
      readonly agentId: string;
      readonly hostId: string;
      readonly label: string;
      readonly iconOnly: boolean;
      readonly scope: string | null;
      readonly testId: string | undefined;
    }) =>
      useRealStopButton.current ? (
        <actual.AgentStopButton {...props} />
      ) : (
        <button
          type="button"
          data-testid={props.testId ?? "worker-row-stop"}
          data-agent={props.agentId}
          data-host={props.hostId}
        >
          {props.label}
        </button>
      ),
  };
});

// The dock itself is stood in; it draws the row's lead (the working line) for
// a bot's chat, or the real ActiveAgentsPanel for a non-bot chat.
vi.mock("@/components/chat/chat-lower-dock", async () => {
  const { useContext } = await import("react");
  const { ChatDockRowLeadContext } =
    await import("@/components/chat/chat-dock-compact-context");
  const { ChatDockLineSegment } =
    await import("@/components/chat/chat-dock-compact-strip");
  const { ActiveAgentsPanel } =
    await import("@/components/chat/chat-active-agents-panel");
  return {
    ChatLowerDock: (props: {
      readonly epicId: string;
      readonly viewTabId: string;
      readonly selfAgent: AgentRow | null;
      readonly activeAgents: ReadonlyArray<AgentRow>;
    }) => {
      const lead = useContext(ChatDockRowLeadContext);
      if (lead === null) {
        if (props.selfAgent !== null && props.activeAgents.length > 0) {
          return (
            <ActiveAgentsPanel
              epicId={props.epicId}
              viewTabId={props.viewTabId}
              self={props.selfAgent}
              descendants={props.activeAgents}
              scrollRegionMaxHeightClass="max-h-40"
              separated={false}
            />
          );
        }
        return null;
      }
      return (
        <>
          {lead.status}
          {lead.workerSections.map((section) => (
            <ChatDockLineSegment
              key={section.key}
              section={section}
              wordsShown={false}
            />
          ))}
          {lead.list}
        </>
      );
    },
  };
});

vi.mock("@/hooks/drafts/use-tab-draft-mirror", () => ({
  TabDraftMirrorMount: () => null,
}));

vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: (props: {
    readonly workspaceControls: ReactNode;
    readonly onStopTurn: () => string | null;
    readonly stopDisabled: boolean;
  }) => (
    <div data-testid="composer-stub">
      {props.workspaceControls}
      <button
        type="button"
        data-testid="composer-stop-trigger"
        disabled={props.stopDisabled}
        onClick={() => props.onStopTurn()}
      >
        Stop
      </button>
    </div>
  ),
}));

let agentStopControlsMock: AgentStopControls = { self: null, descendants: [] };
const agentStopControlsListeners = new Set<() => void>();

function subscribeAgentStopControls(listener: () => void): () => void {
  agentStopControlsListeners.add(listener);
  return () => {
    agentStopControlsListeners.delete(listener);
  };
}

/** Changes the controls and re-renders the surfaces holding them, as the real
 *  hook's store does, with no new props. */
function changeAgentStopControls(controls: AgentStopControls): void {
  agentStopControlsMock = controls;
  act(() => {
    for (const listener of [...agentStopControlsListeners]) listener();
  });
}

vi.mock("@/hooks/agent/use-agent-stop-controls", () => ({
  useAgentStopControls: () =>
    useSyncExternalStore(
      subscribeAgentStopControls,
      () => agentStopControlsMock,
    ),
}));

// The layout signal, faked per test. Real module spread back in so everything
// else it exports keeps working.
const viewportMock = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: (): boolean => viewportMock.phone,
}));

interface TestHostBinding {
  readonly hostId: string | null;
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly directory: null;
}

const globalClientRef = vi.hoisted(() => ({
  value: null as HostClient<HostRpcRegistry> | null,
}));
const messengerRef = vi.hoisted(() => ({
  value: null as MockHostMessenger<HostRpcRegistry> | null,
}));
const stopHandlerRef = vi.hoisted(() => ({
  override: null as
    | ((request: {
        readonly agentId: string;
      }) =>
        | { readonly stoppedAgentIds: string[] }
        | Promise<{ readonly stoppedAgentIds: string[] }>)
    | null,
}));
// Unscoped binding (`hostId: null`); a named resolution off it still reaches
// any host. Stabilized to one object per test, matching a real binding's
// reference stability across renders.
const bindingRef = vi.hoisted(() => ({
  value: null as TestHostBinding | null,
}));
type ApprovalPlacement =
  | { readonly kind: "pending" }
  | { readonly kind: "own_settings" }
  | {
      readonly kind: "binding";
      readonly query: {
        readonly isError: boolean;
        readonly data: {
          readonly environment: {
            readonly environmentId: string;
            readonly ownerKind: "user" | "team";
          };
        };
      };
    };
const approvalPlacement = vi.hoisted((): { current: ApprovalPlacement } => ({
  current: { kind: "pending" },
}));
const physicalHostId = vi.hoisted((): { current: string | null } => ({
  current: null,
}));

const directoryObject = vi.hoisted(() => {
  let entries: ReadonlyArray<HostDirectoryEntry> = [];
  return {
    setEntries: (next: ReadonlyArray<HostDirectoryEntry>) => {
      entries = next;
    },
    directory: {
      findById: (hostId: string): HostDirectoryEntry | null =>
        entries.find((entry) => entry.hostId === hostId) ?? null,
      getEntries: (): ReadonlyArray<HostDirectoryEntry> => entries,
      getSnapshot: () => ({
        entries,
        localHostId: null,
        selectedHostId: null,
        effectiveHostId: null,
        servingHostId: null,
        servedByCloud: false,
        initialListingSettled: true,
      }),
      subscribe: () => () => undefined,
    },
  };
});

function requireGlobalClient(): HostClient<HostRpcRegistry> {
  if (globalClientRef.value === null) {
    throw new Error("test global client not configured");
  }
  return globalClientRef.value;
}

function requireBinding(): TestHostBinding {
  if (bindingRef.value === null) {
    throw new Error("test binding not configured");
  }
  return bindingRef.value;
}

function requireDirectory() {
  return directoryObject.directory;
}

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: requireGlobalClient,
  useHostRuntimeClient: requireGlobalClient,
  useHostBinding: requireBinding,
  useHostDirectory: requireDirectory,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: requireGlobalClient,
  useHostRuntimeClient: requireGlobalClient,
  useHostBinding: requireBinding,
  useHostDirectory: requireDirectory,
}));
vi.mock("@/hooks/environment/use-environment-host-read-query", () => ({
  useEnvironmentHostReadQuery: () => approvalPlacement.current,
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => physicalHostId.current,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({ canExecute: true }),
}));

import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  disposeManagedCommandChatSessions,
  installManagedCommandChatSession,
} from "@/stores/managed-commands/test-support/managed-command-chat-session";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  CourierSkinContext,
  CourierWorkingContext,
} from "@/components/courier/courier-skin-context";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { setWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { ChatDockCompactStrip } from "@/components/chat/chat-dock-compact-strip";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { hostQueryKeys } from "@/lib/query-keys";
import type {
  AgentRow,
  AgentStopControls,
} from "@/hooks/agent/use-agent-stop-controls";
import {
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import type { ChatStopConfirmationTarget } from "@/stores/chats/chat-turn-lifecycle";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const CHAT_ID = "chat-1";

const DEFAULT_HOST: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "default-host",
  websocketUrl: "ws://127.0.0.1:59997/stream",
};
const TAB_HOST: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "tab-host",
  websocketUrl: "ws://127.0.0.1:59998/stream",
};
const REMOTE_HOST: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "remote-host",
  websocketUrl: "ws://127.0.0.1:59999/stream",
};

const EMPTY_RESTORE: ChatRestoreContextValue = {
  accessRole: "owner",
  activeHostId: TAB_HOST.hostId,
  activeTurnStatus: null,
  localSnapshotsClearedAt: null,
  restore: null,
  restoreActionPending: false,
  restoreCheckpoint: () => null,
  accumulatedFileChanges: [],
  undeliveredChangeCount: 0,
  accumulatedSetComplete: true,
  revertFileChanges: () => null,
};

let epicHandle: OpenedStoreForTest;

function agentRow(id: string, title: string): AgentRow {
  return {
    id,
    title,
    activity: "turn",
    hostId: TAB_HOST.hostId,
  };
}

function stopTarget(
  turnId: string | null,
  revision: number,
  connectionEpoch: number,
): ChatStopConfirmationTarget {
  return { turnId, revision, connectionEpoch };
}

function withStopConfirmationTarget(
  props: ChatLowerInteractionSurfacesProps,
  getStopConfirmationTarget: () => ChatStopConfirmationTarget,
): ChatLowerInteractionSurfacesProps {
  return {
    ...props,
    turn: { ...props.turn, getStopConfirmationTarget },
  };
}

function buildGlobalClient(): HostClient<HostRpcRegistry> {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "agent-stop-request",
    handlers: {
      "agent.stop": (request) =>
        stopHandlerRef.override !== null
          ? stopHandlerRef.override(request)
          : { stoppedAgentIds: [request.agentId] },
    },
  });
  messengerRef.value = messenger;
  const entries = [DEFAULT_HOST, TAB_HOST, REMOTE_HOST];
  directoryObject.setEntries(entries);
  const findHostById = (requestedHostId: string): HostDirectoryEntry | null =>
    entries.find((entry) => entry.hostId === requestedHostId) ?? null;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    messenger,
    findHostById,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(DEFAULT_HOST);
}

function surfacesProps(
  onStopTurn: () => string | null,
): ChatLowerInteractionSurfacesProps {
  return {
    epicId: EPIC_ID,
    viewTabId: TAB_ID,
    chatId: CHAT_ID,
    hostId: TAB_HOST.hostId,
    runtime: { snapshotLoaded: true },
    access: {
      isViewer: false,
      sandboxesReadOnly: false,
      isCopy: false,
      canAct: true,
      readOnlyNotice: null,
      messageInput: true,
      accessPending: false,
      onRetryAccess: undefined,
    },
    turn: {
      activeTurnStatus: null,
      steerCapable: false,
      steerProtocolSupported: true,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      // Composer-only under the new contract; Stop no longer reads this.
      getActiveTurnForSteer: () => null,
      getStopConfirmationTarget: () => stopTarget(null, 0, 0),
      stopDisabled: false,
      onStopTurn,
    },
    interview: {
      pending: null,
      isBusy: false,
      unanswerable: [],
      unanswerableBusy: false,
      onAnswer: () => null,
      onSkip: () => null,
      highlightedBlockId: null,
    },
    approvals: {
      pendingFileEditApprovals: [],
      pendingApprovals: [],
      onFileEditDecision: () => undefined,
      onApprovalDecision: () => undefined,
      highlightedApprovalId: null,
      ruleDraftWorkspace: { remote: null, branch: null },
      onOpenSettings: () => undefined,
    },
    queue: {
      editingItem: null,
      editingItemId: null,
      editChangesWorkspace: false,
      editFoldersBlocked: false,
      value: { status: "idle", items: [] },
      onEdit: () => undefined,
      onCancel: () => undefined,
      onAbortSteer: () => undefined,
      onCancelEdit: () => undefined,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: () => undefined,
      onLegacyResume: null,
      onSteerNow: () => undefined,
    },
    composer: {
      sessionSettingsSeed: null,
      supplyFiles: () => null,
      fallbackSettingsSeed: null,
      nodeId: CHAT_ID,
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: true,
      currentEpicId: EPIC_ID,
      onSubmitMessage: () => false,
      onSideChat: () => false,
      onSettingsChange: null,
      workspaceControls: (
        <ChatDockCompactStrip
          workerSections={[]}
          join="composer"
          snapshotLoaded
          onSettled={() => undefined}
        />
      ),
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: () => undefined,
      onContinueOnTeamHosts: () => undefined,
    },
    todo: null,
    codexGoal: null,
    restoreContext: EMPTY_RESTORE,
    backgroundItems: [] as ReadonlyArray<BackgroundItem>,
    providerFallback: NO_PROVIDER_FALLBACK,
    backgroundStopPendingTaskIds: new Set(),
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: () => undefined,
    subagentView: null,
  };
}

function approval(): ChatApprovalState {
  return {
    approvalId: "approval-1",
    toolName: "bash",
    description: "Run a shell command",
    input: { command: "git push --force" },
    requestedAt: 1,
    reason: {
      rule: "Force push",
      text: "auto: no judge configured",
      tier: "soft",
    },
    reviewing: null,
    kind: "tool",
    planId: null,
    actions: [],
  };
}

function tile(
  props: ChatLowerInteractionSurfacesProps,
  queryClient: QueryClient,
): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={epicHandle}>
        <TabHostProvider hostId={TAB_HOST.hostId}>
          <TooltipProvider delayDuration={0}>
            <ChatLowerInteractionSurfaces {...props} />
          </TooltipProvider>
        </TabHostProvider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

function openStopChildrenDialog(): Promise<HTMLElement> {
  fireEvent.click(screen.getByTestId("composer-stop-trigger"));
  return screen.findByTestId("stop-children-dialog");
}

beforeEach(() => {
  installManagedCommandChatSession({
    hostId: TAB_HOST.hostId,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
  });
  epicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Epic 1" } },
    openTabOrder: [TAB_ID],
    activeTabId: TAB_ID,
  });
  agentStopControlsMock = {
    self: agentRow(CHAT_ID, "This chat"),
    descendants: [agentRow("child-1", "Child one")],
  };
  const client = buildGlobalClient();
  globalClientRef.value = client;
  bindingRef.value = { hostId: null, hostClient: client, directory: null };
  approvalPlacement.current = { kind: "pending" };
  physicalHostId.current = null;
});

afterEach(() => {
  cleanup();
  disposeManagedCommandChatSessions();
  epicHandle.dispose();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  agentStopControlsMock = { self: null, descendants: [] };
  useRealStopButton.current = false;
  viewportMock.phone = false;
  globalClientRef.value = null;
  messengerRef.value = null;
  stopHandlerRef.override = null;
  bindingRef.value = null;
  directoryObject.setEntries([]);
  approvalPlacement.current = { kind: "pending" };
  physicalHostId.current = null;
});

describe("composer cascade-stop dialog host routing", () => {
  it("shows live sub-agents and falls back to those present when Stop was pressed", async () => {
    render(
      tile(
        surfacesProps(() => null),
        new QueryClient(),
      ),
    );
    const self = agentStopControlsMock.self;
    changeAgentStopControls({
      self,
      descendants: [agentRow("child-2", "Child two")],
    });
    const dialog = within(await openStopChildrenDialog());
    expect(dialog.getByRole("listitem").textContent).toBe("Child two");

    changeAgentStopControls({
      self,
      descendants: [agentRow("child-3", "Child three")],
    });
    expect(dialog.getByRole("listitem").textContent).toBe("Child three");

    changeAgentStopControls({ self, descendants: [] });
    expect(dialog.getByRole("heading").textContent).toBe(
      "Also stop 1 sub-agent?",
    );
    expect(dialog.getByRole("listitem").textContent).toBe("Child two");
  });

  it("sends Stop all's agent.stop to the tab's own host, not the app-wide effective host", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    render(
      tile(
        surfacesProps(() => null),
        queryClient,
      ),
    );

    const dialog = await openStopChildrenDialog();
    expectScrollableDialogLayout(dialog);
    fireEvent.click(within(dialog).getByTestId("stop-children-stop-all"));

    await waitFor(() => {
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .map((mutation) => mutation.state.error),
      ).toEqual([null]);
      expect(messengerRef.value?.calls).toHaveLength(1);
    });
    const call = messengerRef.value?.calls[0];
    expect(call?.method).toBe("agent.stop");
    const request = stopAgentRequestSchema.parse(call?.params);
    expect(request.epicId).toBe(EPIC_ID);
    expect(request.agentId).toBe(CHAT_ID);
    expect(request.cascade).toBe(true);
    expect(call?.authority.endpoint).toEqual({
      hostId: TAB_HOST.hostId,
      websocketUrl: TAB_HOST.websocketUrl,
    });
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: hostQueryKeys.methodScope(TAB_HOST.hostId, "agent.list"),
      });
    });
  });

  it("stops only this agent's turn locally, with no agent.stop RPC at all", async () => {
    const onStopTurn = vi.fn((): string | null => null);
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    render(tile(surfacesProps(onStopTurn), queryClient));

    const dialog = await openStopChildrenDialog();
    fireEvent.click(within(dialog).getByTestId("stop-children-only-this"));

    expect(onStopTurn).toHaveBeenCalledTimes(1);
    expect(messengerRef.value?.calls).toHaveLength(0);
  });
});

describe("approval settings links from the chat tile", () => {
  it("opens Permissions without a Judge target for a remote Team host", () => {
    const onOpenSettings =
      vi.fn<ChatLowerInteractionSurfacesProps["approvals"]["onOpenSettings"]>();
    approvalPlacement.current = {
      kind: "binding",
      query: {
        isError: false,
        data: {
          environment: { environmentId: "team-env", ownerKind: "team" },
        },
      },
    };
    const props = surfacesProps(() => null);
    render(
      tile(
        {
          ...props,
          approvals: {
            ...props.approvals,
            pendingApprovals: [approval()],
            onOpenSettings,
          },
        },
        new QueryClient(),
      ),
    );

    expect(screen.getByText("Open Permissions")).not.toBeNull();
    expect(screen.queryByText("Fix in Permissions ▸ Judge")).toBeNull();
    expect(screen.queryByTestId("approval-allow-from-now-on")).toBeNull();
    expect(screen.getByRole("button", { name: "Approve" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Deny" })).not.toBeNull();
    fireEvent.click(screen.getByText("Open Permissions"));
    expect(onOpenSettings).toHaveBeenCalledWith({
      section: "permissions",
      tab: null,
      draft: null,
      resetToGeneral: false,
    });
  });

  it("keeps the Judge link for a Local approval on the physical computer", () => {
    physicalHostId.current = TAB_HOST.hostId;
    approvalPlacement.current = { kind: "own_settings" };
    const onOpenSettings =
      vi.fn<ChatLowerInteractionSurfacesProps["approvals"]["onOpenSettings"]>();
    const props = surfacesProps(() => null);
    render(
      tile(
        {
          ...props,
          approvals: {
            ...props.approvals,
            pendingApprovals: [approval()],
            onOpenSettings,
          },
        },
        new QueryClient(),
      ),
    );

    fireEvent.click(screen.getByText("Fix in Permissions ▸ Judge"));
    expect(onOpenSettings).toHaveBeenCalledWith({
      section: "permissions",
      tab: "judge",
      draft: null,
      resetToGeneral: false,
    });
  });
});

/**
 * The phone layout puts Stop beside Send at 32px each, so a tap meant for
 * Queue lands on Stop and kills the turn. Everything below turns on the
 * LAYOUT and nothing else: `descendants` is emptied so the cascade dialog -
 * which is already its own confirmation - cannot be what is being observed.
 */
describe("stop confirmation on a phone layout", () => {
  const PHONE_TURN_ID = "turn-phone-1";

  beforeEach(() => {
    agentStopControlsMock = {
      self: agentRow(CHAT_ID, "This chat"),
      descendants: [],
    };
  });

  function phoneProps(
    onStopTurn: () => string | null,
    getStopConfirmationTarget: () => ChatStopConfirmationTarget,
  ): ChatLowerInteractionSurfacesProps {
    return withStopConfirmationTarget(
      surfacesProps(onStopTurn),
      getStopConfirmationTarget,
    );
  }

  // Stop is enabled as soon as the host starts activating a turn, before that
  // turn's ID has arrived - `activeTurnStatus` is "running" while the target
  // still carries a null `turnId`.
  function phonePropsBeforeTurnActivates(
    onStopTurn: () => string | null,
    getStopConfirmationTarget: () => ChatStopConfirmationTarget,
  ): ChatLowerInteractionSurfacesProps {
    const base = phoneProps(onStopTurn, getStopConfirmationTarget);
    return { ...base, turn: { ...base.turn, activeTurnStatus: "running" } };
  }

  function renderTile(
    onStopTurn: () => string | null,
    getStopConfirmationTarget: () => ChatStopConfirmationTarget,
  ): void {
    render(
      tile(
        phoneProps(onStopTurn, getStopConfirmationTarget),
        new QueryClient({ defaultOptions: { mutations: { retry: false } } }),
      ),
    );
  }

  it("asks before stopping, and does not stop while the dialog is open", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    // A non-zero revision/connectionEpoch: this is the "stable target still
    // confirms" case - the guard must compare VALUES, not fall through just
    // because every field happens to be its zero default.
    renderTile(onStopTurn, () => stopTarget(PHONE_TURN_ID, 4, 2));

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));

    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(within(dialog).getByText("Stop this turn?")).not.toBeNull();
    // The whole point: raising the dialog must not have stopped anything.
    expect(onStopTurn).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(onStopTurn).toHaveBeenCalledTimes(1);
  });

  it("leaves the turn running when the confirmation is cancelled", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    renderTile(onStopTurn, () => stopTarget(PHONE_TURN_ID, 0, 0));

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(within(dialog).getByTestId("confirm-cancel"));

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(onStopTurn).not.toHaveBeenCalled();
  });

  it("opens and stops once when Stop is enabled before the turn's ID has materialized", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    render(
      tile(
        phonePropsBeforeTurnActivates(onStopTurn, () => stopTarget(null, 0, 0)),
        new QueryClient({ defaultOptions: { mutations: { retry: false } } }),
      ),
    );

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(onStopTurn).toHaveBeenCalledTimes(1);
  });

  it("does not stop when the turn's ID materializes to something else before confirming", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    const live: { value: ChatStopConfirmationTarget } = {
      value: stopTarget(null, 0, 0),
    };
    render(
      tile(
        phonePropsBeforeTurnActivates(onStopTurn, () => live.value),
        new QueryClient({ defaultOptions: { mutations: { retry: false } } }),
      ),
    );

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    live.value = stopTarget(PHONE_TURN_ID, 1, 0);
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(onStopTurn).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });

  it("does not stop the turn when a different turn became active while the confirmation was open", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    // A mutable box read through the SAME getter reference every call - this
    // is how the live lifecycle target actually drifts under a dialog that
    // is already mounted, with no rerender in between.
    const live: { value: ChatStopConfirmationTarget } = {
      value: stopTarget("turn-A", 0, 0),
    };
    renderTile(onStopTurn, () => live.value);

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    live.value = stopTarget("turn-B", 1, 0);
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(onStopTurn).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });

  it("does not stop the turn when it already ended while the confirmation was open", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    const live: { value: ChatStopConfirmationTarget } = {
      value: stopTarget("turn-A", 0, 0),
    };
    renderTile(onStopTurn, () => live.value);

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    live.value = stopTarget(null, 1, 0);
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(onStopTurn).not.toHaveBeenCalled();
  });

  it("does not stop when the turn cycles null -> a real turn -> null again while the confirmation is open", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    const live: { value: ChatStopConfirmationTarget } = {
      value: stopTarget(null, 0, 0),
    };
    render(
      tile(
        phonePropsBeforeTurnActivates(onStopTurn, () => live.value),
        new QueryClient({ defaultOptions: { mutations: { retry: false } } }),
      ),
    );

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    // A whole turn starts and finishes while this dialog sits open, with no
    // rerender - the turnId ends up back at null, matching what was
    // captured, but the lifecycle revision moved on both times. Comparing
    // turnId alone (the ABA case) would wrongly treat this as the same
    // activation that was confirmed.
    live.value = stopTarget("turn-A", 1, 0);
    live.value = stopTarget(null, 2, 0);
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(onStopTurn).not.toHaveBeenCalled();
  });

  it("does not stop when Stop toggles enabled/disabled/enabled while the turn never gets an ID", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    const live: { value: ChatStopConfirmationTarget } = {
      value: stopTarget(null, 0, 0),
    };
    render(
      tile(
        phonePropsBeforeTurnActivates(onStopTurn, () => live.value),
        new QueryClient({ defaultOptions: { mutations: { retry: false } } }),
      ),
    );

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    // `turnInProgress` flips true -> false -> true with the turn ID staying
    // null throughout (two aborted activations, neither ever assigned an
    // ID) - the lifecycle revision still advances on each flip.
    live.value = stopTarget(null, 1, 0);
    live.value = stopTarget(null, 2, 0);
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(onStopTurn).not.toHaveBeenCalled();
  });

  it("does not stop when the connection reconnects while the confirmation is open", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    const live: { value: ChatStopConfirmationTarget } = {
      value: stopTarget(PHONE_TURN_ID, 0, 0),
    };
    renderTile(onStopTurn, () => live.value);

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    // Same turn, same lifecycle revision, but the session reconnected under
    // it - `connectionEpoch` alone must be enough to invalidate.
    live.value = stopTarget(PHONE_TURN_ID, 0, 1);
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(onStopTurn).not.toHaveBeenCalled();
  });

  it("does not stop when the target getter itself is replaced while the confirmation is open", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    const client = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const view = render(
      tile(
        phoneProps(onStopTurn, () => stopTarget(PHONE_TURN_ID, 0, 0)),
        client,
      ),
    );

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    // A different callback identity, even one returning identical values -
    // this is what a session-store replacement (e.g. a reconnect that
    // rebuilds the store handle) looks like from the component's side.
    view.rerender(
      tile(
        phoneProps(onStopTurn, () => stopTarget(PHONE_TURN_ID, 0, 0)),
        client,
      ),
    );
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(onStopTurn).not.toHaveBeenCalled();
  });

  it("hands over to the cascade prompt when a sub-agent starts while it is open", async () => {
    viewportMock.phone = true;
    const onStopTurn = vi.fn((): string | null => null);
    const client = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const props = phoneProps(onStopTurn, () => stopTarget(PHONE_TURN_ID, 0, 0));
    render(tile(props, client));

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");

    changeAgentStopControls({
      self: agentRow(CHAT_ID, "This chat"),
      descendants: [agentRow("child-1", "Child one")],
    });
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    // Confirming must not stop only this turn behind the sub-agent's back.
    expect(onStopTurn).not.toHaveBeenCalled();
    const cascade = within(await screen.findByTestId("stop-children-dialog"));
    expect(cascade.getByRole("listitem").textContent).toBe("Child one");

    changeAgentStopControls({
      self: agentStopControlsMock.self,
      descendants: [],
    });
    expect(cascade.getByRole("heading").textContent).toBe(
      "Also stop 1 sub-agent?",
    );
    expect(cascade.getByRole("listitem").textContent).toBe("Child one");
  });

  it("stops immediately on a desktop layout, with no confirmation at all", () => {
    viewportMock.phone = false;
    const onStopTurn = vi.fn((): string | null => null);
    renderTile(onStopTurn, () => stopTarget(PHONE_TURN_ID, 0, 0));

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));

    expect(onStopTurn).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
  });
});

/**
 * Both stop dialogs stay bound to the lifecycle target they were raised for.
 * Raising either one captures the live target at that moment, and every
 * action inside it - confirming, or handing off from the phone dialog to the
 * cascade dialog - must refuse to proceed once that target is no longer the
 * live one, whether the dialog was opened directly or reached by handoff.
 */
describe("cascade stop confirmation stays scoped to the captured turn", () => {
  const TURN_A = "turn-A";
  const TURN_B = "turn-B";

  it.each([
    ["Stop all", "stop-children-stop-all"],
    ["Only this agent", "stop-children-only-this"],
  ] as const)(
    "opened directly: %s does nothing once a different turn is live",
    async (_label, testId) => {
      const onStopTurn = vi.fn((): string | null => null);
      const live: { value: ChatStopConfirmationTarget } = {
        value: stopTarget(TURN_A, 0, 0),
      };
      const queryClient = new QueryClient({
        defaultOptions: { mutations: { retry: false } },
      });
      render(
        tile(
          withStopConfirmationTarget(
            surfacesProps(onStopTurn),
            () => live.value,
          ),
          queryClient,
        ),
      );

      const dialog = await openStopChildrenDialog();
      live.value = stopTarget(TURN_B, 1, 0);
      fireEvent.click(within(dialog).getByTestId(testId));

      expect(onStopTurn).not.toHaveBeenCalled();
      // Checked synchronously, right after the click: mutation creation is
      // synchronous, so this proves `agentStop.mutate` was never called at
      // all, rather than merely that its request hasn't reached the
      // messenger yet.
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
      expect(messengerRef.value?.calls).toHaveLength(0);
    },
  );

  it.each([
    ["Stop all", "stop-children-stop-all"],
    ["Only this agent", "stop-children-only-this"],
  ] as const)(
    "transferred from the phone dialog: %s does nothing once a different turn is live",
    async (_label, testId) => {
      viewportMock.phone = true;
      agentStopControlsMock = {
        self: agentRow(CHAT_ID, "This chat"),
        descendants: [],
      };
      const onStopTurn = vi.fn((): string | null => null);
      const live: { value: ChatStopConfirmationTarget } = {
        value: stopTarget(TURN_A, 0, 0),
      };
      const queryClient = new QueryClient({
        defaultOptions: { mutations: { retry: false } },
      });
      const props = withStopConfirmationTarget(
        surfacesProps(onStopTurn),
        () => live.value,
      );
      render(tile(props, queryClient));

      fireEvent.click(screen.getByTestId("composer-stop-trigger"));
      const phoneDialog = await screen.findByTestId(
        "confirm-destructive-dialog",
      );

      // A sub-agent starts while the phone dialog is open, and the target is
      // still TURN_A at the moment of confirm - the handoff itself must
      // carry the captured target (not re-read a fresh one) into the cascade
      // dialog that replaces it.
      changeAgentStopControls({
        self: agentRow(CHAT_ID, "This chat"),
        descendants: [agentRow("child-1", "Child one")],
      });
      fireEvent.click(within(phoneDialog).getByTestId("confirm-action"));

      const cascadeDialog = await screen.findByTestId("stop-children-dialog");
      live.value = stopTarget(TURN_B, 1, 0);
      fireEvent.click(within(cascadeDialog).getByTestId(testId));

      expect(onStopTurn).not.toHaveBeenCalled();
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
      expect(messengerRef.value?.calls).toHaveLength(0);
    },
  );

  it("refuses a stale phone confirmation once sub-agents have appeared and the turn has moved on", async () => {
    viewportMock.phone = true;
    agentStopControlsMock = {
      self: agentRow(CHAT_ID, "This chat"),
      descendants: [],
    };
    const onStopTurn = vi.fn((): string | null => null);
    const live: { value: ChatStopConfirmationTarget } = {
      value: stopTarget(TURN_A, 0, 0),
    };
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const props = withStopConfirmationTarget(
      surfacesProps(onStopTurn),
      () => live.value,
    );
    render(tile(props, queryClient));

    fireEvent.click(screen.getByTestId("composer-stop-trigger"));
    const phoneDialog = await screen.findByTestId("confirm-destructive-dialog");

    changeAgentStopControls({
      self: agentRow(CHAT_ID, "This chat"),
      descendants: [agentRow("child-1", "Child one")],
    });

    // The turn moves on to TURN_B before the user ever confirms - the stale
    // phone dialog is still showing, on the same getter, with no rerender.
    live.value = stopTarget(TURN_B, 1, 0);
    fireEvent.click(within(phoneDialog).getByTestId("confirm-action"));

    expect(onStopTurn).not.toHaveBeenCalled();
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(messengerRef.value?.calls).toHaveLength(0);
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(screen.queryByTestId("stop-children-dialog")).toBeNull();
  });
});

/**
 * A bot's working line and chips list the workers the task holds under the
 * bot and under its threads, read from the task's own chats and the activity
 * plane: a thread of the bot is not a worker, a worker under that thread is.
 * Everything below the line still gets every descendant.
 */
describe("a bot's working line counts its workers, not its threads", () => {
  function seedTask(): void {
    const chats = [
      chatProjection(CHAT_ID, { chatKind: "bot", hostId: TAB_HOST.hostId }),
      chatProjection("thread-1", {
        chatKind: "thread",
        threadOf: CHAT_ID,
        hostId: TAB_HOST.hostId,
        title: "Release thread",
      }),
      chatProjection("worker-1", {
        chatKind: "agent",
        parentId: "thread-1",
        hostId: TAB_HOST.hostId,
        title: "Build worker",
      }),
    ];
    epicHandle.store.setState({
      chats: {
        allIds: chats.map((chat) => chat.id),
        byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      },
    });
  }

  function working(...ids: ReadonlyArray<string>): void {
    act(() => {
      __setAgentActivityStateForTests(
        { [EPIC_ID]: { working: [...ids], turn: [...ids] } },
        "local",
        "connected",
      );
    });
  }

  function renderLine(input: {
    readonly turn: boolean;
    readonly skin: boolean;
    readonly chatId: string;
    readonly approvals: boolean;
  }): void {
    const props = surfacesProps(() => null);
    render(
      <CourierSkinContext value={input.skin}>
        <CourierWorkingContext value={input.turn}>
          {tile(
            {
              ...props,
              chatId: input.chatId,
              approvals: {
                ...props.approvals,
                pendingApprovals: input.approvals ? [approval()] : [],
              },
            },
            new QueryClient(),
          )}
        </CourierWorkingContext>
      </CourierSkinContext>,
    );
  }

  const line = {
    turn: false,
    skin: true,
    chatId: CHAT_ID,
    approvals: false,
  };

  beforeEach(() => {
    seedTask();
    agentStopControlsMock = {
      self: agentRow(CHAT_ID, "This chat"),
      descendants: [],
    };
  });

  afterEach(() => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, null);
    act(() => {
      __setAgentActivityStateForTests({}, "local", "connected");
      useAppLocalNotificationsStore.setState(
        useAppLocalNotificationsStore.getInitialState(),
        true,
      );
    });
  });

  it("draws no workers chip for a bot whose only active chat is a thread, and no line once its turn ends", () => {
    working("thread-1");
    renderLine({ ...line, turn: true });

    expect(screen.getByTestId("courier-working-status")).not.toBeNull();
    expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
    cleanup();

    renderLine(line);

    expect(screen.queryByTestId("courier-working-status")).toBeNull();
    expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
  });

  it("counts and lists only the worker under an active thread, and waits on it once the bot's turn has ended", () => {
    working("worker-1");
    renderLine(line);

    const chip = screen.getByRole("button", { name: "Workers, 1 working" });
    expect(chip.textContent).toBe("1");
    expect(screen.getByTestId("courier-working-status").textContent).toBe(
      "Waiting on workers",
    );
    fireEvent.click(chip);
    const list = screen.getByRole("group", { name: "Workers working" });
    expect(within(list).getByText("Build worker")).not.toBeNull();
    expect(within(list).queryByText("Release thread")).toBeNull();
  });

  it("shows the row for a bot with only a failed worker: the failed chip, and no line text", () => {
    act(() => {
      const local = useAppLocalNotificationsStore.getState();
      local.activateIdentity("viewer");
      local.upsert({
        id: "worker-failure",
        originHostId: TAB_HOST.hostId,
        updatedAt: 10,
        readAt: null,
        kind: "stream.transport.error",
        sourceRef: null,
        payload: { kind: "chat", epicId: EPIC_ID, chatId: "worker-1" },
        message: "The connection to the chat dropped",
        detail: null,
      });
    });
    renderLine(line);

    expect(screen.getByRole("button", { name: "1 failed" })).not.toBeNull();
    expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
    expect(screen.queryByTestId("courier-working-status")).toBeNull();
  });

  it("keeps drawing the working line and workers chip for a bot's chat in Detailed view (skin off)", () => {
    working("worker-1");
    renderLine({ ...line, skin: false });

    expect(screen.getByTestId("courier-working-status").textContent).toBe(
      "Waiting on workers",
    );
    expect(screen.getByTestId("courier-workers-chip").textContent).toBe("1");
  });

  it("lists no workers in a worker's own chat, so a worker's chat with nothing running draws no line", () => {
    working("worker-1");
    agentStopControlsMock = {
      self: agentRow("worker-1", "Build worker"),
      descendants: [],
    };
    renderLine({ ...line, chatId: "worker-1" });

    expect(screen.queryByTestId("courier-working-status")).toBeNull();
    expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
  });

  it("hides the status text while keeping the workers chip when an approval waits on the person, and draws no line with no workers", () => {
    working("worker-1");
    renderLine({ ...line, turn: true, approvals: true });

    expect(screen.queryByTestId("courier-working-status")).toBeNull();
    expect(screen.getByTestId("courier-workers-chip").textContent).toBe("1");
    cleanup();

    working();
    renderLine({ ...line, turn: true, approvals: true });

    expect(screen.queryByTestId("courier-working-status")).toBeNull();
    expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
  });

  function seedTree(
    chats: ReadonlyArray<ChatProjection>,
    childrenByParent: Readonly<Record<string, readonly string[]>>,
  ): void {
    epicHandle.store.setState({
      chats: {
        allIds: chats.map((chat) => chat.id),
        byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      },
      tree: {
        rootIds: [CHAT_ID],
        childrenByParent: { ...childrenByParent },
        nodeById: Object.fromEntries(
          chats.map((chat) => [
            chat.id,
            {
              id: chat.id,
              parentId: chat.parentId,
              title: chat.title,
              type: "chat" as const,
              status: null,
              createdAt: chat.createdAt,
              updatedAt: chat.updatedAt,
            },
          ]),
        ),
      },
    });
  }

  it("gives a viewer no Stop on a worker counted only through a thread, and keeps the Stop a direct worker always had, on its record's host", () => {
    const chats = [
      chatProjection(CHAT_ID, { chatKind: "bot", hostId: TAB_HOST.hostId }),
      // Linked to the bot by `threadOf` alone.
      chatProjection("thread-only", {
        chatKind: "thread",
        threadOf: CHAT_ID,
        parentId: null,
        hostId: TAB_HOST.hostId,
      }),
      chatProjection("via-thread", {
        chatKind: "agent",
        parentId: "thread-only",
        hostId: "other-host",
        title: "Through the thread",
      }),
      chatProjection("direct", {
        chatKind: "agent",
        parentId: CHAT_ID,
        hostId: "other-host",
        title: "Direct worker",
      }),
    ];
    seedTree(chats, {
      [CHAT_ID]: ["direct"],
      "thread-only": ["via-thread"],
    });
    // The chat's own working descendants, by parent: the thread's worker is
    // not one.
    agentStopControlsMock = {
      self: agentRow(CHAT_ID, "This chat"),
      descendants: [
        { ...agentRow("direct", "Direct worker"), hostId: "other-host" },
      ],
    };
    working("via-thread", "direct");
    const props = surfacesProps(() => null);
    render(
      <CourierSkinContext value>
        <CourierWorkingContext value={false}>
          {tile(
            {
              ...props,
              access: { ...props.access, isViewer: true, canAct: false },
            },
            new QueryClient(),
          )}
        </CourierWorkingContext>
      </CourierSkinContext>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Workers, 2 working" }));

    const rows = screen.getAllByTestId("courier-worker-row");
    expect(rows).toHaveLength(2);
    const stopsOf = (row: HTMLElement): ReadonlyArray<string> =>
      within(row)
        .queryAllByTestId("worker-row-stop")
        .map(
          (stop) => `${stop.dataset.agent ?? ""}@${stop.dataset.host ?? ""}`,
        );
    const byName = (name: string): HTMLElement => {
      const found = rows.find((row) => within(row).queryByText(name) !== null);
      if (found === undefined) throw new Error(`no row ${name}`);
      return found;
    };
    expect(stopsOf(byName("Through the thread"))).toEqual([]);
    expect(stopsOf(byName("Direct worker"))).toEqual(["direct@other-host"]);
  });

  it("Workers list Stop all (Detailed and Focus) sends the exact same agent.stop request as the Workers row's Stop all", async () => {
    useRealStopButton.current = true;
    const recordStopFor = async (input: {
      readonly chatKind: "bot" | "agent";
      readonly skin: boolean;
    }): Promise<{
      readonly method: string;
      readonly epicId: string;
      readonly agentId: string;
      readonly cascade: boolean;
      readonly hostId: string;
    }> => {
      const client = buildGlobalClient();
      globalClientRef.value = client;
      bindingRef.value = { hostId: null, hostClient: client, directory: null };
      seedTree(
        [
          chatProjection(CHAT_ID, {
            chatKind: input.chatKind,
            hostId: TAB_HOST.hostId,
            ownedByViewer: true,
          }),
          chatProjection("w1", {
            chatKind: "agent",
            parentId: CHAT_ID,
            hostId: TAB_HOST.hostId,
            ownedByViewer: true,
            title: "Worker one",
          }),
        ],
        { [CHAT_ID]: ["w1"] },
      );
      agentStopControlsMock = {
        self: agentRow(CHAT_ID, "This chat"),
        descendants: [agentRow("w1", "Worker one")],
      };
      working("w1");
      render(
        <CourierSkinContext value={input.skin}>
          <CourierWorkingContext value>
            {tile(
              surfacesProps(() => null),
              new QueryClient({
                defaultOptions: { mutations: { retry: false } },
              }),
            )}
          </CourierWorkingContext>
        </CourierSkinContext>,
      );

      if (input.chatKind === "bot") {
        fireEvent.click(screen.getByTestId("courier-workers-chip"));
        fireEvent.click(screen.getByTestId("courier-workers-stop-all"));
      } else {
        expect(screen.getByTestId("active-agents-panel")).not.toBeNull();
        fireEvent.click(screen.getByTestId("agent-stop-all"));
      }

      await waitFor(() => {
        expect(messengerRef.value?.calls).toHaveLength(1);
      });
      const call = messengerRef.value?.calls[0];
      if (call === undefined) throw new Error("expected one agent.stop call");
      const request = stopAgentRequestSchema.parse(call.params);
      cleanup();
      setWorkerListOpen(EPIC_ID, CHAT_ID, null);
      return {
        method: call.method,
        epicId: request.epicId,
        agentId: request.agentId,
        cascade: request.cascade,
        hostId: call.authority.endpoint.hostId,
      };
    };

    const detailedBot = await recordStopFor({ chatKind: "bot", skin: false });
    const focusBot = await recordStopFor({ chatKind: "bot", skin: true });
    const nonBotRow = await recordStopFor({ chatKind: "agent", skin: false });

    const expected = {
      method: "agent.stop",
      epicId: EPIC_ID,
      agentId: CHAT_ID,
      cascade: true,
      hostId: TAB_HOST.hostId,
    };
    expect(detailedBot).toEqual(expected);
    expect(focusBot).toEqual(expected);
    expect(nonBotRow).toEqual(expected);
  });

  it("names and tooltips the collapsed Workers row's Stop all with this chat and its workers", async () => {
    useRealStopButton.current = true;
    const user = userEvent.setup();

    seedTree(
      [
        chatProjection(CHAT_ID, {
          chatKind: "agent",
          hostId: TAB_HOST.hostId,
          ownedByViewer: true,
        }),
        chatProjection("w1", {
          chatKind: "agent",
          parentId: CHAT_ID,
          hostId: TAB_HOST.hostId,
          ownedByViewer: true,
          title: "Worker one",
        }),
      ],
      { [CHAT_ID]: ["w1"] },
    );
    agentStopControlsMock = {
      self: agentRow(CHAT_ID, "This chat"),
      descendants: [agentRow("w1", "Worker one")],
    };
    working("w1");
    render(
      <CourierSkinContext value={false}>
        <CourierWorkingContext value>
          {tile(
            surfacesProps(() => null),
            new QueryClient({
              defaultOptions: { mutations: { retry: false } },
            }),
          )}
        </CourierWorkingContext>
      </CourierSkinContext>,
    );

    const rowStopAll = screen.getByRole("button", {
      name: "Stop all, this chat and its workers",
    });
    await user.hover(rowStopAll);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Stop this chat and its workers",
    );
  });

  it("names and tooltips a bot's Workers list Stop all with this bot and its workers", async () => {
    useRealStopButton.current = true;
    const user = userEvent.setup();

    seedTree(
      [
        chatProjection(CHAT_ID, {
          chatKind: "bot",
          hostId: TAB_HOST.hostId,
          ownedByViewer: true,
        }),
        chatProjection("w1", {
          chatKind: "agent",
          parentId: CHAT_ID,
          hostId: TAB_HOST.hostId,
          ownedByViewer: true,
          title: "Worker one",
        }),
      ],
      { [CHAT_ID]: ["w1"] },
    );
    working("w1");
    render(
      <CourierSkinContext value={false}>
        <CourierWorkingContext value>
          {tile(
            surfacesProps(() => null),
            new QueryClient({
              defaultOptions: { mutations: { retry: false } },
            }),
          )}
        </CourierWorkingContext>
      </CourierSkinContext>,
    );

    fireEvent.click(screen.getByTestId("courier-workers-chip"));
    const botStopAll = screen.getByRole("button", {
      name: "Stop all, this bot and its workers",
    });
    await user.hover(botStopAll);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Stop this bot and its workers",
    );
  });

  it("keeps Workers list Stop all disabled until the agent.stop request settles", async () => {
    useRealStopButton.current = true;
    seedTree(
      [
        chatProjection(CHAT_ID, {
          chatKind: "bot",
          hostId: TAB_HOST.hostId,
          ownedByViewer: true,
        }),
        chatProjection("w1", {
          chatKind: "agent",
          parentId: CHAT_ID,
          hostId: TAB_HOST.hostId,
          ownedByViewer: true,
          title: "Worker one",
        }),
      ],
      { [CHAT_ID]: ["w1"] },
    );
    working("w1");
    let resolveStop: (() => void) | null = null;
    stopHandlerRef.override = () =>
      new Promise((resolve) => {
        resolveStop = () => {
          resolve({ stoppedAgentIds: [CHAT_ID] });
        };
      });
    render(
      <CourierSkinContext value={false}>
        <CourierWorkingContext value>
          {tile(
            surfacesProps(() => null),
            new QueryClient({
              defaultOptions: { mutations: { retry: false } },
            }),
          )}
        </CourierWorkingContext>
      </CourierSkinContext>,
    );

    fireEvent.click(screen.getByTestId("courier-workers-chip"));
    const stopAll = screen.getByTestId("courier-workers-stop-all");
    fireEvent.click(stopAll);

    await waitFor(() => {
      expect(messengerRef.value?.calls).toHaveLength(1);
    });
    expect((stopAll as HTMLButtonElement).disabled).toBe(true);

    act(() => {
      resolveStop?.();
    });
    await waitFor(() => {
      expect((stopAll as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it.each([
    { skin: false, label: "Detailed view" },
    { skin: true, label: "Focus view" },
  ])(
    "keeps Workers, Failed and Stop all while dropping status text during a pending interview in $label",
    ({ skin }) => {
      seedTree(
        [
          chatProjection(CHAT_ID, {
            chatKind: "bot",
            hostId: TAB_HOST.hostId,
            ownedByViewer: true,
          }),
          chatProjection("w1", {
            chatKind: "agent",
            parentId: CHAT_ID,
            hostId: TAB_HOST.hostId,
            ownedByViewer: true,
            title: "Worker 1",
          }),
          chatProjection("w2", {
            chatKind: "agent",
            parentId: CHAT_ID,
            hostId: TAB_HOST.hostId,
            ownedByViewer: true,
            title: "Worker 2",
          }),
          chatProjection("w3", {
            chatKind: "agent",
            parentId: CHAT_ID,
            hostId: TAB_HOST.hostId,
            ownedByViewer: true,
            title: "Worker 3",
          }),
          chatProjection("w-fail", {
            chatKind: "agent",
            parentId: CHAT_ID,
            hostId: TAB_HOST.hostId,
            ownedByViewer: true,
            title: "Failed worker",
          }),
        ],
        { [CHAT_ID]: ["w1", "w2", "w3", "w-fail"] },
      );
      working("w1", "w2", "w3");
      act(() => {
        const local = useAppLocalNotificationsStore.getState();
        local.activateIdentity("viewer");
        local.upsert({
          id: "worker-failure",
          originHostId: TAB_HOST.hostId,
          updatedAt: 10,
          readAt: null,
          kind: "stream.transport.error",
          sourceRef: null,
          payload: { kind: "chat", epicId: EPIC_ID, chatId: "w-fail" },
          message: "The connection to the chat dropped",
          detail: null,
        });
      });
      const base = surfacesProps(() => null);
      const pendingInterview = {
        blockId: "interview-1",
        questions: [
          {
            questionId: "q-1",
            question: "Which next?",
            header: "Next",
            allowsCustomAnswer: true,
            multiSelect: false,
            options: [
              { label: "A", preview: null, description: "Option A" },
              { label: "B", preview: null, description: "Option B" },
            ],
          },
        ],
        assistantMessageId: null,
      };
      render(
        <CourierSkinContext value={skin}>
          <CourierWorkingContext value>
            {tile(
              {
                ...base,
                interview: { ...base.interview, pending: pendingInterview },
              },
              new QueryClient({
                defaultOptions: { mutations: { retry: false } },
              }),
            )}
          </CourierWorkingContext>
        </CourierSkinContext>,
      );

      expect(screen.queryByTestId("courier-working-status")).toBeNull();
      expect(screen.getByTestId("courier-workers-chip").textContent).toBe("3");
      expect(
        screen.getByTestId("courier-failed-workers-chip").textContent,
      ).toBe("1");
      fireEvent.click(screen.getByTestId("courier-workers-chip"));
      expect(screen.getByTestId("courier-workers-stop-all")).not.toBeNull();
      cleanup();

      // With no workers and the interview pending, no line is drawn.
      working();
      act(() => {
        useAppLocalNotificationsStore.setState(
          useAppLocalNotificationsStore.getInitialState(),
          true,
        );
      });
      render(
        <CourierSkinContext value={skin}>
          <CourierWorkingContext value>
            {tile(
              {
                ...base,
                interview: { ...base.interview, pending: pendingInterview },
              },
              new QueryClient({
                defaultOptions: { mutations: { retry: false } },
              }),
            )}
          </CourierWorkingContext>
        </CourierSkinContext>,
      );
      expect(screen.queryByTestId("courier-working-status")).toBeNull();
      expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
      expect(screen.queryByTestId("courier-failed-workers-chip")).toBeNull();
    },
  );
});
