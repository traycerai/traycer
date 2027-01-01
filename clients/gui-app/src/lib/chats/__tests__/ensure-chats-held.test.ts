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
  holdChatForOpen,
  noteChatListAnswered,
  noteChatLookupDelta,
  readWantedChatsAfterPositionLoss,
  resumeChatLookups,
  subscribeChatLookups,
  whenChatAnswered,
  type ChatLookupVerdict,
} from "@/lib/chats/ensure-chats-held";
import { CHAT_ANSWER_WAIT_MS } from "@/lib/chats/chat-answer-wait";
import {
  nextRecordObservation,
  noteRecordStream,
} from "@/lib/chats/record-stream-coverage";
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
  noteRecordStream(LOOKUP_HOST_ID, false, false);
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
    noteChatListAnswered(session, STAMP, []);
    const release = holdAnswers();
    await ask("row", "no-row");
    noteChatListAnswered(session, STAMP, []);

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
    noteChatListAnswered(session, STAMP, null);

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
    session.store
      .getState()
      .applyChatRowsReadById([lookupRow("chat-1", {})], [], undefined);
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
    noteChatListAnswered(session, STAMP, []);
    await ask("chat-1");
  });

  it.each([
    [
      "a list answer at the same stamp",
      () => {
        noteChatListAnswered(session, STAMP, []);
      },
    ],
    [
      "a list answer with no stamp",
      () => {
        noteChatListAnswered(session, null, []);
      },
    ],
    [
      "a stamp whose touchRevision alone moved",
      () => {
        noteChatListAnswered(session, { ...STAMP, touchRevision: 1 }, null);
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

    noteChatListAnswered(session, moved, null);

    expect(verdict("chat-1")).toBe("unknown");
    expect(chatLookupRevision(session)).not.toBe(revision);
    await flush();
    expect(computer.asked()).toEqual([["chat-1"], ["chat-1"]]);
    expect(verdict("chat-1")).toBe("undecided");
  });

  it("is done when the person asks", async () => {
    const revision = chatLookupRevision(session);

    holdChatForOpen(session, "chat-1", LOOKUP_HOST_ID);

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
    noteChatListAnswered(session, STAMP, []);
    await ask("chat-1");
  });

  it.each([
    [
      "a moved stamp",
      () => {
        noteChatListAnswered(session, { ...STAMP, revision: 4 }, null);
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

    noteChatListAnswered(session, STAMP, null);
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
    noteChatListAnswered(session, { ...STAMP, revision: 10 + moves }, null);
  };
  const reconnect = (): void => {
    setTransport("reconnecting");
    setTransport("open");
  };
  const landList = (): void => {
    noteChatListAnswered(session, null, []);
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
    noteChatListAnswered(session, STAMP, []);
    computer.answer = (ids) => rowsAnswer({ undecided: [...ids] });
  });

  const moveStamp = async (): Promise<void> => {
    noteChatListAnswered(session, { ...STAMP, revision: 4 }, null);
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
    noteChatListAnswered(session, STAMP, []);
    const ended = waiting();
    await vi.advanceTimersByTimeAsync(CHAT_ANSWER_WAIT_MS - 1);
    expect(ended()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended()).toBe(true);

    await release(rowsAnswer({ undecided: ["chat-1"] }));
    noteChatListAnswered(session, { ...STAMP, revision: 4 }, null);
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
    holdChatForOpen(session, "chat-1", LOOKUP_HOST_ID);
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
    noteChatListAnswered(session, STAMP, []);

    const next = signInNext("user-b");
    next.answer = () => rowsAnswer({ undecided: ["chat-1"] });
    await ask("chat-1");
    noteChatListAnswered(session, STAMP, []);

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

/** Holds each read in turn, and ends the oldest one out. */
function holdReads() {
  const out: Array<{
    readonly resolve: (reply: LookupReply) => void;
    readonly reject: (error: Error) => void;
  }> = [];
  computer.answer = () =>
    new Promise<LookupReply>((resolve, reject) => {
      out.push({ resolve, reject });
    });
  return async (reply: LookupReply | null): Promise<void> => {
    if (reply === null) out.shift()?.reject(lookupFailure("FORBIDDEN"));
    else out.shift()?.resolve(reply);
    await flush();
  };
}

describe("reading a held row again", () => {
  const rows = (ids: readonly string[]) =>
    rowsAnswer({ chats: ids.map((id) => lookupRow(id, {})) });

  const identity = (chatId: string) => ({
    ownerUserId: LOOKUP_VIEWER,
    originHostId: LOOKUP_HOST_ID,
    chatId,
  });

  /** A poll answered at `revision`, its rows leaving out the `kept` ones. */
  async function polled(
    revision: number,
    kept: readonly string[] | null,
  ): Promise<void> {
    noteChatListAnswered(
      session,
      { ...STAMP, revision },
      kept === null ? null : kept.map(identity),
    );
    await flush();
  }

  /** `ids` read by id, and so held beside a list answered at {@link STAMP}. */
  async function holdBesideList(...ids: string[]): Promise<void> {
    computer.answer = rows;
    answerList();
    await polled(STAMP.revision, []);
    await ask(...ids);
  }

  it("waits for a change to be missed while the record stream is open", async () => {
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await holdBesideList("w");

    await polled(STAMP.revision, null);
    expect(computer.asked()).toHaveLength(1);

    await polled(STAMP.revision + 1, ["w"]);
    expect(computer.asked()).toHaveLength(2);

    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await flush();
    expect(computer.asked()).toHaveLength(3);
  });

  it("uses the snapshot's eviction after an older point answer", async () => {
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await holdBesideList("w");
    const end = holdReads();
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await flush();
    expect(computer.asked()).toHaveLength(2);

    const state = session.store.getState();
    const old = lookupRow("w", {});
    const evictionRequestedAt = nextRecordObservation();
    await end(rowsAnswer({ chats: [old] }));
    expect(computer.asked()).toHaveLength(2);
    expect(session.store.getState().evictedChatIds.has("w")).toBe(false);

    const dropped = { ...old, evicted: true };
    state.applyChatRecordSnapshot({
      revision: null,
      supported: true,
      answerSequence: 1,
      rows: [dropped],
      issuedAtSeq: state.peekChatIngestSeq(),
      refsIssuedAtSeq: state.chatRecordRefs.seq,
      evictionRequestedAt,
      publicIdStated: true,
      askedForViewer: LOOKUP_VIEWER,
      kept: [],
      ended: [],
    });
    await polled(STAMP.revision + 1, []);
    expect(session.store.getState().evictedChatIds.has("w")).toBe(true);

    await polled(STAMP.revision + 1, null);
    expect(computer.asked()).toHaveLength(2);
    expect(session.store.getState().evictedChatIds.has("w")).toBe(true);
  });

  it("keeps a worker when its pending lookup answers absent after stream closure", async () => {
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await holdBesideList("w");
    const release = holdAnswers();
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await flush();

    noteRecordStream(LOOKUP_HOST_ID, false, false);
    await release(allAbsent(["w"]));
    expect(chat("w")).toBeDefined();
    expect(computer.asked()).toEqual([["w"], ["w"]]);

    computer.answer = () =>
      rowsAnswer({ chats: [lookupRow("w", { evicted: true })] });
    await polled(STAMP.revision, null);
    expect(computer.asked()).toEqual([["w"], ["w"], ["w"]]);
    expect(session.store.getState().evictedChatIds.has("w")).toBe(true);
  });

  it("reads with every answered poll while no record stream is open", async () => {
    await holdBesideList("w");

    await polled(STAMP.revision, null);
    await polled(STAMP.revision, null);

    expect(computer.asked()).toEqual([["w"], ["w"], ["w"]]);
  });

  it("does not end a row by a read that was out when the stream opened again", async () => {
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await holdBesideList("w");
    const release = holdAnswers();
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await flush();

    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await release(allAbsent(["w"]));

    expect(chat("w")).toBeDefined();
    expect(computer.asked()).toEqual([["w"], ["w"], ["w"]]);
  });

  it("reads the rows past the first 50 while those keep failing", async () => {
    const ids = Array.from({ length: 55 }, (_, index) => `w-${index}`);
    await holdBesideList(...ids);
    expect(computer.asked()).toEqual([ids.slice(0, 50), ids.slice(50)]);
    computer.answer = (asked) =>
      asked.includes("w-0")
        ? Promise.reject(lookupFailure("FORBIDDEN"))
        : rows(asked);

    for (let poll = 0; poll < 2; poll += 1) {
      const before = computer.asked().length;
      await polled(STAMP.revision, null);
      await flush();

      expect(computer.asked().slice(before)).toEqual([
        ids.slice(0, 50),
        ids.slice(50),
      ]);
    }
  });

  /** The record stream's upsert of `chatId`, on both of the store's sides. */
  function upsertFromStream(chatId: string): void {
    const delta = {
      kind: "upsert",
      epicId: LOOKUP_EPIC_ID,
      chatId,
      record: { ...lookupRow(chatId, { revision: 2 }), ownerEpoch: 0 },
    } as const;
    const state = session.store.getState();
    state.applyChatRecordDeltas([delta]);
    state.applyChatRecordRefDeltas([delta], LOOKUP_VIEWER);
  }

  it.each([
    ["a list", () => noteChatListAnswered(session, STAMP, [])],
    ["a stream frame", () => upsertFromStream("w")],
  ])("owes no read of a row %s has taken over", async (_by, takeOver) => {
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await holdBesideList("w");
    // Owed by the stream opening again, and not able to leave yet.
    setTransport("reconnecting");
    noteRecordStream(LOOKUP_HOST_ID, true, false);

    takeOver();
    setTransport("open");
    await flush();
    await polled(STAMP.revision, null);

    expect(computer.asked()).toEqual([["w"]]);
  });

  it("takes nothing from a read for the viewer who has left", async () => {
    await holdBesideList("w");
    const release = holdAnswers();
    setTransport("reconnecting");
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    ensureChatsHeld(session, ["n"], LOOKUP_HOST_ID);
    setTransport("open");
    await flush();
    expect(computer.asked().at(-1)).toEqual(["n", "w"]);
    computer.answer = () => new Promise<LookupReply>(() => undefined);
    const refs = session.store.getState().chatRecordRefs;
    session.store.setState({
      chatRecordRefs: {
        ...refs,
        viewerGeneration: refs.viewerGeneration + 1,
      },
    });
    await flush();

    await release(rowsAnswer({ chats: [lookupRow("n", {})], absent: ["w"] }));

    expect(chat("n")).toBeUndefined();
    expect(chat("w")).toBeDefined();
    expect(verdict("n")).toBe("unknown");
  });

  const hostsOf = (chatId: string): string[] =>
    Object.values(session.store.getState().chatRecordRefs.byKey)
      .filter((held) => held.chatId === chatId)
      .map((held) => held.hostId)
      .sort();

  const otherCopy = lookupRow("w", { originHostId: OTHER_HOST_ID });

  /** `w` held, and its refresh out from before the stream opened again. */
  async function outdatedRefresh() {
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await holdBesideList("w");
    const end = holdReads();
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await flush();
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    return end;
  }

  it.each([
    {
      next: "fails",
      reply: null,
      left: [LOOKUP_HOST_ID],
    },
    {
      next: "is undecided",
      reply: rowsAnswer({ undecided: ["w"] }),
      left: [LOOKUP_HOST_ID],
    },
    {
      next: "answers it too",
      reply: rowsAnswer({ chats: [otherCopy] }),
      left: [OTHER_HOST_ID],
    },
  ])(
    "takes no other copy from an outdated answer, and goes by the next read, which $next",
    async ({ reply, left }) => {
      const end = await outdatedRefresh();

      await end(rowsAnswer({ chats: [otherCopy] }));
      expect(hostsOf("w")).toEqual([LOOKUP_HOST_ID]);
      expect(computer.asked()).toHaveLength(3);

      await end(reply);
      expect(hostsOf("w")).toEqual(left);
    },
  );

  it("keeps an already held row until the replacement answer", async () => {
    const end = await outdatedRefresh();
    const rename = rowsAnswer({
      chats: [lookupRow("w", { title: "renamed", revision: 2 })],
    });

    await end(rename);
    expect(chat("w").title).toBe("w");
    expect(computer.asked()).toHaveLength(3);
    await end(rename);
    expect(chat("w").title).toBe("renamed");
  });

  it("settles nothing by an outdated row the session refuses", async () => {
    removeFromStream("w", OTHER_HOST_ID, 1);
    answerList();
    await polled(STAMP.revision, []);
    const end = holdReads();
    await ask("w");
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    const refused = rowsAnswer({ chats: [otherCopy] });

    await end(refused);
    expect(verdict("w")).toBe("unknown");
    expect(computer.asked()).toEqual([["w"], ["w"]]);

    await end(refused);
    expect(verdict("w")).toBe("undecided");
  });

  const deleteHere = () =>
    session.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: OTHER_HOST_ID,
      chatId: "w",
    });

  it.each([
    { copy: "deleted here and not held", before: () => {}, after: deleteHere },
    {
      copy: "deleted here and held by the list",
      before: () => {
        const delta = {
          kind: "upsert",
          epicId: LOOKUP_EPIC_ID,
          chatId: "w",
          record: { ...otherCopy, ownerEpoch: 0 },
        } as const;
        const state = session.store.getState();
        state.applyChatRecordDeltas([delta]);
        state.applyChatRecordRefDeltas([delta], LOOKUP_VIEWER);
      },
      after: deleteHere,
    },
    {
      copy: "removed by the stream before the refresh left",
      before: () => removeFromStream("w", OTHER_HOST_ID, 1),
      after: () => undefined,
    },
  ])(
    "keeps the held copy when the refresh answers one $copy",
    async ({ before, after }) => {
      await holdBesideList("w");
      before();
      const end = holdReads();
      await polled(STAMP.revision, null);
      after();

      await end(rowsAnswer({ chats: [otherCopy] }));

      expect(hostsOf("w")).toContain(LOOKUP_HOST_ID);
      expect(chat("w").hostId).toBe(LOOKUP_HOST_ID);
    },
  );

  it("refuses a copy at or below a removal the reference table has forgotten", async () => {
    removeFromStream("w", OTHER_HOST_ID, 0);
    const state = session.store.getState();
    // A list asked after the removal ends the table's own note of it.
    state.applyChatRecordRefs(
      [],
      state.chatRecordRefs.seq,
      true,
      LOOKUP_VIEWER,
    );
    await holdBesideList("w");
    const answering = (ownerEpoch: number) => () =>
      rowsAnswer({
        chats: [lookupRow("w", { originHostId: OTHER_HOST_ID, ownerEpoch })],
      });

    computer.answer = answering(0);
    await polled(STAMP.revision, null);
    expect(hostsOf("w")).toEqual([LOOKUP_HOST_ID]);

    computer.answer = answering(1);
    await polled(STAMP.revision, null);
    expect(hostsOf("w")).toEqual([OTHER_HOST_ID]);
  });
});

describe("a first read out when a change is missed", () => {
  /** `w`'s first read, out since a list answered at {@link STAMP}. */
  async function firstReadOut() {
    answerList();
    noteChatListAnswered(session, STAMP, []);
    const end = holdReads();
    await ask("w");
    return end;
  }

  const listAtNewStamp = () =>
    noteChatListAnswered(session, { ...STAMP, revision: 4 }, []);
  const streamOpens = () => noteRecordStream(LOOKUP_HOST_ID, true, false);

  it.each(
    [
      { change: "a list at a new stamp", happen: listAtNewStamp },
      { change: "the stream opening", happen: streamOpens },
    ].flatMap((missed) =>
      [
        {
          answer: "absent",
          reply: rowsAnswer({ absent: ["w"] }),
          settled: "absent",
        },
        {
          answer: "notChat",
          reply: rowsAnswer({ notChat: ["w"] }),
          settled: "notChat",
        },
        {
          answer: "undecided",
          reply: rowsAnswer({ undecided: ["w"] }),
          settled: "undecided",
        },
        { answer: "a failure", reply: null, settled: "failed" },
      ].map((answered) => ({ ...missed, ...answered })),
    ),
  )(
    "settles nothing by $answer after $change, and reads once more",
    async ({ happen, reply, settled }) => {
      const end = await firstReadOut();
      happen();

      await end(reply);
      expect(verdict("w")).toBe("unknown");
      expect(computer.asked()).toEqual([["w"], ["w"]]);

      await end(reply);
      expect(verdict("w")).toBe(settled);
      expect(computer.asked()).toHaveLength(2);
    },
  );

  it("takes a row that comes after the stream opened, and reads it once more", async () => {
    const end = await firstReadOut();
    streamOpens();
    const row = rowsAnswer({ chats: [lookupRow("w", {})] });

    await end(row);
    expect(chat("w")).toBeDefined();
    await end(row);

    expect(computer.asked()).toEqual([["w"], ["w"]]);
  });

  it.each(["same-stamp poll", "explicit open"] as const)(
    "retries an owed first lookup on the next %s after failure",
    async (retry) => {
      streamOpens();
      const end = await firstReadOut();
      noteRecordStream(LOOKUP_HOST_ID, false, false);
      await end(allAbsent(["w"]));
      expect(computer.asked()).toEqual([["w"]]);

      computer.answer = () => {
        throw lookupFailure("RPC_ERROR");
      };
      noteChatListAnswered(session, STAMP, null);
      await pastRetries();
      expect(verdict("w")).toBe("failed");
      const attempts = computer.asked().length;
      expect(attempts).toBeGreaterThan(2);

      computer.answer = () => rowsAnswer({ chats: [lookupRow("w", {})] });
      let opened: Promise<void> | undefined;
      if (retry === "same-stamp poll") {
        noteChatListAnswered(session, STAMP, null);
      } else {
        opened = whenChatAnswered(session, "w");
      }
      await flush();
      await opened;
      expect(computer.asked().slice(attempts)).toEqual([["w"]]);
      expect(chat("w")).toBeDefined();
    },
  );

  it("sends an unread id in the next batch after the stream reopens", async () => {
    streamOpens();
    answerList();
    const end = holdReads();
    const ids = Array.from({ length: 51 }, (_, i) => `graph-${i}`);
    await ask(...ids);
    noteRecordStream(LOOKUP_HOST_ID, true, false);
    await end(allAbsent(ids.slice(0, 50)));

    expect(computer.asked()[1]).toHaveLength(50);
    expect(computer.asked()[1][0]).toBe("graph-50");
  });

  it("discards an obsolete absent answer after the last want leaves and the chat is clicked", async () => {
    streamOpens();
    answerList();
    const end = holdReads();
    const releaseGraph = ensureChatsHeld(session, ["clicked"], LOOKUP_HOST_ID);
    await flush();
    releaseGraph();
    noteChatLookupDelta(session, "clicked");

    const opened = whenChatAnswered(session, "clicked");
    await end(allAbsent(["clicked"]));
    expect(computer.asked()).toEqual([["clicked"], ["clicked"]]);

    await end(rowsAnswer({ chats: [lookupRow("clicked", {})] }));
    await opened;
    expect(chat("clicked")).toBeDefined();
  });

  it("prioritizes a requested route over graph IDs added while a lookup is out", async () => {
    answerList();
    const end = holdReads();
    await ask("already-out");
    const release = holdChatForOpen(session, "clicked", LOOKUP_HOST_ID);
    await flush();
    await ask(...Array.from({ length: 500 }, (_, i) => `graph-${i}`));

    await end(allAbsent(["already-out"]));
    expect(computer.asked()[1][0]).toBe("clicked");
    release();
  });

  it("re-arms a wanted absent chat when the lost position is repaired by a poll", async () => {
    answerList();
    streamOpens();
    await ask("w");
    expect(verdict("w")).toBe("absent");
    computer.answer = () => rowsAnswer({ chats: [lookupRow("w", {})] });

    noteChatListAnswered(session, STAMP, []);
    readWantedChatsAfterPositionLoss(session);
    await flush();
    expect(computer.asked()).toEqual([["w"], ["w"]]);
    expect(chat("w")).toBeDefined();
  });

  it("re-reads a pending ID after a same-stamp recovery snapshot", async () => {
    answerList();
    streamOpens();
    noteChatListAnswered(session, STAMP, []);
    const end = holdReads();
    await ask("w");
    noteChatListAnswered(session, STAMP, []);
    readWantedChatsAfterPositionLoss(session);
    await end(allAbsent(["w"]));
    expect(verdict("w")).toBe("unknown");
    expect(computer.asked()).toEqual([["w"], ["w"]]);
    await end(rowsAnswer({ chats: [lookupRow("w", {})] }));
    expect(chat("w")).toBeDefined();
  });

  it("keeps loss retries behind untouched IDs when the graph hold is replaced", async () => {
    answerList();
    streamOpens();
    noteChatListAnswered(session, STAMP, []);
    const ids = Array.from({ length: 125 }, (_, index) => `graph-${index}`);
    const end = holdReads();
    const release = ensureChatsHeld(session, ids, LOOKUP_HOST_ID);
    await flush();
    await end(allAbsent(ids.slice(0, 50)));
    expect(computer.asked()[1]).toEqual(ids.slice(50, 100));

    noteChatListAnswered(session, STAMP, []);
    readWantedChatsAfterPositionLoss(session);
    release();
    ensureChatsHeld(session, [...ids, "graph-125"], LOOKUP_HOST_ID);
    await end(allAbsent(ids.slice(50, 100)));

    expect(computer.asked()[2]).toEqual([
      ...ids.slice(100),
      "graph-125",
      ...ids.slice(0, 24),
    ]);
  });

  it("places an open action ahead of queued graph IDs in the next batch", async () => {
    answerList();
    const end = holdReads();
    const ids = Array.from({ length: 500 }, (_, i) => `graph-${i}`);
    await ask(...ids);
    const opened = whenChatAnswered(session, "clicked");
    await flush();
    expect(computer.asked()).toHaveLength(1);

    await end(allAbsent(ids.slice(0, 50)));
    const next = computer.asked()[1];
    expect(next).toHaveLength(50);
    expect(next[0]).toBe("clicked");
    await end(
      rowsAnswer({
        chats: [lookupRow("clicked", {})],
        absent: next.slice(1),
      }),
    );
    await opened;
    expect(chat("clicked")).toBeDefined();
  });

  it("keeps the live click first when a same-stamp snapshot makes it read twice", async () => {
    answerList();
    noteChatListAnswered(session, STAMP, []);
    const end = holdReads();
    const ids = Array.from({ length: 500 }, (_, i) => `graph-${i}`);
    await ask(...ids);
    const opened = whenChatAnswered(session, "clicked");
    await end(allAbsent(ids.slice(0, 50)));
    expect(computer.asked()[1][0]).toBe("clicked");

    noteChatListAnswered(session, STAMP, []);
    const row = lookupRow("clicked", {});
    await end(
      rowsAnswer({ chats: [row], absent: computer.asked()[1].slice(1) }),
    );
    expect(chat("clicked")).toBeUndefined();
    expect(computer.asked()[2][0]).toBe("clicked");
    await end(
      rowsAnswer({ chats: [row], absent: computer.asked()[2].slice(1) }),
    );
    await opened;
    expect(chat("clicked")).toBeDefined();
  });

  it.each([5, 17, 43, 102])(
    "gives every background ID a turn under repeated repairs, seed %i",
    async (seed) => {
      answerList();
      noteChatListAnswered(session, STAMP, []);
      const end = holdReads();
      const ids = Array.from({ length: 151 }, (_, index) => `graph-${index}`);
      let releaseGraph = ensureChatsHeld(session, ids, LOOKUP_HOST_ID);
      await flush();
      let draw = seed;
      for (let round = 0; round < 8; round += 1) {
        const pending = computer.asked()[round];
        const available = ids.filter((id) => !pending.includes(id));
        draw = (Math.imul(draw, 1664525) + 1013904223) >>> 0;
        const clicked = available[draw % available.length];
        const release = holdChatForOpen(session, clicked, LOOKUP_HOST_ID);
        noteChatListAnswered(
          session,
          { ...STAMP, revision: STAMP.revision + round + 1 },
          [],
        );
        if (draw % 2 === 0) {
          const offset = draw % ids.length;
          releaseGraph();
          releaseGraph = ensureChatsHeld(
            session,
            [...ids.slice(offset), ...ids.slice(0, offset)],
            LOOKUP_HOST_ID,
          );
        }
        await end(allAbsent(pending));
        expect(computer.asked()[round + 1][0]).toBe(clicked);
        release();
      }
      expect(new Set(computer.asked().slice(0, 4).flat())).toEqual(
        new Set(ids),
      );
      expect(new Set(computer.asked().slice(4, 8).flat())).toEqual(
        new Set(ids),
      );
    },
  );
});
