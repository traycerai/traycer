/**
 * What a held unarchived row is owed when a scoped list answer omits it: the
 * row stays while its one read by id is out, and the read's outcome decides
 * it. The list's own apply rules are `scoped-chat-record-list-apply.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chatLookupVerdict,
  ensureChatsHeld,
} from "@/lib/chats/ensure-chats-held";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordSummaryV112 } from "@traycer/protocol/host/epic/chat-records";
import {
  allAbsent,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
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

function rowsReply(...rows: ChatRecordSummaryV112[]): LookupReply {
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
        chatRecordKey(LOOKUP_VIEWER, "b")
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
    expect(byKey[chatRecordKey("user-b", "b")]).toBeDefined();
    expect(byKey[chatRecordKey(LOOKUP_VIEWER, "b")]).toBeDefined();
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
            chatRecordKey(LOOKUP_VIEWER, "b")
          ],
        ).toBeUndefined();
      }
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
    expect(rig.store.getState().chatRetractions.b).toBe("deleted");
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
    expect(rig.store.getState().chatRetractions.b).toBe("revoked");
  });
});
