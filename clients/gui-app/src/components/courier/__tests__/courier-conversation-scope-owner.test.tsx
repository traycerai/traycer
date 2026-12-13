import { use, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierThreadChip } from "@/components/courier/courier-thread-chips";
import { CourierPublishedThreadStart } from "@/components/courier/courier-published-thread-start";
import {
  TileChatOwnerContext,
  type TileChatOwner,
} from "@/components/courier/use-courier-chat";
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
import { useCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * The real conversation scope under a tile that names whose chat it shows: a
 * thread of the viewer's own heads its list with its own start and summary;
 * any other owner's copy under the same id reads none of the viewer's thread
 * and keeps the header its tile gives.
 */

const EPIC_ID = "epic-scope-owner";
const HOST_ID = "host-1";
const BOT_ID = "bot-1";
/** Unique per test: the summary store outlives a test and has no reset. */
let threadId = "thread-0";
let threadCount = 0;
const VIEWER = "viewer-1";
const TEAMMATE = "teammate-1";
const VIEWER_TITLE = "Viewer's own thread title";
const ANCHOR_ID = "anchor-1";
const REMOVED_AT = 1_700_000_000_000;
const PUBLISHED_LINE = "Started from a deleted message";

const MESSAGES: ChatMessage[] = [makeMessageAt(0, "user", 1_000)];

/** What the list would draw above its first row. */
function ListHeader(): ReactNode {
  return use(ChatTimelineHeaderContext);
}

/** The summary the scope published for this thread, as the chip would read it. */
function SummaryCount(): ReactNode {
  const summary = useCourierThreadSummary({
    hostId: HOST_ID,
    chatId: threadId,
  });
  return (
    <span data-testid="summary">{summary === null ? "none" : "some"}</span>
  );
}

/** What a bubble's body reads from the scope: the bot's name, and a thread chip for its own anchor. */
function BodyConsumer(): ReactNode {
  const scope = use(CourierChatScopeContext);
  return (
    <div data-testid="body">
      <span data-testid="bot-name">
        {scope === null ? "no scope" : scope.botName}
      </span>
      {scope === null ? null : (
        <CourierThreadChip
          scope={scope}
          anchorId={ANCHOR_ID}
          anchorText="the bubble's text"
          align="start"
        />
      )}
    </div>
  );
}

function renderScope(input: {
  /** The viewer's own thread under `threadId`, or none held. */
  readonly viewerThread: "stamped" | "unstamped" | "absent";
  readonly tileOwner: TileChatOwner | null;
  /** What the tile gives above the conversation, if anything. */
  readonly outer: ReactNode;
}): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Deploy bot",
      userId: VIEWER,
      hostId: HOST_ID,
      chatKind: "bot",
    }),
    ...(input.viewerThread === "absent"
      ? []
      : [
          chatProjection(threadId, {
            title: VIEWER_TITLE,
            userId: VIEWER,
            hostId: HOST_ID,
            chatKind: "thread",
            threadOf: BOT_ID,
            anchorMessageId: ANCHOR_ID,
            anchorAt: 1_000,
            anchorRemovedAt:
              input.viewerThread === "stamped" ? REMOVED_AT : undefined,
          }),
        ]),
  ]);
  const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (session === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(session, HOST_ID);
  const scope = (
    <ChatTimelineHeaderContext value={input.outer}>
      <CourierConversationScope
        taskId={EPIC_ID}
        chatId={threadId}
        sessionHostId={HOST_ID}
        messageInput={false}
        loaded
        messages={MESSAGES}
        transcriptWindow={null}
      >
        <ListHeader />
        <SummaryCount />
        <BodyConsumer />
      </CourierConversationScope>
    </ChatTimelineHeaderContext>
  );
  render(
    <EpicSessionContext value={session}>
      {input.tileOwner === null ? (
        scope
      ) : (
        <TileChatOwnerContext value={input.tileOwner}>
          {scope}
        </TileChatOwnerContext>
      )}
    </EpicSessionContext>,
  );
}

beforeEach(() => {
  threadCount += 1;
  threadId = `thread-${String(threadCount)}`;
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

const TEAMMATES_COPY: TileChatOwner = {
  hostId: "their-host",
  userId: TEAMMATE,
};
const OWN_COPY: TileChatOwner = { hostId: HOST_ID, userId: VIEWER };

describe("a published teammate copy whose id is one of the viewer's own threads", () => {
  it.each([
    { viewerThread: "unstamped", teammateStamped: true },
    { viewerThread: "stamped", teammateStamped: true },
    { viewerThread: "unstamped", teammateStamped: false },
    { viewerThread: "stamped", teammateStamped: false },
  ] as const)(
    "shows none of the viewer's thread (viewer's $viewerThread, teammate stamped: $teammateStamped)",
    ({ viewerThread, teammateStamped }) => {
      renderScope({
        viewerThread,
        tileOwner: TEAMMATES_COPY,
        outer: teammateStamped ? <CourierPublishedThreadStart /> : null,
      });

      expect(screen.queryByText(VIEWER_TITLE)).toBeNull();
      expect(screen.queryByText(/Started by/)).toBeNull();
      expect(screen.queryByText(PUBLISHED_LINE) !== null).toBe(teammateStamped);
      expect(screen.getByTestId("summary").textContent).toBe("none");
    },
  );
});

describe("the viewer's own thread", () => {
  it("draws its own start and publishes its summary, and an outer header stands aside", () => {
    renderScope({
      viewerThread: "stamped",
      tileOwner: OWN_COPY,
      outer: <CourierPublishedThreadStart />,
    });

    expect(screen.getByText(/Started by/).textContent).toBe(
      "Started by you from a deleted message",
    );
    expect(screen.queryByText(PUBLISHED_LINE)).toBeNull();
    expect(screen.getByTestId("summary").textContent).toBe("some");
  });

  it("draws its own start when the tile names no owner", () => {
    renderScope({ viewerThread: "unstamped", tileOwner: null, outer: null });

    expect(screen.getAllByText(VIEWER_TITLE).length).toBeGreaterThan(0);
    expect(screen.getByText(/Started by/).textContent).toMatch(
      /^Started by you from a message/,
    );
  });
});

describe("the viewer's own cloud-only copy, which the task holds no thread for", () => {
  it("keeps the line its tile gives and draws no start of its own", () => {
    renderScope({
      viewerThread: "absent",
      tileOwner: OWN_COPY,
      outer: <CourierPublishedThreadStart />,
    });

    expect(screen.getByText(PUBLISHED_LINE)).not.toBeNull();
    expect(screen.queryByText(/Started by/)).toBeNull();
    expect(screen.getByTestId("summary").textContent).toBe("none");
  });
});

describe("the body of another owner's copy under a viewer thread's id", () => {
  it.each(["unstamped", "stamped"] as const)(
    "reads neither the viewer's bot name nor the viewer's thread chip (viewer's thread %s)",
    (viewerThread) => {
      renderScope({
        viewerThread,
        tileOwner: TEAMMATES_COPY,
        outer: null,
      });

      expect(screen.getByTestId("bot-name").textContent).toBe("no scope");
      expect(screen.queryByTestId("courier-thread-chip")).toBeNull();
      expect(screen.queryByText(VIEWER_TITLE)).toBeNull();
      expect(screen.queryByText("Deploy bot")).toBeNull();
    },
  );

  it("still gives the viewer's own copy its bot and thread chip", () => {
    renderScope({
      viewerThread: "unstamped",
      tileOwner: OWN_COPY,
      outer: null,
    });

    expect(screen.getByTestId("bot-name").textContent).toBe("Deploy bot");
    expect(screen.getByTestId("courier-thread-chip")).not.toBeNull();
  });
});

describe("a local bot's own conversation under a tile that names its owner", () => {
  it("keeps its scope, though the bot is no thread", () => {
    warmEpic(EPIC_ID, [
      chatProjection(BOT_ID, {
        title: "Deploy bot",
        userId: VIEWER,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
    ]);
    const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (session === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(session, HOST_ID);

    render(
      <EpicSessionContext value={session}>
        <TileChatOwnerContext value={OWN_COPY}>
          <CourierConversationScope
            taskId={EPIC_ID}
            chatId={BOT_ID}
            sessionHostId={HOST_ID}
            messageInput
            loaded
            messages={MESSAGES}
            transcriptWindow={null}
          >
            <BodyConsumer />
          </CourierConversationScope>
        </TileChatOwnerContext>
      </EpicSessionContext>,
    );

    expect(screen.getByTestId("bot-name").textContent).toBe("Deploy bot");
  });
});
