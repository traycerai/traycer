/**
 * What a held unarchived row is owed when a scoped list answer omits it: the
 * row stays while its one read by id is out, and the read's outcome decides
 * it. The list's own apply rules are `scoped-chat-record-list-apply.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachChatLookupTransport,
  chatLookupVerdict,
  ensureChatsHeld,
  type ChatLookupVerdict,
} from "@/lib/chats/ensure-chats-held";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import {
  allAbsent,
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  type ChatLookupRow,
  type LookupHost,
  type LookupReply,
} from "./chat-lookup-fixture";
import {
  applyScoped,
  applyStreamFrame,
  dispatchFactsOf,
  listUnarchived,
  openScopedRig,
  scopedSnapshot,
  unarchivedStamp,
  type ScopedRig,
} from "./scoped-snapshot-fixture";

const EPIC = "epic-scoped-refresh";
let rig: ScopedRig;

beforeEach(() => {
  rig = openScopedRig(EPIC);
});

afterEach(() => {
  vi.useRealTimers();
  rig.dispose();
});

/** The host answers a read by id when the case releases it. */
function gated(): Array<(reply: LookupReply) => void> {
  const release: Array<(reply: LookupReply) => void> = [];
  rig.host.answer = () =>
    new Promise<LookupReply>((resolve) => {
      release.push(resolve);
    });
  return release;
}

function rowsReply(...rows: ChatRecordSummaryV116[]): LookupReply {
  return { kind: "rows", chats: rows, absent: [], notChat: [] };
}

/** Lists `a` and `b`, then a list that omits `b`: the host is owed one read. */
async function omitB(): Promise<void> {
  await applyScoped(
    rig.store,
    listUnarchived(rig.store, [lookupRow("a", {}), lookupRow("b", {})], null),
  );
  await applyScoped(
    rig.store,
    listUnarchived(rig.store, [lookupRow("a", {})], null),
  );
}

/**
 * Reads one more id after the refresh, which the reader sends one request at
 * a time: when that id is held, the refresh's reply has been taken.
 */
async function afterRefreshReplied(): Promise<void> {
  const previous = rig.host.answer;
  rig.host.answer = (ids) =>
    ids.includes("barrier")
      ? rowsReply(lookupRow("barrier", {}))
      : previous(ids);
  ensureChatsHeld(rig.store, ["barrier"]);
  await expect.poll(() => chatLookupVerdict(rig.store, "barrier")).toBe("held");
}

const FOREIGN_KEY = chatRecordKey("user-b", "host-2", "b");

/** Another person's chat `b`, which the task's projection never holds. */
function foreignB(overrides: Partial<ChatLookupRow>): ChatLookupRow {
  return lookupRow("b", {
    origin: "foreign",
    ownerUserId: "user-b",
    originHostId: "host-2",
    ...overrides,
  });
}

function readsOfB(): string[][] {
  return rig.host.requests.filter((ids) => ids.includes("b"));
}

describe("an omitted held row", () => {
  it("stays while its read is out, is read once without another discovery request, and then takes the row the host returns", async () => {
    const release = gated();
    await omitB();

    await expect.poll(() => release.length).toBe(1);
    expect(rig.store.getState().chats.byId.b.title).toBe("b");
    expect(rig.host.requests).toEqual([["b"]]);

    release[0](rowsReply(lookupRow("b", { revision: 2, title: "renamed" })));
    await expect
      .poll(() => rig.store.getState().chats.byId.b.title)
      .toBe("renamed");
    expect(rig.host.requests).toEqual([["b"]]);
    expect(rig.host.taskHostsRequests).toEqual([]);
  });

  it.each<{ readonly name: string; readonly answer: () => LookupReply }>([
    {
      name: "is refused",
      answer: () => {
        throw lookupFailure("FORBIDDEN");
      },
    },
    {
      name: "answers an incomplete partition of its ids",
      answer: () => ({ kind: "rows", chats: [], absent: [], notChat: [] }),
    },
  ])("stays when its read $name", async ({ answer }) => {
    rig.host.answer = answer;
    await omitB();
    await afterRefreshReplied();

    expect(rig.host.requests[0]).toEqual(["b"]);
    expect(rig.store.getState().chats.byId.b).toBeDefined();
    expect(rig.store.getState().absentIds.has("b")).toBe(false);
    expect(chatLookupVerdict(rig.store, "b")).toBe("held");
  });

  it("is withdrawn by an absent answer, which records its id as absent and nothing else", async () => {
    rig.host.answer = allAbsent;
    await omitB();

    await expect.poll(() => chatLookupVerdict(rig.store, "b")).toBe("gone");
    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    expect(rig.store.getState().absentIds.has("b")).toBe(true);
    expect(rig.store.getState().chatRetractions).toEqual({});
    expect(
      rig.store.getState().chatRecordRefs.byKey[
        chatRecordKey(LOOKUP_VIEWER, "host-1", "b")
      ],
    ).toBeUndefined();
    expect(rig.store.getState().chats.byId.a).toBeDefined();
  });

  it("is withdrawn by a notChat answer without an absent id", async () => {
    rig.host.answer = () => ({
      kind: "rows",
      chats: [],
      absent: [],
      notChat: ["b"],
    });
    await omitB();

    await expect.poll(() => chatLookupVerdict(rig.store, "b")).toBe("notChat");
    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    expect(rig.store.getState().absentIds.has("b")).toBe(false);
    expect(rig.store.getState().chatRetractions).toEqual({});
  });

  it("comes back through a later positive with newer evidence after an absent answer", async () => {
    rig.host.answer = allAbsent;
    await omitB();
    await expect.poll(() => chatLookupVerdict(rig.store, "b")).toBe("gone");

    applyStreamFrame(rig.store, {
      kind: "upsert",
      epicId: EPIC,
      record: lookupRow("b", { revision: 5, title: "back" }),
    });

    expect(rig.store.getState().chats.byId.b.title).toBe("back");
    expect(rig.store.getState().absentIds.has("b")).toBe(false);
  });

  it("is read as held when the read finds it archived since", async () => {
    rig.host.answer = () =>
      rowsReply(lookupRow("b", { archived: true, archivedAt: 9, revision: 2 }));
    await omitB();
    await afterRefreshReplied();
    expect(rig.host.requests[0]).toEqual(["b"]);

    expect(chatLookupVerdict(rig.store, "b")).toBe("held");
    expect(rig.store.getState().chatRetractions).toEqual({});
  });

  it("keeps a row a newer push has since replaced when the read returns the older one", async () => {
    const release = gated();
    await omitB();
    await expect.poll(() => release.length).toBe(1);
    applyStreamFrame(rig.store, {
      kind: "upsert",
      epicId: EPIC,
      record: lookupRow("b", { revision: 4, title: "pushed" }),
    });

    release[0](rowsReply(lookupRow("b", { revision: 2, title: "older" })));
    await expect.poll(() => rig.host.requests.length).toBe(1);
    await afterRefreshReplied();

    expect(rig.store.getState().chats.byId.b.title).toBe("pushed");
  });

  it("is left alone by an absent answer when two rows share its id", async () => {
    rig.host.answer = allAbsent;
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [
          lookupRow("a", {}),
          lookupRow("b", {}),
          lookupRow("b", {
            origin: "foreign",
            ownerUserId: "user-b",
            originHostId: "host-2",
          }),
        ],
        null,
      ),
    );
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    await afterRefreshReplied();

    const { byKey } = rig.store.getState().chatRecordRefs;
    expect(byKey[chatRecordKey("user-b", "host-2", "b")]).toBeDefined();
    expect(byKey[chatRecordKey(LOOKUP_VIEWER, "host-1", "b")]).toBeDefined();
    expect(rig.store.getState().absentIds.has("b")).toBe(false);
    expect(rig.store.getState().chatRetractions).toEqual({});
  });
});

describe("coalescing", () => {
  it("reads once for successive omissions of the same row while its read is out", async () => {
    const release = gated();
    await omitB();
    await expect.poll(() => release.length).toBe(1);
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", { revision: 2 })], null),
    );

    release[0](rowsReply(lookupRow("b", { revision: 2, title: "renamed" })));
    await expect
      .poll(() => rig.store.getState().chats.byId.b.title)
      .toBe("renamed");
    expect(rig.host.requests).toEqual([["b"]]);
  });

  it("joins an ordinary demand for the row made while the omitting answer is publishing", async () => {
    const release = gated();
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {}), lookupRow("b", {})], null),
    );
    let asked = false;
    const unsubscribe = rig.store.subscribe(() => {
      if (asked) return;
      asked = true;
      ensureChatsHeld(rig.store, ["b"]);
    });

    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    unsubscribe();
    await expect.poll(() => release.length).toBe(1);
    release[0](rowsReply(lookupRow("b", { revision: 2, title: "joined" })));

    await expect
      .poll(() => rig.store.getState().chats.byId.b.title)
      .toBe("joined");
    expect(rig.host.requests).toEqual([["b"]]);
  });

  it.each([
    {
      name: "absent answer for a row the new epoch lists again",
      relisted: true,
      stale: allAbsent(["b"]),
    },
    {
      name: "positive answer for a row the new epoch omits",
      relisted: false,
      stale: rowsReply(lookupRow("b", { revision: 2, title: "stale" })),
    },
  ])(
    "drops the $name that was out when a new epoch replaced the list",
    async ({ relisted, stale }) => {
      const release = gated();
      await applyScoped(
        rig.store,
        listUnarchived(
          rig.store,
          [lookupRow("a", {}), lookupRow("b", {})],
          unarchivedStamp("epoch-1", 1),
        ),
      );
      await applyScoped(
        rig.store,
        listUnarchived(
          rig.store,
          [lookupRow("a", {})],
          unarchivedStamp("epoch-1", 2),
        ),
      );
      await expect.poll(() => release.length).toBe(1);
      await applyScoped(
        rig.store,
        listUnarchived(
          rig.store,
          [
            lookupRow("a", {}),
            ...(relisted
              ? [lookupRow("b", { revision: 6, title: "relisted" })]
              : []),
          ],
          unarchivedStamp("epoch-2", 1),
        ),
      );

      release[0](stale);
      await afterRefreshReplied();

      expect(rig.store.getState().absentIds.has("b")).toBe(false);
      if (relisted) {
        expect(rig.store.getState().chats.byId.b.title).toBe("relisted");
      } else {
        expect(rig.store.getState().chats.byId.b).toBeUndefined();
        expect(
          rig.store.getState().chatRecordRefs.byKey[
            chatRecordKey(LOOKUP_VIEWER, "host-1", "b")
          ],
        ).toBeUndefined();
      }
    },
  );
});

describe("the lists and senders around a refresh", () => {
  it.each<{
    readonly name: string;
    readonly reply: LookupReply;
    readonly verdict: ChatLookupVerdict;
  }>([
    { name: "absent", reply: allAbsent(["b"]), verdict: "gone" },
    {
      name: "notChat",
      reply: { kind: "rows", chats: [], absent: [], notChat: ["b"] },
      verdict: "notChat",
    },
  ])(
    "keeps a row withdrawn by a $name answer withdrawn when a same-epoch list requested before the answer arrives after it, and a fresh list restores it",
    async ({ reply, verdict }) => {
      const release = gated();
      await applyScoped(
        rig.store,
        listUnarchived(
          rig.store,
          [lookupRow("a", {}), lookupRow("b", {})],
          unarchivedStamp("epoch-1", 1),
        ),
      );
      await applyScoped(
        rig.store,
        listUnarchived(
          rig.store,
          [lookupRow("a", {})],
          unarchivedStamp("epoch-1", 2),
        ),
      );
      await expect.poll(() => release.length).toBe(1);
      const facts = dispatchFactsOf(rig.store);
      release[0](reply);
      await expect.poll(() => chatLookupVerdict(rig.store, "b")).toBe(verdict);

      await applyScoped(
        rig.store,
        scopedSnapshot(
          rig.store,
          facts,
          [lookupRow("a", {}), lookupRow("b", {})],
          unarchivedStamp("epoch-1", 2),
        ),
      );

      expect(rig.store.getState().chats.byId.b).toBeUndefined();
      expect(
        rig.store.getState().chatRecordRefs.byKey[
          chatRecordKey(LOOKUP_VIEWER, "host-1", "b")
        ],
      ).toBeUndefined();
      expect(chatLookupVerdict(rig.store, "b")).toBe(verdict);

      await applyScoped(
        rig.store,
        listUnarchived(
          rig.store,
          [lookupRow("a", {}), lookupRow("b", { revision: 5, title: "back" })],
          unarchivedStamp("epoch-1", 3),
        ),
      );
      expect(rig.store.getState().chats.byId.b.title).toBe("back");
      expect(rig.store.getState().absentIds.has("b")).toBe(false);
    },
  );

  it("reads a previously listed foreign-only row that a list drops, and withdraws its exact ref on an absent answer", async () => {
    rig.host.answer = allAbsent;
    const foreignKey = chatRecordKey("user-b", "host-2", "b");
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [
          lookupRow("a", {}),
          lookupRow("b", {
            origin: "foreign",
            ownerUserId: "user-b",
            originHostId: "host-2",
          }),
        ],
        null,
      ),
    );
    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    expect(rig.store.getState().chatRecordRefs.byKey[foreignKey]).toBeDefined();

    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );

    await expect.poll(() => rig.host.requests).toEqual([["b"]]);
    await expect
      .poll(() => rig.store.getState().chatRecordRefs.byKey[foreignKey])
      .toBeUndefined();

    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [
          lookupRow("a", {}),
          lookupRow("b", {
            origin: "foreign",
            ownerUserId: "user-b",
            originHostId: "host-2",
            revision: 5,
            title: "relisted",
          }),
        ],
        null,
      ),
    );
    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    expect(rig.store.getState().chatRecordRefs.byKey[foreignKey]).toBeDefined();
    expect(chatLookupVerdict(rig.store, "b")).toBe("held");
    expect(rig.store.getState().absentIds.has("b")).toBe(false);
  });

  it("releases the cut after a terminal transient failure, and a fresh full omission cut reads again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rig.host.answer = () => {
      throw lookupFailure("RPC_ERROR");
    };
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {}), lookupRow("b", {})],
        unarchivedStamp("epoch-1", 1),
      ),
    );
    const omission = listUnarchived(
      rig.store,
      [lookupRow("a", {})],
      unarchivedStamp("epoch-1", 2),
    );
    await applyScoped(rig.store, omission);
    expect(rig.store.getState().scopedChatListStamp).toEqual(omission.stamp);
    await vi.advanceTimersByTimeAsync(60_000);
    const attempts = rig.host.requests.length;
    expect(attempts).toBe(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rig.host.requests.length).toBe(attempts);
    expect(rig.store.getState().chats.byId.b).toBeDefined();
    expect(rig.store.getState().scopedChatListStamp).toBeNull();

    rig.host.answer = allAbsent;
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {})],
        unarchivedStamp("epoch-1", 3),
      ),
    );
    await vi.advanceTimersByTimeAsync(60_000);

    expect(rig.host.requests.length).toBe(attempts + 1);
    expect(chatLookupVerdict(rig.store, "b")).toBe("gone");
    expect(rig.store.getState().chats.byId.b).toBeUndefined();
  });

  it("does not read a foreign-only row again after a lasting refusal, for a fresh omission or the tile's own demand", async () => {
    rig.host.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {}), foreignB({})], null),
    );
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    await afterRefreshReplied();
    expect(readsOfB()).toEqual([["b"]]);

    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    rig.host.answer = (ids) =>
      rowsReply(
        ...ids.map((id) => (id === "b" ? foreignB({}) : lookupRow(id, {}))),
      );
    ensureChatsHeld(rig.store, ["b"]);
    ensureChatsHeld(rig.store, ["barrier-2"]);
    await expect
      .poll(() => chatLookupVerdict(rig.store, "barrier-2"))
      .toBe("held");

    expect(readsOfB()).toEqual([["b"]]);
    expect(
      rig.store.getState().chatRecordRefs.byKey[FOREIGN_KEY],
    ).toBeDefined();
  });

  it.each([
    { name: "identical ref facts", title: "b" },
    { name: "a changed title", title: "renamed in archive" },
  ])(
    "reuses a foreign refresh that reports the row archived with $name, and a later accepted list can ask again",
    async ({ title }) => {
      rig.host.answer = () =>
        rowsReply(
          foreignB({ archived: true, archivedAt: 9, revision: 2, title }),
        );
      await applyScoped(
        rig.store,
        listUnarchived(rig.store, [lookupRow("a", {}), foreignB({})], null),
      );
      await applyScoped(
        rig.store,
        listUnarchived(rig.store, [lookupRow("a", {})], null),
      );
      await afterRefreshReplied();
      expect(readsOfB()).toEqual([["b"]]);
      expect(rig.store.getState().chatRecordRefs.byKey[FOREIGN_KEY].title).toBe(
        title,
      );

      const archived = foreignB({
        archived: true,
        archivedAt: 9,
        revision: 2,
        title,
      });
      rig.host.answer = (ids) =>
        rowsReply(
          ...ids.map((id) => (id === "b" ? archived : lookupRow(id, {}))),
        );
      ensureChatsHeld(rig.store, ["b"]);
      ensureChatsHeld(rig.store, ["barrier-2"]);
      await expect
        .poll(() => chatLookupVerdict(rig.store, "barrier-2"))
        .toBe("held");
      expect(readsOfB()).toEqual([["b"]]);

      await applyScoped(
        rig.store,
        listUnarchived(rig.store, [lookupRow("a", {})], null),
      );
      rig.host.answer = () =>
        rowsReply(
          foreignB({
            archived: true,
            archivedAt: 9,
            revision: 3,
            title: "renamed on later read",
          }),
        );
      ensureChatsHeld(rig.store, ["b"]);
      await expect
        .poll(
          () => rig.store.getState().chatRecordRefs.byKey[FOREIGN_KEY].title,
        )
        .toBe("renamed on later read");
      expect(readsOfB()).toHaveLength(2);
    },
  );

  it("retires the renderer's withdrawal fence on a newer omitting cut, and an older dispatch cannot resurrect the row", async () => {
    const release = gated();
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {}), lookupRow("b", {})],
        unarchivedStamp("epoch-1", 1),
      ),
    );
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {})],
        unarchivedStamp("epoch-1", 2),
      ),
    );
    await expect.poll(() => release.length).toBe(1);
    const older = dispatchFactsOf(rig.store);
    release[0](allAbsent(["b"]));
    await expect.poll(() => chatLookupVerdict(rig.store, "b")).toBe("gone");
    const key = chatRecordKey(LOOKUP_VIEWER, "host-1", "b");
    expect(rig.store.getState().chatRecordRefs.withdrawnAt[key]).toBeDefined();

    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {})],
        unarchivedStamp("epoch-1", 3),
      ),
    );
    expect(
      rig.store.getState().chatRecordRefs.withdrawnAt[key],
    ).toBeUndefined();

    await applyScoped(
      rig.store,
      scopedSnapshot(
        rig.store,
        older,
        [lookupRow("a", {}), lookupRow("b", {})],
        unarchivedStamp("epoch-1", 3),
      ),
    );
    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    expect(rig.store.getState().chatRecordRefs.byKey[key]).toBeUndefined();
  });

  it("settles an absent answer exactly once when the last sender detaches as the row leaves the projection", async () => {
    rig.host.answer = allAbsent;
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {}), lookupRow("b", {})], null),
    );
    expect(Object.hasOwn(rig.store.getState().chats.byId, "b")).toBe(true);
    let detached = false;
    const unsubscribe = rig.store.subscribe((state) => {
      if (detached || Object.hasOwn(state.chats.byId, "b")) return;
      detached = true;
      rig.detachReader();
    });

    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    await expect.poll(() => chatLookupVerdict(rig.store, "b")).toBe("gone");
    unsubscribe();

    expect(detached).toBe(true);
    expect(rig.store.getState().absentIds.has("b")).toBe(true);
    expect(
      rig.store.getState().chatRecordRefs.byKey[
        chatRecordKey(LOOKUP_VIEWER, "host-1", "b")
      ],
    ).toBeUndefined();
    expect(rig.host.requests).toEqual([["b"]]);
  });

  it("does not read b again for a fresh omission under the same sender after a lasting refusal", async () => {
    rig.host.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };
    await omitB();
    await afterRefreshReplied();
    const answerB = rig.host.answer;
    rig.host.answer = (ids) =>
      ids.includes("barrier-2")
        ? rowsReply(lookupRow("barrier-2", {}))
        : answerB(ids);

    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    ensureChatsHeld(rig.store, ["barrier-2"]);
    await expect
      .poll(() => chatLookupVerdict(rig.store, "barrier-2"))
      .toBe("held");

    expect(rig.host.requests.filter((ids) => ids.includes("b"))).toEqual([
      ["b"],
    ]);
    expect(rig.store.getState().chats.byId.b).toBeDefined();
  });

  it("keeps the row and its absence in agreement when the last sender detaches after the read left, and a later sender settles it", async () => {
    const release = gated();
    await omitB();
    await expect.poll(() => release.length).toBe(1);
    rig.detachReader();
    release[0](allAbsent(["b"]));

    const later = createLookupHost(17, LOOKUP_VIEWER);
    later.answer = allAbsent;
    const detachLater = attachChatLookupTransport(rig.store, later.transport);
    try {
      await expect.poll(() => later.requests).toEqual([["b"]]);
      await expect.poll(() => chatLookupVerdict(rig.store, "b")).toBe("gone");
      expect(rig.store.getState().chats.byId.b).toBeUndefined();
      expect(rig.store.getState().absentIds.has("b")).toBe(true);
    } finally {
      detachLater();
      later.queryClient.clear();
    }
  });
});

describe("ordinary demands, other hosts and archived winners around a refresh", () => {
  it("keeps a foreign-only list ref until its exact refresh leaves, when an ordinary read was already out before the omission", async () => {
    const release = gated();
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {}), foreignB({})], null),
    );
    ensureChatsHeld(rig.store, ["b"]);
    await expect.poll(() => release.length).toBe(1);

    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    release[0](allAbsent(["b"]));
    await expect.poll(() => release.length).toBe(2);
    expect(
      rig.store.getState().chatRecordRefs.byKey[FOREIGN_KEY],
    ).toBeDefined();

    release[1](allAbsent(["b"]));
    await expect
      .poll(() => rig.store.getState().chatRecordRefs.byKey[FOREIGN_KEY])
      .toBeUndefined();
    expect(chatLookupVerdict(rig.store, "b")).toBe("gone");
  });

  it("asks again for a different host's row with the same id after its own row was confirmed deleted, while the snapshot sequence stays fixed", async () => {
    rig.host.answer = () =>
      rowsReply(lookupRow("b", { revision: 2, title: "positive" }));
    await omitB();
    await afterRefreshReplied();
    expect(readsOfB()).toEqual([["b"]]);

    rig.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-1",
      chatId: "b",
    });
    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    rig.host.answer = (ids) =>
      rowsReply(
        ...ids.map((id) =>
          id === "b"
            ? lookupRow("b", { originHostId: "host-2", title: "other host" })
            : lookupRow(id, {}),
        ),
      );
    ensureChatsHeld(rig.store, ["b"]);
    ensureChatsHeld(rig.store, ["barrier-2"]);
    await expect
      .poll(() => chatLookupVerdict(rig.store, "barrier-2"))
      .toBe("held");

    expect(readsOfB()).toHaveLength(2);
    const crossHost = Object.values(
      rig.store.getState().chatRecordRefs.byKey,
    ).filter((ref) => ref.chatId === "b" && ref.hostId === "host-2");
    expect(crossHost.map((ref) => ref.readById)).toEqual(["projected"]);
  });

  it("asks again as another host's tile when an exact confirmed delete lands while the omission refresh for own b is out, and the older reply is archived on another host", async () => {
    const release = gated();
    await omitB();
    await expect.poll(() => release.length).toBe(1);

    rig.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-1",
      chatId: "b",
    });
    await expect.poll(() => rig.store.getState().chats.byId.b).toBeUndefined();
    ensureChatsHeld(rig.store, ["b"]);

    release[0](
      rowsReply(
        lookupRow("b", {
          originHostId: "host-2",
          ownerEpoch: 1,
          archived: true,
          archivedAt: 9,
          revision: 2,
        }),
      ),
    );
    await expect.poll(() => release.length).toBe(2);
    release[1](
      rowsReply(
        lookupRow("b", {
          originHostId: "host-2",
          ownerEpoch: 1,
          revision: 3,
          title: "on host 2",
        }),
      ),
    );

    await expect
      .poll(() => {
        const { byId } = rig.store.getState().chats;
        return Object.hasOwn(byId, "b") ? byId.b.title : null;
      })
      .toBe("on host 2");
    expect(readsOfB()).toHaveLength(2);
    expect(rig.store.getState().chats.byId.b.hostId).toBe("host-2");
    const refs = Object.values(
      rig.store.getState().chatRecordRefs.byKey,
    ).filter((ref) => ref.chatId === "b");
    expect(refs.map((ref) => [ref.hostId, ref.readById])).toEqual([
      ["host-2", "projected"],
    ]);
  });

  it("restores a foreign-only row withdrawn by an absent answer through a real archived upsert and ref delta, without projecting it", async () => {
    rig.host.answer = allAbsent;
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {}), foreignB({})], null),
    );
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    await expect
      .poll(() => rig.store.getState().chatRecordRefs.byKey[FOREIGN_KEY])
      .toBeUndefined();

    applyStreamFrame(rig.store, {
      kind: "upsert",
      epicId: EPIC,
      record: foreignB({ archived: true, archivedAt: 9, revision: 6 }),
    });

    expect(
      rig.store.getState().chatRecordRefs.byKey[FOREIGN_KEY],
    ).toBeDefined();
    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    expect(chatLookupVerdict(rig.store, "b")).toBe("held");
    expect(rig.store.getState().absentIds.has("b")).toBe(false);
  });

  it("does not read b again after the worker declined an archived winner from another host, until changed evidence and a later omission", async () => {
    const archivedElsewhere = lookupRow("b", {
      originHostId: "host-2",
      archived: true,
      archivedAt: 9,
      revision: 2,
    });
    rig.host.answer = (ids) =>
      rowsReply(
        ...ids.map((id) =>
          id === "b" ? archivedElsewhere : lookupRow(id, {}),
        ),
      );
    await omitB();
    await afterRefreshReplied();
    expect(readsOfB()).toEqual([["b"]]);
    expect(rig.store.getState().chats.byId.b).toBeDefined();

    applyStreamFrame(rig.store, {
      kind: "upsert",
      epicId: EPIC,
      record: lookupRow("y", {}),
    });
    ensureChatsHeld(rig.store, ["b"]);
    ensureChatsHeld(rig.store, ["barrier-2"]);
    await expect
      .poll(() => chatLookupVerdict(rig.store, "barrier-2"))
      .toBe("held");
    expect(readsOfB()).toEqual([["b"]]);
    expect(rig.store.getState().chats.byId.b).toBeDefined();
    expect(chatLookupVerdict(rig.store, "b")).toBe("held");

    applyStreamFrame(rig.store, {
      kind: "upsert",
      epicId: EPIC,
      record: lookupRow("b", { revision: 3, title: "changed" }),
    });
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    await expect.poll(() => readsOfB().length).toBe(2);
  });

  it("keeps a withdrawn row out when a list's refs dispatch is stale but its worker fence is current", async () => {
    const release = gated();
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {}), lookupRow("b", {})],
        unarchivedStamp("epoch-1", 1),
      ),
    );
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {})],
        unarchivedStamp("epoch-1", 2),
      ),
    );
    await expect.poll(() => release.length).toBe(1);
    const staleRefs = dispatchFactsOf(rig.store);
    release[0](allAbsent(["b"]));
    await expect.poll(() => chatLookupVerdict(rig.store, "b")).toBe("gone");

    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {})],
        unarchivedStamp("epoch-1", 3),
      ),
    );

    expect(
      await applyScoped(
        rig.store,
        scopedSnapshot(
          rig.store,
          {
            ...staleRefs,
            issuedAtSeq: dispatchFactsOf(rig.store).issuedAtSeq,
          },
          [lookupRow("a", {}), lookupRow("b", {})],
          unarchivedStamp("epoch-1", 3),
        ),
      ),
    ).toBe(false);

    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    expect(
      rig.store.getState().chatRecordRefs.byKey[
        chatRecordKey(LOOKUP_VIEWER, "host-1", "b")
      ],
    ).toBeUndefined();
  });
});

describe("a late failure after an exact delete invalidates an in-flight refresh and another host's tile demands b", () => {
  /** The first read of b is held, then fails; later reads answer as `later` says. */
  function failingFirst(code: "RPC_ERROR" | "FORBIDDEN"): {
    readonly calls: () => number;
    readonly failFirst: () => void;
    readonly answerLater: (answer: LookupHost["answer"]) => void;
  } {
    let calls = 0;
    let failFirst: () => void = () => undefined;
    let later: LookupHost["answer"] = () => {
      throw lookupFailure(code);
    };
    rig.host.answer = (ids) => {
      calls += 1;
      if (calls > 1) return later(ids);
      return new Promise<LookupReply>((_resolve, reject) => {
        failFirst = () => {
          reject(lookupFailure(code));
        };
      });
    };
    return {
      calls: () => calls,
      failFirst: () => {
        failFirst();
      },
      answerLater: (answer) => {
        later = answer;
      },
    };
  }

  /** Every id answers; b answers as the same owner's chat on host-2. */
  const completeBatch: LookupHost["answer"] = (ids) =>
    rowsReply(
      ...ids.map((id) =>
        id === "b"
          ? lookupRow("b", { originHostId: "host-2", title: "on host 2" })
          : lookupRow(id, {}),
      ),
    );

  function deleteOwnB(): void {
    rig.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-1",
      chatId: "b",
    });
  }

  const REMOVAL_TIMINGS = [
    { name: "the removal already published", held: false },
    { name: "the confirmation's worker removal held", held: true },
  ];

  /** Holds the worker's apply of the confirmed delete, when the case asks. */
  function holdConfirmedDelete(held: boolean): () => void {
    if (!held) return () => undefined;
    return rig.session.holdMainFramesFrom(
      (message) =>
        isMainToWorkerFrame(message) &&
        message.frame === "event" &&
        message.event.kind === "runtime/command" &&
        message.event.command.kind === "apply-confirmed-chat-mutation",
    );
  }

  it.each(REMOVAL_TIMINGS)(
    "uses one attempt for a lasting refusal with $name, and keeps blocking the other host's demand through the next accepted omission cut",
    async ({ held }) => {
      const gate = failingFirst("FORBIDDEN");
      await omitB();
      await expect.poll(() => gate.calls()).toBe(1);
      const releaseWorker = holdConfirmedDelete(held);
      deleteOwnB();
      if (held) {
        expect(rig.store.getState().chats.byId.b).toBeDefined();
      } else {
        await expect
          .poll(() => rig.store.getState().chats.byId.b)
          .toBeUndefined();
        ensureChatsHeld(rig.store, ["b"]);
      }

      gate.answerLater(completeBatch);
      gate.failFirst();
      ensureChatsHeld(rig.store, ["barrier"]);
      await expect
        .poll(() => rig.host.requests.some((ids) => ids.includes("barrier")))
        .toBe(true);
      releaseWorker();
      await expect
        .poll(() => chatLookupVerdict(rig.store, "barrier"))
        .toBe("held");
      await expect
        .poll(() => rig.store.getState().chats.byId.b)
        .toBeUndefined();
      ensureChatsHeld(rig.store, ["b"]);
      ensureChatsHeld(rig.store, ["barrier-2"]);
      await expect
        .poll(() => chatLookupVerdict(rig.store, "barrier-2"))
        .toBe("held");
      expect(readsOfB()).toHaveLength(1);

      await applyScoped(
        rig.store,
        listUnarchived(rig.store, [lookupRow("a", {})], null),
      );
      ensureChatsHeld(rig.store, ["b"]);
      ensureChatsHeld(rig.store, ["barrier-3"]);
      await expect
        .poll(() => chatLookupVerdict(rig.store, "barrier-3"))
        .toBe("held");

      expect(readsOfB()).toHaveLength(1);
      expect(rig.store.getState().chats.byId.b).toBeUndefined();
    },
  );

  it.each(REMOVAL_TIMINGS)(
    "uses exactly three attempts for a transient failure with $name, blocks the same list's demand after exhaustion, and reads again after the next accepted list",
    async ({ held }) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const gate = failingFirst("RPC_ERROR");
      await omitB();
      await vi.advanceTimersByTimeAsync(0);
      expect(gate.calls()).toBe(1);
      const releaseWorker = holdConfirmedDelete(held);
      deleteOwnB();
      await vi.advanceTimersByTimeAsync(0);
      if (held) {
        expect(rig.store.getState().chats.byId.b).toBeDefined();
      } else {
        expect(rig.store.getState().chats.byId.b).toBeUndefined();
        ensureChatsHeld(rig.store, ["b"]);
      }

      gate.failFirst();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readsOfB()).toHaveLength(3);
      releaseWorker();
      expect(rig.store.getState().chats.byId.b).toBeUndefined();

      gate.answerLater(completeBatch);
      ensureChatsHeld(rig.store, ["b"]);
      ensureChatsHeld(rig.store, ["barrier"]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(chatLookupVerdict(rig.store, "barrier")).toBe("held");
      expect(readsOfB()).toHaveLength(3);
      expect(rig.store.getState().chats.byId.b).toBeUndefined();

      await applyScoped(
        rig.store,
        listUnarchived(rig.store, [lookupRow("a", {})], null),
      );
      ensureChatsHeld(rig.store, ["b"]);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(readsOfB()).toHaveLength(4);
      expect(rig.store.getState().chats.byId.b.title).toBe("on host 2");
      expect(rig.store.getState().chats.byId.b.hostId).toBe("host-2");
    },
  );
});

describe("a stream removal", () => {
  it("keeps the row withdrawn through a later list that omits it, with no read for it", async () => {
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {}), lookupRow("b", {})], null),
    );
    applyStreamFrame(rig.store, {
      kind: "remove",
      epicId: EPIC,
      chatId: "b",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-1",
      ownerEpoch: 0,
      reason: "deleted",
    });

    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    rig.host.answer = () => rowsReply(lookupRow("barrier", {}));
    ensureChatsHeld(rig.store, ["barrier"]);
    await expect
      .poll(() => chatLookupVerdict(rig.store, "barrier"))
      .toBe("held");

    expect(rig.host.requests).toEqual([["barrier"]]);
    expect(rig.store.getState().chatRetractions).toEqual({
      b: { "host-1": { [LOOKUP_VIEWER]: "deleted" } },
    });
    expect(chatLookupVerdict(rig.store, "b")).toBe("gone");
  });

  it("stays withdrawn when an older list that still carried the row arrives after an upsert and a removal of it", async () => {
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    const facts = dispatchFactsOf(rig.store);
    applyStreamFrame(rig.store, {
      kind: "upsert",
      epicId: EPIC,
      record: lookupRow("b", { revision: 3 }),
    });
    applyStreamFrame(rig.store, {
      kind: "remove",
      epicId: EPIC,
      chatId: "b",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-1",
      ownerEpoch: 0,
      reason: "revoked",
    });

    await applyScoped(
      rig.store,
      scopedSnapshot(
        rig.store,
        facts,
        [lookupRow("a", {}), lookupRow("b", { revision: 2 })],
        null,
      ),
    );

    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    expect(rig.store.getState().chatRetractions).toEqual({
      b: { "host-1": { [LOOKUP_VIEWER]: "revoked" } },
    });
  });
});
