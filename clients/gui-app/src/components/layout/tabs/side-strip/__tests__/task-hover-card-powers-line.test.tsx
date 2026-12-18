import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CHAT_POWERS_ROW_LINE } from "@/lib/bots-in-tasks/chat-powers";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { TaskHoverCard } from "../task-hover-card";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";

/**
 * A bot of an open task whose chat is read-only or set aside shows the Bots
 * tab's lock and row line in place of its state word, and no New thread; a bot
 * a person may write to keeps its state word.
 */

const OPEN_TASK = "task-hover-open";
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
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

beforeEach(() => {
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
            environmentName: null,
            counts: null,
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

function openTaskWithBot(chatKind: "bot" | null): void {
  warmEpic(OPEN_TASK, [
    chatProjection("bot-1", {
      title: "A bot",
      userId: OWNER,
      hostId: SESSION_HOST,
      ...(chatKind === null ? {} : { chatKind }),
    }),
  ]);
}

const READ_ONLY_ROWS = [
  {
    why: "an update result that names nothing, as before any run",
    result: { runId: 0 },
    line: CHAT_POWERS_ROW_LINE.unknown,
  },
  {
    why: "named unchecked",
    result: {
      uncheckedChatIds: [
        { ownerUserId: OWNER, chatId: "bot-1", reason: "no-evidence" },
      ],
    },
    line: CHAT_POWERS_ROW_LINE.unchecked,
  },
  {
    why: "being updated",
    result: { kindlessAreUpdating: true },
    line: CHAT_POWERS_ROW_LINE.updating,
  },
  {
    why: "set aside",
    result: { setAsideChatIds: [{ ownerUserId: OWNER, chatId: "bot-1" }] },
    line: CHAT_POWERS_ROW_LINE["set-aside"],
  },
] as const;

describe("a bot row on the hover card of an open task", () => {
  it.each(READ_ONLY_ROWS)(
    "says the Bots tab's line with a lock in place of its state word, and offers no New thread, for a kind-less bot with $why",
    ({ result, line }) => {
      openTaskWithBot(null);
      renderCard(OPEN_TASK);
      setResult(result);

      const row = screen.getByText(line);
      expect(row).not.toBeNull();
      // The lock sits beside the line, inside the row's button.
      expect(row.previousElementSibling?.tagName.toLowerCase()).toBe("svg");
      expect(screen.queryByTestId("bot-activity-word")).toBeNull();
      expect(offersNewThread()).toBe(false);
    },
  );

  it("keeps its state word, with no lock line and no New thread, for a kind-less bot while the task has no update result", () => {
    openTaskWithBot(null);
    renderCard(OPEN_TASK);

    expect(screen.getByTestId("bot-activity-word").textContent).toBe("Idle");
    for (const line of Object.values(CHAT_POWERS_ROW_LINE)) {
      expect(screen.queryByText(line)).toBeNull();
    }
    expect(offersNewThread()).toBe(false);
  });

  it("on a computer that runs an older Traycer says its line with no update result too", () => {
    recordNegotiatedHostManifest(SESSION_HOST, {
      "epic.createChat": { major: 1, minor: 6 },
      "epic.listChatRecords": { major: 1, minor: 1 },
    });
    openTaskWithBot("bot");
    renderCard(OPEN_TASK);

    expect(screen.getByText(CHAT_POWERS_ROW_LINE.older)).not.toBeNull();
    expect(offersNewThread()).toBe(false);
  });

  it("keeps its state word and New thread for a bot a person may write to", () => {
    openTaskWithBot("bot");
    renderCard(OPEN_TASK);
    setResult({});

    expect(screen.getByTestId("bot-activity-word").textContent).toBe("Idle");
    expect(offersNewThread()).toBe(true);
    for (const line of Object.values(CHAT_POWERS_ROW_LINE)) {
      expect(screen.queryByText(line)).toBeNull();
    }
  });

  it("returns to its state word once the chat is stated a bot", () => {
    openTaskWithBot(null);
    renderCard(OPEN_TASK);
    setResult({ kindlessAreUpdating: true });
    expect(screen.getByText(CHAT_POWERS_ROW_LINE.updating)).not.toBeNull();

    stateKind("bot");

    expect(screen.getByTestId("bot-activity-word").textContent).toBe("Idle");
    expect(screen.queryByText(CHAT_POWERS_ROW_LINE.updating)).toBeNull();
  });
});
