import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierThreadMarks } from "@/components/courier/courier-thread-marks";
import { stampOf } from "@/stores/chats/__tests__/request-test-support";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { MessageSegment } from "@/stores/composer/chat-store";

const AT = new Date(2026, 11, 11, 9, 30).getTime();

/** A finished bot turn drawing `segment` last, as the one row of the list. */
function rowsEndingOn(
  segment: MessageSegment,
): ReadonlyArray<TranscriptListRow> {
  const model = { ...makeMessageAt(1, "assistant", AT), segments: [segment] };
  return [{ kind: "hydrated", key: "turn", ordinal: 0, model, part: null }];
}

function cardTimeUnder(segment: MessageSegment): string | null {
  return (
    courierThreadMarks(rowsEndingOn(segment), {
      now: AT,
      unseen: null,
      endCards: new Set(),
      greetedAt: null,
    }).cardRunTime.get("turn") ?? null
  );
}

describe("courierThreadMarks: the time under a run that ends on a card", () => {
  const decided: MessageSegment = {
    id: "approval",
    kind: "approval",
    toolName: "bash",
    description: null,
    inputSummary: "rg -n banner",
    inputDetail: null,
    decision: { approved: true, reason: null },
  };

  it("draws none under a request's line, which carries its own time", () => {
    expect(
      cardTimeUnder({ ...decided, request: stampOf("request-1", null, null) }),
    ).toBeNull();
  });

  it("keeps the run's own time under an approval without a request, an interview and any other card", () => {
    const interview: MessageSegment = {
      id: "interview",
      kind: "interview",
      status: "completed",
      toolName: null,
      questions: [],
      answers: [],
      draftAnswers: [],
      outcome: "answered",
      settlement: null,
      error: null,
      delivery: null,
      forkedWithoutAnswer: false,
    };
    const notice: MessageSegment = {
      id: "routing-notice",
      kind: "provider_notice",
      status: "completed",
      noticeKind: "harness_message",
      tone: "info",
      title: "Resumed",
      message: null,
      details: [],
      receipt: null,
      parentId: null,
    };

    expect(cardTimeUnder(decided)).not.toBeNull();
    expect(cardTimeUnder(interview)).not.toBeNull();
    expect(cardTimeUnder(notice)).not.toBeNull();
    expect(
      cardTimeUnder({ ...notice, id: "shell-gate-unchecked:call-1" }),
    ).not.toBeNull();
  });
});
