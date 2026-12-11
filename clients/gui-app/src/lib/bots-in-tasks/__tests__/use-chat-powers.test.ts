import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import {
  chatPowersIn,
  statedKindOn,
  useChatPowers,
} from "@/lib/bots-in-tasks/use-chat-powers";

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

const NONE = {
  createdHere: false,
  hostRunsOlder: false,
  laneHostRunsOlder: false,
};

describe("chatPowersIn", () => {
  it("gives a chat read on another host neither the kind nor the reason of the same id's chat the task holds", () => {
    expect(
      chatPowersIn(STATE, { chatId: CHAT, hostId: "host-b" }, LANE_HOST, NONE),
    ).toBe("unknown");
    expect(
      chatPowersIn(STATE, { chatId: CHAT, hostId: LANE_HOST }, LANE_HOST, NONE),
    ).toBe("set-aside");
  });

  it("does not apply a same-id set-aside result to a different owner on the lane host", () => {
    const differentOwner = {
      ...STATE,
      chats: {
        allIds: [CHAT],
        byId: {
          [CHAT]: chatProjection(CHAT, {
            hostId: LANE_HOST,
            userId: "owner-2",
            chatKind: "agent",
          }),
        },
      },
    };

    expect(
      chatPowersIn(
        differentOwner,
        { chatId: CHAT, hostId: LANE_HOST },
        LANE_HOST,
        NONE,
      ),
    ).toBe("full");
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

    expect(
      chatPowersIn(
        withoutRow,
        { chatId: CHAT, hostId: LANE_HOST },
        LANE_HOST,
        NONE,
      ),
    ).toBe("set-aside");
    expect(
      chatPowersIn(
        otherHostsRow,
        { chatId: CHAT, hostId: LANE_HOST },
        LANE_HOST,
        NONE,
      ),
    ).toBe("set-aside");
    expect(
      chatPowersIn(
        otherHostsRow,
        { chatId: CHAT, hostId: "host-b" },
        LANE_HOST,
        NONE,
      ),
    ).toBe("unknown");
  });

  it("reads the kind of a row with no host, a legacy or carried row, as this chat's", () => {
    const carried = {
      ...STATE,
      chats: {
        allIds: [CHAT],
        byId: {
          [CHAT]: {
            ...chatProjection(CHAT, { hostId: null, userId: OWNER }),
            chatKind: "bot" as const,
          },
        },
      },
      chatMigration: { ...STATE.chatMigration, result: null },
    };

    expect(
      chatPowersIn(
        carried,
        { chatId: CHAT, hostId: LANE_HOST },
        LANE_HOST,
        NONE,
      ),
    ).toBe("full");
  });
});

describe("statedKindOn", () => {
  it("reads an exempt entry's kind only for the lane host's chat whose row states none", () => {
    const exemptAgent = {
      ...STATE,
      chatMigration: {
        ...STATE.chatMigration,
        result: {
          ...STATE.chatMigration.result,
          setAsideChatIds: [],
          exemptChatIds: [
            { ownerUserId: OWNER, chatId: CHAT, kind: "agent" as const },
          ],
        },
      },
    };

    expect(
      statedKindOn(exemptAgent, { chatId: CHAT, hostId: LANE_HOST }, LANE_HOST),
    ).toBe("agent");
    expect(
      statedKindOn(exemptAgent, { chatId: CHAT, hostId: "host-b" }, LANE_HOST),
    ).toBeNull();
  });
});

describe("useChatPowers with no task open", () => {
  afterEach(() => {
    forgetChatCreatedHere(CHAT);
  });

  it("is unknown, since nothing says the chat is open", () => {
    const { result } = renderHook(() => useChatPowers(CHAT, LANE_HOST));

    expect(result.current).toBe("unknown");
  });

  it("is open for a chat this window made", () => {
    noteChatCreatedHere(CHAT);

    const { result } = renderHook(() => useChatPowers(CHAT, LANE_HOST));

    expect(result.current).toBe("full");
  });
});
