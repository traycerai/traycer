/**
 * "My threads" in the Threads panel and under each bot in the Bots tab: the
 * threads the signed-in person started, by each thread's record. Replying in
 * someone else's thread does not make it the person's. The real tabs over a
 * real open-epic store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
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
import { TaskPanelThreadsTab } from "../task-panel-threads-tab";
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
  [chatRecordKey(ME, "started")]: ME,
  [chatRecordKey(ME, "replied")]: OTHER,
  [chatRecordKey(ME, "system")]: "system",
};

function Tabs(props: { readonly tab: "bots" | "threads" }) {
  const bots = useOpenTaskBots(EPIC_ID);
  return props.tab === "bots" ? (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={TAB}
      sessionHostId={HOST}
      bots={bots}
      frontBotId={null}
    />
  ) : (
    <TaskPanelThreadsTab epicId={EPIC_ID} tabId={TAB} bots={bots} />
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

function renderTab(tab: "bots" | "threads"): void {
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
                <Tabs tab={tab} />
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

beforeEach(() => {
  taskPanelLayout.reset();
  profile(null);
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  profile(ME);
  useTaskPanelStore.setState({ threadFilterByTabId: {} });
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

describe("the Threads panel's My threads", () => {
  it("lists a thread the person started and not a teammate's they replied in or the system's", () => {
    renderTab("threads");

    expect(listed("Started by me")).toBe(true);
    expect(listed("Replied in, started by a teammate")).toBe(false);
    expect(listed("Started by the system")).toBe(false);
  });

  it("is joined by every other thread under All threads", () => {
    renderTab("threads");
    fireEvent.click(screen.getByRole("button", { name: "All threads" }));

    expect(listed("Started by me")).toBe(true);
    expect(listed("Replied in, started by a teammate")).toBe(true);
    expect(listed("Started by the system")).toBe(true);
  });

  it("says No threads here when none is the person's and All threads has rows", () => {
    setStarters({
      [chatRecordKey(ME, "started")]: OTHER,
      [chatRecordKey(ME, "replied")]: OTHER,
      [chatRecordKey(ME, "system")]: "system",
    });
    renderTab("threads");

    expect(
      screen.getByText("No threads here. All threads shows the rest."),
    ).not.toBeNull();
  });

  it("lists a thread whose record names no starter when the person owns it", () => {
    setStarters({});

    renderTab("threads");

    expect(listed("Started by me")).toBe(true);
    expect(listed("Started by the system")).toBe(true);
  });

  it("lists nothing as the person's while the person is not known", () => {
    profile(null);
    renderTab("threads");

    expect(listed("Started by me")).toBe(false);
  });

  it("follows the signed-in person live: a thread started by one is not mine after switching to the other", () => {
    renderTab("threads");
    expect(listed("Started by me")).toBe(true);

    act(() => {
      profile(OTHER);
    });

    expect(listed("Started by me")).toBe(false);

    act(() => {
      profile(ME);
    });

    expect(listed("Started by me")).toBe(true);
  });
});

describe("the threads under each bot in the Bots tab", () => {
  it("follows starter records and viewer in the Bots list", () => {
    renderTab("bots");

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
    setStarters({ ...STARTERS, [chatRecordKey(ME, "started")]: OTHER });
    expect(handle.store.getState().chats).toBe(chats);
    expect(listed("Started by me")).toBe(false);
    setStarters({});
    expect(listed("Started by me")).toBe(true);
  });

  it("lists every thread under All threads and keeps a bot row listed even with no thread shown", () => {
    setStarters({
      [chatRecordKey(ME, "started")]: OTHER,
      [chatRecordKey(ME, "replied")]: OTHER,
      [chatRecordKey(ME, "system")]: "system",
    });
    renderTab("bots");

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
});
