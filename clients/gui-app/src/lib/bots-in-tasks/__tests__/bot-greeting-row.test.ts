import { describe, expect, it } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { transcriptOpening } from "@/lib/bots-in-tasks/bot-greeting-row";
import {
  model,
  skeletonEntry,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { ChatMessage } from "@/stores/composer/chat-store";

const CHAT_ID = "bot-opening";
const GREETING_ID = botGreetingMessageId(CHAT_ID);

const GREETING: ChatMessage = {
  ...model(GREETING_ID),
  role: "user",
  agentSenderInfo: {
    agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
    senderTitle: null,
    expectReply: false,
    responseId: null,
  },
};
const PERSON: ChatMessage = { ...model("person-1"), role: "user" };

describe("how a transcript opens", () => {
  it("is empty with no row and no window", () => {
    expect(transcriptOpening([], null)).toBe("empty");
  });

  it("is empty with a window of no rows and no message", () => {
    expect(transcriptOpening([], { rowCount: 0, skeleton: [] })).toBe("empty");
  });

  it("reads the first message when there is no window", () => {
    expect(transcriptOpening([GREETING, PERSON], null)).toBe("greeting");
    expect(transcriptOpening([PERSON, GREETING], null)).toBe("other");
  });

  it("reads a row under the greeting's id that Traycer did not send as an ordinary row", () => {
    const forged: ChatMessage = { ...GREETING, agentSenderInfo: null };

    expect(transcriptOpening([forged], null)).toBe("other");
  });

  it("reads the window's first skeleton entry, whatever messages are loaded", () => {
    const window = (first: string) => ({
      rowCount: 40,
      skeleton: [skeletonEntry(first), skeletonEntry("later-row")],
    });

    expect(transcriptOpening([PERSON], window(GREETING_ID))).toBe("greeting");
    expect(transcriptOpening([GREETING], window("person-1"))).toBe("other");
  });

  it("is unknown while the first skeleton entry is not delivered yet", () => {
    expect(
      transcriptOpening([PERSON], {
        rowCount: 40,
        skeleton: [undefined, skeletonEntry("later-row")],
      }),
    ).toBe("unknown");
    expect(transcriptOpening([PERSON], { rowCount: 40, skeleton: [] })).toBe(
      "unknown",
    );
  });
});
