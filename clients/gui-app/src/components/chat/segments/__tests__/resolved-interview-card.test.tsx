import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ResolvedInterviewCard } from "@/components/chat/segments/resolved-interview-card";
import type { InterviewReviewInput } from "@traycer/protocol/host/agent/gui/interview-review-model";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { ChatFindForceStoreProvider } from "@/stores/chats/chat-find-force-store";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";

afterEach(cleanup);

const CARRIED: InterviewReviewInput = {
  blockId: "interview-carried",
  status: "completed",
  questions: [],
  answers: [],
  draftAnswers: [],
  outcome: null,
  settlement: null,
  error: null,
  delivery: null,
  forkedWithoutAnswer: true,
};

function mountCarried(kind: ChatTitleKind | null): void {
  const card = (
    <ChatFindForceStoreProvider tileInstanceId="tile-1">
      <ResolvedInterviewCard
        blockId="interview-carried"
        reviewInput={CARRIED}
        forkAction={null}
        interviewDeliveryRetry={null}
      />
    </ChatFindForceStoreProvider>
  );
  render(
    kind === null ? (
      card
    ) : (
      <ChatTitleKindContext value={kind}>{card}</ChatTitleKindContext>
    ),
  );
}

describe("<ResolvedInterviewCard /> a question carried into a fork", () => {
  it.each([
    ["bot", "bot"],
    ["thread", "thread"],
    ["agent", "worker"],
    ["chat", "agent"],
  ] as const)(
    "says it was not answered in this %s tile's chat as %s, and names no original's kind",
    (kind, noun) => {
      mountCarried(kind);
      const notice = screen.getByText(
        /^This question was carried from the original/,
      );
      expect(notice.textContent).toBe(
        `This question was carried from the original and was not answered in this ${noun}.`,
      );
      expect(notice.textContent).not.toMatch(/original (agent|bot|thread)/);
    },
  );

  it("says agent outside any chat tile", () => {
    mountCarried(null);
    expect(
      screen.getByText(/^This question was carried from the original/)
        .textContent,
    ).toBe(
      "This question was carried from the original and was not answered in this agent.",
    );
  });
});
