import { memo, use, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  makeAssistantMessage,
  makeMessageAt,
} from "@/components/chat/__tests__/chat-message-fixtures";
import {
  IDLE,
  asListed,
  drawRun,
  outsideRow,
  ownerRow,
  priya,
} from "./courier-outside-folds-support";
import {
  NewActivityLineContext,
  useCourierThreadMarks,
} from "@/components/courier/courier-thread-context";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import {
  ChatUnreadScope,
  CourierThreadProvider,
  type CourierUnreadReport,
} from "@/components/courier/courier-thread-provider";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { useCourierGroupChatStore } from "@/stores/courier/courier-group-chat-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

const CHAT_ID = "bot-marks-identity";
/** Ten minutes before a local midnight. */
const EVENING = new Date(2026, 5, 10, 23, 50).getTime();
const ASKED_AT = EVENING - 120_000;
const ANSWERED_AT = EVENING - 60_000;

const drawn: Array<CourierThreadMarks> = [];

const Consumer = memo(function Consumer(): ReactNode {
  const marks = useCourierThreadMarks();
  if (marks !== null) drawn.push(marks);
  return null;
});
const CONSUMER = <Consumer />;

function asked(): ChatMessage {
  return makeMessageAt(0, "user", ASKED_AT);
}

function answered(): ChatMessage {
  return {
    ...makeMessageAt(1, "assistant", ANSWERED_AT),
    segments: [
      {
        id: "reply",
        kind: "text",
        markdown: "Done.",
        isStreaming: false,
        externalReply: { sendId: "reply", status: "posted" },
      },
    ],
  };
}

/** A turn that ends on a card, so its run's time shows once it has ended. */
function working(runState: ChatMessage["runState"]): ChatMessage {
  return {
    ...makeAssistantMessage("message-working", "working"),
    createdAt: ANSWERED_AT,
    runState,
  };
}

const session = openStoreForTest({
  epicId: "epic-marks-identity",
  userId: null,
  factories: silentLaneFactories(),
  writeCommand: null,
});

const report = vi.fn<(report: CourierUnreadReport) => void>();

function tree(messages: ReadonlyArray<ChatMessage>, shown: boolean): ReactNode {
  return (
    <EpicSessionContext value={session}>
      <PaneVisibilityContext value={shown}>
        <CourierThreadProvider
          rows={transcriptListRows({
            window: null,
            rendered: messages,
            splitLongTurns: true,
            oldHistory: null,
          })}
          chatId={CHAT_ID}
          onUnreadLineChange={report}
        >
          {CONSUMER}
        </CourierThreadProvider>
      </PaneVisibilityContext>
    </EpicSessionContext>
  );
}

function latest(): CourierThreadMarks {
  const marks = drawn.at(-1);
  if (marks === undefined) throw new Error("the consumer never drew");
  return marks;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(EVENING);
  drawn.length = 0;
  report.mockClear();
  useCourierGroupChatStore.setState({ chatIds: {} });
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  session.store.setState({
    chatRecordListAuthoritative: true,
    chats: {
      allIds: [CHAT_ID],
      byId: {
        [CHAT_ID]: chatProjection(CHAT_ID, { updatedAt: EVENING }),
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the thread marks a bubble reads", () => {
  it("do not redraw it when the rows are rebuilt into equal marks", () => {
    const view = render(tree([asked(), answered()], true));
    expect(latest().botBubbleTime.size).toBe(1);
    expect(latest().personBubbleTime.size).toBe(1);
    const count = drawn.length;

    view.rerender(tree([asked(), answered()], true));

    expect(drawn.length).toBe(count);
  });

  it("redraw it when the day line moves at midnight", () => {
    render(tree([asked(), answered()], true));
    expect([...latest().dayBefore.values()]).toEqual(["Today"]);

    act(() => {
      vi.advanceTimersByTime(11 * 60_000);
    });

    expect([...latest().dayBefore.values()]).toEqual(["Yesterday"]);
  });

  it("uses the first line with new arrivals without an index and clears it on the next visit", () => {
    const { rows } = drawRun(
      [
        outsideRow(priya("seen", ASKED_AT - 4)),
        ownerRow("question", ASKED_AT - 2),
        outsideRow(priya("read", ASKED_AT)),
        outsideRow(priya("fresh", ANSWERED_AT)),
        ownerRow("next", ANSWERED_AT + 1),
        outsideRow(priya("later", ANSWERED_AT + 2)),
      ],
      IDLE,
      [],
      asListed,
    );
    function Mark() {
      return use(NewActivityLineContext);
    }
    const show = (visible: boolean) => (
      <EpicSessionContext value={session}>
        <PaneVisibilityContext value={visible}>
          <CourierThreadProvider
            rows={rows}
            chatId={CHAT_ID}
            onUnreadLineChange={report}
          >
            <Mark />
          </CourierThreadProvider>
        </PaneVisibilityContext>
      </EpicSessionContext>
    );
    useThreadReadStore.setState({
      byChatId: { [CHAT_ID]: { lastSeenAt: ASKED_AT } },
    });
    const view = render(show(true));
    const marked = rows.filter(
      (row) => row.kind === "hydrated" && row.activity?.content.kind === "head",
    )[1];
    expect(view.container.textContent).toBe(marked.key);
    expect(report).toHaveBeenLastCalledWith(null);
    act(() => {
      useThreadReadStore.setState({
        byChatId: { [CHAT_ID]: { lastSeenAt: EVENING } },
      });
    });
    expect(view.container.textContent).toBe(marked.key);
    view.rerender(show(false));
    view.rerender(show(true));
    expect(view.container.textContent).toBe("");
  });

  it("redraw it when the unread mark changes over the same rows", () => {
    const view = render(tree([asked(), answered()], true));
    expect(latest().unreadFrom).toBeNull();

    view.rerender(tree([asked(), answered()], false));
    act(() => {
      useThreadReadStore.setState({
        byChatId: { [CHAT_ID]: { lastSeenAt: ASKED_AT } },
      });
    });
    view.rerender(tree([asked(), answered()], true));

    expect(latest().unreadFrom).not.toBeNull();
    expect(latest().unreadCount).toBe(1);
  });

  it.each([ASKED_AT, ASKED_AT + 1])(
    "uses the opening read mark when the first list replaces cached time %i",
    (cached) => {
      function list(updatedAt: number, authoritative: boolean) {
        session.store.setState({
          chatRecordListAuthoritative: authoritative,
          chats: {
            allIds: [CHAT_ID],
            byId: { [CHAT_ID]: chatProjection(CHAT_ID, { updatedAt }) },
          },
        });
      }
      list(cached, false);
      useThreadReadStore.setState({
        byChatId: { [CHAT_ID]: { lastSeenAt: ASKED_AT } },
      });
      const messages = [asked(), answered()];
      const view = render(tree(messages, true));
      expect(latest().unreadCount).toBe(0);
      act(() => {
        useThreadReadStore.setState({
          byChatId: { [CHAT_ID]: { lastSeenAt: EVENING } },
        });
        list(ANSWERED_AT, true);
      });
      expect(latest().unreadCount).toBe(1);
      const showing = report.mock.lastCall?.[0]?.showing;
      expect(showing).toEqual({ after: ASKED_AT, openedAt: EVENING });
      act(() => list(EVENING + 1000, true));
      view.rerender(
        tree(
          [
            ...messages,
            { ...answered(), id: "later", createdAt: EVENING + 1000 },
          ],
          true,
        ),
      );
      expect(report.mock.lastCall?.[0]?.showing).toBe(showing);
      expect(latest().unreadCount).toBe(1);
    },
  );

  it("excludes a reply sent while the first list was in flight", () => {
    useThreadReadStore.setState({
      byChatId: { [CHAT_ID]: { lastSeenAt: ASKED_AT } },
    });
    session.store.setState({
      chatRecordListAuthoritative: false,
      chats: {
        allIds: [CHAT_ID],
        byId: { [CHAT_ID]: chatProjection(CHAT_ID, { updatedAt: ASKED_AT }) },
      },
    });
    render(
      tree(
        [
          asked(),
          answered(),
          { ...answered(), id: "later", createdAt: EVENING + 1000 },
        ],
        true,
      ),
    );
    act(() => {
      vi.advanceTimersByTime(2000);
      session.store.setState({
        chatRecordListAuthoritative: true,
        chats: {
          allIds: [CHAT_ID],
          byId: {
            [CHAT_ID]: chatProjection(CHAT_ID, { updatedAt: EVENING + 1000 }),
          },
        },
      });
    });
    expect(latest().unreadCount).toBe(1);
    expect(report.mock.lastCall?.[0]?.showing).toEqual({
      after: ASKED_AT,
      openedAt: EVENING,
    });
  });

  it("keeps a reply already listed on opening when the computer clock is ahead", () => {
    vi.setSystemTime(ASKED_AT - 1);
    useThreadReadStore.setState({
      byChatId: { [CHAT_ID]: { lastSeenAt: ASKED_AT } },
    });
    render(tree([asked(), answered()], true));
    expect(latest().unreadCount).toBe(1);
  });

  it("keeps the same showing across unloaded replies until the pane is hidden", () => {
    useThreadReadStore.setState({
      byChatId: { [CHAT_ID]: { lastSeenAt: ASKED_AT } },
    });
    const showing = () => report.mock.lastCall?.[0]?.showing;
    const messages = [asked(), answered()];
    const view = render(tree(messages, true));
    const first = showing();
    expect(first).toBeDefined();
    view.rerender(tree([asked()], true));
    expect(report).toHaveBeenLastCalledWith(null);
    view.rerender(tree(messages, true));
    expect(showing()).toBe(first);
    view.rerender(tree(messages, false));
    view.rerender(tree(messages, true));
    expect(showing()).toBeDefined();
    expect(showing()).not.toBe(first);
  });

  it("keeps the transcript and its original read mark while the chat kind resolves", () => {
    useThreadReadStore.setState({
      byChatId: { [CHAT_ID]: { lastSeenAt: ASKED_AT } },
    });
    vi.setSystemTime(ASKED_AT - 1);
    const tile = (bot: boolean) => (
      <EpicSessionContext value={session}>
        <ChatUnreadScope chatId={CHAT_ID} bot={bot}>
          <div data-testid="transcript" />
          <CourierThreadProvider
            rows={transcriptListRows({
              window: null,
              rendered: [asked(), answered()],
              splitLongTurns: true,
              oldHistory: null,
            })}
            chatId={CHAT_ID}
            onUnreadLineChange={report}
          >
            {CONSUMER}
          </CourierThreadProvider>
        </ChatUnreadScope>
      </EpicSessionContext>
    );
    const view = render(tile(false));
    const transcript = view.getByTestId("transcript");
    expect(latest().unreadCount).toBe(0);
    act(() => {
      useThreadReadStore.setState({
        byChatId: { [CHAT_ID]: { lastSeenAt: EVENING } },
      });
    });
    view.rerender(tile(true));
    expect(view.getByTestId("transcript")).toBe(transcript);
    expect(latest().unreadCount).toBe(1);
    view.rerender(tile(false));
    expect(view.getByTestId("transcript")).toBe(transcript);
    expect(latest().unreadCount).toBe(0);
  });

  it("redraw it when a later message changes how the bubbles group", () => {
    const view = render(tree([asked(), answered()], true));
    const before = latest().afterRunEnd.size;

    view.rerender(
      tree([asked(), answered(), makeMessageAt(2, "user", EVENING)], true),
    );

    expect(latest().afterRunEnd.size).toBe(before + 1);
  });

  it("redraw it when a turn ends", () => {
    const view = render(tree([asked(), working("running")], true));
    expect(latest().cardRunTime.size).toBe(0);

    view.rerender(tree([asked(), working(null)], true));

    expect(latest().cardRunTime.size).toBe(1);
  });
});
