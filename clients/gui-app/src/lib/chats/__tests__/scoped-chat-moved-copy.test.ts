/**
 * The record table's half of a chat that moved to another computer, through the
 * real store: what the task shows, and what goes with the older copy. The
 * references' half is `stores/epics/open-epic/__tests__/chat-record-refs-moved-chat.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOOKUP_VIEWER,
  lookupRow,
  type ChatLookupRow,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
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
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { publishedChatOwner } from "@/lib/chats/published-chat-owner";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const plan = actual.createHostRpcTierPlan(
      (
        await import("@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures")
      ).poolEntry,
    );
    return { ...actual, readProcessHostRpcTierPlan: () => plan };
  },
);

const EPIC = "epic-moved-copy";
const WATERMARK_ON_B = 2;
const ON_A = lookupRow("a", {
  title: "on A",
  ownerEpoch: 1,
  revision: 5,
  updatedAt: 9,
});
const ON_B = lookupRow("a", {
  title: "on B",
  originHostId: "host-2",
  ownerEpoch: WATERMARK_ON_B,
  revision: 5,
  updatedAt: 9,
});
const OLDER_ON_A = lookupRow("a", { title: "older on A", ownerEpoch: 0 });
const UNRELATED = lookupRow("other", {});

let rig: ScopedRig;

beforeEach(() => {
  rig = openScopedRig(EPIC);
  // A read by id stays out, so that only the list decides each case.
  rig.host.answer = () => new Promise(() => undefined);
});

afterEach(() => {
  rig.dispose();
});

async function list(rows: readonly ChatLookupRow[]): Promise<void> {
  expect(
    await applyScoped(rig.store, listUnarchived(rig.store, rows, null)),
  ).toBe(true);
}

function shownTitle(): string | undefined {
  const { byId } = rig.store.getState().chats;
  return Object.hasOwn(byId, "a") ? byId.a.title : undefined;
}

/** Takes B's copy away, which shows whether A's is still held behind it. */
function removeCopyOnB(): void {
  applyStreamFrame(rig.store, {
    kind: "remove",
    epicId: EPIC,
    chatId: "a",
    ownerUserId: LOOKUP_VIEWER,
    originHostId: "host-2",
    ownerEpoch: WATERMARK_ON_B,
    reason: "deleted",
  });
}

describe("what the task shows of a chat that moved, after a partial list", () => {
  it.each([
    { names: "the later copy on B", row: ON_B },
    {
      names: "B's later copy with a lower revision and an older update",
      row: { ...ON_B, revision: 1, updatedAt: 3 },
    },
  ])("naming $names, holds B's copy and no longer A's", async ({ row }) => {
    await list([ON_A]);

    await list([row]);

    expect(shownTitle()).toBe("on B");
    removeCopyOnB();
    expect(shownTitle()).toBeUndefined();
  });

  it.each([
    { names: "only A's copy again", rows: [ON_A] },
    { names: "neither copy", rows: [UNRELATED] },
    {
      names: "another owner's chat under the same ID",
      rows: [{ ...ON_B, ownerUserId: "user-b", origin: "foreign" as const }],
    },
  ])("naming $names, keeps A's copy", async ({ rows }) => {
    await list([ON_A]);

    await list(rows);

    expect(shownTitle()).toBe("on A");
  });

  it("naming an older copy while the later one is held, still shows the later one", async () => {
    await list([ON_B]);

    await list([OLDER_ON_A]);

    expect(shownTitle()).toBe("on B");
  });
});

const HEAD = {
  headSha256: "a".repeat(64),
  throughRecordSeq: 3,
  publishedAt: 1_000,
};
const STARTED = {
  starterUserId: LOOKUP_VIEWER,
  initialPermissionMode: "full_access",
} as const;
const KEY_A = chatRecordKey(LOOKUP_VIEWER, "host-1", "a");

/** The consumer's answer for the chat on A, with A's computer serving the list. */
function publishedOwnerOnA(): string | null {
  return publishedChatOwner(rig.store.getState(), "host-1", {
    chatId: "a",
    hostId: "host-1",
    userId: LOOKUP_VIEWER,
  });
}

function heldWithA() {
  const state = rig.store.getState();
  return {
    head: Object.hasOwn(state.chatRecordHeads, KEY_A),
    starter: Object.hasOwn(state.chatRecordStarters, KEY_A),
    permissionMode: Object.hasOwn(
      state.chatRecordInitialPermissionModes,
      KEY_A,
    ),
    evicted: state.evictedChatIds.has("a"),
  };
}

describe("what goes with the older copy", () => {
  // Either fact alone makes the chat on A a published one.
  it.each([
    { facts: "a published head", head: HEAD, evicted: false },
    { facts: "an eviction", head: null, evicted: true },
    { facts: "a published head and an eviction", head: HEAD, evicted: true },
  ])(
    "takes A's starter, permission mode and $facts when the list names B's later copy",
    async ({ head, evicted }) => {
      await list([{ ...ON_A, ...STARTED, head, evicted }]);
      expect(heldWithA()).toEqual({
        head: head !== null,
        starter: true,
        permissionMode: true,
        evicted,
      });
      expect(publishedOwnerOnA()).toBe(LOOKUP_VIEWER);

      await list([ON_B]);

      expect(heldWithA()).toEqual({
        head: false,
        starter: false,
        permissionMode: false,
        evicted: false,
      });
      expect(publishedOwnerOnA()).toBeNull();
    },
  );

  it("keeps all four when the list names neither copy", async () => {
    await list([{ ...ON_A, ...STARTED, head: HEAD, evicted: true }]);

    await list([UNRELATED]);

    expect(heldWithA()).toEqual({
      head: true,
      starter: true,
      permissionMode: true,
      evicted: true,
    });
    expect(publishedOwnerOnA()).toBe(LOOKUP_VIEWER);
  });
});

/** The two ways a copy of a chat reaches the store: a partial list, and a read by id. */
const ARRIVALS = [
  { way: "a partial list", arrive: list },
  {
    way: "a read by id",
    arrive: (rows: readonly ChatLookupRow[]): Promise<void> => {
      const state = rig.store.getState();
      state.applyLookedUpChatRows(
        rows,
        LOOKUP_VIEWER,
        state.peekChatIngestSeq(),
      );
      return Promise.resolve();
    },
  },
];

describe.each(ARRIVALS)(
  "A's copy arriving by $way while B's is held",
  ({ arrive }) => {
    const published = { ...STARTED, head: HEAD, evicted: true };

    it("is refused with its head, starter, permission mode and eviction when it is older", async () => {
      await list([ON_B]);

      await arrive([{ ...OLDER_ON_A, ...published }]);

      expect(heldWithA()).toEqual({
        head: false,
        starter: false,
        permissionMode: false,
        evicted: false,
      });
      expect(publishedOwnerOnA()).toBeNull();
    });

    it("is taken in beside B's when their watermarks are equal", async () => {
      await list([ON_B]);

      await arrive([{ ...ON_A, ownerEpoch: ON_B.ownerEpoch, ...published }]);

      expect(Object.keys(rig.store.getState().chatRecordRefs.byKey)).toEqual(
        expect.arrayContaining([
          KEY_A,
          chatRecordKey(LOOKUP_VIEWER, "host-2", "a"),
        ]),
      );
      expect(heldWithA()).toEqual({
        head: true,
        starter: true,
        permissionMode: true,
        evicted: true,
      });
      expect(publishedOwnerOnA()).toBe(LOOKUP_VIEWER);
    });
  },
);

describe("a later copy the task does not take from a partial list", () => {
  const KEY_B = chatRecordKey(LOOKUP_VIEWER, "host-2", "a");

  function refKeys(): string[] {
    return Object.keys(rig.store.getState().chatRecordRefs.byKey).sort();
  }

  /** Holds A with a head, then lands a list naming B that was asked for before B's removal. */
  async function listAcrossRemovalOfB(removedAt: number): Promise<void> {
    await list([{ ...ON_A, head: HEAD }]);
    const facts = dispatchFactsOf(rig.store);
    applyStreamFrame(rig.store, {
      kind: "remove",
      epicId: EPIC,
      chatId: "a",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-2",
      ownerEpoch: removedAt,
      reason: "moved",
    });
    await applyScoped(
      rig.store,
      scopedSnapshot(rig.store, facts, [ON_B], null),
    );
  }

  it("keeps A's row, reference and head when B's copy was removed at that watermark", async () => {
    await listAcrossRemovalOfB(WATERMARK_ON_B);

    expect(shownTitle()).toBe("on A");
    expect(refKeys()).toEqual([KEY_A]);
    expect(publishedOwnerOnA()).toBe(LOOKUP_VIEWER);
  });

  it("takes B's copy and drops A's when B was removed below that watermark", async () => {
    await listAcrossRemovalOfB(WATERMARK_ON_B - 1);

    expect(shownTitle()).toBe("on B");
    expect(refKeys()).toEqual([KEY_B]);
    expect(publishedOwnerOnA()).toBeNull();
    removeCopyOnB();
    expect(shownTitle()).toBeUndefined();
  });

  it("keeps A's copy when the list states B's at an older revision than the one held", async () => {
    await list([ON_A]);
    applyStreamFrame(rig.store, {
      kind: "upsert",
      epicId: EPIC,
      record: ON_B,
    });

    await list([{ ...ON_B, title: "older on B", revision: ON_B.revision - 1 }]);

    expect(shownTitle()).toBe("on B");
    expect(refKeys()).toEqual([KEY_A, KEY_B]);
    removeCopyOnB();
    expect(shownTitle()).toBe("on A");
  });
});

describe.each(ARRIVALS)("copies arriving by $way", ({ arrive }) => {
  function refKeys(): string[] {
    return Object.keys(rig.store.getState().chatRecordRefs.byKey);
  }

  /** The stream says B's copy moved on, at B's own watermark. */
  function moveCopyOnBAway(): void {
    applyStreamFrame(rig.store, {
      kind: "remove",
      epicId: EPIC,
      chatId: "a",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-2",
      ownerEpoch: WATERMARK_ON_B,
      reason: "moved",
    });
  }

  it("never bring back A's copy, older than the B held when it arrived", async () => {
    await list([ON_B]);

    await arrive([ON_A]);
    expect(shownTitle()).toBe("on B");
    moveCopyOnBAway();

    expect(shownTitle()).toBeUndefined();
    expect(refKeys()).toEqual([]);
  });

  it("never bring back A's copy, once a later one on B has arrived", async () => {
    await list([ON_A]);

    await arrive([ON_B]);
    expect(shownTitle()).toBe("on B");
    moveCopyOnBAway();

    expect(shownTitle()).toBeUndefined();
    expect(refKeys()).toEqual([]);
  });

  it("show A's copy of an equal watermark once B's is gone", async () => {
    await list([ON_B]);

    await arrive([{ ...ON_A, ownerEpoch: WATERMARK_ON_B }]);
    expect(refKeys()).toContain(KEY_A);
    moveCopyOnBAway();

    expect(shownTitle()).toBe("on A");
    expect(refKeys()).toEqual([KEY_A]);
  });
});

describe("a list from a new authority, for another owner's chat", () => {
  const OWNER = "user-b";
  const KEY = chatRecordKey(OWNER, "host-1", "a");
  const FIRST = lookupRow("a", {
    title: "first authority",
    ownerUserId: OWNER,
    ownerEpoch: 2,
    head: HEAD,
    starterUserId: OWNER,
    initialPermissionMode: "full_access",
    evicted: true,
  });

  /** A list of `epoch`, answering with `row`. */
  async function listOf(epoch: string, row: ChatLookupRow): Promise<void> {
    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [row], unarchivedStamp(epoch, 1)),
    );
  }

  function revoke(): void {
    applyStreamFrame(rig.store, {
      kind: "remove",
      epicId: EPIC,
      chatId: "a",
      ownerUserId: OWNER,
      originHostId: "host-1",
      ownerEpoch: 2,
      reason: "revoked",
    });
  }

  /** Everything the store holds of the chat. */
  function held() {
    const state = rig.store.getState();
    return {
      title: shownTitle(),
      reference: Object.hasOwn(state.chatRecordRefs.byKey, KEY),
      head: Object.hasOwn(state.chatRecordHeads, KEY)
        ? state.chatRecordHeads[KEY]
        : null,
      starter: Object.hasOwn(state.chatRecordStarters, KEY)
        ? state.chatRecordStarters[KEY]
        : null,
      permissionMode: Object.hasOwn(state.chatRecordInitialPermissionModes, KEY)
        ? state.chatRecordInitialPermissionModes[KEY]
        : null,
      evicted: state.evictedChatIds.has("a"),
    };
  }

  const ALL_OF_FIRST = {
    title: "first authority",
    reference: true,
    head: HEAD,
    starter: OWNER,
    permissionMode: "full_access",
    evicted: true,
  };
  const NOTHING = {
    title: undefined,
    reference: false,
    head: null,
    starter: null,
    permissionMode: null,
    evicted: false,
  };

  it("brings back the row and all its metadata after a revocation at its watermark", async () => {
    await listOf("epoch-1", FIRST);
    expect(held()).toEqual(ALL_OF_FIRST);
    revoke();

    await listOf("epoch-2", FIRST);

    expect(held()).toEqual(ALL_OF_FIRST);
  });

  it("states its own metadata over a higher watermark of the old authority", async () => {
    await listOf("epoch-1", { ...FIRST, ownerEpoch: 5, evicted: false });
    const head = { ...HEAD, headSha256: "b".repeat(64), publishedAt: 500 };

    await listOf("epoch-2", { ...FIRST, head, starterUserId: "user-c" });

    expect(held()).toEqual({ ...ALL_OF_FIRST, head, starter: "user-c" });
  });

  it("leaves the chat removed when the revocation arrives while the list is applied", async () => {
    await listOf("epoch-1", FIRST);
    const answer = listUnarchived(
      rig.store,
      [FIRST],
      unarchivedStamp("epoch-2", 1),
    );
    const atWorker = Promise.withResolvers<void>();
    const release = rig.session.holdMainFramesFrom((message) => {
      const matches =
        isMainToWorkerFrame(message) &&
        message.frame === "call" &&
        message.call.kind === "chat-records/apply-scoped-snapshot";
      if (matches) atWorker.resolve();
      return matches;
    });
    const applying = applyScoped(rig.store, answer);
    await atWorker.promise;

    revoke();
    release();
    await applying;

    expect(held()).toEqual(NOTHING);
  });

  it("shows nothing of a chat the person deleted", async () => {
    await listOf("epoch-1", FIRST);
    rig.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: OWNER,
      originHostId: "host-1",
      chatId: "a",
    });

    await listOf("epoch-2", FIRST);

    expect(held()).toEqual(NOTHING);
  });

  it("keeps the revoked row refused while the authority is the same", async () => {
    await listOf("epoch-1", FIRST);
    revoke();

    await applyScoped(
      rig.store,
      listUnarchived(rig.store, [FIRST], unarchivedStamp("epoch-1", 2)),
    );

    expect(held()).toEqual(NOTHING);
  });
});

/** Holds the first `call` to the worker, and every frame after it, until released. */
function holdWorkerCall(
  call:
    | "chat-records/apply-scoped-snapshot"
    | "chat-records/settle-scoped-refresh",
): { readonly held: Promise<void>; readonly release: () => void } {
  const held = Promise.withResolvers<void>();
  const release = rig.session.holdMainFramesFrom((message) => {
    const matches =
      isMainToWorkerFrame(message) &&
      message.frame === "call" &&
      message.call.kind === call;
    if (matches) held.resolve();
    return matches;
  });
  return { held: held.promise, release };
}

/** The title each reference to the chat states, by the computer of its copy. */
function referencedTitles(): Record<string, string> {
  return Object.fromEntries(
    Object.values(rig.store.getState().chatRecordRefs.byKey)
      .filter((ref) => ref.chatId === "a")
      .map((ref) => [ref.hostId, ref.title]),
  );
}

describe("a later copy taken away while the worker's answer is on its way", () => {
  it("leaves nothing of either copy when the person deletes it as a partial list naming it is applied", async () => {
    await list([{ ...ON_A, ...STARTED, head: HEAD, evicted: true }]);
    const { held, release } = holdWorkerCall(
      "chat-records/apply-scoped-snapshot",
    );
    const applying = applyScoped(
      rig.store,
      listUnarchived(rig.store, [ON_B], null),
    );
    await held;

    rig.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-2",
      chatId: "a",
    });
    release();
    expect(await applying).toBe(true);

    expect(shownTitle()).toBeUndefined();
    expect(referencedTitles()).toEqual({});
    expect(heldWithA()).toEqual({
      head: false,
      starter: false,
      permissionMode: false,
      evicted: false,
    });
  });
});

const KEY_ON_B = chatRecordKey(LOOKUP_VIEWER, "host-2", "a");
const HELD_ON_A = { ...ON_A, ownerEpoch: 2 };
const FOUND_ON_B = { ...ON_B, ownerEpoch: 3 };

function removeCopy(hostId: string, ownerEpoch: number): void {
  applyStreamFrame(rig.store, {
    kind: "remove",
    epicId: EPIC,
    chatId: "a",
    ownerUserId: LOOKUP_VIEWER,
    originHostId: hostId,
    ownerEpoch,
    reason: "moved",
  });
}

/** The stream's newer row of `row`'s copy, at `ownerEpoch`. */
function upsertCopy(
  row: ChatLookupRow,
  title: string,
  ownerEpoch: number,
): void {
  applyStreamFrame(rig.store, {
    kind: "upsert",
    epicId: EPIC,
    record: { ...row, title, ownerEpoch, revision: row.revision + 1 },
  });
}

function deleteCopyOnB(): void {
  rig.store.getState().applyConfirmedChatMutation({
    kind: "remove",
    ownerUserId: LOOKUP_VIEWER,
    originHostId: "host-2",
    chatId: "a",
  });
}

describe("what arrives while the worker settles a read that found the chat moved", () => {
  it.each([
    {
      what: "nothing",
      arrive: (): void => undefined,
      expected: { "host-2": "on B" },
    },
    {
      what: "B's removal at its watermark",
      arrive: (): void => removeCopy("host-2", 3),
      expected: {},
    },
    {
      what: "a late removal of B",
      arrive: (): void => removeCopy("host-2", 1),
      expected: { "host-2": "on B" },
    },
    {
      what: "B's own row at its watermark",
      arrive: (): void => upsertCopy(FOUND_ON_B, "streamed on B", 3),
      expected: { "host-2": "streamed on B" },
    },
    {
      what: "a late row of B",
      arrive: (): void => upsertCopy(FOUND_ON_B, "streamed on B", 1),
      expected: { "host-2": "on B" },
    },
    {
      what: "A's removal",
      arrive: (): void => removeCopy("host-1", 2),
      expected: { "host-2": "on B" },
    },
    {
      what: "A's own row",
      arrive: (): void => upsertCopy(HELD_ON_A, "streamed on A", 2),
      expected: { "host-1": "streamed on A", "host-2": "on B" },
    },
    {
      what: "the person's delete of B",
      arrive: deleteCopyOnB,
      expected: {},
    },
    {
      what: "B's own row and then the person's delete of B",
      arrive: (): void => {
        upsertCopy(FOUND_ON_B, "streamed on B", 3);
        deleteCopyOnB();
      },
      expected: {},
    },
  ])(
    "leaves the references and what the task shows agreeing after $what",
    async ({ arrive, expected }) => {
      await list([HELD_ON_A]);
      rig.host.answer = () => ({
        kind: "rows",
        chats: [FOUND_ON_B],
        absent: [],
        notChat: [],
      });
      const { held, release } = holdWorkerCall(
        "chat-records/settle-scoped-refresh",
      );
      await list([UNRELATED]);
      await held;

      arrive();
      release();

      await expect.poll(referencedTitles).toEqual(expected);
      const { byId } = rig.store.getState().chats;
      if (
        Object.hasOwn(expected, "host-1") ||
        Object.hasOwn(expected, "host-2")
      ) {
        expect(
          Object.keys(rig.store.getState().chatRecordRefs.byKey),
        ).toContain(
          chatRecordKey(byId.a.userId ?? "", byId.a.hostId ?? "", "a"),
        );
        expect(Object.entries(expected)).toContainEqual([
          byId.a.hostId,
          byId.a.title,
        ]);
      } else {
        expect(shownTitle()).toBeUndefined();
      }
    },
  );
});

describe("the person's delete of a chat a list holds", () => {
  it.each([
    { list: "a partial list", coverage: "unarchived" as const, stays: false },
    { list: "the whole list", coverage: "whole" as const, stays: true },
  ])("on $list", async ({ coverage, stays }) => {
    await list([{ ...ON_B, head: HEAD }]);
    rig.store.setState({
      requestedChatListCoverage: coverage,
      chatListCoverage: coverage,
    });

    deleteCopyOnB();

    expect(referencedTitles()).toEqual(stays ? { "host-2": "on B" } : {});
    if (!stays) {
      expect(rig.store.getState().chatRecordHeads[KEY_ON_B]).toBeUndefined();
    }
  });
});

describe("a list from a new authority with a removal behind it", () => {
  /**
   * Holds B at watermark 5 under the first authority, then lands a list of the
   * next that names it at 2, with `arrive` coming while the worker's reply is
   * out.
   */
  async function replaceAcross(arrive: () => void): Promise<void> {
    await applyScoped(
      rig.store,
      listUnarchived(
        rig.store,
        [{ ...ON_B, ownerEpoch: 5, head: HEAD }],
        unarchivedStamp("epoch-1", 1),
      ),
    );
    const answer = listUnarchived(
      rig.store,
      [{ ...ON_B, ownerEpoch: 2, head: HEAD }],
      unarchivedStamp("epoch-2", 1),
    );
    const { held, release } = holdWorkerCall(
      "chat-records/apply-scoped-snapshot",
    );
    const applying = applyScoped(rig.store, answer);
    await held;

    arrive();
    release();
    expect(await applying).toBe(true);
  }

  function headOnB() {
    const { chatRecordHeads } = rig.store.getState();
    return Object.hasOwn(chatRecordHeads, KEY_ON_B)
      ? chatRecordHeads[KEY_ON_B]
      : null;
  }

  it("leaves nothing of B after its removal", async () => {
    await replaceAcross(() => removeCopy("host-2", 3));

    expect(shownTitle()).toBeUndefined();
    expect(referencedTitles()).toEqual({});
    expect(headOnB()).toBeNull();
  });

  it("keeps the stream's title, reference and head after B's own row", async () => {
    const head = { ...HEAD, headSha256: "b".repeat(64), publishedAt: 2_000 };

    await replaceAcross(() =>
      upsertCopy({ ...ON_B, head }, "streamed on B", 3),
    );

    expect(shownTitle()).toBe("streamed on B");
    expect(referencedTitles()).toEqual({ "host-2": "streamed on B" });
    expect(headOnB()).toEqual(head);
  });
});
