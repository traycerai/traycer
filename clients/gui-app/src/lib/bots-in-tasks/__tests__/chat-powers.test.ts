import { describe, expect, it } from "vitest";
import {
  chatPowers,
  type ChatPowersHere,
  type ChatPowersRecord,
} from "@/lib/bots-in-tasks/chat-powers";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

const LANE_HOST = "host-a";
const OWNER = "owner-1";
const CHAT = "chat-1";

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

function record(overrides: Partial<ChatPowersRecord>): ChatPowersRecord {
  return {
    chatId: CHAT,
    ownerUserId: OWNER,
    originHostId: LANE_HOST,
    chatKind: null,
    ...overrides,
  };
}

function here(result: Partial<ChatMigrationResult> | null): ChatPowersHere {
  return {
    laneHostId: LANE_HOST,
    result: result === null ? null : { ...DONE, ...result },
  };
}

const NAMED = [{ ownerUserId: OWNER, chatId: CHAT }];

describe("chatPowers", () => {
  it("a chat with no reason, or whose record or result is not known yet, keeps today's powers", () => {
    expect(chatPowers(null, here({ kindlessAreUpdating: true }))).toBe("full");
    expect(chatPowers(record({}), here(null))).toBe("full");
    expect(chatPowers(record({}), here({}))).toBe("full");
  });

  it("set aside wins over a stale stated kind", () => {
    expect(
      chatPowers(record({ chatKind: "bot" }), here({ setAsideChatIds: NAMED })),
    ).toBe("set-aside");
  });

  it("a stated kind is not read-only though the result still names the chat unchecked", () => {
    expect(
      chatPowers(
        record({ chatKind: "agent" }),
        here({ uncheckedChatIds: NAMED, kindlessAreUpdating: true }),
      ),
    ).toBe("full");
  });

  it("a kind-less chat named unchecked is read-only for that reason", () => {
    expect(chatPowers(record({}), here({ uncheckedChatIds: NAMED }))).toBe(
      "unchecked",
    );
  });

  it("while kind-less chats are updating, every one but the exempt is read-only", () => {
    const updating = here({ kindlessAreUpdating: true });

    expect(chatPowers(record({}), updating)).toBe("updating");
    expect(
      chatPowers(
        record({}),
        here({ kindlessAreUpdating: true, exemptChatIds: NAMED }),
      ),
    ).toBe("full");
  });

  it("a reason applies only to a chat whose origin host is the lane's host, by equality", () => {
    const result = here({
      setAsideChatIds: NAMED,
      kindlessAreUpdating: true,
    });

    expect(chatPowers(record({ originHostId: "host-b" }), result)).toBe("full");
    expect(chatPowers(record({ originHostId: null }), result)).toBe("full");
  });

  it("the same chat id under another owner is not the chat the list names", () => {
    expect(
      chatPowers(
        record({ ownerUserId: "owner-2" }),
        here({ uncheckedChatIds: NAMED, setAsideChatIds: NAMED }),
      ),
    ).toBe("full");
  });
});
