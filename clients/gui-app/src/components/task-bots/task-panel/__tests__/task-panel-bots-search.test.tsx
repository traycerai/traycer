import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import {
  summarizeTaskBots,
  type TaskBotSummary,
  type TaskChatRow,
} from "../task-bots-model";
import type { TaskBotsSearch } from "../use-task-bots-search";
import {
  TaskBotsSearchField,
  TaskBotsSearchResults,
} from "../task-panel-bots-search";
import {
  useChatTranscriptJumpStore,
  chatTranscriptJumpKey,
} from "@/stores/chats/chat-transcript-jump-store";

const openBotTab = vi.hoisted(() => vi.fn());
const search = vi.hoisted(() => ({ current: null as TaskBotsSearch | null }));
vi.mock("../use-task-bots-search", () => ({
  useTaskBotsSearch: () => {
    if (search.current === null) throw new Error("missing search fixture");
    return search.current;
  },
}));
vi.mock("../task-panel-open", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../task-panel-open")>()),
  openBotTab,
}));
vi.mock("../task-panel-parts", () => ({
  PanelGroupHeading: ({ label }: { readonly label: string }) => (
    <h2>{label}</h2>
  ),
}));
vi.mock("../use-thread-display-title", () => ({
  useThreadDisplayTitle: ({ thread }: { readonly thread: TaskChatRow }) =>
    thread.title,
}));
vi.mock("../use-open-cloud-task-chat", () => ({
  useOpenCloudTaskChat: () => vi.fn(),
  useTeammateChatLine: () => "Teammate",
}));
vi.mock("@/hooks/chats/use-open-task-chat-search-hit", () => ({
  useOpenTaskChatSearchHit: () => vi.fn(),
}));
vi.mock("@/lib/bots-in-tasks/use-chat-powers", () => ({
  useChatPowers: () => "full",
}));
vi.mock("@/hooks/ui/use-virtual-keyboard-inset", () => ({
  useVirtualKeyboardInset: () => 0,
}));
vi.mock("@/lib/mobile-app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mobile-app")>()),
  isMobileApp: () => false,
}));

const EPIC_ID = "task-search-component";
const HOST_ID = "session-host";

function chat(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return {
    id,
    title: id,
    parentId: null,
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST_ID,
    userId: "user-1",
    pendingMove: false,
    ...overrides,
  };
}

function bot(id: string, title: string): TaskChatRow {
  return chat(id, { title, chatKind: "bot" });
}

function message(chatId: string): ChatSearchMessageMatch {
  return {
    epicId: EPIC_ID,
    ownerUserId: "user-1",
    chatId,
    title: `Title ${chatId}`,
    lifecycleState: "active",
    updatedAt: 1,
    matchCount: 1,
    best: {
      messageId: `${chatId}-message`,
      tier: "assistant",
      createdAt: 1,
      interAgent: false,
      truncated: false,
      snippet: { text: "the matching passage", highlights: [] },
    },
    messages: [],
  };
}

function resultState(input: {
  readonly chats?: TaskChatRow[];
  readonly messages?: TaskBotsSearch["messages"];
  readonly unsupported?: boolean;
}): TaskBotsSearch {
  const chats = input.chats ?? [bot("bot", "Searchable helper")];
  const bots = summarizeTaskBots({
    chats,
    artifactIds: [],
    activity: EMPTY_EPIC_AGENT_ACTIVITY,
    needsYou: new Map(),
    failures: new Map(),
  });
  const rawMessages =
    input.messages?.kind === "ready" ? input.messages.messages : [];
  // Use the production model so result placement and title rows remain connected.
  const built = taskSearchResultsForFixture(chats, bots, rawMessages);
  return {
    results: built,
    messages: input.messages ?? { kind: "absent" },
    messagesUnsupported: input.unsupported ?? false,
    client: null,
  };
}

function taskSearchResultsForFixture(
  chats: TaskChatRow[],
  bots: ReadonlyArray<TaskBotSummary>,
  messages: ReadonlyArray<ChatSearchMessageMatch>,
) {
  return taskSearchResults({
    query: "search",
    chats,
    artifactIds: [],
    bots,
    teammates: [],
    showArchived: false,
    messages,
  });
}

import { taskSearchResults } from "../task-bots-search-model";

function Results(): React.ReactNode {
  return (
    <TaskBotsSearchResults
      epicId={EPIC_ID}
      sessionHostId={HOST_ID}
      query="search"
      bots={summarizeTaskBots({
        chats: [bot("bot", "Searchable helper")],
        artifactIds: [],
        activity: EMPTY_EPIC_AGENT_ACTIVITY,
        needsYou: new Map(),
        failures: new Map(),
      })}
      showArchived={false}
    />
  );
}

function ready(messages: ChatSearchMessageMatch[]): TaskBotsSearch["messages"] {
  return {
    kind: "ready",
    messages,
    expansionBase: {
      query: "search",
      scope: { kind: "current-task", epicId: EPIC_ID },
      tiers: null,
      roleFilter: "any",
      dateRange: null,
      harness: null,
      mode: "ranked",
    },
    showMore: null,
    loadingMore: false,
    loadMoreError: null,
  };
}

beforeEach(() => {
  search.current = resultState({});
  openBotTab.mockReset();
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});
afterEach(cleanup);

describe("TaskBotsSearchField", () => {
  it("clears the query on Escape and marks the key handled", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <TaskBotsSearchField value="search" onValueChange={onValueChange} />,
    );
    const input = screen.getByTestId("task-panel-bots-search-input");
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onValueChange).toHaveBeenCalledWith("");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onValueChange).toHaveBeenCalledTimes(2);

    cleanup();
    render(<TaskBotsSearchField value="" onValueChange={onValueChange} />);
    const emptyEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    screen
      .getByTestId("task-panel-bots-search-input")
      .dispatchEvent(emptyEscape);
    expect(emptyEscape.defaultPrevented).toBe(false);
    expect(onValueChange).toHaveBeenCalledTimes(2);
  });
});

describe("TaskBotsSearchResults", () => {
  it("starts empty, then shows title results and opens a bot tab", async () => {
    const user = userEvent.setup();
    search.current = resultState({ chats: [bot("bot", "Quiet helper")] });
    const { rerender } = render(<Results />);
    expect(
      screen.queryByRole("button", { name: /Searchable helper/ }),
    ).toBeNull();
    search.current = resultState({ chats: [bot("bot", "Searchable helper")] });
    // useTaskBotsSearch reads the new state on rerender.
    rerender(<Results />);
    const row = await screen.findByRole("button", {
      name: /Searchable helper/,
    });
    await user.click(row);
    expect(openBotTab).toHaveBeenCalledWith(
      EPIC_ID,
      expect.objectContaining({ id: "bot" }),
      HOST_ID,
    );
  });

  it("jumps to the best message on the task session host", async () => {
    const user = userEvent.setup();
    search.current = resultState({ messages: ready([message("bot")]) });
    render(<Results />);
    await user.click(screen.getByTestId("task-panel-bots-search-message"));
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, "bot")
      ]?.target,
    ).toEqual({ kind: "message", messageId: "bot-message" });
  });

  it.each([
    ["pending", { kind: "loading" }],
    ["empty", ready([])],
    ["error", { kind: "error", message: "Host unavailable" }],
  ] as const)(
    "retains title matches while message search is %s",
    (state, messages) => {
      search.current = resultState({ messages });
      render(<Results />);
      expect(screen.getByText("Searchable helper")).toBeTruthy();
      if (state === "pending")
        expect(
          screen.getByTestId("task-panel-bots-search-loading"),
        ).toBeTruthy();
      if (state === "empty")
        expect(screen.queryByTestId("task-panel-bots-search-empty")).toBeNull();
      if (state === "error")
        expect(screen.getByRole("alert").textContent).toBe("Host unavailable");
    },
  );

  it("shows unsupported message search while retaining title matches", () => {
    search.current = resultState({ unsupported: true });
    render(<Results />);
    expect(screen.getByText("Searchable helper")).toBeTruthy();
    expect(
      screen.getByTestId("task-panel-bots-search-unsupported"),
    ).toBeTruthy();
  });

  it("shows both settled empty messages when neither titles nor messages match", () => {
    search.current = resultState({ chats: [], messages: ready([]) });
    render(<Results />);
    expect(screen.getByTestId("task-panel-bots-search-empty").textContent).toBe(
      "No agents match your search.…and no messages match.",
    );
  });
});
