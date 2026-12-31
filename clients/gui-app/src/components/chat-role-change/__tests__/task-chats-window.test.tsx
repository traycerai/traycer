import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { ReactNode } from "react";
import { Toaster } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  TaskChatsMenuItem,
  TaskChatsWindow,
  TaskChatsWindowMount,
} from "@/components/chat-role-change/task-chats-window";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import { noticeLift } from "@/components/ui/notice-clearance";
import {
  asBot,
  changedAnswer,
  closeLessonWindow,
  chooseFor,
  findSentence,
  makeRoleChangeRig,
  openTaskChatsWindow,
  openRoleChangeWindow,
  openWorkers,
  previewChange,
  renderTaskWindow,
  roleChangeChat,
  ROLE_CHANGE_HOST_ID,
  ROLE_CHANGE_OFFICE_HOST_ID,
  ROLE_CHANGE_VIEWER,
  taskTab,
  type RoleChangeRig,
} from "./role-change-rig";
import { rememberBotOrders } from "@/stores/task-bots/bot-order-memory-store";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { readSupportedChanges } from "@/lib/chat-role-change/supported-changes";
import { RoleChangeNotices } from "@/components/chat-role-change/role-change-notices";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";
import {
  closeTaskChatsWindow,
  openTaskChatsWindow as askForTaskChatsWindow,
} from "@/stores/task-bots/task-chats-window-store";
import { ThemeProvider } from "@/providers/theme-provider";
import { useSystemBack } from "@/components/layout/shell/use-system-back";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { routeTree } from "@/routeTree.gen";
import type { AppRouter } from "@/router";
import { useAuthStore } from "@/stores/auth/auth-store";

const phoneLayout = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => phoneLayout.enabled,
  useIsMobileViewportWhen: () => phoneLayout.enabled,
}));

const assistantTask = vi.hoisted(() => ({ active: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", () => ({
  useIsAssistantTask: () => assistantTask.active,
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: (entry: { readonly hostId: string } | null) =>
    entry === null
      ? null
      : (globalThis.__roleChangeAvailability?.get(entry.hostId) ?? null),
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) =>
    globalThis.__roleChangeBinding?.hostClients.get(hostId) ?? null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => globalThis.__roleChangeBinding?.binding ?? null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => ({
    ...mockLocalHostEntry,
    hostId,
    label: hostId === ROLE_CHANGE_OFFICE_HOST_ID ? "Office PC" : "Studio Mac",
  }),
}));

const parent = roleChangeChat("parent", {
  chatKind: "bot",
  createdAt: 1,
});
const worker = roleChangeChat("worker", {
  chatKind: "agent",
  parentChatId: "parent",
  parentKind: "chat",
  createdAt: 2,
});

afterEach(() => {
  phoneLayout.enabled = false;
  closeTaskChatsWindow();
  assistantTask.active = false;
  if (rememberedOrder !== null) {
    rememberBotOrders(ROLE_CHANGE_VIEWER, [rememberedOrder], []);
    rememberedOrder = null;
  }
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

function mountedWindow(
  rig: RoleChangeRig,
  tabId: string,
  inFront: boolean,
): ReactNode {
  return (
    <ThemeProvider>
      <TabSurfaceActivityProvider
        activity={{ visible: inFront, focused: inFront }}
      >
        <TaskChatsWindowMount epicId={rig.epicId} tabId={tabId} />
      </TabSurfaceActivityProvider>
    </ThemeProvider>
  );
}

function renderMenuOpeningStore(rig: RoleChangeRig, tabId: string): void {
  render(
    <DropdownMenu open>
      <DropdownMenuContent>
        <TaskChatsMenuItem
          epicId={rig.epicId}
          onSelect={() => askForTaskChatsWindow(tabId)}
        />
      </DropdownMenuContent>
    </DropdownMenu>,
    { wrapper: rig.wrapper },
  );
}

async function openTaskForMountedWindow(): Promise<{
  readonly rig: RoleChangeRig;
  readonly tabId: string;
}> {
  const rig = await openRoleChangeWindow([parent, worker]);
  await closeLessonWindow();
  return { rig, tabId: taskTab(rig) };
}

let rememberedOrder: {
  readonly taskId: string;
  readonly entries: string[];
} | null = null;

function chatTile(chat: ChatRecordSummaryV116): EpicCanvasTileRef {
  return {
    ...makeOpenableNodeRef({
      id: chat.chatId,
      instanceId: `role-change-window:${chat.chatId}`,
      type: "chat",
      name: chat.title,
      hostId: chat.originHostId,
    }),
    ownerUserId: chat.ownerUserId,
  };
}

class FakeSystemBack {
  private readonly handlers = new Set<() => void>();
  readonly minimize = vi.fn(async (): Promise<void> => {});

  onBack(handler: () => void): { readonly dispose: () => void } {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }

  press(): void {
    for (const handler of this.handlers) handler();
  }
}

function routerFor(history: RouterHistory): AppRouter {
  return createRouter({
    routeTree,
    history,
    context: {
      queryClient: new QueryClient(),
      getAuthSnapshot: () => useAuthStore.getState(),
      getHostClient: () => null,
    },
  });
}

function renderMenu(rig: RoleChangeRig, tabId: string): void {
  render(
    <DropdownMenu open>
      <DropdownMenuContent>
        <TaskChatsMenuItem
          epicId={rig.epicId}
          onSelect={() => {
            void renderTaskWindow(rig, tabId);
          }}
        />
      </DropdownMenuContent>
    </DropdownMenu>,
    { wrapper: rig.wrapper },
  );
}

async function reopenThroughMenu(rig: RoleChangeRig): Promise<void> {
  const tabId = taskTab(rig);
  renderMenu(rig, tabId);
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: "Bots, threads and workers",
    }),
  );
  await screen.findByRole("dialog", { name: "Bots, threads and workers" });
}

async function mountNotices(rig: RoleChangeRig): Promise<void> {
  render(
    <EpicSessionContext.Provider value={null}>
      <EpicSessionHostClientContext.Provider value={null}>
        <Toaster />
        <RoleChangeNotices />
      </EpicSessionHostClientContext.Provider>
    </EpicSessionContext.Provider>,
    { wrapper: rig.wrapper },
  );
  await waitFor(() => expect(rig.host.listeners).toBeGreaterThan(0));
}

/** A request without an answer is given up after 30 seconds (`DEFAULT_HOST_RPC_FRAME_TIMEOUT_MS`). */
const PAST_ANY_ANSWER_MS = 30_001;

async function waitPastAnyAnswer(rig: RoleChangeRig): Promise<void> {
  await waitFor(() => expect(rig.queryClient.isFetching()).toBe(0));
  await act(() => vi.advanceTimersByTimeAsync(PAST_ANY_ANSWER_MS));
}

async function waitForSupportedAnswer(rig: RoleChangeRig): Promise<void> {
  await waitFor(() =>
    expect(
      readSupportedChanges(
        rig.queryClient,
        ROLE_CHANGE_VIEWER,
        rig.epicId,
        ROLE_CHANGE_HOST_ID,
      )?.kind,
    ).toBe("supported"),
  );
}

describe("the bots, threads and workers task window", () => {
  it("system Back closes a worker choice, then the task window, without leaving", async () => {
    phoneLayout.enabled = true;
    const rig = await openTaskForMountedWindow();
    const systemBack = new FakeSystemBack();
    const history = createMemoryHistory({ initialEntries: ["/", "/task"] });
    const back = vi.spyOn(history, "back");
    const router = routerFor(history);
    function BackWindow(): ReactNode {
      useSystemBack();
      const [open, setOpen] = useState(true);
      return open ? (
        <ThemeProvider>
          <TaskChatsWindow
            epicId={rig.rig.epicId}
            tabId={rig.tabId}
            onClose={() => setOpen(false)}
          />
        </ThemeProvider>
      ) : null;
    }
    render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
        <RouterContextProvider router={router}>
          {rig.rig.wrapper({ children: <BackWindow /> })}
        </RouterContextProvider>
      </RunnerHostProvider>,
    );
    await screen.findByRole("dialog", { name: "Bots, threads and workers" });
    await waitForSupportedAnswer(rig.rig);
    await openWorkers(1);
    fireEvent.click(screen.getByRole("button", { name: "worker" }));
    await screen.findByRole("dialog", { name: /^Change to… ?worker$/ });

    act(() => systemBack.press());
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /^Change/ })).toBeNull(),
    );
    await waitFor(() => expect(document.body.style.pointerEvents).toBe("auto"));

    act(() => systemBack.press());
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeNull(),
    );
    expect(back).not.toHaveBeenCalled();
    expect(systemBack.minimize).not.toHaveBeenCalled();
  });

  it("opens from the task menu, searches to a worker, changes it, and closes on Done", async () => {
    phoneLayout.enabled = true;
    const { rig, tabId } = await openTaskForMountedWindow();
    renderMenuOpeningStore(rig, tabId);
    render(mountedWindow(rig, tabId, true), { wrapper: rig.wrapper });

    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "Bots, threads and workers",
      }),
    );
    await screen.findByRole("dialog", { name: "Bots, threads and workers" });
    await waitFor(() =>
      expect(
        readSupportedChanges(
          rig.queryClient,
          ROLE_CHANGE_VIEWER,
          rig.epicId,
          ROLE_CHANGE_HOST_ID,
        )?.kind,
      ).toBe("supported"),
    );
    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "worker" } });
    const row = screen.getByRole("button", { name: "worker" });
    fireEvent.click(row);
    const list = await screen.findByRole("dialog", {
      name: /^Change to… ?worker$/,
    });
    fireEvent.click(within(list).getByRole("option", { name: "Make bot…" }));
    const question = await screen.findByRole("dialog", {
      name: "Make “worker” a bot?",
    });
    expect(rig.host.asked).toHaveLength(0);
    expect(rig.host.changeRequests).toHaveLength(0);
    fireEvent.click(within(question).getByRole("button", { name: "Make bot" }));
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([parent, asBot(worker)]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await findSentence("worker is a bot now");

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeNull(),
    );
  });

  it("keeps the mounted window and search text across width changes, and hides it behind another task", async () => {
    phoneLayout.enabled = true;
    const { rig, tabId } = await openTaskForMountedWindow();
    askForTaskChatsWindow(tabId);
    const mounted = render(mountedWindow(rig, tabId, true), {
      wrapper: rig.wrapper,
    });
    const search = await screen.findByRole("searchbox", {
      name: "Find a chat",
    });
    fireEvent.change(search, { target: { value: "parent" } });
    const litRow = screen.getByRole("button", { name: "parent" });
    fireEvent.click(litRow);
    expect(litRow.getAttribute("aria-pressed")).toBe("true");
    const phoneWindow = screen.getByRole("dialog", {
      name: "Bots, threads and workers",
    });
    expect(phoneWindow.hasAttribute("data-fills-screen")).toBe(true);

    phoneLayout.enabled = false;
    mounted.rerender(mountedWindow(rig, tabId, true));
    expect(phoneWindow.hasAttribute("data-fills-screen")).toBe(false);
    expect(
      screen.getByRole("dialog", { name: "Bots, threads and workers" }),
    ).toBe(phoneWindow);
    const wideSearch = screen.getByRole("searchbox", { name: "Find a chat" });
    expect(
      wideSearch instanceof HTMLInputElement ? wideSearch.value : null,
    ).toBe("parent");
    expect(
      screen
        .getByRole("button", { name: "parent" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    phoneLayout.enabled = true;
    mounted.rerender(mountedWindow(rig, tabId, true));
    expect(
      screen.getByRole("dialog", { name: "Bots, threads and workers" }),
    ).toBe(phoneWindow);
    expect(phoneWindow.hasAttribute("data-fills-screen")).toBe(true);
    const narrowSearch = screen.getByRole("searchbox", { name: "Find a chat" });
    expect(
      narrowSearch instanceof HTMLInputElement ? narrowSearch.value : null,
    ).toBe("parent");
    expect(
      screen
        .getByRole("button", { name: "parent" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    mounted.rerender(mountedWindow(rig, tabId, false));
    expect(
      screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
    ).toBeNull();
    mounted.rerender(mountedWindow(rig, tabId, true));
    const restoredWindow = await screen.findByRole("dialog", {
      name: "Bots, threads and workers",
    });
    expect(restoredWindow.hasAttribute("data-fills-screen")).toBe(true);
  });

  it("offers the window for a thread when the computer makes bots of threads", async () => {
    const thread = roleChangeChat("thread", {
      chatKind: "thread",
      parentChatId: "parent",
      parentKind: "chat",
      threadOf: "parent",
      createdAt: 2,
    });
    const rig = await makeRoleChangeRig([parent, thread]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "thread", to: "bot" }],
      undo: false,
    });
    await rig.render();
    await closeLessonWindow();
    renderMenu(rig, taskTab(rig));
    await screen.findByRole("menuitem", { name: "Bots, threads and workers" });
  });

  it("does not offer the window for bots alone, then offers it when a worker arrives", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await openRoleChangeWindow([parent]);
    await closeLessonWindow();
    renderMenu(rig, taskTab(rig));
    await waitPastAnyAnswer(rig);
    expect(
      screen.queryByRole("menuitem", { name: "Bots, threads and workers" }),
    ).toBeNull();

    const ownBot = roleChangeChat("own bot", {
      chatKind: "bot",
      createdAt: 20,
    });
    const ownWorker = roleChangeChat("own worker", {
      chatKind: "agent",
      parentChatId: "own bot",
      parentKind: "chat",
      createdAt: 21,
    });
    rig.host.setListChats([parent, ownBot, ownWorker]);
    act(() => invalidateEpicChatRecords(rig.queryClient, ROLE_CHANGE_HOST_ID));
    await screen.findByRole("menuitem", { name: "Bots, threads and workers" });
  });

  it("does not offer the window in an assistant task", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    assistantTask.active = true;
    const rig = await openRoleChangeWindow([parent, worker]);
    await closeLessonWindow();
    renderMenu(rig, taskTab(rig));
    await waitPastAnyAnswer(rig);
    expect(
      screen.queryByRole("menuitem", { name: "Bots, threads and workers" }),
    ).toBeNull();
  });

  it("does not offer the window when the computer does not support role changes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await makeRoleChangeRig([parent, worker]);
    rig.serveOnly(["epic.previewChatRoleChange"]);
    await rig.render();
    await closeLessonWindow();
    renderMenu(rig, taskTab(rig));
    await waitPastAnyAnswer(rig);
    expect(
      screen.queryByRole("menuitem", { name: "Bots, threads and workers" }),
    ).toBeNull();
  });

  it("offers the entry after one computer answers while another is still checking", async () => {
    const local = roleChangeChat("local", { chatKind: "bot", createdAt: 1 });
    const localWorker = roleChangeChat("local worker", {
      chatKind: "agent",
      parentChatId: "local",
      parentKind: "chat",
      createdAt: 2,
    });
    const office = roleChangeChat("office", {
      chatKind: "bot",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      createdAt: 3,
    });
    const officeWorker = roleChangeChat("office worker", {
      chatKind: "agent",
      originHostId: ROLE_CHANGE_OFFICE_HOST_ID,
      parentChatId: "office",
      parentKind: "chat",
      createdAt: 4,
    });
    const rig = await makeRoleChangeRig([
      local,
      localWorker,
      office,
      officeWorker,
    ]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "bot" }],
      undo: true,
    });
    rig.office.setListChats([office, officeWorker]);
    const releaseOffice = rig.office.holdSupported();
    await rig.render();
    await closeLessonWindow();
    renderMenu(rig, taskTab(rig));
    await screen.findByRole("menuitem", { name: "Bots, threads and workers" });
    expect(
      rig.office.previewRequests.some(({ kind }) => kind === "supported"),
    ).toBe(true);
    releaseOffice();
  });

  it("does not offer the entry when the only supported change is absent from this app", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rig = await makeRoleChangeRig([parent, worker]);
    rig.host.setSupported(rig.epicId, {
      kind: "supported",
      changes: [{ from: "agent", to: "agent" }],
      undo: true,
    });
    await rig.render();
    await closeLessonWindow();
    renderMenu(rig, taskTab(rig));
    await waitFor(() =>
      expect(
        readSupportedChanges(
          rig.queryClient,
          ROLE_CHANGE_VIEWER,
          rig.epicId,
          ROLE_CHANGE_HOST_ID,
        ),
      ).toEqual({
        kind: "supported",
        changes: [{ from: "agent", to: "agent" }],
        undo: true,
      }),
    );
    await waitPastAnyAnswer(rig);
    expect(
      screen.queryByRole("menuitem", { name: "Bots, threads and workers" }),
    ).toBeNull();
  });

  it("opens with workers folded, finds a folded worker, and shows the counts and archived line", async () => {
    const parent = roleChangeChat("parent", { chatKind: "bot", createdAt: 1 });
    const worker = roleChangeChat("Worker needle", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 2,
    });
    const next = roleChangeChat("next", { chatKind: "bot", createdAt: 3 });
    const nextWorker = roleChangeChat("next worker", {
      chatKind: "agent",
      parentChatId: "next",
      parentKind: "chat",
      createdAt: 4,
    });
    const archived = roleChangeChat("archived", {
      chatKind: "bot",
      archived: true,
      archivedAt: 5,
      createdAt: 5,
    });
    await openTaskChatsWindow([parent, worker, next, nextWorker, archived]);
    expect(screen.queryByRole("button", { name: "Worker needle" })).toBeNull();
    screen.getByText("2 bots, 2 workers");
    expect(screen.getAllByText("1 archived")).toHaveLength(1);

    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "WORKER NEEDLE" } });
    await screen.findByRole("button", { name: "Worker needle" });
    screen.getByRole("button", { name: "parent" });
    fireEvent.change(search, { target: { value: "no match" } });
    await screen.findByText("No chat with that name.");
  });

  it("lights the worker in front and opens its bot in the person's order", async () => {
    const front = roleChangeChat("front", { chatKind: "bot", createdAt: 1 });
    const worker = roleChangeChat("worker", {
      chatKind: "agent",
      parentChatId: "front",
      parentKind: "chat",
      createdAt: 2,
    });
    const next = roleChangeChat("next", { chatKind: "bot", createdAt: 3 });
    const nextWorker = roleChangeChat("next worker", {
      chatKind: "agent",
      parentChatId: "next",
      parentKind: "chat",
      createdAt: 4,
    });
    const rig = await openRoleChangeWindow([front, worker, next, nextWorker]);
    await closeLessonWindow();
    const entries = ["me:next", "me:front"];
    rememberedOrder = { taskId: rig.epicId, entries };
    rememberBotOrders(ROLE_CHANGE_VIEWER, undefined, [rememberedOrder]);
    const tabId = taskTab(rig);
    act(() => {
      useEpicCanvasStore
        .getState()
        .openBotsPaneTileInTab(tabId, chatTile(worker));
    });
    await renderTaskWindow(rig, tabId);

    expect(
      screen
        .getAllByRole("button", { name: "worker" })
        .map((row) => row.getAttribute("aria-pressed")),
    ).toEqual(["true"]);
    expect(
      screen
        .getAllByRole("button", { name: "1 worker" })
        .map((row) => row.getAttribute("aria-expanded")),
    ).toEqual(["false", "true"]);
    const nextRow = screen.getByRole("button", { name: "next" });
    const frontRow = screen.getByRole("button", { name: "front" });
    expect(
      nextRow.compareDocumentPosition(frontRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("does not select or expand the phone fallback tile when no pane is active", async () => {
    phoneLayout.enabled = true;
    const { rig, tabId } = await openTaskForMountedWindow();
    act(() => {
      const store = useEpicCanvasStore.getState();
      store.openBotsPaneTileInTab(tabId, chatTile(parent));
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("The task canvas is missing");
      const fallbackCanvas = { ...canvas, activePaneId: null };
      expect(selectMobileTile(fallbackCanvas)?.ref.id).toBe(parent.chatId);
      useEpicCanvasStore.setState({
        canvasByTabId: {
          ...useEpicCanvasStore.getState().canvasByTabId,
          [tabId]: fallbackCanvas,
        },
      });
    });

    render(mountedWindow(rig, tabId, true), { wrapper: rig.wrapper });
    act(() => askForTaskChatsWindow(tabId));
    await screen.findByRole("dialog", { name: "Bots, threads and workers" });

    expect(
      screen
        .getByRole("button", { name: parent.chatId })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    expect(
      screen
        .getByRole("button", { name: "1 worker" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("shows a completed change when its worker finishes after the window reopens", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const moving = roleChangeChat("moving", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 3,
    });
    const rig = await openTaskChatsWindow([parent, moving]);
    await mountNotices(rig);
    await openWorkers(1);
    await chooseFor("moving", "Make bot…");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["moving"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await reopenThroughMenu(rig);
    rig.host.setListChats([parent, asBot(moving)]);
    rig.host.respondNext(changedAnswer(["moving"], { statuses: undefined }));
    await findSentence("moving is a bot now");
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "moving" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("shows a notice for a change that ends after Done, then keeps it out of the reopened window", async () => {
    const moving = roleChangeChat("moving", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 3,
    });
    const remaining = roleChangeChat("remaining", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 4,
    });
    const rig = await openTaskChatsWindow([parent, moving, remaining]);
    await mountNotices(rig);
    await openWorkers(2);
    await chooseFor("moving", "Make bot…");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["moving"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeNull(),
    );
    rig.host.setListChats([parent, asBot(moving), remaining]);
    rig.host.respondNext(changedAnswer(["moving"], { statuses: undefined }));
    await waitFor(() =>
      expect(
        document.querySelector<HTMLElement>("[data-sonner-toast]")?.textContent,
      ).toContain("moving is a bot now"),
    );

    await reopenThroughMenu(rig);
    const dialog = screen.getByRole("dialog", {
      name: "Bots, threads and workers",
    });
    expect(
      within(dialog).queryByText(
        (_, element) =>
          element?.tagName === "P" &&
          element.textContent === "moving is a bot now",
      ),
    ).toBeNull();
  });

  it("does not say a finished change when the menu entry opens the window", async () => {
    const remaining = roleChangeChat("remaining", {
      chatKind: "agent",
      parentChatId: "parent",
      parentKind: "chat",
      createdAt: 3,
    });
    const rig = await openTaskChatsWindow([parent, worker, remaining]);
    await openWorkers(2);
    await chooseFor("worker", "Make bot…");
    await waitFor(() => expect(rig.host.asked).toHaveLength(1));
    rig.host.respondNext(previewChange(rig.epicId, ["worker"]));
    await waitFor(() => expect(rig.host.changeRequests).toHaveLength(1));
    rig.host.setListChats([parent, asBot(worker), remaining]);
    rig.host.respondNext(changedAnswer(["worker"], { statuses: undefined }));
    await findSentence("worker is a bot now");

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await reopenThroughMenu(rig);
    expect(
      screen.queryByText(
        (_, element) =>
          element?.tagName === "P" &&
          element.textContent === "worker is a bot now",
      ),
    ).toBeNull();
  });

  it("keeps an offline worker's change button in the window but offers no menu entry", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const unavailable = await openRoleChangeWindow([parent, worker]);
    await closeLessonWindow();
    const asksBeforeMenu = unavailable.host.previewRequests.filter(
      ({ kind }) => kind === "supported",
    ).length;
    unavailable.turnComputerOff();
    renderMenu(unavailable, taskTab(unavailable));
    await waitPastAnyAnswer(unavailable);
    expect(
      screen.queryByRole("menuitem", { name: "Bots, threads and workers" }),
    ).toBeNull();
    expect(
      unavailable.host.previewRequests.filter(
        ({ kind }) => kind === "supported",
      ),
    ).toHaveLength(asksBeforeMenu);

    unavailable.dispose();
    const rig = await openTaskChatsWindow([parent, worker]);
    await openWorkers(1);
    act(() => rig.turnComputerOff());
    fireEvent.click(
      await screen.findByRole("button", { name: "Change to… worker" }),
    );
    await screen.findByText("Couldn't change: Studio Mac is offline");
  });

  it("lifts a bottom notice above Done and clears the lift when the window closes", async () => {
    vi.stubGlobal("innerWidth", 1200);
    vi.stubGlobal("innerHeight", 800);
    try {
      await openTaskChatsWindow([parent, worker]);
      const done = screen.getByRole("button", { name: "Done" });
      const footer = done.parentElement;
      if (footer === null) throw new Error("Done has no footer");
      vi.spyOn(footer, "getBoundingClientRect").mockReturnValue(
        new DOMRect(820, 700, 180, 60),
      );

      expect(noticeLift("bottom-right")).toBe(108);
      fireEvent.click(done);
      expect(
        screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeNull();
      expect(noticeLift("bottom-right")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("closes the change list first, returns focus, then closes the window with Escape", async () => {
    const rig = await openTaskChatsWindow([parent, worker]);
    await openWorkers(1);
    const change = await screen.findByRole("button", {
      name: "Change to… worker",
    });
    fireEvent.click(change);
    await screen.findByRole("dialog", { name: "Change to… worker" });
    const user = userEvent.setup();
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Change to… worker" }),
    ).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Bots, threads and workers" }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(change);

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeNull(),
    );
    expect(rig.host.changeRequests).toHaveLength(0);
  });
});
