import { describe, expect, it } from "vitest";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  offerSegment,
  recentIncidents,
} from "@/components/chat/__tests__/incident-fixtures";
import { tryEventPrompt } from "@/components/chat/segments/past-events";
import {
  sameUsedReplyNextSteps,
  usedReplyNextSteps,
} from "@/components/chat/segments/used-reply-next-steps";
import type { ChatMessage } from "@/stores/composer/chat-store";

const REPLY_AT = 100;

function replyOffering(
  blockId: string,
  startedAt: number,
  nextSteps: readonly string[],
): ChatMessage {
  return {
    ...makeMessageAt(0, "assistant", startedAt),
    id: `turn-${blockId}`,
    segments: [{ ...sendTool(blockId, "Ready."), startedAt, nextSteps }],
  };
}

function personSaid(
  id: string,
  content: string,
  createdAt: number,
  overrides: Partial<ChatMessage>,
): ChatMessage {
  return { ...makeMessageAt(1, "user", createdAt), id, content, ...overrides };
}

describe("usedReplyNextSteps", () => {
  it("marks a step the person sent after the reply, and not one sent before it or worded differently", () => {
    const used = usedReplyNextSteps(
      [
        personSaid("early", "Hold off", REPLY_AT - 10, {}),
        replyOffering("reply-1", REPLY_AT, ["Go ahead", "Hold off", "Stop"]),
        personSaid("late", "Go ahead", REPLY_AT + 10, {}),
        personSaid("near", "Stop now", REPLY_AT + 20, {}),
      ],
      [],
    );

    expect(used.get("reply-1")).toEqual(new Set(["Go ahead"]));
  });

  it.each([
    ["$review the diff", "/review the diff"],
    ["/Review the diff", "/review the diff"],
    ["$Review", "/review"],
    ["$20 for the migration is fine", "$20 for the migration is fine"],
  ])("marks the step %j, sent as %j", (step, sent) => {
    const messages = [replyOffering("reply-1", REPLY_AT, [step, "/rebase"])];
    const inTranscript = usedReplyNextSteps(
      [...messages, personSaid("sent", sent, REPLY_AT + 10, {})],
      [],
    );
    const queued = usedReplyNextSteps(messages, [
      { text: sent, sentAt: REPLY_AT + 10 },
    ]);

    expect(inTranscript.get("reply-1")).toEqual(new Set([step]));
    expect(queued.get("reply-1")).toEqual(new Set([step]));
  });

  it("marks a step that is still queued or held, unless it was sent before the reply", () => {
    const used = usedReplyNextSteps(
      [replyOffering("reply-1", REPLY_AT, ["Go ahead", "Hold off"])],
      [
        { text: "Go ahead", sentAt: REPLY_AT + 10 },
        { text: "Hold off", sentAt: REPLY_AT - 10 },
      ],
    );

    expect(used.get("reply-1")).toEqual(new Set(["Go ahead"]));
  });

  it("keeps the same wording fresh under a later reply while it stays used under the earlier one", () => {
    const used = usedReplyNextSteps(
      [
        replyOffering("reply-1", REPLY_AT, ["Go ahead"]),
        personSaid("sent", "Go ahead", REPLY_AT + 10, {}),
        replyOffering("reply-2", REPLY_AT + 50, ["Go ahead"]),
      ],
      [],
    );

    expect(used.get("reply-1")).toEqual(new Set(["Go ahead"]));
    expect(used.has("reply-2")).toBe(false);
  });

  it("marks the past incident the person had the bot try, and leaves the others", () => {
    const past = recentIncidents(REPLY_AT);
    const [, second] = past.events;
    const used = usedReplyNextSteps(
      [
        {
          ...makeMessageAt(0, "assistant", REPLY_AT),
          segments: [offerSegment("offer", past)],
        },
        personSaid(
          "try",
          tryEventPrompt({ ...second, provider: past.provider }),
          REPLY_AT + 10,
          {},
        ),
      ],
      [],
    );

    expect([...(used.get("offer") ?? [])]).toEqual([
      expect.stringContaining(second.url ?? second.id),
    ]);
  });

  it("does not count a user row sent by an agent", () => {
    const used = usedReplyNextSteps(
      [
        replyOffering("reply-1", REPLY_AT, ["Go ahead"]),
        personSaid("peer", "Go ahead", REPLY_AT + 10, {
          agentSenderInfo: {
            agentId: "agent-1",
            senderTitle: "Peer",
            expectReply: false,
            responseId: null,
          },
        }),
      ],
      [],
    );

    expect(used.size).toBe(0);
  });

  it("orders by send time, not by row: a message drawn before the reply but sent after it counts", () => {
    const used = usedReplyNextSteps(
      [
        personSaid("steer", "Go ahead", REPLY_AT - 50, {
          sentAt: REPLY_AT + 10,
        }),
        replyOffering("reply-1", REPLY_AT, ["Go ahead"]),
      ],
      [],
    );

    expect(used.get("reply-1")).toEqual(new Set(["Go ahead"]));
  });
});

describe("sameUsedReplyNextSteps", () => {
  const messages = [
    replyOffering("reply-1", REPLY_AT, ["Go ahead", "Hold off"]),
    personSaid("sent", "Go ahead", REPLY_AT + 10, {}),
  ];

  it("holds across a transcript change that moves no step's state, and breaks when one does", () => {
    const held = usedReplyNextSteps(messages, []);

    expect(
      sameUsedReplyNextSteps(
        held,
        usedReplyNextSteps(
          [...messages, personSaid("chat", "Thanks", REPLY_AT + 20, {})],
          [],
        ),
      ),
    ).toBe(true);
    expect(
      sameUsedReplyNextSteps(
        held,
        usedReplyNextSteps(
          [...messages, personSaid("second", "Hold off", REPLY_AT + 20, {})],
          [],
        ),
      ),
    ).toBe(false);
  });
});
