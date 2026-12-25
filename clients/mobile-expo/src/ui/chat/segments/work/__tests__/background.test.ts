import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import type {
  ChatMessage,
  FoldedBackgroundEvent,
  MessageSegment,
} from "@/stores/composer/chat-store";
import { turnBackground } from "../background";

type ResumeSegment = Extract<MessageSegment, { kind: "autonomous_resume" }>;

function resume(id: string): ResumeSegment {
  return { id, kind: "autonomous_resume", triggers: [] };
}

/** A finished turn that is one background event and drew no reply. */
function silentTurn(): ChatMessage {
  return {
    ...makeMessageAt(0, "assistant", 1_000),
    segments: [resume("event")],
    turnHasOnlyAutonomousResumeSegments: true,
    completedAt: 5_000,
  };
}

const FOLDED: readonly FoldedBackgroundEvent[] = [
  {
    key: "earlier#0",
    trigger: {
      kind: "monitor",
      title: "Watch the sample log",
      status: "completed",
      live: false,
      summary: "Nothing new",
      blockId: "watch",
      outputFile: null,
      mcp: null,
      managedCommand: null,
      conversationMessage: null,
    },
    ending: { kind: "not-resumed" },
  },
];

describe("turnBackground", () => {
  it("gives a silent finished event an ending", () => {
    expect(turnBackground(silentTurn())).toEqual({
      segmentId: "event",
      ending: { kind: "no-reply", elapsedMs: 4_000 },
      folded: [],
    });
  });

  it("gives a turn that went on to reply its folded events and no ending", () => {
    const replied: ChatMessage = {
      ...silentTurn(),
      segments: [
        resume("event"),
        { id: "reply", kind: "text", markdown: "On it.", isStreaming: false },
      ],
      turnHasOnlyAutonomousResumeSegments: false,
      foldedBackgroundEvents: FOLDED,
    };

    expect(turnBackground(replied)).toEqual({
      segmentId: "event",
      ending: null,
      folded: FOLDED,
    });
  });

  it("does not count an event delivered inside a turn as its start", () => {
    const message: ChatMessage = {
      ...silentTurn(),
      segments: [{ ...resume("event"), deliveryPlacement: "in_turn" }],
    };

    expect(turnBackground(message)).toBeNull();
  });

  it("gives a turn still owed no ending", () => {
    const owed: ChatMessage = {
      ...silentTurn(),
      showCompletionFooter: false,
      autonomousResumeOwed: true,
    };

    expect(turnBackground(owed)).toBeNull();
  });

  it("gives a stopped turn no ending", () => {
    const stopped: ChatMessage = {
      ...silentTurn(),
      stopped: {
        stoppedAt: 5_000,
        reason: null,
        turnHadOutput: false,
        turnReplySegments: [],
      },
    };

    expect(turnBackground(stopped)).toBeNull();
  });

  it("puts the ending on the last of several starting events", () => {
    const message: ChatMessage = {
      ...silentTurn(),
      segments: [resume("first"), resume("second")],
    };

    expect(turnBackground(message)?.segmentId).toBe("second");
  });
});
