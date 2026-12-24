/**
 * "My threads" under each bot in the Bots tab: the threads the signed-in
 * person started, by each thread's record. Replying in someone else's thread
 * does not make it the person's. The real tab over a real open-epic store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMemo, useState, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { useOpenTaskBots } from "../use-task-bots";
import { TaskPanelScrollerContext } from "../task-rail-context";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({
    getActiveHostId: () => "host-a",
    onChange: () => () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-older-host-update", () => ({
  useOlderHostUpdate: () => ({
    update: () => undefined,
    stopWork: null,
    pending: false,
    writable: true,
    remotePending: false,
    remoteRequired: false,
    remoteRequested: false,
    localStatus: null,
    failure: null,
  }),
}));
vi.mock("@/hooks/host/use-host-provisioning-progress", () => ({
  useHostProvisioningProgress: () => null,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-my-threads";
const HOST = "host-a";
const ME = "user-me";
const OTHER = "user-other";
const TAB = "tab-1";
let origins: Readonly<Record<string, string>> = {};

function profile(userId: string | null): void {
  useAuthStore.setState({
    profile:
      userId === null
        ? null
        : { userId, userName: "Person", email: "person@example.com" },
  });
}

function thread(id: string, title: string, createdAt: number) {
  return chatProjection(id, {
    title,
    chatKind: "thread",
    threadOf: "bot-1",
    userId: ME,
    hostId: HOST,
    createdAt,
    updatedAt: createdAt,
  });
}

/** One bot and three threads, each one the person owns and can write to. */
function warmTask(starters: Readonly<Record<string, string>>): void {
  warmEpic(EPIC_ID, [
    chatProjection("bot-1", {
      title: "Release helper",
      chatKind: "bot",
      userId: ME,
      hostId: HOST,
    }),
    thread("started", "Started by me", 1),
    thread("replied", "Replied in, started by a teammate", 2),
    thread("system", "Started by the system", 3),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  act(() => {
    handle.store.setState({
      snapshotLoaded: true,
      chatRecordStarters: starters,
    });
  });
}

function setStarters(starters: Readonly<Record<string, string>>): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({ chatRecordStarters: starters });
  });
}

const STARTERS = {
  [chatRecordKey(ME, HOST, "started")]: ME,
  [chatRecordKey(ME, HOST, "replied")]: OTHER,
  [chatRecordKey(ME, HOST, "system")]: "system",
};

function BotsTab() {
  const bots = useOpenTaskBots(EPIC_ID);
  const displayBots = useMemo(
    () =>
      Object.keys(origins).length === 0
        ? bots
        : bots.map((bot) => ({
            ...bot,
            threads: bot.threads.map((item) => ({
              ...item,
              chat: {
                ...item.chat,
                originThreadId: origins[item.chat.id] ?? null,
              },
            })),
          })),
    [bots],
  );
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={TAB}
      sessionHostId={HOST}
      bots={displayBots}
      frontBotId={null}
    />
  );
}

function Scroller(props: { readonly children: ReactNode }): ReactNode {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setElement}>
      <TaskPanelScrollerContext value={element}>
        {props.children}
      </TaskPanelScrollerContext>
    </div>
  );
}

function renderBotsTab(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TooltipsSuppressedProvider value={false}>
          <EpicSessionContext
            value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}
          >
            <TaskPanelDrawerContext value={null}>
              <Scroller>
                <BotsTab />
              </Scroller>
            </TaskPanelDrawerContext>
          </EpicSessionContext>
        </TooltipsSuppressedProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function listed(title: string): boolean {
  return screen.queryByText(title) !== null;
}

function threadPlace(row: HTMLElement): HTMLElement {
  for (
    let element = row.parentElement;
    element !== null;
    element = element.parentElement
  ) {
    if (element.classList.contains("ms-5.5")) return element;
  }
  throw new Error("no thread placement wrapper");
}

beforeEach(() => {
  taskPanelLayout.reset();
  profile(null);
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  profile(ME);
  useTaskPanelStore.setState({ threadFilterByTabId: {} });
  origins = {};
  warmTask(STARTERS);
  // The person replied in the teammate's thread: an earlier version stored
  // that as following it.
  const followed = { following: true, lastSeenAt: 2 };
  useThreadReadStore.setState({ byChatId: { replied: followed } });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  profile(null);
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
});

describe("the threads under each bot in the Bots tab", () => {
  it("follows starter records and viewer in the Bots list", () => {
    renderBotsTab();

    expect(listed("Started by me")).toBe(true);
    expect(listed("Replied in, started by a teammate")).toBe(false);
    expect(listed("Started by the system")).toBe(false);

    act(() => profile(OTHER));
    expect(listed("Started by me")).toBe(false);
    expect(listed("Replied in, started by a teammate")).toBe(true);

    act(() => profile(ME));
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const chats = handle.store.getState().chats;
    setStarters({ ...STARTERS, [chatRecordKey(ME, HOST, "started")]: OTHER });
    expect(handle.store.getState().chats).toBe(chats);
    expect(listed("Started by me")).toBe(false);
    setStarters({});
    expect(listed("Started by me")).toBe(true);
  });

  it("explains hidden threads and can show them without changing the default", () => {
    renderBotsTab();
    expect(screen.getByText("2 threads hidden.")).toBeTruthy();
    expect(
      useTaskPanelStore.getState().threadFilterByTabId[TAB],
    ).toBeUndefined();
    act(() => screen.getByRole("button", { name: "Show all threads" }).click());
    expect(listed("Replied in, started by a teammate")).toBe(true);
    expect(listed("Started by the system")).toBe(true);
    expect(screen.queryByText("2 threads hidden.")).toBeNull();
  });

  it.each(["{Enter}", " "])(
    "returns keyboard focus to the filter after %s shows all threads",
    async (key) => {
      const user = userEvent.setup();
      renderBotsTab();
      const showAll = screen.getByRole("button", { name: "Show all threads" });
      showAll.focus();
      await user.keyboard(key);
      expect(screen.queryByText("2 threads hidden.")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByTestId("task-panel-bots-filter"),
      );
      await user.tab();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Add a bot" }),
      );
    },
  );

  it("lists nothing as the person's while the person is not known", () => {
    profile(null);
    renderBotsTab();

    expect(listed("Started by me")).toBe(false);
  });

  it("lists every thread under All threads and keeps a bot row listed even with no thread shown", () => {
    setStarters({
      [chatRecordKey(ME, HOST, "started")]: OTHER,
      [chatRecordKey(ME, HOST, "replied")]: OTHER,
      [chatRecordKey(ME, HOST, "system")]: "system",
    });
    renderBotsTab();

    expect(listed("Release helper")).toBe(true);
    expect(listed("Started by me")).toBe(false);
    expect(listed("Replied in, started by a teammate")).toBe(false);
    expect(listed("Started by the system")).toBe(false);

    act(() => {
      useTaskPanelStore.getState().setThreadFilter(TAB, "all");
    });

    expect(listed("Release helper")).toBe(true);
    expect(listed("Started by me")).toBe(true);
    expect(listed("Replied in, started by a teammate")).toBe(true);
    expect(listed("Started by the system")).toBe(true);
  });

  it("puts a person's thread under the bot when My threads hides its source", () => {
    origins = { started: "replied" };
    renderBotsTab();

    const child = screen.getByTestId("task-panel-thread-row");
    expect(child.getAttribute("data-sidebar-node-id")).toBe("started");
    expect(threadPlace(child).getAttribute("style")).toBeNull();
  });
});
