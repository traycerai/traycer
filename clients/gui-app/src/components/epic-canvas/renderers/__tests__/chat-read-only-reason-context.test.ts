import { describe, expect, it } from "vitest";
import type { ChatPowers } from "@/lib/bots-in-tasks/chat-powers";
import type { ChatPersonWriteAnswer } from "@/stores/chats/chat-session-store";
import {
  answersAsAgent,
  chatReadOnlyReason,
  chatReadOnlyReasonAnswered,
} from "../chat-read-only-reason-context";

/**
 * What the tile reads of its chat's own host's answer to a person's write,
 * over the task's view of the chat. Pure: the tile's drawing of each reason is
 * `chat-tile-person-write-answer.test.tsx`'s.
 */

const POWERS: readonly ChatPowers[] = [
  "full",
  "unknown",
  "older",
  "unchecked",
  "updating",
  "set-aside",
];

const VIEW = {
  live: true,
  mayAct: true,
  hostId: "host-a",
  onLaneHost: true,
} as const;

function answer(
  code: string | null,
  chatKind: ChatPersonWriteAnswer["chatKind"],
): ChatPersonWriteAnswer {
  return {
    chatKind,
    refusal: code === null ? null : { code, reason: "stated by the host" },
  };
}

describe("a chat whose host has not answered", () => {
  it.each(POWERS)("reads as the task's view does, for powers %s", (powers) => {
    for (const live of [true, false]) {
      for (const mayAct of [true, false]) {
        for (const onLaneHost of [true, false]) {
          const view = { ...VIEW, live, mayAct, onLaneHost };

          expect(chatReadOnlyReasonAnswered(powers, null, view)).toEqual(
            chatReadOnlyReason(powers, view),
          );
        }
      }
    }
  });
});

describe("a chat the task's host set aside", () => {
  it("draws no reason of its own: its card is drawn elsewhere, whatever its host says", () => {
    const expected = chatReadOnlyReason("set-aside", VIEW);
    expect(expected).toBeNull();

    for (const stated of [
      answer(null, "bot"),
      answer("CHAT_NOT_CHECKED", null),
      answer("CHAT_BEING_UPDATED", null),
      answer("SOMETHING_NEW", null),
    ]) {
      expect(chatReadOnlyReasonAnswered("set-aside", stated, VIEW)).toBe(
        expected,
      );
    }
  });
});

describe("a chat whose host answers", () => {
  it("opens it on a null refusal, whatever the task's view says of it", () => {
    for (const powers of POWERS.filter((value) => value !== "set-aside")) {
      expect(
        chatReadOnlyReasonAnswered(powers, answer(null, "bot"), VIEW),
      ).toBeNull();
    }
  });

  it("is being updated on CHAT_BEING_UPDATED", () => {
    expect(
      chatReadOnlyReasonAnswered(
        "full",
        answer("CHAT_BEING_UPDATED", null),
        VIEW,
      ),
    ).toBe("updating");
  });

  it("is not checked on CHAT_NOT_CHECKED: on the task's own host, and elsewhere off it", () => {
    const stated = answer("CHAT_NOT_CHECKED", null);

    expect(chatReadOnlyReasonAnswered("full", stated, VIEW)).toBe("unchecked");
    expect(
      chatReadOnlyReasonAnswered("full", stated, {
        ...VIEW,
        onLaneHost: false,
      }),
    ).toBe("unchecked-elsewhere");
  });

  it("reads a code it cannot name as unknown, never as open", () => {
    const stated = answer("SOMETHING_NEW", null);

    expect(chatReadOnlyReasonAnswered("full", stated, VIEW)).toBe("unknown");
    expect(
      chatReadOnlyReasonAnswered("full", stated, {
        ...VIEW,
        onLaneHost: false,
      }),
    ).toBe("unknown-elsewhere");
  });

  it("leaves an agent's answer to the agent rule: no reason of its own", () => {
    expect(
      chatReadOnlyReasonAnswered(
        "full",
        answer("AGENT_CHAT_READ_ONLY", null),
        VIEW,
      ),
    ).toBeNull();
    expect(answersAsAgent(answer("AGENT_CHAT_READ_ONLY", null))).toBe(true);
    expect(answersAsAgent(answer(null, "agent"))).toBe(true);
    expect(answersAsAgent(answer(null, "bot"))).toBe(false);
    expect(answersAsAgent(null)).toBe(false);
  });
});
