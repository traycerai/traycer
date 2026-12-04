import { describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { chatPowersIn } from "@/lib/bots-in-tasks/use-chat-powers";

const LANE_HOST = "host-a";
const OWNER = "owner-1";
const CHAT = "chat-1";

/** The task holds the lane host's chat `CHAT` in its slot, named set aside. */
const STATE = {
  chats: {
    allIds: [CHAT],
    byId: {
      [CHAT]: chatProjection(CHAT, { hostId: LANE_HOST, userId: OWNER }),
    },
  },
  chatMigration: {
    generation: "generation-1",
    seq: 1,
    result: {
      runId: 1,
      quiet: false,
      outcome: "done",
      reason: null,
      kindlessAreUpdating: false,
      exemptChatIds: [],
      uncheckedChatIds: [],
      setAsideChatIds: [{ ownerUserId: OWNER, chatId: CHAT }],
      counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
    },
    lastFinished: null,
  },
} as const;

describe("chatPowersIn", () => {
  it("gives a chat read on another host none of the reason of the same id's chat the task holds", () => {
    expect(chatPowersIn(STATE, LANE_HOST, CHAT, "host-b")).toBe("full");
    expect(chatPowersIn(STATE, LANE_HOST, CHAT, LANE_HOST)).toBe("set-aside");
  });

  it("sets aside the lane host's chat the result names while the task holds no row of it, or another host's chat of the same id", () => {
    const withoutRow = { ...STATE, chats: { allIds: [], byId: {} } };
    const otherHostsRow = {
      ...STATE,
      chats: {
        allIds: [CHAT],
        byId: {
          [CHAT]: chatProjection(CHAT, { hostId: "host-b", userId: "owner-2" }),
        },
      },
    };

    expect(chatPowersIn(withoutRow, LANE_HOST, CHAT, LANE_HOST)).toBe(
      "set-aside",
    );
    expect(chatPowersIn(otherHostsRow, LANE_HOST, CHAT, LANE_HOST)).toBe(
      "set-aside",
    );
    expect(chatPowersIn(otherHostsRow, LANE_HOST, CHAT, "host-b")).toBe("full");
  });
});
