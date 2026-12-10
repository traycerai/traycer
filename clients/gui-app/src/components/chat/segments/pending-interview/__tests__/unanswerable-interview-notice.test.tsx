import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { UnanswerableInterviewNotice } from "@/components/chat/segments/pending-interview/unanswerable-interview-notice";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";

afterEach(cleanup);

const ONE = [{ blockId: "b1", requestedAt: 1 }];
const TWO = [...ONE, { blockId: "b2", requestedAt: 2 }];

function headline(): string {
  return screen.getByTestId("unanswerable-interview-notice").textContent;
}

describe("<UnanswerableInterviewNotice />", () => {
  it("names the tile's kind: 'This bot is waiting on a question'", () => {
    render(
      <ChatTitleKindContext value="bot">
        <UnanswerableInterviewNotice
          interviews={ONE}
          isBusy={false}
          onDismiss={null}
        />
      </ChatTitleKindContext>,
    );
    expect(headline()).toContain(
      "This bot is waiting on a question that can no longer be shown.",
    );
  });

  it("names a thread, and counts several questions", () => {
    render(
      <ChatTitleKindContext value="thread">
        <UnanswerableInterviewNotice
          interviews={TWO}
          isBusy={false}
          onDismiss={null}
        />
      </ChatTitleKindContext>,
    );
    expect(headline()).toContain(
      "This thread is waiting on 2 questions that can no longer be shown.",
    );
  });

  it("keeps 'This agent' outside a chat tile", () => {
    render(
      <UnanswerableInterviewNotice
        interviews={ONE}
        isBusy={false}
        onDismiss={null}
      />,
    );
    expect(headline()).toContain(
      "This agent is waiting on a question that can no longer be shown.",
    );
  });
});
