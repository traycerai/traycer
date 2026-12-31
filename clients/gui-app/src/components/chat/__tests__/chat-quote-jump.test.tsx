import { cleanup, render, screen } from "@testing-library/react";
import { Profiler, useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  ChatQuoteJumpContext,
  useChatQuoteJumpValue,
  type ChatQuoteJump,
} from "@/components/chat/chat-quote-jump";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { CourierQuoteStrip } from "@/components/courier/courier-quote-strip";
import type { ReplyQuoteTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * The tile gives its quotes one value for its life, so rows changing under it
 * - a turn streaming in - re-render only a quote whose answer changed.
 */

afterEach(cleanup);

const TARGET: ReplyQuoteTarget = { kind: "block", blockId: "send-1" };

function turn(index: number, blockId: string): ChatMessage {
  return {
    ...makeMessage(index, "assistant"),
    segments: [personSend(blockId, "Done.", 1_000)],
  };
}

function Tile(props: {
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly onValue: (value: ChatQuoteJump | null) => void;
  readonly children: ReactNode;
}): ReactNode {
  const { onValue } = props;
  const value = useChatQuoteJumpValue({
    memberName: () => null,
    enabled: true,
    jump: () => undefined,
    messages: props.messages,
    transcriptWindow: null,
  });
  useEffect(() => {
    onValue(value);
  });
  return (
    <ChatQuoteJumpContext value={value}>{props.children}</ChatQuoteJumpContext>
  );
}

describe("a reply's quote while the chat's rows change", () => {
  it("renders again only when its own answer changes", () => {
    let renders = 0;
    const values = new Set<ChatQuoteJump | null>();
    const onValue = (value: ChatQuoteJump | null): void => {
      values.add(value);
    };
    // One element across rerenders, so only the quote's own read renders it.
    const quote = (
      <Profiler
        id="quote"
        onRender={() => {
          renders += 1;
        }}
      >
        <CourierQuoteStrip
          findUnitId={null}
          side="person"
          author="Release helper"
          text="Done."
          target={TARGET}
        />
      </Profiler>
    );
    const tile = (messages: ReadonlyArray<ChatMessage>): ReactNode => (
      <Tile messages={messages} onValue={onValue}>
        {quote}
      </Tile>
    );

    const view = render(tile([turn(0, "send-other")]));
    expect(screen.queryByRole("button")).toBeNull();
    const mounted = renders;

    view.rerender(tile([turn(0, "send-other"), turn(1, "send-more")]));
    expect(renders).toBe(mounted);

    view.rerender(tile([turn(0, "send-other"), turn(2, "send-1")]));
    expect(screen.getByRole("button", { name: /Release helper/ })).toBe(
      screen.getByTestId("courier-bubble-quote"),
    );
    expect(renders).toBe(mounted + 1);
    expect(values.size).toBe(1);
  });
});
