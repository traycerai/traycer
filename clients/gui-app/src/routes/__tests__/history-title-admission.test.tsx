import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  historyViewportState,
  USER_ID,
  TEAM_HOST_ID,
  mountServingPeer,
  makeBinding,
  serverHistoryTaskLight,
  directOwnerPermission,
  historyRenameMessenger,
  stageHistoryRenameMethods,
  titleUpdateCalls,
  beginDesktopHistoryRename,
  renderHistoryPanel,
  renamePhoneHistoryRow,
  type Deferred,
  deferred,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { useAuthStore } from "@/stores/auth/auth-store";
import { registerEditableEpicSession } from "@/stores/epics/open-epic/test-support/editable-epic-session-fixture";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { openPoolWriteAdoptionFixture } from "@/stores/epics/open-epic/test-support/pool-write-adoption-fixture";
import type { HeaderTab } from "@/stores/tabs/types";
import {
  useStripTabItem,
  type StripTabItemInput,
} from "@/components/layout/tabs/use-strip-tab-item";
import {
  StripTabContextMenu,
  StripTabTitleInput,
} from "@/components/layout/tabs/strip-tab-item-parts";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  LeaderHeldContext,
  type LeaderState,
} from "@/providers/keybinding-context";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import {
  EMPTY_NOTIFICATION_INDICATOR_STATE,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  readRegisteredTaskTitleBusy,
  runDirectTaskTitleWrite,
} from "@/hooks/epic/use-write-field-busy";

const TASK_ID = "history-title-admission-task";
const IDLE_LEADER: LeaderState = {
  modHeld: false,
  altHeld: false,
  modShiftHeld: false,
  modOwnerScopeId: null,
  altOwnerScopeId: null,
  modShiftOwnerScopeId: null,
  pathname: "/",
};
const indicators: SurfaceNotificationIndicators = {
  epics: {
    [TASK_ID]: { ...EMPTY_NOTIFICATION_INDICATOR_STATE, unreadCount: 0 },
  },
  chats: {},
};
const taskTab: Extract<HeaderTab, { kind: "epic" }> = {
  kind: "epic",
  id: "history-admission-tab",
  epicId: TASK_ID,
  hostId: null,
  route: `/epics/${TASK_ID}/history-admission-tab`,
  name: TASK_ID,
  icon: null,
  canClose: true,
  canDuplicate: false,
  canOpenInNewWindow: false,
  appearance: null,
};

function tabInput(): StripTabItemInput {
  return {
    tab: taskTab,
    index: 0,
    dnd: {
      stripItemId: "tab:epic:history-admission-tab",
      index: 0,
      isDropSlot: true,
    },
    isActive: false,
    onClose: () => undefined,
    onCloseOtherTabs: () => undefined,
    canCloseOtherTabs: false,
    onDuplicateTab: () => undefined,
    onOpenInNewWindow: () => undefined,
    canOpenInNewWindow: false,
    onSplitCommand: () => undefined,
    taskPinnedState: {
      pinned: false,
      home: undefined,
      hostId: null,
      pinnedKnown: true,
    },
    isTaskPinPending: false,
    onTaskPinMenuOpen: () => undefined,
    onSetTaskPinned: () => undefined,
  };
}

function BareStrip(props: { readonly input: StripTabItemInput }) {
  const { rootRef, ...item } = useStripTabItem(props.input);
  const child = createElement(
    "div",
    { ref: rootRef, ...item.dragListeners, ...item.rootProps },
    item.rename.isEditing
      ? createElement(StripTabTitleInput, {
          item,
          tab: props.input.tab,
          className: "",
        })
      : item.displayName,
  );
  return createElement(StripTabContextMenu, {
    item,
    input: props.input,
    leadingItems: null,
    children: child,
  });
}

function DragHarness(props: { readonly children: ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor));
  return createElement(DndContext, { sensors }, props.children);
}

async function renderStrip(
  queryClient: QueryClient,
  binding: HostRuntimeBinding<HostRpcRegistry>,
): Promise<void> {
  const indicatorStore = createNotificationIndicatorsStore(indicators);
  const rootRoute = createRootRoute({
    component: () =>
      createElement(
        HostRuntimeContext.Provider,
        { value: binding },
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(
            TooltipProvider,
            null,
            createElement(
              LeaderHeldContext.Provider,
              { value: IDLE_LEADER },
              createElement(
                NotificationIndicatorsContext.Provider,
                { value: indicatorStore },
                createElement(
                  DragHarness,
                  null,
                  createElement(BareStrip, { input: tabInput() }),
                ),
              ),
            ),
          ),
        ),
      ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await act(async () => {
    render(createElement(RouterProvider, { router }));
    await router.load();
  });
}

async function beginStripRename(): Promise<HTMLInputElement> {
  const row = await screen.findByTestId(`tab-epic-${taskTab.id}`);
  fireEvent.contextMenu(row);
  fireEvent.click(await screen.findByText("Edit Title"));
  return screen.findByTestId<HTMLInputElement>(
    `tab-title-input-epic-${taskTab.id}`,
  );
}

function asInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected a History title input");
  }
  return element;
}

function submitStripRename(input: HTMLElement, title: string): void {
  fireEvent.change(input, { target: { value: title } });
  fireEvent.keyDown(input, { key: "Enter" });
}

function queryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function heldRenameMessenger(
  reply: Deferred<{ updated: true }>,
  started: Deferred<void>,
) {
  return historyRenameMessenger(
    "history-title-admission-request",
    [serverHistoryTaskLight(TASK_ID, null, directOwnerPermission())],
    [],
    () => {
      started.resolve();
      return reply.promise;
    },
  );
}

async function prepareHistory(
  client: QueryClient,
  messenger: MockHostMessenger<HostRpcRegistry>,
) {
  const binding = await makeBinding(client, messenger, TEAM_HOST_ID, undefined);
  stageHistoryRenameMethods([TEAM_HOST_ID, POOL_HOST_ID]);
  await mountServingPeer({ kind: "pool" }, [], TEAM_HOST_ID);
  return binding;
}

beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  cleanup();
  historyViewportState.isMobile = false;
  useAuthStore.getState().setSignedOut();
  __getOpenEpicRegistryForTests().disposeAll();
  vi.restoreAllMocks();
});

describe("same-renderer task title admission across History and the tab strip", () => {
  it("keeps an already-open History draft when a live strip write is accepted", async () => {
    const client = queryClient();
    const messenger = historyRenameMessenger(
      "history-title-admission-request",
      [serverHistoryTaskLight(TASK_ID, null, directOwnerPermission())],
      [],
      undefined,
    );
    const binding = await prepareHistory(client, messenger);
    const writes: EpicWriteCommandIntent[] = [];
    const dispatched = deferred<{
      readonly commandId: string;
      readonly intent: EpicWriteCommandIntent;
    }>();
    const reply = deferred<{ readonly hostId: string }>();
    const live = registerEditableEpicSession({
      epicId: TASK_ID,
      title: TASK_ID,
      userId: USER_ID,
      hostId: TEAM_HOST_ID,
      writes,
      writeCommandReply: (commandId, intent) => {
        dispatched.resolve({ commandId, intent });
        return reply.promise;
      },
    });
    renderHistoryPanel(client, binding);
    await renderStrip(client, binding);

    const historyInput = asInput(await beginDesktopHistoryRename(TASK_ID));
    fireEvent.change(historyInput, { target: { value: "History draft" } });
    expect(screen.getByRole("textbox", { name: `Rename ${TASK_ID}` })).toBe(
      historyInput,
    );
    // Keep both inline editors mounted through the blocked History submit.
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(
      () => undefined,
    );
    const stripInput = await beginStripRename();
    expect(screen.getByRole("textbox", { name: `Rename ${TASK_ID}` })).toBe(
      historyInput,
    );
    submitStripRename(stripInput, "Live accepted title");
    const liveDispatch = await dispatched.promise;
    expect(liveDispatch.intent).toMatchObject({
      kind: "update-epic-title",
      title: "Live accepted title",
    });
    await waitFor(() => {
      expect(
        live.handle.store.getState().occupiedWriteFields["epic-title"],
      ).toBe(true);
    });
    expect(readRegisteredTaskTitleBusy(TASK_ID)).toBe(true);
    fireEvent.keyDown(historyInput, { key: "Enter" });
    expect(historyInput.value).toBe("History draft");
    expect(screen.getByRole("textbox", { name: `Rename ${TASK_ID}` })).toBe(
      historyInput,
    );

    const liveResult = live.handle.store
      .getState()
      .waitForWriteCommand(liveDispatch.commandId);
    reply.resolve({ hostId: TEAM_HOST_ID });
    await act(async () => {
      await expect(liveResult).resolves.toMatchObject({
        state: "committed",
      });
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      kind: "update-epic-title",
      title: "Live accepted title",
    });
    expect(titleUpdateCalls(messenger)).toHaveLength(0);

    live.release();
  });

  it("disables desktop History Rename while a live title is occupied", async () => {
    const client = queryClient();
    const messenger = historyRenameMessenger(
      "history-title-admission-request",
      [serverHistoryTaskLight(TASK_ID, null, directOwnerPermission())],
      [],
      undefined,
    );
    const binding = await prepareHistory(client, messenger);
    const writes: EpicWriteCommandIntent[] = [];
    const live = registerEditableEpicSession({
      epicId: TASK_ID,
      title: TASK_ID,
      userId: USER_ID,
      hostId: TEAM_HOST_ID,
      writes,
    });
    const submission = live.handle.store.getState().submitWriteCommand({
      kind: "update-epic-title",
      title: "Live occupied title",
      updatedAt: 2,
    });
    if (submission === "busy")
      throw new Error("Expected the live title to be idle");
    expect(await submission).not.toBeNull();
    renderHistoryPanel(client, binding);
    const historyRow = await screen.findByTestId("epics-list-row");
    fireEvent.contextMenu(
      within(historyRow).getByTestId("epics-list-row-card"),
    );
    expect(
      (await screen.findByRole("menuitem", { name: "Rename" })).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
    expect(
      screen.queryByRole("textbox", { name: `Rename ${TASK_ID}` }),
    ).toBeNull();
    live.release();
  });

  it("blocks a detached strip draft and a replaced live handle until the History reply", async () => {
    const client = queryClient();
    const reply = deferred<void>();
    const started = deferred<void>();
    const binding = await prepareHistory(
      client,
      historyRenameMessenger(
        "history-title-admission-request",
        [serverHistoryTaskLight(TASK_ID, null, directOwnerPermission())],
        [],
        undefined,
      ),
    );
    const initialWrites: EpicWriteCommandIntent[] = [];
    const initialLive = registerEditableEpicSession({
      epicId: TASK_ID,
      title: TASK_ID,
      userId: USER_ID,
      hostId: TEAM_HOST_ID,
      writes: initialWrites,
    });
    await renderStrip(client, binding);
    const stripInput = await beginStripRename();
    initialLive.release();
    const historyWrite = runDirectTaskTitleWrite(TASK_ID, async () => {
      started.resolve();
      await reply.promise;
    });
    await started.promise;
    expect(readRegisteredTaskTitleBusy(TASK_ID)).toBe(true);

    submitStripRename(stripInput, "Detached draft");
    expect(stripInput.value).toBe("Detached draft");
    expect(screen.getByTestId(`tab-title-input-epic-${taskTab.id}`)).toBe(
      stripInput,
    );
    const writes: EpicWriteCommandIntent[] = [];
    const live = registerEditableEpicSession({
      epicId: TASK_ID,
      title: TASK_ID,
      userId: USER_ID,
      hostId: TEAM_HOST_ID,
      writes,
    });
    fireEvent.contextMenu(screen.getByTestId(`tab-epic-${taskTab.id}`));
    expect(
      screen
        .getByTestId(`tab-edit-title-epic-${taskTab.id}`)
        .getAttribute("aria-disabled"),
    ).toBe("true");
    submitStripRename(stripInput, "Attached live draft");
    expect(stripInput.value).toBe("Attached live draft");
    expect(screen.getByTestId(`tab-title-input-epic-${taskTab.id}`)).toBe(
      stripInput,
    );
    expect(
      live.handle.store.getState().submitWriteCommand({
        kind: "update-epic-title",
        title: "Store admission remains blocked",
        updatedAt: 3,
      }),
    ).toBe("busy");
    live.release();
    const successorWrites: EpicWriteCommandIntent[] = [];
    const successor = registerEditableEpicSession({
      epicId: TASK_ID,
      title: "Successor task title",
      userId: USER_ID,
      hostId: TEAM_HOST_ID,
      writes: successorWrites,
    });
    expect(__getOpenEpicRegistryForTests().peek(TASK_ID)).toBe(
      successor.handle,
    );
    expect(readRegisteredTaskTitleBusy(TASK_ID)).toBe(true);
    expect(
      successor.handle.store.getState().submitWriteCommand({
        kind: "update-epic-title",
        title: "Successor remains blocked",
        updatedAt: 4,
      }),
    ).toBe("busy");

    reply.resolve();
    await act(async () => {
      await historyWrite;
    });
    await waitFor(() =>
      expect(readRegisteredTaskTitleBusy(TASK_ID)).toBe(false),
    );
    expect(writes).toEqual([]);
    const admitted = successor.handle.store.getState().submitWriteCommand({
      kind: "update-epic-title",
      title: "Successor after History reply",
      updatedAt: 5,
    });
    if (admitted === "busy")
      throw new Error("Expected the successor title to be idle");
    const successorCommandId = await admitted;
    if (successorCommandId === null)
      throw new Error("Expected the successor title to be enqueued");
    await expect(
      successor.handle.store.getState().waitForWriteCommand(successorCommandId),
    ).resolves.toMatchObject({ state: "committed" });
    expect(successorWrites).toEqual([
      expect.objectContaining({ title: "Successor after History reply" }),
    ]);
    successor.release();
  });

  it("holds the same direct slot for phone History and releases it on its reply", async () => {
    const client = queryClient();
    const reply = deferred<{ updated: true }>();
    const started = deferred<void>();
    const messenger = heldRenameMessenger(reply, started);
    const binding = await prepareHistory(client, messenger);
    historyViewportState.isMobile = true;
    renderHistoryPanel(client, binding);

    await renamePhoneHistoryRow(TASK_ID, "Phone History title");
    await started.promise;
    expect(readRegisteredTaskTitleBusy(TASK_ID)).toBe(true);
    const row = await screen.findByTestId("epics-list-row");
    const renameButton = within(row).getByRole("button", {
      name: `Rename ${TASK_ID}`,
    });
    if (!(renameButton instanceof HTMLButtonElement)) {
      throw new Error("Expected a phone History rename button");
    }
    expect(renameButton.disabled).toBe(true);
    const attachedWrites: EpicWriteCommandIntent[] = [];
    const attached = registerEditableEpicSession({
      epicId: TASK_ID,
      title: TASK_ID,
      userId: USER_ID,
      hostId: TEAM_HOST_ID,
      writes: attachedWrites,
    });
    expect(
      attached.handle.store.getState().submitWriteCommand({
        kind: "update-epic-title",
        title: "Attached live write blocked",
        updatedAt: 2,
      }),
    ).toBe("busy");
    attached.release();
    const successorWrites: EpicWriteCommandIntent[] = [];
    const successor = registerEditableEpicSession({
      epicId: TASK_ID,
      title: "Successor task title",
      userId: USER_ID,
      hostId: TEAM_HOST_ID,
      writes: successorWrites,
    });
    expect(readRegisteredTaskTitleBusy(TASK_ID)).toBe(true);
    expect(
      successor.handle.store.getState().submitWriteCommand({
        kind: "update-epic-title",
        title: "Successor live write blocked",
        updatedAt: 3,
      }),
    ).toBe("busy");
    reply.resolve({ updated: true });
    await act(async () => {
      await reply.promise;
    });
    await waitFor(() =>
      expect(readRegisteredTaskTitleBusy(TASK_ID)).toBe(false),
    );
    expect(titleUpdateCalls(messenger)).toHaveLength(1);
    const admitted = successor.handle.store.getState().submitWriteCommand({
      kind: "update-epic-title",
      title: "Successor after phone History reply",
      updatedAt: 4,
    });
    if (admitted === "busy")
      throw new Error("Expected the successor title to be idle");
    const successorCommandId = await admitted;
    if (successorCommandId === null)
      throw new Error("Expected the successor title to be enqueued");
    await expect(
      successor.handle.store.getState().waitForWriteCommand(successorCommandId),
    ).resolves.toMatchObject({ state: "committed" });
    expect(attachedWrites).toEqual([]);
    expect(successorWrites).toEqual([
      expect.objectContaining({ title: "Successor after phone History reply" }),
    ]);
    successor.release();
  });

  it("keeps History blocked while an unsent strip title changes pool sessions", async () => {
    const client = queryClient();
    const messenger = historyRenameMessenger(
      "history-after-pool-replacement",
      [serverHistoryTaskLight(TASK_ID, null, directOwnerPermission())],
      [],
      undefined,
    );
    const binding = await prepareHistory(client, messenger);
    const outgoingSends: string[] = [];
    const successorSends: string[] = [];
    const reply = deferred<{ hostId: string }>();
    const started = deferred<void>();
    const outgoing = openPoolWriteAdoptionFixture({
      epicId: TASK_ID,
      userId: USER_ID,
      epoch: "history-outgoing",
      write: (commandId) => {
        outgoingSends.push(commandId);
        return Promise.resolve({ hostId: POOL_HOST_ID });
      },
    });
    const successor = openPoolWriteAdoptionFixture({
      epicId: TASK_ID,
      userId: USER_ID,
      epoch: "history-successor",
      write: (commandId) => {
        successorSends.push(commandId);
        started.resolve();
        return reply.promise;
      },
    });
    const registry = __getOpenEpicRegistryForTests();
    registry.acquire(TASK_ID, () => outgoing.handle);
    renderHistoryPanel(client, binding);
    await renderStrip(client, binding);

    const stripInput = await beginStripRename();
    outgoing.pause();
    submitStripRename(stripInput, "Queued before replacement");
    await waitFor(() => {
      expect(outgoing.handle.store.getState().writeCommands).toMatchObject([
        { state: "pending", delivery: "queued" },
      ]);
    });
    const command = outgoing.handle.store.getState().writeCommands[0];
    const original = outgoing.handle.store
      .getState()
      .waitForWriteCommand(command.commandId);
    const successorOccupancy: boolean[] = [];
    const stop = registry.subscribe(() => {
      if (registry.peek(TASK_ID) === successor.handle)
        successorOccupancy.push(readRegisteredTaskTitleBusy(TASK_ID));
    });
    try {
      act(() => {
        outgoing.fence();
        expect(
          registry.replaceMounted(TASK_ID, outgoing.handle, successor.handle, {
            hostStamp: null,
            ownerIdentityKey: null,
            editsTransferredToReplacement: false,
            poolRecovery: true,
          }),
        ).toBe(true);
      });
      await started.promise;
      const row = await screen.findByTestId("epics-list-row");
      fireEvent.contextMenu(within(row).getByTestId("epics-list-row-card"));
      const rename = await screen.findByRole("menuitem", { name: "Rename" });
      expect(rename.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(rename);
    } finally {
      stop();
      reply.resolve({ hostId: POOL_HOST_ID });
      await successor.handle.flush();
    }

    await expect(original).resolves.toMatchObject({
      commandId: command.commandId,
      state: "committed",
    });
    expect(successorOccupancy.length).toBeGreaterThan(0);
    expect(successorOccupancy).not.toContain(false);
    expect(outgoingSends).toEqual([]);
    expect(successorSends).toEqual([command.commandId]);
    expect(titleUpdateCalls(messenger)).toEqual([]);
    await act(async () => {
      successor.echoTitle("Queued before replacement");
      await successor.handle.flush();
    });
    await waitFor(() =>
      expect(readRegisteredTaskTitleBusy(TASK_ID)).toBe(false),
    );
  });

  it("keeps a direct History token across a real pool replacement", async () => {
    const client = queryClient();
    const reply = deferred<{ updated: true }>();
    const started = deferred<void>();
    const messenger = heldRenameMessenger(reply, started);
    const binding = await prepareHistory(client, messenger);
    const sent: string[] = [];
    const write = (commandId: string) => {
      sent.push(commandId);
      return Promise.resolve({ hostId: POOL_HOST_ID });
    };
    const outgoing = openPoolWriteAdoptionFixture({
      epicId: TASK_ID,
      userId: USER_ID,
      epoch: "direct-outgoing",
      write,
    });
    const successor = openPoolWriteAdoptionFixture({
      epicId: TASK_ID,
      userId: USER_ID,
      epoch: "direct-successor",
      write,
    });
    const registry = __getOpenEpicRegistryForTests();
    registry.acquire(TASK_ID, () => outgoing.handle);
    historyViewportState.isMobile = true;
    renderHistoryPanel(client, binding);

    await renamePhoneHistoryRow(TASK_ID, "Direct during replacement");
    await started.promise;
    const successorOccupancy: boolean[] = [];
    const stop = registry.subscribe(() => {
      if (registry.peek(TASK_ID) === successor.handle)
        successorOccupancy.push(readRegisteredTaskTitleBusy(TASK_ID));
    });
    try {
      act(() => {
        outgoing.fence();
        expect(
          registry.replaceMounted(TASK_ID, outgoing.handle, successor.handle, {
            hostStamp: null,
            ownerIdentityKey: null,
            editsTransferredToReplacement: false,
            poolRecovery: true,
          }),
        ).toBe(true);
      });
      expect(
        successor.handle.store.getState().submitWriteCommand({
          kind: "update-epic-title",
          title: "Competing successor title",
          updatedAt: 23,
        }),
      ).toBe("busy");
    } finally {
      stop();
      await act(async () => {
        reply.resolve({ updated: true });
        await reply.promise;
      });
    }
    await waitFor(() =>
      expect(readRegisteredTaskTitleBusy(TASK_ID)).toBe(false),
    );
    expect(successorOccupancy.length).toBeGreaterThan(0);
    expect(successorOccupancy).not.toContain(false);
    expect(titleUpdateCalls(messenger)).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it("admits only one direct title operation for a task", async () => {
    const reply = deferred<void>();
    const started = deferred<void>();
    const sent: string[] = [];
    const first = runDirectTaskTitleWrite(TASK_ID, async () => {
      sent.push("first");
      started.resolve();
      await reply.promise;
    });
    await started.promise;
    const duplicate = runDirectTaskTitleWrite(TASK_ID, () => {
      sent.push("duplicate");
      return Promise.resolve();
    });
    expect(readRegisteredTaskTitleBusy(TASK_ID)).toBe(true);
    reply.resolve();
    await first;
    await duplicate;
    expect(sent).toEqual(["first"]);
  });

  it("checks live title occupancy again at direct dispatch", async () => {
    const writes: EpicWriteCommandIntent[] = [];
    const dispatchedToTransport = deferred<{
      readonly commandId: string;
    }>();
    const reply = deferred<{ readonly hostId: string }>();
    const live = registerEditableEpicSession({
      epicId: TASK_ID,
      title: TASK_ID,
      userId: USER_ID,
      hostId: TEAM_HOST_ID,
      writes,
      writeCommandReply: (commandId) => {
        dispatchedToTransport.resolve({ commandId });
        return reply.promise;
      },
    });
    const submission = live.handle.store.getState().submitWriteCommand({
      kind: "update-epic-title",
      title: "Live accepted title",
      updatedAt: 2,
    });
    if (submission === "busy")
      throw new Error("Expected the live title to be idle");
    const liveCommandId = await submission;
    if (liveCommandId === null)
      throw new Error("Expected the live title to be enqueued");
    expect(await dispatchedToTransport.promise).toEqual({
      commandId: liveCommandId,
    });
    let dispatched = false;
    const direct = runDirectTaskTitleWrite(TASK_ID, () =>
      Promise.resolve().then(() => {
        dispatched = true;
      }),
    );
    const liveResult = live.handle.store
      .getState()
      .waitForWriteCommand(liveCommandId);
    reply.resolve({ hostId: TEAM_HOST_ID });
    await expect(liveResult).resolves.toMatchObject({ state: "committed" });
    await direct;
    expect(dispatched).toBe(false);
    live.release();
  });
});
