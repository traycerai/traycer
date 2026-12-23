import { createRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { LegendListRef } from "@legendapp/list/react";
import { ChatEmptyState } from "@/components/chat/chat-empty-state";
import { ChatTimeline } from "@/components/chat/chat-timeline";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierChatIdContext } from "@/components/courier/courier-thread-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { makeMessage } from "./chat-message-fixtures";
import {
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  settleLegendList,
} from "./legend-list-test-environment";

const TASK_ID = "task-empty-bot-start";
const HOST_ID = "host-empty-bot-start";
const BOT_ID = "bot-empty-bot-start";
const OTHER_BOT_ID = "bot-made-by-another-bot";
const WORKER_ID = "worker-empty-bot-start";
const THREAD_ID = "thread-empty-bot-start";

/** The chats that stay out of the empty start's greeting: none draws any. */
const GONE_TESTIDS = [
  "new-bot-intro",
  "new-bot-waiting",
  "intro-choices",
  "chat-greeting-intro",
];

function warmTask(): void {
  const base = { userId: "owner-1", hostId: HOST_ID, chatKind: "bot" } as const;
  warmEpic(TASK_ID, [
    chatProjection(BOT_ID, { ...base, title: "" }),
    chatProjection(OTHER_BOT_ID, { ...base, title: "Release notes" }),
    chatProjection(WORKER_ID, { ...base, title: "", parentId: BOT_ID }),
    chatProjection(THREAD_ID, {
      ...base,
      title: "",
      chatKind: "thread",
      threadOf: BOT_ID,
    }),
  ]);
}

function inTask(chatId: string, skin: boolean, child: ReactNode): ReactNode {
  const session = __getOpenEpicRegistryForTests().peek(TASK_ID);
  if (session === null) throw new Error(`${TASK_ID} is not warm`);
  handleHostIds.set(session, HOST_ID);
  return (
    <EpicSessionContext value={session}>
      <CourierSkinContext value={skin}>
        <CourierChatIdContext value={chatId}>{child}</CourierChatIdContext>
      </CourierSkinContext>
    </EpicSessionContext>
  );
}

beforeEach(() => {
  warmTask();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function expectNoGreeting(): void {
  for (const testId of GONE_TESTIDS) {
    expect(screen.queryByTestId(testId)).toBeNull();
  }
}

describe("a new bot's empty conversation", () => {
  it("draws the bot's mascot and its name, and no greeting, choices or waiting mascot", () => {
    render(inTask(BOT_ID, true, <ChatEmptyState />));

    const start = screen.getByTestId("courier-empty-start");
    expect(start.textContent).toBe("New bot");
    expect(
      start.querySelector(`[data-testid="bot-mascot-${BOT_ID}"]`),
    ).not.toBeNull();
    expectNoGreeting();
    expect(screen.queryByText("Start the conversation")).toBeNull();
  });

  it("names the bot by its title once it has one, with no note under it", () => {
    render(inTask(OTHER_BOT_ID, true, <ChatEmptyState />));

    const start = screen.getByTestId("courier-empty-start");
    expect(start.textContent).toBe("Release notes");
    expect(start.querySelector("p")).toBeNull();
    expect(
      start.querySelector(`[data-testid="bot-mascot-${OTHER_BOT_ID}"]`),
    ).not.toBeNull();
  });

  it.each([
    ["a bot's worker", WORKER_ID],
    ["a thread", THREAD_ID],
  ])("leaves %s with the plain empty state", (_case, chatId) => {
    render(inTask(chatId, true, <ChatEmptyState />));

    expect(screen.queryByTestId("courier-empty-start")).toBeNull();
    expect(screen.getByText("Start the conversation")).not.toBeNull();
  });

  it("leaves a chat not drawn as a conversation with the plain empty state", () => {
    render(inTask(BOT_ID, false, <ChatEmptyState />));

    expect(screen.queryByTestId("courier-empty-start")).toBeNull();
    expect(screen.getByText("Start the conversation")).not.toBeNull();
  });
});

describe("a bot's conversation in its timeline", () => {
  beforeEach(() => {
    installLegendListViewportMetrics();
    installLegendListTestClock();
  });

  afterEach(() => {
    restoreLegendListTestClock();
  });

  function renderTimeline(messageCount: number): void {
    const messages = Array.from({ length: messageCount }, (_unused, index) =>
      makeMessage(index, "user"),
    );
    render(
      inTask(
        OTHER_BOT_ID,
        true,
        <div style={{ height: 700, width: 800 }}>
          <ChatTimeline
            oldHistory={null}
            rows={transcriptListRows({
              window: null,
              rendered: messages,
              splitLongTurns: true,
              oldHistory: null,
            })}
            taskTitle="Test transcript"
            backgroundToolBlockIds={new Set<string>()}
            getMessageActions={() => null}
            nextStepActions={null}
            listRef={createRef<LegendListRef | null>()}
            isTranscriptWindowInvalidated={false}
            className="h-full"
            data-testid={undefined}
            onItemSizeChanged={undefined}
            navigationHighlightedMessageId={undefined}
            navigationHighlightedBlockId={undefined}
          />
        </div>,
      ),
    );
  }

  it("draws the empty start while the bot, made by another bot, has no message", () => {
    renderTimeline(0);

    expect(screen.getByTestId("courier-empty-start").textContent).toBe(
      "Release notes",
    );
    expectNoGreeting();
  });

  it("draws the brief it was sent as its conversation, with no empty start and no greeting", async () => {
    renderTimeline(1);
    await act(async () => {
      await settleLegendList();
    });

    expect(screen.queryByTestId("courier-empty-start")).toBeNull();
    expect(document.querySelectorAll("[data-message-id]")).toHaveLength(1);
    expectNoGreeting();
  });
});
