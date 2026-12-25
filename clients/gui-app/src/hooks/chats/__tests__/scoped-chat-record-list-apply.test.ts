/**
 * What a scoped (unarchived) list answer does to a task session: which rows
 * it keeps, which facts it holds back until the worker accepts it, and what a
 * replacement of the list's authority clears. The refresh each omitted row is
 * owed is `scoped-chat-omitted-refresh.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chatLookupVerdict,
  ensureChatsHeld,
} from "@/lib/chats/ensure-chats-held";
import {
  applyScoped,
  applyStreamFrame,
  dispatchFactsOf,
  listUnarchived,
  openScopedRig,
  scopedSnapshot,
  unarchivedStamp,
  type ScopedRig,
} from "@/lib/chats/__tests__/scoped-snapshot-fixture";
import {
  LOOKUP_VIEWER,
  lookupRow,
  openLookupSessionFor,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { invalidateScopedChatListStamp } from "@/stores/epics/open-epic/scoped-chat-records";

let rig: ScopedRig;

beforeEach(() => {
  rig = openScopedRig("epic-scoped-apply");
  // Every refresh the host is asked for answers with the row it listed.
  rig.host.answer = (ids) => ({
    kind: "rows",
    chats: ids.map((id) => lookupRow(id, { revision: 1 })),
    absent: [],
    notChat: [],
  });
});

afterEach(() => {
  rig.dispose();
});

function heldRefKeys(): string[] {
  return Object.keys(rig.store.getState().chatRecordRefs.byKey).sort();
}

describe("successive scoped answers with no stamp", () => {
  it("keep an archived row a read by id brought in, and its point ref", async () => {
    rig.host.answer = (ids) => ({
      kind: "rows",
      chats: ids.map((id) =>
        lookupRow(id, { archived: true, archivedAt: 5, revision: 3 }),
      ),
      absent: [],
      notChat: [],
    });
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    ensureChatsHeld(rig.store, ["old"]);
    await expect.poll(() => chatLookupVerdict(rig.store, "old")).toBe("held");
    const before = heldRefKeys();
    expect(before).toContain(chatRecordKey(LOOKUP_VIEWER, "host-1", "old"));

    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", { revision: 2 })], null),
    );

    expect(heldRefKeys()).toEqual(before);
    expect(chatLookupVerdict(rig.store, "old")).toBe("held");
    expect(rig.store.getState().chats.byId.a.title).toBe("a");
    expect(rig.store.getState().scopedChatListStamp).toBeNull();
  });
});

describe("a scoped answer's metadata planes", () => {
  it("keep a row's head, starter and initial permission mode when a later answer states none, and for a row it omits", async () => {
    const stated = {
      head: {
        headSha256: "a".repeat(64),
        throughRecordSeq: 3,
        publishedAt: 1_000,
      },
      starterUserId: LOOKUP_VIEWER,
      initialPermissionMode: "full_access",
    } as const;
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", stated), lookupRow("b", stated)],
        null,
      ),
    );
    const keyA = chatRecordKey(LOOKUP_VIEWER, "host-1", "a");
    const keyB = chatRecordKey(LOOKUP_VIEWER, "host-1", "b");
    expect(Object.keys(rig.store.getState().chatRecordHeads).sort()).toEqual([
      keyA,
      keyB,
    ]);

    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", { revision: 2 })], null),
    );

    const state = rig.store.getState();
    expect(Object.keys(state.chatRecordHeads).sort()).toEqual([keyA, keyB]);
    expect(state.chatRecordStarters).toEqual({
      [keyA]: LOOKUP_VIEWER,
      [keyB]: LOOKUP_VIEWER,
    });
    expect(state.chatRecordInitialPermissionModes).toEqual({
      [keyA]: "full_access",
      [keyB]: "full_access",
    });
  });
});

describe("one scoped answer", () => {
  it("is accepted once for two tabs that share it, and its stamp is held only after the worker accepts it", async () => {
    const stamp = unarchivedStamp("epoch-1", 4);
    const answer = listUnarchived(
      rig.store,
      [lookupRow("a", {}), lookupRow("b", {})],
      stamp,
    );
    await applyScoped(rig.store, answer);
    const second = scopedSnapshot(
      rig.store,
      dispatchFactsOf(rig.store),
      [lookupRow("a", {})],
      unarchivedStamp("epoch-1", 5),
    );
    const stampTransitions: unknown[] = [];
    const unsubscribe = rig.store.subscribe((state, previous) => {
      if (state.scopedChatListStamp !== previous.scopedChatListStamp) {
        stampTransitions.push(state.scopedChatListStamp);
      }
    });

    const [first, other] = await Promise.all([
      applyScoped(rig.store, second),
      applyScoped(rig.store, second),
    ]);
    unsubscribe();

    expect([first, other]).toEqual([true, true]);
    expect(stampTransitions).toEqual([second.stamp]);
    expect(rig.store.getState().scopedChatListStamp).toEqual(second.stamp);
    await expect.poll(() => rig.host.requests).toEqual([["b"]]);
  });

  it.each([
    { name: "an initial apply", priorEpoch: null },
    { name: "an epoch replacement", priorEpoch: "epoch-1" },
  ])(
    "releases its claim when the worker's answer is no longer current in $name, so the same answer applies again with its row's ref",
    async ({ priorEpoch }) => {
      if (priorEpoch !== null) {
        await applyScoped(
          rig.store,
          listUnarchived(
            rig.store,
            [lookupRow("old", {})],
            unarchivedStamp(priorEpoch, 1),
          ),
        );
      }
      const answer = listUnarchived(
        rig.store,
        [lookupRow("fresh", {})],
        unarchivedStamp("epoch-2", 1),
      );
      let bumped = false;
      const unsubscribe = rig.store.subscribe((state) => {
        if (bumped || !Object.hasOwn(state.chats.byId, "fresh")) return;
        bumped = true;
        rig.store.setState({
          absentIdsGeneration: state.absentIdsGeneration + 1,
        });
      });

      expect(await applyScoped(rig.store, answer)).toBe(false);
      unsubscribe();
      expect(rig.store.getState().scopedChatListStamp).toBeNull();

      expect(await applyScoped(rig.store, answer)).toBe(true);
      expect(rig.store.getState().scopedChatListStamp).toEqual(answer.stamp);
      expect(rig.store.getState().chats.byId.fresh).toBeDefined();
      expect(
        rig.store.getState().chatRecordRefs.byKey[
          chatRecordKey(LOOKUP_VIEWER, "host-1", "fresh")
        ],
      ).toBeDefined();
    },
  );

  it("is refused for another viewer and leaves the list untouched", async () => {
    const answer = {
      ...listUnarchived(rig.store, [lookupRow("a", {})], null),
      answeredForViewer: "someone-else",
    };

    expect(await applyScoped(rig.store, answer)).toBe(false);
    expect(rig.store.getState().chats.allIds).toEqual([]);
  });
});

describe("a stream removal and a replaced epoch", () => {
  it("withdraws the row for good within an epoch, and a later epoch's list brings it back", async () => {
    const listed = [lookupRow("a", {}), lookupRow("b", {})];
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, listed, unarchivedStamp("epoch-1", 1)),
    );
    applyStreamFrame(rig.store, {
      kind: "remove",
      epicId: "epic-scoped-apply",
      chatId: "b",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-1",
      ownerEpoch: 0,
      reason: "deleted",
    });
    expect(rig.store.getState().chatRetractions).toEqual({
      b: { "host-1": { [LOOKUP_VIEWER]: "deleted" } },
    });
    expect(rig.store.getState().chats.byId.b).toBeUndefined();

    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {}), lookupRow("b", { revision: 9 })],
        unarchivedStamp("epoch-1", 2),
      ),
    );
    expect(rig.store.getState().chats.byId.b).toBeUndefined();

    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [
          lookupRow("a", {}),
          lookupRow("b", { revision: 10, title: "after-epoch" }),
        ],
        unarchivedStamp("epoch-2", 1),
      ),
    );
    expect(rig.store.getState().chatRetractions.b).toBeUndefined();
    expect(rig.store.getState().chats.byId.b.title).toBe("after-epoch");
  });

  it("clears absent ids of the old epoch when a new epoch replaces the list", async () => {
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {})],
        unarchivedStamp("epoch-1", 1),
      ),
    );
    rig.store.setState({ absentIds: new Set(["gone"]) });

    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {})],
        unarchivedStamp("epoch-2", 1),
      ),
    );

    expect([...rig.store.getState().absentIds]).toEqual([]);
  });
});

describe("an epoch replacement requested before a stream frame", () => {
  async function listEpoch1(): Promise<void> {
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {}), lookupRow("b", {})],
        unarchivedStamp("epoch-1", 1),
      ),
    );
  }

  it.each([
    { planes: "both planes", viaStream: true },
    { planes: "the record table only", viaStream: false },
  ])(
    "is declined after a real removal through $planes, keeps the retraction, and a fresh cut of the new epoch applies",
    async ({ viaStream }) => {
      await listEpoch1();
      const facts = dispatchFactsOf(rig.store);
      const frame = {
        kind: "remove",
        epicId: "epic-scoped-apply",
        chatId: "b",
        ownerUserId: LOOKUP_VIEWER,
        originHostId: "host-1",
        ownerEpoch: 0,
        reason: "deleted",
      } as const;
      if (viaStream) applyStreamFrame(rig.store, frame);
      else rig.store.getState().applyChatRecordDeltas([frame]);

      const stale = scopedSnapshot(
        rig.store,
        facts,
        [lookupRow("a", {}), lookupRow("b", { revision: 9, title: "stale" })],
        unarchivedStamp("epoch-2", 1),
      );
      expect(await applyScoped(rig.store, stale)).toBe(false);
      expect(rig.store.getState().chatRetractions).toEqual({
        b: { "host-1": { [LOOKUP_VIEWER]: "deleted" } },
      });
      expect(rig.store.getState().chats.byId.b).toBeUndefined();
      expect(rig.store.getState().scopedChatListStamp).toBeNull();

      const fresh = listUnarchived(
        rig.store,
        [lookupRow("a", {}), lookupRow("b", { revision: 10, title: "fresh" })],
        unarchivedStamp("epoch-2", 1),
      );
      expect(await applyScoped(rig.store, fresh)).toBe(true);
      expect(rig.store.getState().scopedChatListStamp).toEqual(fresh.stamp);
      expect(rig.store.getState().chatRetractions.b).toBeUndefined();
      expect(rig.store.getState().chats.byId.b.title).toBe("fresh");
    },
  );

  it.each([
    { planes: "both planes", viaStream: true },
    { planes: "the record table only", viaStream: false },
  ])(
    "is declined after a real upsert through $planes, keeps the pushed row, and a fresh cut of the new epoch applies",
    async ({ viaStream }) => {
      await listEpoch1();
      const facts = dispatchFactsOf(rig.store);
      const pushed = lookupRow("c", { revision: 3, title: "pushed" });
      const frame = {
        kind: "upsert",
        epicId: "epic-scoped-apply",
        record: pushed,
      } as const;
      if (viaStream) applyStreamFrame(rig.store, frame);
      else rig.store.getState().applyChatRecordDeltas([frame]);

      const stale = scopedSnapshot(
        rig.store,
        facts,
        [lookupRow("a", {}), lookupRow("b", {})],
        unarchivedStamp("epoch-2", 1),
      );
      expect(await applyScoped(rig.store, stale)).toBe(false);
      expect(rig.store.getState().chats.byId.c.title).toBe("pushed");
      expect(
        Object.hasOwn(
          rig.store.getState().chatRecordRefs.byKey,
          chatRecordKey(LOOKUP_VIEWER, "host-1", "c"),
        ),
      ).toBe(viaStream);
      expect(rig.store.getState().scopedChatListStamp).toBeNull();

      const fresh = listUnarchived(
        rig.store,
        [lookupRow("a", {}), lookupRow("b", {}), pushed],
        unarchivedStamp("epoch-2", 1),
      );
      expect(await applyScoped(rig.store, fresh)).toBe(true);
      expect(rig.store.getState().scopedChatListStamp).toEqual(fresh.stamp);
      expect(rig.store.getState().chats.byId.c.title).toBe("pushed");
    },
  );
});

describe("a delta that lands while a scoped list is in flight", () => {
  it("is not overwritten by the older row the list carries, and the list's stamp is not held", async () => {
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", { revision: 1 })], null),
    );
    const facts = dispatchFactsOf(rig.store);
    applyStreamFrame(rig.store, {
      kind: "upsert",
      epicId: "epic-scoped-apply",
      record: lookupRow("a", { revision: 2, title: "pushed" }),
    });

    await applyScoped(
      rig.store,
      scopedSnapshot(
        rig.store,
        facts,
        [lookupRow("a", { revision: 1, title: "stale" })],
        unarchivedStamp("epoch-1", 1),
      ),
    );

    expect(rig.store.getState().chats.byId.a.title).toBe("pushed");
    expect(rig.store.getState().scopedChatListStamp).toBeNull();
  });

  it("does not bring back a row the delta removed after the list was requested", async () => {
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {}), lookupRow("b", {})], null),
    );
    const facts = dispatchFactsOf(rig.store);
    applyStreamFrame(rig.store, {
      kind: "remove",
      epicId: "epic-scoped-apply",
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
        [lookupRow("a", {}), lookupRow("b", {})],
        null,
      ),
    );

    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    expect(rig.store.getState().chatRetractions).toEqual({
      b: { "host-1": { [LOOKUP_VIEWER]: "revoked" } },
    });
  });
});

describe("a whole list, for contrast", () => {
  it("drops a held row the answer omits, where a scoped answer keeps it", async () => {
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {}), lookupRow("b", {})], null),
    );
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [lookupRow("a", {})], null),
    );
    expect(rig.store.getState().chats.byId.b).toBeDefined();

    const whole = openLookupSessionFor("epic-scoped-whole");
    try {
      whole.store.setState({ chatListCoverage: "whole" });
      whole.store
        .getState()
        .applyChatRecords(
          [lookupRow("a", {}), lookupRow("b", {})],
          whole.store.getState().peekChatIngestSeq(),
        );
      whole.store
        .getState()
        .applyChatRecords(
          [lookupRow("a", {})],
          whole.store.getState().peekChatIngestSeq(),
        );
      expect(whole.store.getState().chats.byId.b).toBeUndefined();
    } finally {
      whole.dispose();
    }
  });
});

describe("a stream loss around a scoped answer", () => {
  it("accepts the rows of an answer dispatched before the loss and held at the worker, but not its stamp", async () => {
    const answer = listUnarchived(
      rig.store,
      [lookupRow("a", {})],
      unarchivedStamp("epoch-1", 1),
    );
    let held = false;
    const release = rig.session.holdMainFramesFrom((message) => {
      const matches =
        isMainToWorkerFrame(message) &&
        message.frame === "call" &&
        message.call.kind === "chat-records/apply-scoped-snapshot";
      if (matches) held = true;
      return matches;
    });
    const applying = applyScoped(rig.store, answer);
    await expect.poll(() => held).toBe(true);

    invalidateScopedChatListStamp(rig.store);
    release();

    expect(await applying).toBe(true);
    expect(rig.store.getState().chats.byId.a).toBeDefined();
    expect(rig.store.getState().scopedChatListStamp).toBeNull();
  });

  it("accepts the rows of an answer dispatched before a loss that landed before it applied, but not its stamp", async () => {
    const answer = listUnarchived(
      rig.store,
      [lookupRow("a", {})],
      unarchivedStamp("epoch-1", 1),
    );

    invalidateScopedChatListStamp(rig.store);

    expect(await applyScoped(rig.store, answer)).toBe(true);
    expect(rig.store.getState().chats.byId.a).toBeDefined();
    expect(rig.store.getState().scopedChatListStamp).toBeNull();
  });

  it("holds the stamp of a cut dispatched after the loss", async () => {
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [lookupRow("a", {})],
        unarchivedStamp("epoch-1", 1),
      ),
    );
    invalidateScopedChatListStamp(rig.store);
    expect(rig.store.getState().scopedChatListStamp).toBeNull();

    const fresh = listUnarchived(
      rig.store,
      [lookupRow("a", { revision: 2 })],
      unarchivedStamp("epoch-1", 2),
    );
    expect(await applyScoped(rig.store, fresh)).toBe(true);
    expect(rig.store.getState().scopedChatListStamp).toEqual(fresh.stamp);
  });

  it("joins a second tab to the one in-flight application of an answer that a loss overtakes, and a cut dispatched after the loss holds its stamp", async () => {
    const answer = listUnarchived(
      rig.store,
      [lookupRow("a", {})],
      unarchivedStamp("epoch-1", 1),
    );
    let workerCalls = 0;
    const release = rig.session.holdMainFramesFrom((message) => {
      const matches =
        isMainToWorkerFrame(message) &&
        message.frame === "call" &&
        message.call.kind === "chat-records/apply-scoped-snapshot";
      if (matches) workerCalls += 1;
      return matches;
    });
    const firstTab = applyScoped(rig.store, answer);
    await expect.poll(() => workerCalls).toBe(1);
    const secondTab = applyScoped(rig.store, answer);
    invalidateScopedChatListStamp(rig.store);
    release();

    expect(await Promise.all([firstTab, secondTab])).toEqual([true, true]);
    expect(workerCalls).toBe(1);
    expect(rig.store.getState().chats.byId.a).toBeDefined();
    expect(rig.store.getState().scopedChatListStamp).toBeNull();

    const next = listUnarchived(
      rig.store,
      [lookupRow("a", {})],
      unarchivedStamp("epoch-1", 2),
    );
    expect(await applyScoped(rig.store, next)).toBe(true);
    expect(rig.store.getState().scopedChatListStamp).toEqual(next.stamp);
  });

  it("leaves a whole-coverage task's fence and its whole-list apply alone", () => {
    const whole = openLookupSessionFor("epic-scoped-whole-loss");
    try {
      whole.store.setState({ chatListCoverage: "whole" });
      const fence = whole.store.getState().chatRecordsStreamInvalidationSeq;
      invalidateScopedChatListStamp(whole.store);
      expect(whole.store.getState().chatRecordsStreamInvalidationSeq).toBe(
        fence,
      );

      const seq = () => whole.store.getState().peekChatIngestSeq();
      whole.store
        .getState()
        .applyChatRecords([lookupRow("a", {}), lookupRow("b", {})], seq());
      whole.store.getState().applyChatRecords([lookupRow("a", {})], seq());
      expect(whole.store.getState().chats.byId.b).toBeUndefined();
    } finally {
      whole.dispose();
    }
  });
});

describe("a scoped answer from before the list asked for changed", () => {
  it("is refused when the coverage asked for has changed since it was dispatched, and applies nothing", async () => {
    rig.store.getState().requestChatListCoverage("unarchived", "host-1");
    const answer = listUnarchived(
      rig.store,
      [lookupRow("a", {})],
      unarchivedStamp("epoch-1", 1),
    );

    rig.store.getState().requestChatListCoverage("whole", "host-1");

    expect(await applyScoped(rig.store, answer)).toBe(false);
    expect(rig.store.getState().chats.allIds).toEqual([]);
    expect(rig.store.getState().scopedChatListStamp).toBeNull();
  });

  it("is refused after a round trip back to the same coverage, which moved the epoch twice", async () => {
    rig.store.getState().requestChatListCoverage("unarchived", "host-1");
    const answer = listUnarchived(
      rig.store,
      [lookupRow("a", {})],
      unarchivedStamp("epoch-1", 1),
    );

    rig.store.getState().requestChatListCoverage("whole", "host-1");
    rig.store.getState().requestChatListCoverage("unarchived", "host-1");

    expect(await applyScoped(rig.store, answer)).toBe(false);
    expect(rig.store.getState().chats.allIds).toEqual([]);
  });

  it("applies an answer dispatched under the epoch the list is asked for now", async () => {
    rig.store.getState().requestChatListCoverage("unarchived", "host-1");
    const answer = listUnarchived(
      rig.store,
      [lookupRow("a", {})],
      unarchivedStamp("epoch-1", 1),
    );

    expect(await applyScoped(rig.store, answer)).toBe(true);
    expect(rig.store.getState().chats.byId.a).toBeDefined();
    expect(rig.store.getState().scopedChatListStamp).toEqual(answer.stamp);
  });

  it("is refused when the coverage changes while the worker holds it, and so is the answer queued behind it", async () => {
    rig.store.getState().requestChatListCoverage("unarchived", "host-1");
    const first = listUnarchived(
      rig.store,
      [lookupRow("a", {})],
      unarchivedStamp("epoch-1", 1),
    );
    const behind = listUnarchived(
      rig.store,
      [lookupRow("b", {})],
      unarchivedStamp("epoch-1", 2),
    );
    const held = Promise.withResolvers<void>();
    const release = rig.session.holdMainFramesFrom((message) => {
      const matches =
        isMainToWorkerFrame(message) &&
        message.frame === "call" &&
        message.call.kind === "chat-records/apply-scoped-snapshot";
      if (matches) held.resolve();
      return matches;
    });
    const applyingFirst = applyScoped(rig.store, first);
    await held.promise;
    const applyingBehind = applyScoped(rig.store, behind);

    rig.store.getState().requestChatListCoverage("whole", "host-1");
    release();

    expect(await applyingFirst).toBe(false);
    expect(await applyingBehind).toBe(false);
    expect(rig.store.getState().chats.byId.b).toBeUndefined();
    expect(rig.store.getState().scopedChatListStamp).toBeNull();
  });
});
