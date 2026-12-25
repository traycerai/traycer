import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  attachChatLookupTransport,
  chatLookupVerdict,
  ensureChatsHeld,
  subscribeChatLookupVerdicts,
  whenChatLookupSettles,
  type ChatLookupVerdict,
} from "@/lib/chats/ensure-chats-held";
import { streamedChatRecord } from "@/components/chat/__tests__/agent-reference-chip-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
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
let detach: () => void;

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  host = createLookupHost(17, LOOKUP_VIEWER);
  detach = attachChatLookupTransport(session.store, host.transport);
});

afterEach(() => {
  vi.useRealTimers();
  detach();
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

function verdictOf(id: string): ChatLookupVerdict {
  return chatLookupVerdict(session.store, id);
}

/** An answer that names every id as a chat the host holds, archived. */
function archivedRows(ids: readonly string[]): LookupReply {
  return {
    kind: "rows",
    chats: ids.map((id) => lookupRow(id, { archived: true, archivedAt: 5 })),
    absent: [],
    notChat: [],
  };
}

/** An answer that names every id as no chat at all, as a terminal agent is. */
function allNotChat(ids: readonly string[]): LookupReply {
  return { kind: "rows", chats: [], absent: [], notChat: [...ids] };
}

describe("what the task knows of a chat id it may not hold", () => {
  it("is unknown until a read answers, and held once the host answers with its row", async () => {
    host.answer = archivedRows;
    expect(verdictOf("archived-chat")).toBe("unknown");

    ensureChatsHeld(session.store, ["archived-chat"]);

    await expect.poll(() => verdictOf("archived-chat")).toBe("held");
  });

  it("counts a row the task lists but does not hold as held", () => {
    session.store.getState().applyChatRecordRefs(
      [
        {
          chatId: "listed-chat",
          ownerUserId: LOOKUP_VIEWER,
          originHostId: "host-1",
          title: "Listed",
          publicId: null,
          pendingMove: false,
          ownerEpoch: 0,
          runSettingsSummary: null,
        },
      ],
      null,
      true,
      LOOKUP_VIEWER,
    );

    expect(verdictOf("listed-chat")).toBe("held");
  });

  it("is gone once the host answers absent, and once the stream retracts the chat", async () => {
    host.answer = allAbsent;
    ensureChatsHeld(session.store, ["asked-gone"]);
    await expect.poll(() => verdictOf("asked-gone")).toBe("gone");

    session.store.setState({
      chatRetractions: {
        retracted: { "host-1": { [LOOKUP_VIEWER]: "deleted" } },
      },
    });

    expect(verdictOf("retracted")).toBe("gone");
  });

  it("is notChat once the host answers that the id names no chat, which is not gone", async () => {
    host.answer = allNotChat;

    ensureChatsHeld(session.store, ["terminal-agent"]);

    await expect.poll(() => verdictOf("terminal-agent")).toBe("notChat");
    expect(session.store.getState().absentIds.has("terminal-agent")).toBe(
      false,
    );
  });

  it("is failed once a read the host refuses for good has answered, after one request", async () => {
    host.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };

    ensureChatsHeld(session.store, ["refused"]);

    await expect.poll(() => verdictOf("refused")).toBe("failed");
    expect(host.requests).toEqual([["refused"]]);
  });

  it("is failed, and tells its listeners, for a host that cannot read by id", async () => {
    recordNegotiatedHostManifest(host.hostId, {
      "epic.listChatRecords": { major: 1, minor: 12 },
    });
    const told = vi.fn();
    const unsubscribe = subscribeChatLookupVerdicts(session.store, told);

    ensureChatsHeld(session.store, ["unserved"]);

    await expect.poll(() => verdictOf("unserved")).toBe("failed");
    expect(told).toHaveBeenCalled();
    expect(host.requests).toEqual([]);
    unsubscribe();
  });

  it("is gone for a chat the list does not hold when the list holds every chat, with nothing read", () => {
    session.store.setState({
      chatListCoverage: "whole",
      chatRecordListAuthoritative: true,
    });

    expect(verdictOf("not-held")).toBe("gone");
    expect(host.requests).toEqual([]);
  });
});

describe("waiting for what the task knows of a chat id", () => {
  it("resolves with held once the read answers with its row", async () => {
    host.answer = archivedRows;

    const verdict = await whenChatLookupSettles(
      session.store,
      "archived-chat",
      () => false,
      new AbortController().signal,
    );

    expect(verdict).toBe("held");
    expect(host.requests).toEqual([["archived-chat"]]);
  });

  it("resolves with failed after a read the host refuses, and does not ask again", async () => {
    host.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };

    const verdict = await whenChatLookupSettles(
      session.store,
      "refused",
      () => false,
      new AbortController().signal,
    );

    expect(verdict).toBe("failed");
    expect(host.requests).toEqual([["refused"]]);
  });

  it("resolves with null when its signal aborts before the read answers", async () => {
    host.answer = () => new Promise<LookupReply>(() => undefined);
    const abort = new AbortController();
    let settled: ChatLookupVerdict | null | "waiting" = "waiting";
    void whenChatLookupSettles(
      session.store,
      "never-answered",
      () => false,
      abort.signal,
    ).then((verdict) => {
      settled = verdict;
    });
    await expect.poll(() => host.requests).toEqual([["never-answered"]]);
    expect(settled).toBe("waiting");

    abort.abort();

    await expect.poll(() => settled).toBeNull();
  });

  it("resolves with what the task knows at once, asking nothing, once the caller no longer needs the read", async () => {
    const verdict = await whenChatLookupSettles(
      session.store,
      "not-needed",
      () => true,
      new AbortController().signal,
    );

    expect(verdict).toBe("unknown");
    expect(host.requests).toEqual([]);
  });

  it("resolves at once when the list holds every chat, asking nothing", async () => {
    session.store.setState({
      chatListCoverage: "whole",
      chatRecordListAuthoritative: true,
    });

    const verdict = await whenChatLookupSettles(
      session.store,
      "not-held",
      () => false,
      new AbortController().signal,
    );

    expect(verdict).toBe("gone");
    expect(host.requests).toEqual([]);
  });
});

describe("the chat references a read by id writes", () => {
  /** The reference the task holds of `chatId` under `ownerUserId`, as a list names it. */
  function refOf(chatId: string, ownerUserId: string, hostId: string) {
    const refs = session.store.getState().chatRecordRefs.byKey;
    const key = chatRecordKey(ownerUserId, hostId, chatId);
    return Object.hasOwn(refs, key) ? refs[key] : undefined;
  }

  it("lists a row it answers with its owner, host, title and public id", async () => {
    host.answer = (ids) => ({
      kind: "rows",
      chats: ids.map((id) =>
        lookupRow(id, {
          title: "Read title",
          originHostId: "host-read",
          publicId: "agt-read",
          archived: true,
          archivedAt: 5,
        }),
      ),
      absent: [],
      notChat: [],
    });

    ensureChatsHeld(session.store, ["listed-by-read"]);

    await expect.poll(() => verdictOf("listed-by-read")).toBe("held");
    expect(refOf("listed-by-read", LOOKUP_VIEWER, "host-read")).toMatchObject({
      chatId: "listed-by-read",
      ownerUserId: LOOKUP_VIEWER,
      hostId: "host-read",
      title: "Read title",
      publicId: "agt-read",
      readById: "projected",
    });
  });

  it("lists another person's row it answers as one the projection never takes in, held at once", () => {
    const state = session.store.getState();

    state.applyLookedUpChatRows(
      [
        lookupRow("teammate-chat", {
          ownerUserId: "teammate",
          origin: "foreign",
          archived: true,
        }),
      ],
      LOOKUP_VIEWER,
      state.peekChatIngestSeq(),
    );

    expect(refOf("teammate-chat", "teammate", "host-1")).toMatchObject({
      readById: "unprojected",
    });
    expect(verdictOf("teammate-chat")).toBe("held");
  });

  it("holds the viewer's own row a read wrote only once the projection has it", async () => {
    const held = session.store.getState().chatRecordRefs;
    session.store.setState({
      chatRecordRefs: {
        ...held,
        byKey: {
          ...held.byKey,
          [chatRecordKey(LOOKUP_VIEWER, "host-1", "own-chat")]: {
            chatId: "own-chat",
            ownerUserId: LOOKUP_VIEWER,
            hostId: "host-1",
            title: "Own",
            publicId: undefined,
            pendingMove: false,
            ownerEpoch: 0,
            listedHarnessId: null,
            runSettingsSummary: null,
            deltaSeq: held.seq + 1,
            readById: "projected",
          },
        },
        seq: held.seq + 1,
      },
    });

    expect(verdictOf("own-chat")).toBe("unknown");

    session.store
      .getState()
      .applyChatRecords([lookupRow("own-chat", { archived: true })], null);

    await expect.poll(() => verdictOf("own-chat")).toBe("held");
  });

  it.each([
    ["absent", allAbsent, "gone", true],
    [
      "not a chat",
      (ids: readonly string[]): LookupReply => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: [...ids],
      }),
      "notChat",
      false,
    ],
  ] as const)(
    "withdraws the rows an earlier read wrote for a chat a newer read answers %s, and says what that read found",
    async (_name, newer, verdict, recordsAbsent) => {
      host.answer = (ids) => ({
        kind: "rows",
        chats: ids.map((id) =>
          lookupRow(id, {
            ownerUserId: "teammate",
            origin: "foreign",
            archived: true,
          }),
        ),
        absent: [],
        notChat: [],
      });
      ensureChatsHeld(session.store, ["withdrawn"]);
      await expect.poll(() => verdictOf("withdrawn")).toBe("held");
      expect(refOf("withdrawn", "teammate", "host-1")).toBeDefined();
      session.store.setState({
        chatRecordSnapshotSequence:
          session.store.getState().chatRecordSnapshotSequence + 1,
      });
      host.answer = newer;

      ensureChatsHeld(session.store, ["withdrawn"]);

      await expect
        .poll(() => refOf("withdrawn", "teammate", "host-1"))
        .toBeUndefined();
      expect(verdictOf("withdrawn")).toBe(verdict);
      expect(session.store.getState().absentIds.has("withdrawn")).toBe(
        recordsAbsent,
      );
      expect(host.requests).toEqual([["withdrawn"], ["withdrawn"]]);
    },
  );

  it("keeps the provenance of a row the list wrote when a read answers the identical row", () => {
    const listed = {
      chatId: "listed-chat",
      ownerUserId: "teammate",
      originHostId: "host-1",
      title: "listed-chat",
      publicId: "agt-listed-chat",
      pendingMove: false,
      ownerEpoch: 0,
      runSettingsSummary: null,
    };
    session.store
      .getState()
      .applyChatRecordRefs([listed], null, true, LOOKUP_VIEWER);
    expect(refOf("listed-chat", "teammate", "host-1")).toMatchObject({
      readById: null,
    });

    const state = session.store.getState();
    state.applyLookedUpChatRows(
      [
        lookupRow("listed-chat", {
          ownerUserId: "teammate",
          origin: "foreign",
        }),
      ],
      LOOKUP_VIEWER,
      state.peekChatIngestSeq(),
    );

    expect(refOf("listed-chat", "teammate", "host-1")).toMatchObject({
      readById: null,
    });
  });

  it("keeps a row the list wrote when a newer read answers its chat names no chat", () => {
    session.store.getState().applyChatRecordRefs(
      [
        {
          chatId: "listed-chat",
          ownerUserId: LOOKUP_VIEWER,
          originHostId: "host-1",
          title: "Listed",
          publicId: null,
          pendingMove: false,
          ownerEpoch: 0,
          runSettingsSummary: null,
        },
      ],
      null,
      true,
      LOOKUP_VIEWER,
    );

    session.store.getState().withdrawReadChatRecordRefs(["listed-chat"]);

    expect(refOf("listed-chat", LOOKUP_VIEWER, "host-1")).toBeDefined();
  });

  it("leaves a stream upsert of the chat written after the read left alone", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    ensureChatsHeld(session.store, ["streamed"]);
    await expect.poll(() => host.requests).toEqual([["streamed"]]);
    session.store.getState().applyChatRecordRefDeltas(
      [
        {
          kind: "upsert",
          epicId: "epic-lookups",
          record: {
            ...streamedChatRecord("streamed", LOOKUP_VIEWER, "Streamed title"),
            originHostId: "host-1",
          },
        },
      ],
      LOOKUP_VIEWER,
    );

    gate.resolve({
      kind: "rows",
      chats: [lookupRow("streamed", { title: "Read title", archived: true })],
      absent: [],
      notChat: [],
    });

    await expect.poll(() => verdictOf("streamed")).toBe("held");
    // The reader sends one read at a time, so a read that has left again
    // means this answer has been applied.
    ensureChatsHeld(session.store, ["control"]);
    await expect.poll(() => host.requests).toEqual([["streamed"], ["control"]]);
    expect(refOf("streamed", LOOKUP_VIEWER, "host-1")?.title).toBe(
      "Streamed title",
    );
  });

  it("does not bring back a chat the stream removed after the read left", async () => {
    const gate = Promise.withResolvers<LookupReply>();
    host.answer = () => gate.promise;
    ensureChatsHeld(session.store, ["removed"]);
    await expect.poll(() => host.requests).toEqual([["removed"]]);
    session.store.getState().applyChatRecordRefDeltas(
      [
        {
          kind: "remove",
          epicId: "epic-lookups",
          chatId: "removed",
          ownerUserId: LOOKUP_VIEWER,
          originHostId: "host-1",
          ownerEpoch: 0,
          reason: "deleted",
        },
      ],
      LOOKUP_VIEWER,
    );

    gate.resolve({
      kind: "rows",
      chats: [lookupRow("removed", { archived: true })],
      absent: [],
      notChat: [],
    });

    // The reader sends one read at a time, so a read that has left again
    // means this answer has been applied.
    ensureChatsHeld(session.store, ["control"]);
    await expect.poll(() => host.requests).toEqual([["removed"], ["control"]]);
    expect(refOf("removed", LOOKUP_VIEWER, "host-1")).toBeUndefined();
  });
});
