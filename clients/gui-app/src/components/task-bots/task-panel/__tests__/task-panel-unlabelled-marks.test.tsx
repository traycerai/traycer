/**
 * The task panel's Bots list and the task's migration row for a chat with no
 * stated kind: a row is not open until its own host says so, a labelled bot
 * stays unmarked, another computer's chat is not ready or older by what that
 * computer is known to run, and a task whose own computer runs an older
 * Traycer marks its own rows and says so once at the top. The real bots model and
 * the real Bots tab over a real open-epic store.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { ChatMigrationRow } from "@/components/epic-canvas/chat-migration-row";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { useOpenTaskBots } from "../use-task-bots";
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

const freshThreads = vi.hoisted(() => ({ startedFor: [] as string[] }));

vi.mock("@/lib/bots-in-tasks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bots-in-tasks")>()),
  startFreshThread: (_taskId: string, botChatId: string) => {
    freshThreads.startedFor.push(botChatId);
  },
}));

// The update action's own hook reads a runner provider this suite has no
// reason to mount; what it offers is `host-update-required-action.test.tsx`'s.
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

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-unlabelled-marks";
const HOST = "host-a";
const OTHER = "host-b";
const OWNER = "owner-1";
const LANE_METHODS = BRANCH_COMPUTER_METHODS;
const OLDER_METHODS = BASE_COMPUTER_METHODS;

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

function chatOf(
  id: string,
  overrides: {
    readonly hostId?: string;
    readonly chatKind?: "bot" | "thread";
  },
) {
  return chatProjection(id, {
    title: id,
    userId: OWNER,
    hostId: HOST,
    ...overrides,
  });
}

function warmTask(): void {
  warmEpic(EPIC_ID, [
    chatOf("kindless", {}),
    chatOf("labelled", { chatKind: "bot" }),
    chatOf("kindless-elsewhere", { hostId: OTHER }),
    chatOf("labelled-elsewhere", { hostId: OTHER, chatKind: "bot" }),
    chatProjection("thread", {
      title: "Check release",
      userId: OWNER,
      hostId: OTHER,
      chatKind: "thread",
      threadOf: "labelled-elsewhere",
      parentId: "labelled-elsewhere",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  recordNegotiatedHostMethods(HOST, LANE_METHODS);
  recordNegotiatedHostMethods(OTHER, LANE_METHODS);
}

function setResult(result: Partial<ChatMigrationResult> | null): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      chatMigration:
        result === null
          ? { generation: null, seq: null, result: null, lastFinished: null }
          : {
              generation: "generation-1",
              seq: 1,
              result: { ...DONE, ...result },
              lastFinished: null,
            },
    });
  });
}

function runsOlder(hostId: string): void {
  act(() => {
    recordNegotiatedHostMethods(hostId, OLDER_METHODS);
  });
}

function BotsTab(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <>
      <ChatMigrationRow />
      <TaskPanelBotsTab
        epicId={EPIC_ID}
        tabId="tab-1"
        sessionHostId={HOST}
        bots={bots}
        frontBotId={null}
      />
    </>
  );
}

function renderBotsTab(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <HostDirectoryReadingContext
          value={{
            loading: false,
            entries: [
              { ...mockLocalHostEntry, hostId: HOST, label: "Office PC" },
              { ...mockRemoteHostEntry, hostId: OTHER, label: "Studio Mac" },
            ],
          }}
        >
          <EpicSessionContext
            value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}
          >
            <BotsTab />
          </EpicSessionContext>
        </HostDirectoryReadingContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function rows(): HTMLElement[] {
  return screen.getAllByTestId("task-panel-bot-row");
}

function rowOf(chatId: string): HTMLElement {
  const row = rows().find((entry) => entry.dataset.chatId === chatId);
  if (row === undefined) throw new Error(`no row for ${chatId}`);
  return row;
}

function marks(): Readonly<Record<string, string | undefined>> {
  return Object.fromEntries(
    rows().map((row) => [row.dataset.chatId ?? "", row.dataset.chatPowers]),
  );
}

beforeEach(() => {
  taskPanelLayout.reset();
  freshThreads.startedFor = [];
  warmTask();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  resetNegotiatedManifests();
});

describe("a chat with no stated kind, in the task's own computer's list", () => {
  it("is not ready before its host's first answer, and a labelled bot beside it is not marked", () => {
    renderBotsTab();

    expect(marks().kindless).toBe("unknown");
    expect(marks().labelled).toBe("full");
    expect(within(rowOf("kindless")).getByText("Not ready yet")).not.toBeNull();
    expect(within(rowOf("labelled")).queryByText("Not ready yet")).toBeNull();
  });

  it("is not ready again when the status connection is lost and its answer is cleared", () => {
    renderBotsTab();
    setResult({ kindlessAreUpdating: true });
    expect(marks().kindless).toBe("updating");

    setResult(null);

    expect(marks().kindless).toBe("unknown");
    expect(marks().labelled).toBe("full");
  });

  it("is read-only until updated after a run that never named it", () => {
    renderBotsTab();
    setResult({});
    expect(marks().kindless).toBe("updating");
    expect(
      within(rowOf("kindless")).getByText("Read-only until updated"),
    ).not.toBeNull();
  });
});

describe("the older computer named by the row", () => {
  it("explains the bot's own computer on hover and focus, and keeps focus through an update", async () => {
    runsOlder(OTHER);
    renderBotsTab();
    const name = within(rowOf("labelled-elsewhere")).getByRole("button", {
      name: "labelled-elsewhere",
    });
    const notice =
      "This bot is on Studio Mac, which runs an older Traycer. Update Traycer there to use it from here.";
    const user = userEvent.setup();
    await user.hover(name);
    expect((await screen.findByRole("tooltip")).textContent).toBe(notice);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => name.focus());
    expect(screen.getByRole("tooltip").textContent).toBe(notice);
    act(() => {
      recordNegotiatedHostMethods(OTHER, LANE_METHODS);
    });
    expect(document.activeElement).toBe(name);
    expect(screen.queryByRole("tooltip")).toBeNull();
    runsOlder(OTHER);
    expect(document.activeElement).toBe(name);
  });

  it("names the task computer for its own bot and leaves a current computer's bot quiet", () => {
    runsOlder(HOST);
    renderBotsTab();
    act(() =>
      within(rowOf("labelled-elsewhere"))
        .getByRole("button", { name: "labelled-elsewhere" })
        .focus(),
    );
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() =>
      within(rowOf("labelled"))
        .getByRole("button", { name: "labelled" })
        .focus(),
    );
    expect(screen.getByRole("tooltip").textContent).toBe(
      "This bot is on Office PC, which runs an older Traycer. Update Traycer there to use it from here.",
    );
  });

  it("names a thread's computer on its open button", () => {
    useTaskPanelStore.getState().setThreadFilter("tab-1", "all");
    runsOlder(OTHER);
    renderBotsTab();
    act(() => screen.getByTestId("task-panel-thread-row").focus());
    expect(screen.getByRole("tooltip").textContent).toBe(
      "This thread is on Studio Mac, which runs an older Traycer. Update Traycer there to use it from here.",
    );
  });
});

describe("a chat of another computer", () => {
  it("is not ready while it states no kind, with or without a result, and open once labelled", () => {
    renderBotsTab();
    expect(marks()["kindless-elsewhere"]).toBe("unknown");

    setResult({});

    expect(marks()["kindless-elsewhere"]).toBe("unknown");
    expect(
      within(rowOf("kindless-elsewhere")).getByText("Not ready yet"),
    ).not.toBeNull();
    expect(marks()["labelled-elsewhere"]).toBe("full");
  });

  it("is on an older Traycer once that computer is known to run one, labelled or not", () => {
    renderBotsTab();

    runsOlder(OTHER);

    expect(marks()["kindless-elsewhere"]).toBe("older");
    expect(marks()["labelled-elsewhere"]).toBe("older");
    expect(
      within(rowOf("kindless-elsewhere")).getByText("On an older Traycer"),
    ).not.toBeNull();
    // The task's own computer is unaffected.
    expect(marks().labelled).toBe("full");
    expect(screen.queryByTestId("chat-migration-row")).toBeNull();
  });
});

describe("a chat this window made onto another computer that runs an older Traycer", () => {
  afterEach(() => {
    forgetChatCreatedHere("kindless-elsewhere");
  });

  it("shows the lock and On an older Traycer while the task's own computer is a current one", () => {
    noteChatCreatedHere("kindless-elsewhere");
    renderBotsTab();
    expect(marks()["kindless-elsewhere"]).toBe("full");

    runsOlder(OTHER);

    expect(marks()["kindless-elsewhere"]).toBe("older");
    const line = within(rowOf("kindless-elsewhere")).getByText(
      "On an older Traycer",
    );
    expect(line.parentElement?.querySelector("svg.lucide-lock")).not.toBeNull();
    // The task's own computer is unaffected.
    expect(marks().labelled).toBe("full");
  });
});

describe("a task whose own computer runs an older Traycer", () => {
  it("marks only its own rows older, including a labelled bot, with no result ever", () => {
    renderBotsTab();

    runsOlder(HOST);

    expect(marks()).toEqual({
      kindless: "older",
      labelled: "older",
      "kindless-elsewhere": "unknown",
      "labelled-elsewhere": "full",
    });
    expect(
      within(rowOf("labelled")).getByText("On an older Traycer"),
    ).not.toBeNull();
  });

  it("says so once at the top of the task with Update now and no Try again", () => {
    renderBotsTab();
    expect(screen.queryByTestId("chat-migration-row")).toBeNull();

    runsOlder(HOST);

    const row = screen.getByTestId("chat-migration-row");
    expect(row.dataset.state).toBe("older-computer");
    expect(within(row).getByTestId("chat-migration-update")).not.toBeNull();
    expect(within(row).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("opens every row again once that computer offers the migration's methods", () => {
    renderBotsTab();
    runsOlder(HOST);
    expect(marks().labelled).toBe("older");

    act(() => {
      recordNegotiatedHostMethods(HOST, LANE_METHODS);
    });

    expect(marks().labelled).toBe("full");
    expect(marks().kindless).toBe("unknown");
    expect(screen.queryByTestId("chat-migration-row")).toBeNull();
  });
});

describe("New thread under a bot with no stated kind that a person may write to", () => {
  async function offersNewThread(chatId: string): Promise<boolean> {
    const more = within(rowOf(chatId)).queryByTestId(
      `epic-sidebar-more-${chatId}`,
    );
    if (more === null) return false;
    const user = userEvent.setup();
    await user.click(more);
    await screen.findByRole("menu");
    const offered =
      screen.queryByTestId(`task-panel-bot-new-thread-${chatId}`) !== null;
    await user.keyboard("{Escape}");
    return offered;
  }

  beforeEach(() => {
    recordNegotiatedHostManifest(
      HOST,
      manifestOf(BRANCH_COMPUTER_METHODS, {
        "epic.createChat": { major: 1, minor: 6 },
      }),
    );
  });

  afterEach(() => {
    forgetChatCreatedHere("kindless");
  });

  it("is not offered while the chat is only being updated: nothing says it is open", async () => {
    renderBotsTab();
    setResult({ kindlessAreUpdating: true });

    expect(await offersNewThread("kindless")).toBe(false);
    expect(await offersNewThread("labelled")).toBe(true);
  });

  it("is offered under a chat this window made", async () => {
    noteChatCreatedHere("kindless");
    renderBotsTab();

    expect(marks().kindless).toBe("full");
    expect(await offersNewThread("kindless")).toBe(true);
  });
});
