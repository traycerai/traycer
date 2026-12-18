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
  host = createLookupHost(13);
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
  it("is dropped whole after the viewer changes, and its id is read again", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await expect.poll(() => late.release.length).toBe(1);

    signInLookupViewer("user-b");
    late.release[0](rowFor("a", "late"));

    await expect.poll(() => host.requests).toEqual([["a"], ["a"]]);
    expect(session.store.getState().chats.allIds).toEqual([]);
  });

  it("is dropped whole after the absent ids are forgotten, and its id is read again", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await expect.poll(() => late.release.length).toBe(1);

    session.store.getState().forgetAbsentChatIds();
    late.release[0](allAbsent(["a"]));

    await expect.poll(() => host.requests).toEqual([["a"], ["a"]]);
    expect(session.store.getState().absentIds.size).toBe(0);
  });
});

describe("a read by id when the session that sends it is replaced", () => {
  it("is not applied from the old sender's late answer, and the new sender reads the ids", async () => {
    const late = gated();
    host.answer = late.answer;
    attach(host);
    ensureChatsHeld(session.store, ["a"]);
    await expect.poll(() => late.release.length).toBe(1);
    const replacement = createLookupHost(13);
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
    const replacement = createLookupHost(13);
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

    const replacement = createLookupHost(13);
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
