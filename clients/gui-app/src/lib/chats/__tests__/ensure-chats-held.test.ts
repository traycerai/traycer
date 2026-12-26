import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { RecordListStamp } from "@traycer/protocol/host/epic/record-list-revision";
import {
  attachChatLookupSender,
  chatAnswerIsComing,
  chatGoneFact,
  chatLookupRevision,
  chatLookupVerdict,
  ensureChatsHeld,
  lookUpChatAgain,
  noteChatListAnswered,
  resumeChatLookups,
  subscribeChatLookups,
  whenChatAnswered,
  type ChatLookupVerdict,
} from "@/lib/chats/ensure-chats-held";
import { CHAT_ANSWER_WAIT_MS } from "@/lib/chats/chat-answer-wait";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  allAbsent,
  LOOKUP_EPIC_ID,
  LOOKUP_HOST_ID,
  LOOKUP_VIEWER,
  lookupComputer,
  lookupFailure,
  lookupRequestContext,
  lookupRow,
  negotiateChatList,
  openLookupSession,
  rowsAnswer,
  signInLookupViewer,
  type LookupComputer,
  type LookupReply,
} from "./chat-lookup-fixture";

const OTHER_HOST_ID = "host-elsewhere";
const STAMP: RecordListStamp = {
  epoch: "epoch-1",
  revision: 3,
  touchRevision: 0,
};

let session: OpenedStoreForTest;
let computer: LookupComputer;
let detach: () => void;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  signInLookupViewer(LOOKUP_VIEWER);
  negotiateChatList(17);
  session = openLookupSession();
  computer = lookupComputer(LOOKUP_VIEWER);
  detach = attachChatLookupSender(session, {
    client: computer.client,
    viewerUserId: LOOKUP_VIEWER,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  detach();
  session.dispose();
  queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

/** Lets everything due now happen: a queued send, an answer, its store write. */
async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

/** Past every retry of one read. */
async function pastRetries(): Promise<void> {
  await vi.advanceTimersByTimeAsync(31_000);
  await vi.advanceTimersByTimeAsync(31_000);
}

function answerList(): void {
  session.store.getState().markChatRecordListAuthoritative();
}

async function ask(...ids: string[]): Promise<void> {
  ensureChatsHeld(session, ids, LOOKUP_HOST_ID);
  await flush();
}

function verdict(chatId: string): ChatLookupVerdict {
  return chatLookupVerdict(session, chatId, LOOKUP_HOST_ID);
}

/** A read that stays out until the case answers it. */
function holdAnswers(): (reply: LookupReply) => Promise<void> {
  let release: (reply: LookupReply) => void = () => undefined;
  computer.answer = () =>
    new Promise<LookupReply>((resolve) => {
      release = resolve;
    });
  return async (reply) => {
    release(reply);
    await flush();
  };
}

function removeFromStream(
  chatId: string,
  originHostId: string,
  ownerEpoch: number,
): void {
  const delta = {
    kind: "remove",
    epicId: LOOKUP_EPIC_ID,
    chatId,
    ownerUserId: LOOKUP_VIEWER,
    originHostId,
    ownerEpoch,
    reason: "deleted",
  } as const;
  const state = session.store.getState();
  state.applyChatRecordDeltas([delta]);
  state.applyChatRecordRefDeltas([delta], LOOKUP_VIEWER);
}

/** The reads as the client behind every requester is handed them. */
function spyOnReads() {
  return vi.spyOn(
    HostClient.prototype,
    "requestForWithSignalRequiringHostMethodVersion",
  );
}

function chat(chatId: string) {
  return session.store.getState().chats.byId[chatId];
}

function ref(chatId: string) {
  return session.store.getState().chatRecordRefs.byKey[
    chatRecordKey(LOOKUP_VIEWER, LOOKUP_HOST_ID, chatId)
  ];
}

function setTransport(status: "open" | "reconnecting"): void {
  session.store.setState({ hostTransportStatus: status });
}

describe("when a chat is read by id", () => {
  it("waits for the list, then sends without being asked again", async () => {
    await ask("chat-1");
    expect(computer.asked()).toEqual([]);
    expect(verdict("chat-1")).toBe("unknown");

    answerList();
    await flush();

    expect(computer.asked()).toEqual([["chat-1"]]);
    expect(computer.requests[0]).toEqual({
      epicId: LOOKUP_EPIC_ID,
      hasDocReplica: false,
      knownRevision: null,
      select: { kind: "ids", ids: ["chat-1"] },
    });
  });

  it("waits for the task's stream to open", async () => {
    setTransport("reconnecting");
    answerList();
    await ask("chat-1");
    expect(computer.asked()).toEqual([]);

    setTransport("open");
    await flush();

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it("waits for a computer of 1.17", async () => {
    resetNegotiatedManifests();
    answerList();
    await ask("chat-1");
    negotiateChatList(16);
    resumeChatLookups(session);
    await flush();
    expect(computer.asked()).toEqual([]);

    // Below 1.17 the chat is taken as removed, and nothing is sent.
    negotiateChatList(17);
    resumeChatLookups(session);
    await flush();

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it("waits for a sender", async () => {
    detach();
    answerList();
    await ask("chat-1");
    expect(computer.asked()).toEqual([]);

    detach = attachChatLookupSender(session, {
      client: computer.client,
      viewerUserId: LOOKUP_VIEWER,
    });
    await flush();

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it("waits for a computer it can dial", async () => {
    computer.reachable = false;
    answerList();
    await ask("chat-1");
    expect(computer.asked()).toEqual([]);

    computer.reachable = true;
    resumeChatLookups(session);
    await flush();

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it("waits for the sender's client to carry the viewer", async () => {
    computer.client.setRequestContext(lookupRequestContext("user-b"));
    answerList();
    await ask("chat-1");
    expect(computer.asked()).toEqual([]);

    computer.client.setRequestContext(lookupRequestContext(LOOKUP_VIEWER));
    resumeChatLookups(session);
    await flush();

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it("does not send through another viewer's sender", async () => {
    detach();
    detach = attachChatLookupSender(session, {
      client: computer.client,
      viewerUserId: "user-b",
    });
    answerList();
    await ask("chat-1");

    expect(computer.asked()).toEqual([]);
  });

  it("sends through the latest sender attached", async () => {
    const later = lookupComputer(LOOKUP_VIEWER);
    const detachLater = attachChatLookupSender(session, {
      client: later.client,
      viewerUserId: LOOKUP_VIEWER,
    });
    answerList();
    await ask("chat-1");

    expect(computer.asked()).toEqual([]);
    expect(later.asked()).toEqual([["chat-1"]]);
    detachLater();
  });

  it("requires 1.17 of the computer the request reaches", async () => {
    const sent = spyOnReads();
    answerList();
    await ask("chat-1");

    expect(sent.mock.calls[0][4]).toEqual({
      method: "epic.listChatRecords",
      version: { major: 1, minor: 17 },
    });
  });

  it("never asks for a chat the list holds", async () => {
    const state = session.store.getState();
    state.applyChatRecords([lookupRow("listed", {})], null);
    // Named by the list's references alone.
    state.applyChatRecordRefs(
      [lookupRow("referenced", { ownerUserId: "user-b" })],
      null,
      true,
      LOOKUP_VIEWER,
    );
    answerList();
    expect(chat("referenced")).toBeUndefined();

    await ask("listed", "referenced", "", "missing");

    expect(computer.asked()).toEqual([["missing"]]);
  });

  it("sends nothing when every waiting row has arrived", async () => {
    const sent = spyOnReads();
    await ask("arrives");
    session.store.getState().applyChatRecords([lookupRow("arrives", {})], null);
    answerList();
    await flush();

    expect(sent).not.toHaveBeenCalled();
  });

  it("drops a waiting id whose row arrives before it leaves", async () => {
    await ask("arrives", "missing");
    session.store.getState().applyChatRecords([lookupRow("arrives", {})], null);
    answerList();
    await flush();

    expect(computer.asked()).toEqual([["missing"]]);
  });

  it("sends at most 50 ids at once, and one request at a time", async () => {
    const release = holdAnswers();
    const ids = Array.from({ length: 51 }, (_, index) => `chat-${index}`);
    answerList();
    await ask(...ids);
    await ask("late");
    expect(computer.asked()).toEqual([ids.slice(0, 50)]);

    await release(allAbsent(ids.slice(0, 50)));

    expect(computer.asked()).toEqual([ids.slice(0, 50), ["chat-50", "late"]]);
  });

  it("does not send an id again while it is out or once it is settled", async () => {
    const release = holdAnswers();
    answerList();
    await ask("chat-1");
    await ask("chat-1");
    await release(allAbsent(["chat-1"]));
    await ask("chat-1");

    expect(computer.asked()).toEqual([["chat-1"]]);
  });
});

describe("a request of a read in the app's query client", () => {
  const inComputerScope = { queryKey: hostQueryKeys.scope(LOOKUP_HOST_ID) };
  const held = () => queryClient.getQueryCache().findAll(inComputerScope);

  it("is one query while it is out, and is not kept", async () => {
    const release = holdAnswers();
    answerList();
    await ask("chat-1");
    expect(held()).toHaveLength(1);

    await release(rowsAnswer({ absent: ["chat-1"] }));
    await flush();

    expect(held()).toEqual([]);
  });

  it("is aborted when its query is cancelled, and is asked again", async () => {
    const sent = spyOnReads();
    holdAnswers();
    answerList();
    await ask("chat-1");

    await queryClient.cancelQueries(inComputerScope);

    expect(sent.mock.calls[0][3]?.aborted).toBe(true);
    await pastRetries();
    expect(computer.asked()).toEqual([["chat-1"], ["chat-1"]]);
  });
});

describe("what an answer does", () => {
  beforeEach(() => {
    answerList();
  });

  it("puts a row in the store", async () => {
    computer.answer = () =>
      rowsAnswer({
        chats: [lookupRow("chat-1", { starterUserId: "user-b" })],
      });

    await ask("chat-1");

    expect(chat("chat-1").title).toBe("chat-1");
    expect(verdict("chat-1")).toBe("held");
    expect(ref("chat-1").publicId).toBe("agt-chat-1");
    expect(
      Object.values(session.store.getState().chatRecordStarters),
    ).toHaveLength(1);
  });

  it("does not take a null publicId as having none", async () => {
    computer.answer = () =>
      rowsAnswer({ chats: [lookupRow("chat-1", { publicId: null })] });

    await ask("chat-1");

    expect(ref("chat-1").publicId).toBeUndefined();
  });

  it.each([
    ["absent", "absent", "absent"],
    ["notChat", "notChat", "absent"],
    ["undecided", "undecided", null],
  ] as const)("takes %s as %s", async (part, expected, fact) => {
    computer.answer = () => rowsAnswer({ [part]: ["chat-1"] });
    const before = session.store.getState();

    await ask("chat-1");

    expect(verdict("chat-1")).toBe(expected);
    expect(chatGoneFact(session, "chat-1")).toBe(fact);
    const after = session.store.getState();
    expect(after.chats).toBe(before.chats);
    expect(after.chatRetractions).toBe(before.chatRetractions);
    expect(after.chatRecordRefs).toBe(before.chatRecordRefs);
  });

  it("forgets what it settled once the chat's row arrives", async () => {
    await ask("chat-1", "chat-2");
    const state = session.store.getState();
    state.applyChatRecords(
      [lookupRow("chat-1", { originHostId: OTHER_HOST_ID })],
      null,
    );
    removeFromStream("chat-1", OTHER_HOST_ID, 1);
    // By the list's references alone.
    state.applyChatRecordRefs(
      [
        lookupRow("chat-2", {
          originHostId: OTHER_HOST_ID,
          ownerUserId: "user-b",
        }),
      ],
      null,
      true,
      LOOKUP_VIEWER,
    );
    state.applyChatRecordRefs([], null, true, LOOKUP_VIEWER);

    expect(verdict("chat-1")).toBe("unknown");
    expect(verdict("chat-2")).toBe("unknown");
  });

  it("tries a failing read three times, then reads it as failed", async () => {
    computer.answer = () => {
      throw lookupFailure("RPC_ERROR");
    };

    await ask("chat-1");
    expect(verdict("chat-1")).toBe("unknown");
    await pastRetries();

    expect(computer.asked()).toEqual([["chat-1"], ["chat-1"], ["chat-1"]]);
    expect(verdict("chat-1")).toBe("failed");
    expect(chatGoneFact(session, "chat-1")).toBeNull();
  });

  it("tries a lasting refusal once", async () => {
    computer.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };
    const revision = chatLookupRevision(session);

    await ask("chat-1");
    await pastRetries();

    expect(computer.asked()).toEqual([["chat-1"]]);
    expect(verdict("chat-1")).toBe("failed");
    expect(chatLookupRevision(session)).not.toBe(revision);
  });

  it("counts an answer that leaves out an asked id as failed", async () => {
    computer.answer = () => allAbsent(["chat-1"]);

    await ask("chat-1", "chat-2");
    await pastRetries();

    expect(computer.asked()).toHaveLength(3);
    expect(verdict("chat-1")).toBe("failed");
    expect(verdict("chat-2")).toBe("failed");
  });

  it("keeps a row that arrived while the read was out", async () => {
    const release = holdAnswers();
    await ask("chat-1");
    session.store
      .getState()
      .applyChatRecords(
        [lookupRow("chat-1", { title: "from the list", revision: 1 })],
        null,
      );

    await release(
      rowsAnswer({
        chats: [lookupRow("chat-1", { title: "from the read", revision: 2 })],
      }),
    );

    expect(chat("chat-1").title).toBe("from the list");
    expect(computer.asked()).toHaveLength(1);
  });

  it("settles nothing about a chat that arrived while the read was out", async () => {
    const release = holdAnswers();
    await ask("chat-1");
    session.store
      .getState()
      .applyChatRecords(
        [lookupRow("chat-1", { originHostId: OTHER_HOST_ID })],
        null,
      );

    await release(allAbsent(["chat-1"]));
    removeFromStream("chat-1", OTHER_HOST_ID, 1);

    expect(verdict("chat-1")).toBe("unknown");
  });

  it("reads a row once more when a list landed while the read was out", async () => {
    const release = holdAnswers();
    await ask("row", "no-row");
    noteChatListAnswered(session, STAMP, true);

    await release(
      rowsAnswer({
        chats: [lookupRow("row", { ownerEpoch: 1 })],
        absent: ["no-row"],
      }),
    );

    expect(chat("row")).toBeUndefined();
    expect(verdict("no-row")).toBe("absent");
    expect(computer.asked()).toEqual([["row", "no-row"], ["row"]]);
  });

  it("never takes a row the stream removed since the read left", async () => {
    const release = holdAnswers();
    await ask("row");
    removeFromStream("row", LOOKUP_HOST_ID, 0);

    await release(rowsAnswer({ chats: [lookupRow("row", { ownerEpoch: 1 })] }));

    expect(chat("row")).toBeUndefined();
    expect(verdict("row")).toBe("removed");
    expect(computer.asked()).toHaveLength(1);
  });

  it("takes a row after a list answer that stated none", async () => {
    const release = holdAnswers();
    await ask("chat-1");
    noteChatListAnswered(session, STAMP, false);

    await release(rowsAnswer({ chats: [lookupRow("chat-1", {})] }));

    expect(chat("chat-1")).toBeDefined();
    expect(computer.asked()).toHaveLength(1);
  });

  it("takes a row newer than a removal the read left after", async () => {
    removeFromStream("chat-1", LOOKUP_HOST_ID, 0);
    computer.answer = () =>
      rowsAnswer({ chats: [lookupRow("chat-1", { ownerEpoch: 1 })] });

    // Wanted on a computer the removal says nothing of.
    ensureChatsHeld(session, ["chat-1"], OTHER_HOST_ID);
    await flush();

    expect(chat("chat-1")).toBeDefined();
    expect(computer.asked()).toHaveLength(1);
  });

  it("does not take a row of a chat this person deleted", async () => {
    session.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: LOOKUP_HOST_ID,
      chatId: "chat-1",
    });
    const head = {
      headSha256: "a".repeat(64),
      publishedAt: 1,
      throughRecordSeq: 1,
    };
    computer.answer = () =>
      rowsAnswer({
        chats: [lookupRow("chat-1", { head }), lookupRow("kept", { head })],
      });

    await ask("chat-1", "kept");

    const state = session.store.getState();
    const keptKey = chatRecordKey(LOOKUP_VIEWER, LOOKUP_HOST_ID, "kept");
    expect(Object.keys(state.chatRecordRefs.byKey)).toEqual([keptKey]);
    expect(Object.keys(state.chatRecordHeads)).toEqual([keptKey]);
    expect(chat("chat-1")).toBeUndefined();
    session.store.getState().applyChatRowsReadById([lookupRow("chat-1", {})]);
    expect(session.store.getState()).toBe(state);
  });

  it("reads a row older than a held removal as undecided", async () => {
    removeFromStream("chat-1", OTHER_HOST_ID, 5);
    computer.answer = () =>
      rowsAnswer({
        chats: [
          lookupRow("chat-1", { originHostId: OTHER_HOST_ID, ownerEpoch: 0 }),
        ],
      });

    await ask("chat-1");

    expect(chat("chat-1")).toBeUndefined();
    expect(verdict("chat-1")).toBe("undecided");
    expect(computer.asked()).toHaveLength(1);
  });
});

describe("asking again about an undecided chat", () => {
  beforeEach(async () => {
    answerList();
    computer.answer = () => rowsAnswer({ undecided: ["chat-1"] });
    noteChatListAnswered(session, STAMP, true);
    await ask("chat-1");
  });

  it.each([
    [
      "a list answer at the same stamp",
      () => {
        noteChatListAnswered(session, STAMP, true);
      },
    ],
    [
      "a list answer with no stamp",
      () => {
        noteChatListAnswered(session, null, true);
      },
    ],
    [
      "a stamp whose touchRevision alone moved",
      () => {
        noteChatListAnswered(session, { ...STAMP, touchRevision: 1 }, false);
      },
    ],
    [
      "a reconnect",
      () => {
        setTransport("reconnecting");
        setTransport("open");
      },
    ],
    [
      "several minutes",
      () => {
        vi.advanceTimersByTime(300_000);
      },
    ],
  ])("is not done for %s", async (_label, happen) => {
    happen();
    await ask("chat-1");

    expect(computer.asked()).toHaveLength(1);
    expect(verdict("chat-1")).toBe("undecided");
  });

  it.each([
    ["revision", { ...STAMP, revision: 4 }],
    ["epoch", { ...STAMP, epoch: "epoch-2" }],
  ])("is done, unasked, once the stamp's %s moves", async (_label, moved) => {
    const revision = chatLookupRevision(session);

    noteChatListAnswered(session, moved, false);

    expect(verdict("chat-1")).toBe("unknown");
    expect(chatLookupRevision(session)).not.toBe(revision);
    await flush();
    expect(computer.asked()).toEqual([["chat-1"], ["chat-1"]]);
    expect(verdict("chat-1")).toBe("undecided");
  });

  it("is done when the person asks", async () => {
    const revision = chatLookupRevision(session);

    lookUpChatAgain(session, "chat-1");

    expect(chatLookupRevision(session)).not.toBe(revision);
    await flush();
    expect(computer.asked()).toHaveLength(2);
  });
});

describe("asking again about a failed chat", () => {
  beforeEach(async () => {
    answerList();
    computer.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };
    noteChatListAnswered(session, STAMP, true);
    await ask("chat-1");
  });

  it.each([
    [
      "a moved stamp",
      () => {
        noteChatListAnswered(session, { ...STAMP, revision: 4 }, false);
      },
    ],
    [
      "a reconnect",
      () => {
        setTransport("reconnecting");
        setTransport("open");
      },
    ],
  ])("is done, unasked, after %s", async (_label, happen) => {
    happen();
    expect(verdict("chat-1")).toBe("unknown");

    await flush();

    expect(computer.asked()).toHaveLength(2);
  });
});

describe("an answer about no chat", () => {
  it("is not read again for a moved stamp or a reconnect", async () => {
    answerList();
    computer.answer = () =>
      rowsAnswer({ absent: ["chat-1"], notChat: ["agent-1"] });
    await ask("chat-1", "agent-1");

    noteChatListAnswered(session, STAMP, false);
    setTransport("reconnecting");
    setTransport("open");
    await flush();

    expect(computer.asked()).toHaveLength(1);
  });
});

describe("an answer overtaken while it was out", () => {
  /** Holds each read in turn, and answers the oldest one out. */
  function holdEach() {
    const out: Array<{
      readonly resolve: (reply: LookupReply) => void;
      readonly reject: (error: Error) => void;
    }> = [];
    computer.answer = () =>
      new Promise<LookupReply>((resolve, reject) => {
        out.push({ resolve, reject });
      });
    return {
      answer: async (reply: LookupReply): Promise<void> => {
        out.shift()?.resolve(reply);
        await flush();
      },
      fail: async (): Promise<void> => {
        out.shift()?.reject(lookupFailure("FORBIDDEN"));
        await flush();
      },
    };
  }

  let moves = 0;
  const moveStamp = (): void => {
    moves += 1;
    noteChatListAnswered(session, { ...STAMP, revision: 10 + moves }, false);
  };
  const reconnect = (): void => {
    setTransport("reconnecting");
    setTransport("open");
  };
  const landList = (): void => {
    noteChatListAnswered(session, null, true);
  };
  const rowOf = (chatId: string): LookupReply =>
    rowsAnswer({ chats: [lookupRow(chatId, { ownerEpoch: 1 })] });
  const undecided = rowsAnswer({ undecided: ["chat-1"] });

  beforeEach(() => {
    answerList();
  });

  it.each([
    ["the stamp", "undecided", moveStamp, false],
    ["the stamp", "a failure", moveStamp, true],
    ["a reconnect", "a failure", reconnect, true],
  ])(
    "reads again for each time %s overtakes %s",
    async (_by, _kind, overtake, fails) => {
      const reads = holdEach();
      const giveUp = () => (fails ? reads.fail() : reads.answer(undecided));
      await ask("chat-1");
      overtake();
      await giveUp();
      expect(computer.asked()).toHaveLength(2);
      expect(verdict("chat-1")).toBe("unknown");

      overtake();
      await giveUp();
      expect(computer.asked()).toHaveLength(3);
      await giveUp();

      expect(computer.asked()).toHaveLength(3);
      expect(verdict("chat-1")).toBe(fails ? "failed" : "undecided");
    },
  );

  it("takes a row the second time, though another list landed", async () => {
    const reads = holdEach();
    await ask("chat-1");
    landList();
    await reads.answer(rowOf("chat-1"));
    expect(chat("chat-1")).toBeUndefined();
    landList();
    await reads.answer(rowOf("chat-1"));

    expect(chat("chat-1")).toBeDefined();
    expect(computer.asked()).toHaveLength(2);
  });

  it("does not take a row the second time when the stream removed it", async () => {
    const reads = holdEach();
    await ask("chat-1");
    landList();
    await reads.answer(rowOf("chat-1"));
    removeFromStream("chat-1", LOOKUP_HOST_ID, 0);
    await reads.answer(rowOf("chat-1"));

    expect(chat("chat-1")).toBeUndefined();
    expect(computer.asked()).toHaveLength(2);
  });

  it("does not take the repeat's row once a list asked after its removal lands", async () => {
    const reads = holdEach();
    await ask("chat-1");
    landList();
    await reads.answer(rowOf("chat-1"));
    removeFromStream("chat-1", LOOKUP_HOST_ID, 0);
    // The list ends the store's own note of the removal.
    const state = session.store.getState();
    state.applyChatRecordRefs(
      [],
      state.chatRecordRefs.seq,
      true,
      LOOKUP_VIEWER,
    );
    landList();
    await reads.answer(rowOf("chat-1"));

    expect(chat("chat-1")).toBeUndefined();
    expect(ref("chat-1")).toBeUndefined();
  });

  it("starts afresh for a row once it has been taken", async () => {
    const reads = holdEach();
    ensureChatsHeld(session, ["chat-1"], OTHER_HOST_ID);
    await flush();
    landList();
    await reads.answer(rowOf("chat-1"));
    await reads.answer(rowOf("chat-1"));
    // The row goes again, and it is wanted still.
    removeFromStream("chat-1", LOOKUP_HOST_ID, 1);
    await flush();
    expect(computer.asked()).toHaveLength(3);
    landList();
    await reads.answer(
      rowsAnswer({ chats: [lookupRow("chat-1", { ownerEpoch: 2 })] }),
    );

    expect(chat("chat-1")).toBeUndefined();
    expect(computer.asked()).toHaveLength(4);
  });

  it("starts afresh for the next viewer", async () => {
    const reads = holdEach();
    await ask("chat-1");
    landList();
    await reads.answer(rowOf("chat-1"));
    const refs = session.store.getState().chatRecordRefs;
    session.store.setState({
      chatRecordRefs: {
        ...refs,
        viewerGeneration: refs.viewerGeneration + 1,
      },
    });
    await flush();
    // The read that was out for the earlier viewer, then the new one's.
    await reads.answer(rowOf("chat-1"));
    landList();
    await reads.answer(rowOf("chat-1"));

    expect(chat("chat-1")).toBeUndefined();
  });

  it.each([
    ["undecided", "a list", undecided, landList],
    ["undecided", "a reconnect", undecided, reconnect],
  ])("lets %s stand over %s", async (_label, _by, reply, happen) => {
    const reads = holdEach();
    await ask("chat-1");
    happen();
    await reads.answer(reply);

    expect(computer.asked()).toHaveLength(1);
    expect(verdict("chat-1")).toBe("undecided");
  });

  it("lets a failure stand over a list at the same stamp", async () => {
    const reads = holdEach();
    await ask("chat-1");
    landList();
    await reads.fail();

    expect(computer.asked()).toHaveLength(1);
    expect(verdict("chat-1")).toBe("failed");
  });
});

describe("what is wanted", () => {
  beforeEach(() => {
    answerList();
    noteChatListAnswered(session, STAMP, true);
    computer.answer = (ids) => rowsAnswer({ undecided: [...ids] });
  });

  const moveStamp = async (): Promise<void> => {
    noteChatListAnswered(session, { ...STAMP, revision: 4 }, false);
    await flush();
  };

  it("is read no more once released, and afresh when wanted again", async () => {
    const release = ensureChatsHeld(session, ["chat-1"], LOOKUP_HOST_ID);
    await flush();
    release();

    setTransport("reconnecting");
    setTransport("open");
    await moveStamp();
    expect(computer.asked()).toHaveLength(1);
    await ask("chat-1");

    expect(computer.asked()).toHaveLength(2);
  });

  it("is still read while another want of it holds", async () => {
    const release = ensureChatsHeld(session, ["chat-1"], LOOKUP_HOST_ID);
    await ask("chat-1");
    release();

    await moveStamp();

    expect(computer.asked()).toHaveLength(2);
  });

  it.each([
    ["does not read", LOOKUP_HOST_ID, 0],
    ["reads", OTHER_HOST_ID, 1],
  ])(
    "%s a chat removed on this computer when wanted on %s",
    async (_label, wantedOn, reads) => {
      removeFromStream("chat-1", LOOKUP_HOST_ID, 0);

      ensureChatsHeld(session, ["chat-1"], wantedOn);
      await flush();

      expect(computer.asked()).toHaveLength(reads);
    },
  );

  it("is read, unasked, when a landing list drops its row", async () => {
    const state = session.store.getState();
    state.applyChatRecordRefs(
      [lookupRow("chat-1", { ownerUserId: "user-b" })],
      null,
      true,
      LOOKUP_VIEWER,
    );
    await ask("chat-1");
    expect(computer.asked()).toEqual([]);

    state.applyChatRecordRefs([], null, true, LOOKUP_VIEWER);
    await flush();

    expect(computer.asked()).toEqual([["chat-1"]]);
  });
});

describe("whether an answer is coming", () => {
  it.each([
    [
      "with no sender",
      () => {
        detach();
      },
    ],
    [
      "while the stream is down",
      () => {
        setTransport("reconnecting");
      },
    ],
    [
      "for a computer below 1.17",
      () => {
        negotiateChatList(16);
      },
    ],
  ])("says none %s", (_label, happen) => {
    answerList();
    expect(chatAnswerIsComing(session, "chat-1")).toBe(true);

    happen();

    expect(chatAnswerIsComing(session, "chat-1")).toBe(false);
  });

  it("says none before the list has answered", () => {
    expect(chatAnswerIsComing(session, "chat-1")).toBe(false);
  });

  it("says none once anything is known", async () => {
    answerList();
    await ask("chat-1");

    expect(chatAnswerIsComing(session, "chat-1")).toBe(false);
  });

  /** Whether the wait for `chat-1` has ended. */
  function waiting(): () => boolean {
    let ended = false;
    void whenChatAnswered(session, "chat-1").then(() => {
      ended = true;
    });
    return () => ended;
  }

  it.each([
    [
      "an answer",
      async (release: (reply: LookupReply) => Promise<void>) => {
        await release(allAbsent(["chat-1"]));
      },
    ],
    [
      "the row",
      async () => {
        session.store
          .getState()
          .applyChatRecords([lookupRow("chat-1", {})], null);
        await flush();
      },
    ],
    [
      "the connection going",
      async () => {
        setTransport("reconnecting");
        await flush();
      },
    ],
  ])("waits until %s", async (_label, happen) => {
    const release = holdAnswers();
    answerList();
    const ended = waiting();
    await flush();
    expect(computer.asked()).toEqual([["chat-1"]]);
    expect(ended()).toBe(false);

    await happen(release);

    expect(ended()).toBe(true);
  });

  it("gives up after the answer wait, and wants the chat no longer", async () => {
    const release = holdAnswers();
    answerList();
    noteChatListAnswered(session, STAMP, true);
    const ended = waiting();
    await vi.advanceTimersByTimeAsync(CHAT_ANSWER_WAIT_MS - 1);
    expect(ended()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended()).toBe(true);

    await release(rowsAnswer({ undecided: ["chat-1"] }));
    noteChatListAnswered(session, { ...STAMP, revision: 4 }, false);
    await flush();

    expect(computer.asked()).toHaveLength(1);
  });

  it("leaves no timer or listener once it has ended", async () => {
    answerList();
    const off = vi.spyOn(session.store, "subscribe");
    const unsubscribed = vi.fn();
    off.mockReturnValue(unsubscribed);
    const timers = vi.getTimerCount();
    const ended = waiting();
    await flush();

    expect(ended()).toBe(true);
    expect(vi.getTimerCount()).toBe(timers);
    expect(unsubscribed).toHaveBeenCalled();
  });
});

describe("what says a chat is gone", () => {
  it("says nothing before the list has answered", () => {
    removeFromStream("chat-1", LOOKUP_HOST_ID, 0);

    expect(verdict("chat-1")).toBe("unknown");
  });

  it("is a removal on the session's own computer", () => {
    answerList();
    const revision = chatLookupRevision(session);

    removeFromStream("chat-1", LOOKUP_HOST_ID, 0);

    expect(verdict("chat-1")).toBe("removed");
    expect(chatGoneFact(session, "chat-1")).toBe("removed");
    expect(chatLookupRevision(session)).not.toBe(revision);
  });

  it("is not a removal on another computer, and the chat is still read", async () => {
    answerList();
    computer.answer = () => rowsAnswer({ undecided: ["chat-1"] });

    removeFromStream("chat-1", OTHER_HOST_ID, 0);
    expect(verdict("chat-1")).toBe("unknown");
    await ask("chat-1");

    expect(computer.asked()).toEqual([["chat-1"]]);
    expect(chatGoneFact(session, "chat-1")).toBeNull();
  });

  it.each([
    ["1.16", 16],
    ["unstated", null],
  ])(
    "is the answered list leaving it out, on a computer of version %s",
    (_label, minor) => {
      resetNegotiatedManifests();
      if (minor !== null) negotiateChatList(minor);
      expect(verdict("chat-1")).toBe("unknown");

      answerList();

      expect(verdict("chat-1")).toBe("removed");
      expect(chatGoneFact(session, "chat-1")).toBe("removed");
    },
  );

  it("moves the revision when the computer comes to read by id", () => {
    negotiateChatList(16);
    const revision = chatLookupRevision(session);

    negotiateChatList(17);

    expect(chatLookupRevision(session)).not.toBe(revision);
  });

  it("tells a subscriber of an answer and of a version, until it leaves", async () => {
    answerList();
    const listener = vi.fn();
    const unsubscribe = subscribeChatLookups(session, listener);

    await ask("chat-1");
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    session.store.getState().applyChatRecords([lookupRow("chat-2", {})], null);
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    negotiateChatList(16);
    expect(listener).toHaveBeenCalled();

    unsubscribe();
    listener.mockClear();
    negotiateChatList(17);
    lookUpChatAgain(session, "chat-1");
    session.store.setState({ hostTransportStatus: "reconnecting" });
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("a viewer change", () => {
  function signInNext(userId: string): LookupComputer {
    signInLookupViewer(userId);
    const next = lookupComputer(userId);
    detach();
    detach = attachChatLookupSender(session, {
      client: next.client,
      viewerUserId: userId,
    });
    answerList();
    return next;
  }

  it("drops what was settled", async () => {
    answerList();
    await ask("chat-1");

    signInLookupViewer("user-b");
    const next = signInNext(LOOKUP_VIEWER);
    await ask("chat-1");

    expect(next.asked()).toEqual([["chat-1"]]);
  });

  it("drops what was settled when the session empties its references", async () => {
    answerList();
    await ask("chat-1");
    const revision = chatLookupRevision(session);

    const refs = session.store.getState().chatRecordRefs;
    session.store.setState({
      chatRecordRefs: {
        ...refs,
        viewerGeneration: refs.viewerGeneration + 1,
      },
    });

    expect(verdict("chat-1")).toBe("unknown");
    expect(chatLookupRevision(session)).not.toBe(revision);
  });

  it("reads what is still wanted for the new viewer", async () => {
    detach();
    answerList();
    await ask("chat-1");

    const next = signInNext("user-b");
    await flush();

    expect(next.asked()).toEqual([["chat-1"]]);
  });

  it("takes the new viewer's first list answer as a moved stamp", async () => {
    answerList();
    noteChatListAnswered(session, STAMP, true);

    const next = signInNext("user-b");
    next.answer = () => rowsAnswer({ undecided: ["chat-1"] });
    await ask("chat-1");
    noteChatListAnswered(session, STAMP, true);

    expect(verdict("chat-1")).toBe("unknown");
  });

  it("drops the read that is out, and its late answer", async () => {
    const sent = spyOnReads();
    const release = holdAnswers();
    answerList();
    await ask("chat-1", "chat-2");

    const next = signInNext("user-b");
    next.answer = () => new Promise<LookupReply>(() => undefined);
    await flush();
    expect(sent.mock.calls[0][3]?.aborted).toBe(true);
    await release(
      rowsAnswer({
        chats: [lookupRow("chat-1", {})],
        absent: ["chat-2"],
      }),
    );
    await pastRetries();

    expect(chat("chat-1")).toBeUndefined();
    expect(verdict("chat-2")).toBe("unknown");
    expect(next.asked()).toEqual([["chat-1", "chat-2"]]);
  });

  it("does not wait for the old read before sending the new viewer's", async () => {
    holdAnswers();
    answerList();
    await ask("chat-1");

    const next = signInNext("user-b");
    await flush();

    expect(next.asked()).toEqual([["chat-1"]]);
  });
});

describe("a sender that goes away", () => {
  it("cancels its read, which leaves again through the next one", async () => {
    const sent = spyOnReads();
    const release = holdAnswers();
    answerList();
    await ask("chat-1");

    detach();
    expect(sent.mock.calls[0][3]?.aborted).toBe(true);
    const next = lookupComputer(LOOKUP_VIEWER);
    detach = attachChatLookupSender(session, {
      client: next.client,
      viewerUserId: LOOKUP_VIEWER,
    });
    await flush();
    await release(rowsAnswer({ undecided: ["chat-1"] }));
    await pastRetries();

    expect(next.asked()).toEqual([["chat-1"]]);
    expect(verdict("chat-1")).toBe("absent");
  });

  it("lets a sender still attached read what was out", async () => {
    const later = lookupComputer(LOOKUP_VIEWER);
    const detachLater = attachChatLookupSender(session, {
      client: later.client,
      viewerUserId: LOOKUP_VIEWER,
    });
    later.answer = () => new Promise<LookupReply>(() => undefined);
    answerList();
    await ask("chat-1");

    detachLater();
    await flush();

    expect(computer.asked()).toEqual([["chat-1"]]);
  });

  it("leaves no retry waiting", async () => {
    computer.answer = () => {
      throw lookupFailure("RPC_ERROR");
    };
    answerList();
    await ask("chat-1");
    const waiting = vi.getTimerCount();

    detach();
    await flush();

    expect(vi.getTimerCount()).toBe(waiting - 1);
    await pastRetries();
    expect(computer.asked()).toHaveLength(1);
  });

  it("does not disturb a read through another sender", async () => {
    const release = holdAnswers();
    const earlier = lookupComputer(LOOKUP_VIEWER);
    detach();
    const detachEarlier = attachChatLookupSender(session, {
      client: earlier.client,
      viewerUserId: LOOKUP_VIEWER,
    });
    detach = attachChatLookupSender(session, {
      client: computer.client,
      viewerUserId: LOOKUP_VIEWER,
    });
    answerList();
    await ask("chat-1");

    detachEarlier();
    await flush();
    await release(rowsAnswer({ undecided: ["chat-1"] }));

    expect(computer.asked()).toEqual([["chat-1"]]);
    expect(verdict("chat-1")).toBe("undecided");
  });
});
