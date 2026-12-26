import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { issueMessage } from "@/components/courier/__tests__/issue-message-fixture";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { useFoldedOutsideRows } from "@/components/courier/use-folded-outside-rows";
import { createActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

const ANSWERED: ReadonlyArray<ChatMessage> = [
  issueMessage(0, "CHECKOUT-42", 100),
  {
    ...makeMessageAt(1, "assistant", 110),
    segments: [
      {
        ...personSend("diagnosis", "The guava query times out.", 110),
        answersEvent: { messageId: "message-0" },
      },
    ],
  },
];
const ARRIVED: ReadonlyArray<ChatMessage> = [
  ...ANSWERED,
  issueMessage(2, "CHECKOUT-43", 120),
];

/** Each row by its message, and whether the line over it stands open. */
const KEPT = [
  ["message-0", true],
  ["message-1", null],
  ["message-2", null],
];
const FOLDED = [
  ["message-0", false],
  ["message-2", null],
];

interface Props {
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly visible: boolean;
}

interface Chat {
  readonly view: { onScreen: Set<string>; followsEnd: boolean };
  readonly show: (props: Props) => void;
  readonly drawn: () => ReadonlyArray<unknown>;
}

/**
 * The fold of a chat whose reader has the answer in view. `view` is what the
 * list's layout and scrolling would say at each read.
 */
function mountAnswered(followsEnd: boolean): Chat {
  const view = { onScreen: new Set(["message-1"]), followsEnd };
  const openStore = createActivityGroupOpenStore(null);
  const isOnScreen = (rowKey: string): boolean => view.onScreen.has(rowKey);
  const readFollowsEnd = (): boolean => view.followsEnd;
  const waitingEvents: ReadonlySet<string> = new Set();
  const hook = renderHook(
    ({ messages, visible }: Props) => {
      const rows = projectCourierTranscript({
        exchangePeers: NO_EXCHANGE_PEERS,
        messages,
        judgingApprovalIds: new Set(),
      }).map((model): TranscriptListRow => ({
        kind: "hydrated",
        key: model.id,
        ordinal: null,
        model,
        part: null,
      }));
      return useFoldedOutsideRows({
        folds: "exchanges",
        rows,
        turnEvents: outsideTurnEvents(messages),
        waitingEvents,
        openStore,
        visible,
        isOnScreen,
        followsEnd: readFollowsEnd,
      });
    },
    { initialProps: { messages: ANSWERED, visible: true } },
  );
  return {
    view,
    show: (props: Props): void => {
      hook.rerender(props);
    },
    drawn: () =>
      hook.result.current.rows.map((row) =>
        row.kind === "hydrated"
          ? [row.model.id, row.outsideFold?.head?.open ?? null]
          : row.kind,
      ),
  };
}

/** Hides the tab, after which its collapsed box has nothing in view. */
function leave(chat: Chat): void {
  chat.show({ messages: ANSWERED, visible: false });
  chat.view.onScreen = new Set();
}

describe("useFoldedOutsideRows for a tab that was left", () => {
  it("keeps what a reader who had scrolled up saw, and after the show", () => {
    const chat = mountAnswered(false);
    leave(chat);

    chat.show({ messages: ARRIVED, visible: false });
    expect(chat.drawn()).toEqual(KEPT);

    chat.show({ messages: ARRIVED, visible: true });
    expect(chat.drawn()).toEqual(KEPT);
  });

  it("keeps it when the arrival comes in the render that shows the tab", () => {
    const chat = mountAnswered(false);
    leave(chat);

    chat.show({ messages: ARRIVED, visible: true });

    expect(chat.drawn()).toEqual(KEPT);
  });

  it("folds it for a reader who followed the end", () => {
    const chat = mountAnswered(true);
    leave(chat);

    chat.show({ messages: ARRIVED, visible: false });

    expect(chat.drawn()).toEqual(FOLDED);
  });

  it("goes by the layout again once the tab is shown", () => {
    const chat = mountAnswered(false);
    leave(chat);
    chat.show({ messages: ANSWERED, visible: true });

    chat.show({ messages: [...ARRIVED], visible: true });

    expect(chat.drawn()).toEqual(FOLDED);
  });
});

describe("useFoldedOutsideRows for a message the reader sends", () => {
  it.each([
    { reader: "who followed the end", followsEnd: true, open: false },
    { reader: "who had scrolled up", followsEnd: false, open: true },
  ])(
    "leaves the issue on the screen of one $reader open: $open",
    ({ followsEnd, open }) => {
      const chat = mountAnswered(followsEnd);

      chat.show({
        messages: [...ANSWERED, makeMessageAt(2, "user", 120)],
        visible: true,
      });

      expect(chat.drawn()).toEqual([
        ["message-0", open],
        ...(open ? [["message-1", null]] : []),
        ["message-2", null],
      ]);
    },
  );
});
