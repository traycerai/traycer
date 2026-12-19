import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  attachChatLookupTransport,
  ensureChatsHeld,
} from "@/lib/chats/ensure-chats-held";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  allAbsent,
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSession,
  requestContextFor,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "./chat-lookup-fixture";

let session: OpenedStoreForTest;
let host: LookupHost;
const detaches: Array<() => void> = [];

function attach(lookupHost: LookupHost): void {
  detaches.push(attachChatLookupTransport(session.store, lookupHost.transport));
}

/** An answer the case releases itself, so a reply can arrive late. */
function gated(): {
  readonly answer: LookupHost["answer"];
  readonly release: Array<(reply: LookupReply) => void>;
} {
  const release: Array<(reply: LookupReply) => void> = [];
  return {
    release,
    answer: () =>
      new Promise<LookupReply>((resolve) => {
        release.push(resolve);
      }),
  };
}

function rowFor(chatId: string, title: string): LookupReply {
  return {
    kind: "rows",
    chats: [lookupRow(chatId, { title })],
    absent: [],
    notChat: [],
  };
}

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  host = createLookupHost(13, LOOKUP_VIEWER);
});

afterEach(() => {
  vi.useRealTimers();
  for (const detach of detaches.splice(0)) detach();
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("a reply to a read by id", () => {
  it("is dropped whole after the viewer changes, and its id goes out only once a session for the new viewer attaches", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await expect.poll(() => late.release.length).toBe(1);

    signInLookupViewer("user-b");
    ensureChatsHeld(session.store, ["a"]);
    late.release[0](rowFor("a", "late"));
    const switched = createLookupHost(13, "user-b");
    switched.answer = allAbsent;
    attach(switched);

    await expect.poll(() => switched.requests).toEqual([["a"]]);
    expect(host.requests).toEqual([["a"]]);
    expect(session.store.getState().chats.allIds).toEqual([]);
    switched.queryClient.clear();
  });

  it("sends nothing through a session whose host client sends as another user", async () => {
    host.transport.client?.setRequestContext(requestContextFor("someone-else"));
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    const sender = createLookupHost(13, LOOKUP_VIEWER);
    sender.answer = allAbsent;
    attach(sender);

    await expect.poll(() => sender.requests).toEqual([["a"]]);
    expect(host.requests).toEqual([]);
    sender.queryClient.clear();
  });

  it("never retries through a host client that has come to send as another user, and its id goes out through the next session for the viewer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = () => {
      throw lookupFailure("RPC_ERROR");
    };
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests).toEqual([["a"]]);

    host.transport.client?.setRequestContext(requestContextFor("someone-else"));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests).toEqual([["a"]]);
    const sender = createLookupHost(13, LOOKUP_VIEWER);
    sender.answer = allAbsent;
    attach(sender);
    await vi.advanceTimersByTimeAsync(0);

    expect(sender.requests).toEqual([["a"]]);
    sender.queryClient.clear();
  });

  it("is dropped whole when the task's session ends while it is out, and the parents its row names are not read", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.release).toHaveLength(1);

    session.store.getState().detachTransport();
    late.release[0]({
      kind: "rows",
      chats: [lookupRow("a", { parentChatId: "parent" })],
      absent: [],
      notChat: [],
    });
    await vi.advanceTimersByTimeAsync(0);
    ensureChatsHeld(session.store, ["b"]);
    await vi.advanceTimersByTimeAsync(31_000);

    expect(session.store.getState().chats.allIds).toEqual([]);
    expect(host.requests).toEqual([["a"]]);
  });

  it("is dropped whole after the absent ids are forgotten, and its id is read again when asked under the new epoch", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await expect.poll(() => late.release.length).toBe(1);

    session.store.getState().forgetAbsentChatIds();
    ensureChatsHeld(session.store, ["a"]);
    late.release[0](allAbsent(["a"]));

    await expect.poll(() => host.requests).toEqual([["a"], ["a"]]);
    expect(session.store.getState().absentIds.size).toBe(0);
  });
});

describe("a reply to a read by id that a stream write overtook", () => {
  /** A stream upsert for `chatId`, which moves what the task lists for it. */
  function streamUpsert(chatId: string): void {
    session.store.getState().applyChatRecordRefDelta(
      {
        kind: "upsert",
        epicId: session.store.getState().epicId,
        record: lookupRow(chatId, {}),
      },
      LOOKUP_VIEWER,
    );
  }

  async function answerSettled(): Promise<void> {
    await expect.poll(() => host.queryClient.isFetching()).toBe(0);
  }

  it("does not record an id absent that the stream named while the read was out, and reads it again", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);

    streamUpsert("x");
    ensureChatsHeld(session.store, ["x"]);
    host.answer = allAbsent;
    late.release[0](allAbsent(["x"]));

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("does not settle an id as not a chat that the stream named while the read was out, and reads it again", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);

    streamUpsert("x");
    ensureChatsHeld(session.store, ["x"]);
    host.answer = allAbsent;
    late.release[0]({ kind: "rows", chats: [], absent: [], notChat: ["x"] });

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("does not record an id absent that a snapshot stated for another host while the read was out, and reads it again", async () => {
    const stated = (originHostId: string) => ({
      chatId: "x",
      ownerUserId: LOOKUP_VIEWER,
      originHostId,
      title: "x",
      publicId: null,
      pendingMove: false,
    });
    session.store
      .getState()
      .applyChatRecordRefs([stated("host-a")], null, true, LOOKUP_VIEWER);
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);

    session.store
      .getState()
      .applyChatRecordRefs([stated("host-b")], null, true, LOOKUP_VIEWER);
    ensureChatsHeld(session.store, ["x"]);
    host.answer = allAbsent;
    late.release[0](allAbsent(["x"]));

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("does not record an id absent that a later snapshot restated unchanged while the read was out, and reads it again", async () => {
    session.store.getState().applyChatRecordRefs(
      [
        {
          chatId: "x",
          ownerUserId: LOOKUP_VIEWER,
          originHostId: "host-a",
          title: "x",
          publicId: null,
          pendingMove: false,
        },
      ],
      null,
      true,
      LOOKUP_VIEWER,
    );
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);

    session.store
      .getState()
      .recordChatPublicationRedirectRevision(null, false, 1, ["x"]);
    ensureChatsHeld(session.store, ["x"]);
    host.answer = allAbsent;
    late.release[0](allAbsent(["x"]));

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("does not read an overtaken id again for itself, and reads it once someone asks for it", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);

    streamUpsert("x");
    host.answer = allAbsent;
    late.release[0](allAbsent(["x"]));
    await answerSettled();
    expect(host.requests).toEqual([["x"]]);
    ensureChatsHeld(session.store, ["x"]);

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("applies and walks no row of an id the stream overtook while the read was out", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);

    streamUpsert("x");
    ensureChatsHeld(session.store, ["x"]);
    host.answer = allAbsent;
    late.release[0]({
      kind: "rows",
      chats: [lookupRow("x", { parentChatId: "p" })],
      absent: [],
      notChat: [],
    });

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
    await answerSettled();
    expect(host.requests).toEqual([["x"], ["x"]]);
    expect(session.store.getState().chats.allIds).toEqual([]);
  });

  it("holds no row of an identity this app deleted while the read was out, and reads the id again once it is asked for again", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);

    session.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-1",
      chatId: "x",
    });
    ensureChatsHeld(session.store, ["x"]);
    host.answer = allAbsent;
    late.release[0](rowFor("x", "deleted here"));

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
    expect(session.store.getState().chats.allIds).toEqual([]);
  });

  it("does not record an id absent that a stream write overtook during a retry's backoff", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let attempts = 0;
    host.answer = (ids) => {
      attempts += 1;
      if (attempts === 1) throw lookupFailure("RPC_ERROR");
      return allAbsent(ids);
    };
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests).toEqual([["x"]]);

    streamUpsert("x");
    await vi.advanceTimersByTimeAsync(31_000);

    expect(host.requests).toEqual([["x"], ["x"]]);
    expect(session.store.getState().absentIds.has("x")).toBe(true);
  });

  it("records an id absent when a snapshot that kept only the stream's row of it arrived while the read was out", async () => {
    const before = session.store.getState().chatRecordRefs.seq;
    streamUpsert("x");
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);

    session.store
      .getState()
      .applyChatRecordRefs([], before, true, LOOKUP_VIEWER);
    session.store
      .getState()
      .recordChatPublicationRedirectRevision(null, false, 1, []);
    late.release[0](allAbsent(["x"]));

    await expect
      .poll(() => session.store.getState().absentIds.has("x"))
      .toBe(true);
    expect(host.requests).toEqual([["x"]]);
  });

  it("holds no row of an id a snapshot listed and a newer snapshot omitted again while the read was out", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);

    const { applyChatRecordRefs } = session.store.getState();
    applyChatRecordRefs(
      [
        {
          chatId: "x",
          ownerUserId: LOOKUP_VIEWER,
          originHostId: "host-1",
          title: "x",
          publicId: null,
          pendingMove: false,
        },
      ],
      null,
      true,
      LOOKUP_VIEWER,
    );
    applyChatRecordRefs(
      [],
      session.store.getState().chatRecordRefs.seq,
      true,
      LOOKUP_VIEWER,
    );
    late.release[0](rowFor("x", "stale"));
    await expect.poll(() => host.queryClient.isFetching()).toBe(0);

    expect(session.store.getState().chats.allIds).toEqual([]);
  });

  it("keeps no notChat verdict for an id that became held while the read was out", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);
    const { applyChatRecords, peekChatIngestSeq } = session.store.getState();
    applyChatRecords([lookupRow("x", {})], null);

    late.release[0]({ kind: "rows", chats: [], absent: [], notChat: ["x"] });
    await expect.poll(() => host.queryClient.isFetching()).toBe(0);
    applyChatRecords([lookupRow("other", {})], peekChatIngestSeq());
    expect(Object.hasOwn(session.store.getState().chats.byId, "x")).toBe(false);
    host.answer = allAbsent;
    ensureChatsHeld(session.store, ["x"]);

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("reads an id answered as not a chat again once it has been held and then dropped, though nothing asked for it while it was held", async () => {
    host.answer = () => ({
      kind: "rows",
      chats: [],
      absent: [],
      notChat: ["x"],
    });
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => host.requests).toEqual([["x"]]);
    await answerSettled();
    const { applyChatRecords, peekChatIngestSeq } = session.store.getState();
    applyChatRecords([lookupRow("x", {})], null);
    applyChatRecords([lookupRow("other", {})], peekChatIngestSeq());
    expect(Object.hasOwn(session.store.getState().chats.byId, "x")).toBe(false);
    host.answer = allAbsent;

    ensureChatsHeld(session.store, ["x"]);

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("keeps no refusal for an id that became held while its read was out, so it is read again once dropped", async () => {
    const refuse: Array<() => void> = [];
    host.answer = () =>
      new Promise<LookupReply>((_resolve, reject) => {
        refuse.push(() => {
          reject(lookupFailure("FORBIDDEN"));
        });
      });
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => refuse.length).toBe(1);
    const { applyChatRecords, peekChatIngestSeq } = session.store.getState();
    applyChatRecords([lookupRow("x", {})], null);

    refuse[0]();
    await answerSettled();
    applyChatRecords([lookupRow("other", {})], peekChatIngestSeq());
    expect(Object.hasOwn(session.store.getState().chats.byId, "x")).toBe(false);
    host.answer = allAbsent;
    ensureChatsHeld(session.store, ["x"]);

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("keeps no refusal for an id held and dropped while its read was out, and reads it again with no later ask when asked for again while out", async () => {
    const refuse: Array<() => void> = [];
    host.answer = () =>
      new Promise<LookupReply>((_resolve, reject) => {
        refuse.push(() => {
          reject(lookupFailure("FORBIDDEN"));
        });
      });
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => refuse.length).toBe(1);
    const { applyChatRecords, peekChatIngestSeq } = session.store.getState();
    applyChatRecords([lookupRow("x", {})], null);
    applyChatRecords([lookupRow("other", {})], peekChatIngestSeq());
    expect(Object.hasOwn(session.store.getState().chats.byId, "x")).toBe(false);
    ensureChatsHeld(session.store, ["x"]);
    host.answer = allAbsent;

    refuse[0]();

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("keeps no refusal for an id that was held and dropped while its read was out, with no record-facts change", async () => {
    const refuse: Array<() => void> = [];
    host.answer = () =>
      new Promise<LookupReply>((_resolve, reject) => {
        refuse.push(() => {
          reject(lookupFailure("FORBIDDEN"));
        });
      });
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => refuse.length).toBe(1);
    const { applyChatRecords, peekChatIngestSeq } = session.store.getState();
    applyChatRecords([lookupRow("x", {})], null);
    applyChatRecords([lookupRow("other", {})], peekChatIngestSeq());
    expect(Object.hasOwn(session.store.getState().chats.byId, "x")).toBe(false);

    refuse[0]();
    await answerSettled();
    host.answer = allAbsent;
    ensureChatsHeld(session.store, ["x"]);

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("keeps no notChat verdict for an id held and dropped while its read was out, with no record-facts change", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => late.release.length).toBe(1);
    const { applyChatRecords, peekChatIngestSeq } = session.store.getState();
    applyChatRecords([lookupRow("x", {})], null);
    applyChatRecords([lookupRow("other", {})], peekChatIngestSeq());
    expect(Object.hasOwn(session.store.getState().chats.byId, "x")).toBe(false);

    late.release[0]({ kind: "rows", chats: [], absent: [], notChat: ["x"] });
    await answerSettled();
    host.answer = allAbsent;
    ensureChatsHeld(session.store, ["x"]);

    await expect.poll(() => host.requests).toEqual([["x"], ["x"]]);
  });

  it("gives a failed batch no further attempt for a change to its ids' record facts during its last one", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const failLast: Array<() => void> = [];
    let calls = 0;
    host.answer = () => {
      calls += 1;
      if (calls < 3) throw lookupFailure("RPC_ERROR");
      return new Promise<LookupReply>((_resolve, reject) => {
        failLast.push(() => {
          reject(lookupFailure("RPC_ERROR"));
        });
      });
    };
    attach(host);
    ensureChatsHeld(session.store, ["x", "y"]);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests).toEqual([
      ["x", "y"],
      ["x", "y"],
      ["x", "y"],
    ]);

    streamUpsert("x");
    ensureChatsHeld(session.store, ["x"]);
    failLast[0]();
    await vi.advanceTimersByTimeAsync(31_000);

    expect(host.requests).toHaveLength(3);
  });

  it("reads an id answered as not a chat again through a sender that is not equivalent to the one that answered", async () => {
    host.answer = () => ({
      kind: "rows",
      chats: [],
      absent: [],
      notChat: ["x"],
    });
    attach(host);
    ensureChatsHeld(session.store, ["x"]);
    await expect.poll(() => host.requests).toEqual([["x"]]);
    await answerSettled();
    const other = createLookupHost(13, LOOKUP_VIEWER);
    other.answer = allAbsent;
    attach(other);

    ensureChatsHeld(session.store, ["x"]);

    await expect.poll(() => other.requests).toEqual([["x"]]);
    expect(host.requests).toEqual([["x"]]);
    other.queryClient.clear();
  });
});

describe("the ids a read by id waits behind, and the parents it walks, when the list's epoch changes", () => {
  it("does not read a parent whose read was out across the change, even for a later ask", async () => {
    const late = gated();
    host.answer = (ids) => {
      if (ids.includes("p")) return late.answer(ids);
      if (ids.includes("a")) {
        return {
          kind: "rows",
          chats: [
            lookupRow("a", { archived: true, archivedAt: 5, threadOf: "p" }),
          ],
          absent: [],
          notChat: [],
        };
      }
      return allAbsent(ids);
    };
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await expect.poll(() => late.release.length).toBe(1);

    session.store.getState().forgetAbsentChatIds();
    ensureChatsHeld(session.store, ["b"]);
    late.release[0](allAbsent(["p"]));

    await expect.poll(() => host.requests).toEqual([["a"], ["p"], ["b"]]);
    await expect.poll(() => host.queryClient.isFetching()).toBe(0);
    expect(host.requests).toEqual([["a"], ["p"], ["b"]]);
  });

  it("cancels a read that is out across the change, so the next ask for its ids goes out at once and its late reply changes nothing", async () => {
    const late = gated();
    let calls = 0;
    host.answer = (ids) => {
      calls += 1;
      return calls === 1 ? late.answer(ids) : allAbsent(ids);
    };
    attach(host);
    ensureChatsHeld(session.store, ["X", "Y"]);
    await expect.poll(() => late.release.length).toBe(1);

    session.store.getState().forgetAbsentChatIds();
    ensureChatsHeld(session.store, ["X"]);

    await expect.poll(() => host.requests).toEqual([["X", "Y"], ["X"]]);
    late.release[0](allAbsent(["X", "Y"]));
    await expect.poll(() => host.queryClient.isFetching()).toBe(0);
    expect(host.requests).toEqual([["X", "Y"], ["X"]]);
    expect([...session.store.getState().absentIds]).toEqual(["X"]);
  });

  it("drops the ids queued behind the read that was out across the change", async () => {
    const late = gated();
    host.answer = (ids) =>
      ids.includes("a") ? late.answer(ids) : allAbsent(ids);
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await expect.poll(() => late.release.length).toBe(1);
    ensureChatsHeld(session.store, ["z"]);

    session.store.getState().forgetAbsentChatIds();
    ensureChatsHeld(session.store, ["w"]);
    late.release[0](allAbsent(["a"]));

    await expect.poll(() => host.requests).toEqual([["a"], ["w"]]);
    await expect.poll(() => host.queryClient.isFetching()).toBe(0);
    expect(host.requests).toEqual([["a"], ["w"]]);
  });
});

describe("a read by id when the session that sends it is replaced", () => {
  it("is not applied from the old sender's late answer, and the new sender reads the ids", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await expect.poll(() => late.release.length).toBe(1);
    const replacement = createLookupHost(13, LOOKUP_VIEWER);
    replacement.answer = () => rowFor("a", "from the new sender");

    attach(replacement);
    late.release[0](rowFor("a", "from the old sender"));

    await expect
      .poll(() => {
        const { byId } = session.store.getState().chats;
        return Object.hasOwn(byId, "a") ? byId.a.title : null;
      })
      .toBe("from the new sender");
    expect(replacement.requests).toEqual([["a"]]);
    replacement.queryClient.clear();
  });

  it("goes out through the new sender during a retry's backoff, and the old sender's retry never leaves", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = () => {
      throw lookupFailure("RPC_ERROR");
    };
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests).toEqual([["a"]]);
    const replacement = createLookupHost(13, LOOKUP_VIEWER);
    replacement.answer = allAbsent;

    attach(replacement);
    await vi.advanceTimersByTimeAsync(0);
    expect(replacement.requests).toEqual([["a"]]);
    await vi.advanceTimersByTimeAsync(31_000);

    expect(host.requests).toEqual([["a"]]);
    expect(session.store.getState().absentIds.has("a")).toBe(true);
    replacement.queryClient.clear();
  });
});

describe("a read by id that failed every attempt", () => {
  it("is asked again through a sender that is not equivalent to the one that failed, without a list answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = () => {
      throw lookupFailure("RPC_ERROR");
    };
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests).toEqual([["a"], ["a"], ["a"]]);
    const replacement = createLookupHost(13, LOOKUP_VIEWER);
    replacement.answer = allAbsent;
    attach(replacement);

    ensureChatsHeld(session.store, ["a"]);
    await vi.advanceTimersByTimeAsync(0);

    expect(replacement.requests).toEqual([["a"]]);
    replacement.queryClient.clear();
  });
});

describe("a read by id in backoff when its walk is no longer wanted", () => {
  it("is not sent through a sender that replaces the one it failed through", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = (ids) => {
      if (ids.includes("p")) throw lookupFailure("RPC_ERROR");
      return {
        kind: "rows",
        chats: [
          lookupRow("t", { archived: true, archivedAt: 5, parentChatId: "p" }),
        ],
        absent: [],
        notChat: [],
      };
    };
    attach(host);
    ensureChatsHeld(session.store, ["t"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests).toEqual([["t"], ["p"]]);
    session.store.setState({
      chatRecordListAnswerSequence:
        session.store.getState().chatRecordListAnswerSequence + 1,
    });
    const replacement = createLookupHost(13, LOOKUP_VIEWER);
    replacement.answer = allAbsent;

    attach(replacement);
    await vi.advanceTimersByTimeAsync(31_000);

    expect(replacement.requests).toEqual([]);
    replacement.queryClient.clear();
  });
});

describe("reads by id past one batch", () => {
  it("sends the next batch when the first fails, sends no duplicate for the same ask, and reads the failed ids again after the list answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ids = Array.from(
      { length: 70 },
      (_, index) => `many-${String(index).padStart(3, "0")}`,
    );
    host.answer = (asked) => {
      if (asked.includes("many-000")) throw lookupFailure("RPC_ERROR");
      return allAbsent(asked);
    };
    attach(host);

    ensureChatsHeld(session.store, ids);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests.map((request) => request.length)).toEqual([
      50, 50, 50, 20,
    ]);
    expect(session.store.getState().absentIds.size).toBe(20);

    ensureChatsHeld(session.store, ids);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests).toHaveLength(4);

    session.store.setState({
      chatRecordListAnswerSequence:
        session.store.getState().chatRecordListAnswerSequence + 1,
    });
    ensureChatsHeld(session.store, ids);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests[4]).toEqual(ids.slice(0, 50));
  });
});

describe("a lasting refusal of a read by id", () => {
  it("is not retried, is not asked again when the list answers, and is asked again through another sender", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };
    attach(host);
    ensureChatsHeld(session.store, ["refused"]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests).toEqual([["refused"]]);

    session.store.setState({
      chatRecordListAnswerSequence:
        session.store.getState().chatRecordListAnswerSequence + 1,
    });
    ensureChatsHeld(session.store, ["refused", "control"]);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(host.requests.slice(1)).toEqual([["control"]]);

    const replacement = createLookupHost(13, LOOKUP_VIEWER);
    replacement.answer = allAbsent;
    attach(replacement);
    ensureChatsHeld(session.store, ["refused"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(replacement.requests).toEqual([["refused"]]);
    replacement.queryClient.clear();
  });
});

describe("the reader of another session of the task", () => {
  it("reads and holds on its own store", async () => {
    const other = openLookupSession();
    try {
      host.answer = (ids) => ({
        kind: "rows",
        chats: ids.map((id) => lookupRow(id, {})),
        absent: [],
        notChat: [],
      });
      attach(host);
      const detachOther = attachChatLookupTransport(
        other.store,
        host.transport,
      );
      ensureChatsHeld(session.store, ["a"]);
      ensureChatsHeld(other.store, ["a"]);

      await expect
        .poll(() => [
          session.store.getState().chats.byId.a,
          other.store.getState().chats.byId.a,
        ])
        .not.toContain(undefined);
      expect(host.requests).toEqual([["a"], ["a"]]);
      detachOther();
    } finally {
      other.dispose();
    }
  });
});
