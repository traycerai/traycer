import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { TaskHoverCard } from "../task-hover-card";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";

/**
 * New thread on a task's hover card is offered only under a bot a person may
 * write to, as the bot's message box says: not while its chat is being
 * updated or could not be checked, and again once it is a stated bot. A task
 * that is not open has no migration state to read, so only a stated bot is
 * open there.
 */

const OPEN_TASK = "task-hover-open";
const CLOSED_TASK = "task-hover-closed";
/** The computer an open task's session runs on in these fixtures. */
const SESSION_HOST = "test-host";
const OWNER = "owner-1";

const closedTask = vi.hoisted((): { rows: unknown[] } => ({ rows: [] }));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "owner-1",
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "test-host",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({}),
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({
    data: { kind: "snapshot", chats: closedTask.rows },
    isError: false,
    fetchStatus: "idle",
  }),
}));
vi.mock("../task-card-status", () => ({ TaskCardStatus: () => null }));

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

beforeEach(() => {
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useThreadReadStore.setState({ byChatId: {} });
  recordNegotiatedHostManifest(SESSION_HOST, {
    "epic.createChat": { major: 1, minor: 6 },
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  resetNegotiatedManifests();
  closedTask.rows = [];
});

function renderCard(taskId: string): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TaskHoverCard
          task={{
            id: taskId,
            title: "A task",
            onOpen: () => undefined,
            servingHostId: null,
            tabId: "tab-1",
            factoryBadge: null,
            close: {
              label: "Close",
              testId: "tab-close-task-1",
              disabled: false,
              onClose: () => undefined,
            },
          }}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function offersNewThread(): boolean {
  return screen.queryByRole("button", { name: "New thread" }) !== null;
}

function setResult(result: Partial<ChatMigrationResult>): void {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not open");
  act(() => {
    handle.store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: { ...DONE, ...result },
        lastFinished: null,
      },
    });
  });
}

function stateKind(chatKind: "bot"): void {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not open");
  const { chats } = handle.store.getState();
  act(() => {
    handle.store.setState({
      chats: {
        ...chats,
        byId: Object.fromEntries(
          Object.entries(chats.byId).map(([id, chat]) => [
            id,
            { ...chat, chatKind },
          ]),
        ),
      },
    });
  });
}

function openTaskWithKindlessBot(): void {
  warmEpic(OPEN_TASK, [
    chatProjection("bot-1", {
      title: "A bot",
      userId: OWNER,
      hostId: SESSION_HOST,
    }),
  ]);
}

describe("the hover card of an open task", () => {
  it.each([
    [
      "is named unchecked",
      { uncheckedChatIds: [{ ownerUserId: OWNER, chatId: "bot-1" }] },
    ],
    ["is being updated", { kindlessAreUpdating: true }],
  ] as const)(
    "offers no New thread under a kind-less bot that %s, and offers it once the bot is stated",
    (_title, result) => {
      openTaskWithKindlessBot();
      renderCard(OPEN_TASK);
      setResult(result);
      expect(screen.getByText("A bot")).not.toBeNull();
      expect(offersNewThread()).toBe(false);

      stateKind("bot");

      expect(offersNewThread()).toBe(true);
    },
  );
});

describe("the hover card of an open task, under a bot with no stated kind that a person may write to", () => {
  afterEach(() => {
    forgetChatCreatedHere("bot-1");
  });

  it("offers New thread under a chat the lane names exempt", () => {
    openTaskWithKindlessBot();
    renderCard(OPEN_TASK);

    setResult({
      kindlessAreUpdating: true,
      exemptChatIds: [{ ownerUserId: OWNER, chatId: "bot-1" }],
    });

    expect(offersNewThread()).toBe(true);
  });

  it("offers New thread under a chat this window made", () => {
    noteChatCreatedHere("bot-1");
    openTaskWithKindlessBot();

    renderCard(OPEN_TASK);

    expect(offersNewThread()).toBe(true);
  });

  it("offers New thread under a team computer's chat, which its host says it never sorts", () => {
    openTaskWithKindlessBot();
    renderCard(OPEN_TASK);

    setResult({ sortsChats: false });

    expect(offersNewThread()).toBe(true);
  });

  it("offers none while the chat is only being updated, beside them", () => {
    openTaskWithKindlessBot();
    renderCard(OPEN_TASK);

    setResult({ kindlessAreUpdating: true });

    expect(offersNewThread()).toBe(false);
  });
});

describe("the hover card of a task that is not open", () => {
  function row(chatKind: "bot" | null) {
    return {
      chatId: "bot-1",
      ownerUserId: OWNER,
      originHostId: SESSION_HOST,
      title: "A bot",
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 1,
      visibility: "private",
      origin: "own",
      docResident: false,
      head: null,
      evicted: false,
      pendingMove: false,
      ...(chatKind === null ? {} : { chatKind }),
    };
  }

  it("offers no New thread under a kind-less bot, which only its computer can say is open", () => {
    closedTask.rows = [row(null)];

    renderCard(CLOSED_TASK);

    expect(screen.getByText("A bot")).not.toBeNull();
    expect(offersNewThread()).toBe(false);
  });

  it("offers New thread under a bot its record states", () => {
    closedTask.rows = [row("bot")];

    renderCard(CLOSED_TASK);

    expect(offersNewThread()).toBe(true);
  });
});

describe("the hover card's links to the task's column panels", () => {
  /** Five bots, one more than the card lists, and a thread waiting unread. */
  function openTaskWithMoreBotsAndAThread(): void {
    const bots = [1, 2, 3, 4, 5].map((index) =>
      chatProjection(`bot-${String(index)}`, {
        title: `Bot ${String(index)}`,
        chatKind: "bot",
        userId: OWNER,
        hostId: SESSION_HOST,
        createdAt: index,
      }),
    );
    // The person last saw the thread before it moved.
    useThreadReadStore.setState({
      byChatId: { "thread-1": { following: undefined, lastSeenAt: 1 } },
    });
    warmEpic(OPEN_TASK, [
      ...bots,
      chatProjection("thread-1", {
        title: "A thread",
        chatKind: "thread",
        threadOf: "bot-1",
        userId: OWNER,
        hostId: SESSION_HOST,
        createdAt: 6,
        updatedAt: 6,
      }),
    ]);
  }

  function switchOff(
    ...regions: ReadonlyArray<"railBots" | "railThreads" | "railAgents">
  ) {
    for (const region of regions) {
      useLayoutStore.getState().setRegionValues(region, { shown: "hidden" });
    }
  }

  it("offers the full panel, the remaining bots and the Threads link while their panels show", () => {
    openTaskWithMoreBotsAndAThread();
    renderCard(OPEN_TASK);

    expect(
      screen.getByRole("button", { name: "Open the full panel" }),
    ).not.toBeNull();
    expect(screen.getByText("1 more bot")).not.toBeNull();
    expect(screen.getByText("Threads")).not.toBeNull();
  });

  it("falls back to Agents for them: Bots off alone leaves every link", () => {
    openTaskWithMoreBotsAndAThread();
    switchOff("railBots");
    renderCard(OPEN_TASK);

    expect(
      screen.getByRole("button", { name: "Open the full panel" }),
    ).not.toBeNull();
    expect(screen.getByText("1 more bot")).not.toBeNull();
  });

  it("hides the full panel and the remaining bots when Bots and Agents are both off", () => {
    openTaskWithMoreBotsAndAThread();
    switchOff("railBots", "railAgents");
    renderCard(OPEN_TASK);

    expect(
      screen.queryByRole("button", { name: "Open the full panel" }),
    ).toBeNull();
    expect(screen.queryByText("1 more bot")).toBeNull();
    expect(screen.getByText("Threads")).not.toBeNull();
  });

  it("hides the Threads link when Threads and Agents are both off", () => {
    openTaskWithMoreBotsAndAThread();
    switchOff("railThreads", "railAgents");
    renderCard(OPEN_TASK);

    expect(screen.queryByText("Threads")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open the full panel" }),
    ).not.toBeNull();
  });
});
