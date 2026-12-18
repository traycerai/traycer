/**
 * The chat record table's identity and watermark rules: a chat is
 * `(owner, origin host, id)`, a later copy of it outranks an earlier one by
 * its transfer watermark, and a removal ends only the copies at or below its
 * own. Driven against `createChatRecordTable`, which both the list answers and
 * the stream's deltas write.
 */
import { describe, expect, it } from "vitest";
import type {
  ChatRecordSummaryStreamV112,
  ChatRecordWatermark,
  CompatibleChatRecordSummary,
  ExternalThreadOrigin,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import { createChatRecordTable } from "../runtime/chat-record-table";
import { EMPTY_RECORD_STAND_INS } from "../types";

const EPIC_ID = "epic-watermark";
const OWNER = "user-a";
const CHAT = "chat-1";

type ListedRow = Omit<CompatibleChatRecordSummary, "originHostId"> &
  Pick<ChatRecordSummaryStreamV112, "publicId"> & {
    readonly originHostId: string;
    readonly ownerEpoch: ChatRecordWatermark | null;
  };

function row(overrides: Partial<ListedRow>): ListedRow {
  return {
    chatId: CHAT,
    ownerUserId: OWNER,
    originHostId: "host-A",
    title: "A chat",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    ownerEpoch: 0,
    ...overrides,
  };
}

function upsert(
  overrides: Partial<ChatRecordSummaryStreamV112>,
): ChatRecordDelta {
  const { docResident: _docResident, evicted: _evicted, ...stream } = row({});
  return {
    kind: "upsert",
    epicId: EPIC_ID,
    record: {
      ...stream,
      ownerEpoch: stream.ownerEpoch ?? 0,
      ...overrides,
    },
  };
}

function remove(
  originHostId: string,
  ownerEpoch: ChatRecordWatermark,
  reason: "deleted" | "revoked" | "moved",
): ChatRecordDelta {
  return {
    kind: "remove",
    epicId: EPIC_ID,
    chatId: CHAT,
    ownerUserId: OWNER,
    originHostId,
    ownerEpoch,
    reason,
  };
}

function freshTable(viewer: string | null) {
  return createChatRecordTable({
    getCurrentUserId: () => viewer,
    onBeforePublish: () => undefined,
    now: () => 0,
  });
}

describe("one chat id from two origins", () => {
  it("is two chats: removing one leaves the other, and the retraction names the host it ended on", () => {
    const table = freshTable(null);
    table.applyRecords(
      [
        row({ originHostId: "host-A", title: "On A" }),
        row({ originHostId: "host-B", title: "On B" }),
      ],
      null,
    );

    const afterA = table.applyDelta(remove("host-A", 0, "deleted"));
    expect(afterA?.chatRecords.byId[CHAT].hostId).toBe("host-B");
    expect(afterA?.chatRecords.byId[CHAT].title).toBe("On B");
    expect(afterA?.chatRetractions).toEqual({
      [CHAT]: { "host-A": { [OWNER]: "deleted" } },
    });

    const afterB = table.applyDelta(remove("host-B", 0, "revoked"));
    expect(afterB?.chatRecords.allIds).toEqual([]);
    expect(afterB?.chatRetractions).toEqual({
      [CHAT]: {
        "host-A": { [OWNER]: "deleted" },
        "host-B": { [OWNER]: "revoked" },
      },
    });
  });

  it("keeps each origin's own revision order: a stale upsert of one does not touch the other", () => {
    const table = freshTable(null);
    table.applyRecords(
      [
        row({ originHostId: "host-A", title: "A r5", revision: 5 }),
        row({
          originHostId: "host-B",
          title: "B r1",
          revision: 1,
          ownerEpoch: 1,
        }),
      ],
      null,
    );

    const renamed = table.applyDelta(
      upsert({
        originHostId: "host-B",
        title: "B r2",
        revision: 2,
        ownerEpoch: 1,
      }),
    );
    expect(renamed?.chatRecords.byId[CHAT].title).toBe("B r2");
    table.applyDelta(
      upsert({ originHostId: "host-A", title: "A stale", revision: 4 }),
    );

    const afterB = table.applyDelta(remove("host-B", 1, "deleted"));
    expect(afterB?.chatRecords.byId[CHAT].title).toBe("A r5");
  });
});

describe("a chat that moves away and back (A -> B -> A)", () => {
  it("ignores a removal of the first copy that arrives after the move back", () => {
    const table = freshTable(null);
    table.applyRecords([row({ originHostId: "host-A", ownerEpoch: 0 })], null);

    // A -> B: the new copy at epoch 1, then A's identity ends at epoch 1.
    table.applyDelta(upsert({ originHostId: "host-B", ownerEpoch: 1 }));
    const movedAway = table.applyDelta(remove("host-A", 1, "moved"));
    expect(movedAway?.chatRecords.byId[CHAT].hostId).toBe("host-B");
    // `moved` ends an identity, not the chat: no tab is told it is gone.
    expect(movedAway?.chatRetractions).toEqual({});

    // B -> A: the chat is back on A at epoch 2, which starts A's identity again.
    const movedBack = table.applyDelta(
      upsert({ originHostId: "host-A", ownerEpoch: 2 }),
    );
    expect(movedBack?.chatRecords.byId[CHAT].hostId).toBe("host-A");
    table.applyDelta(remove("host-B", 2, "moved"));

    // The removal of A's first copy, written at epoch 1, arrives late.
    expect(table.applyDelta(remove("host-A", 1, "moved"))).toBeNull();
    expect(table.current().byId[CHAT].hostId).toBe("host-A");
  });

  it("ignores a list answer that still carries the copy a removal ended", () => {
    const table = freshTable(null);
    table.applyRecords([row({ originHostId: "host-A", ownerEpoch: 0 })], null);
    table.applyDelta(upsert({ originHostId: "host-B", ownerEpoch: 1 }));
    table.applyDelta(remove("host-A", 1, "moved"));

    table.applyRecords(
      [
        row({ originHostId: "host-A", ownerEpoch: 0 }),
        row({ originHostId: "host-B", ownerEpoch: 1 }),
      ],
      null,
    );

    expect(table.current().byId[CHAT].hostId).toBe("host-B");
  });

  it("shows the higher watermark when a chat is held under both hosts", () => {
    const table = freshTable(null);
    table.applyRecords(
      [
        row({ originHostId: "host-A", ownerEpoch: 0, title: "old copy" }),
        row({ originHostId: "host-B", ownerEpoch: 3, title: "new copy" }),
      ],
      null,
    );

    expect(table.current().allIds).toEqual([CHAT]);
    expect(table.current().byId[CHAT].title).toBe("new copy");
  });

  it("replaces the held copy of one host by a higher watermark whatever the revision says", () => {
    const table = freshTable(null);
    table.applyRecords(
      [row({ originHostId: "host-A", ownerEpoch: 0, revision: 9 })],
      null,
    );

    const after = table.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 2,
        revision: 1,
        title: "back",
      }),
    );
    expect(after?.chatRecords.byId[CHAT].title).toBe("back");

    expect(
      table.applyDelta(
        upsert({ originHostId: "host-A", ownerEpoch: 1, revision: 50 }),
      ),
    ).toBeNull();
  });
});

describe("a chat deleted without having moved", () => {
  it("is removed when the row and the removal state the same epoch, whichever source served the row", () => {
    const table = freshTable(null);
    // Seen through the list, then updated through the stream.
    table.applyRecords([row({ ownerEpoch: 3, revision: 1 })], null);
    table.applyDelta(upsert({ ownerEpoch: 3, revision: 2, title: "renamed" }));

    const after = table.applyDelta(remove("host-A", 3, "deleted"));

    expect(after?.chatRecords.allIds).toEqual([]);
    expect(after?.chatRetractions).toEqual({
      [CHAT]: { "host-A": { [OWNER]: "deleted" } },
    });
    // The poll issued before the removal, landing after it.
    table.applyRecords([row({ ownerEpoch: 3, revision: 2 })], null);
    expect(table.current().allIds).toEqual([]);
  });
});

describe("a replica stored before watermarks (unstated)", () => {
  it("is removed by a stated removal", () => {
    const table = freshTable(null);
    table.applyRecords([row({ ownerEpoch: "unstated" })], null);

    const after = table.applyDelta(remove("host-A", 0, "deleted"));

    expect(after?.chatRecords.allIds).toEqual([]);
  });

  it("is not resurrected by an unstated row after a stated removal", () => {
    const table = freshTable(null);
    table.applyRecords([row({ ownerEpoch: 0 })], null);
    table.applyDelta(remove("host-A", 0, "deleted"));

    expect(table.applyDelta(upsert({ ownerEpoch: "unstated" }))).toBeNull();
    table.applyRecords([row({ ownerEpoch: "unstated" })], null);
    expect(table.current().allIds).toEqual([]);
  });

  it("is replaced by the stated row of the same revision, and survives an unstated removal", () => {
    const table = freshTable(null);
    table.applyRecords(
      [row({ ownerEpoch: "unstated", title: "unstated" })],
      null,
    );

    table.applyRecords([row({ ownerEpoch: 0, title: "stated" })], null);
    expect(table.current().byId[CHAT].title).toBe("stated");

    expect(
      table.applyDelta(remove("host-A", "unstated", "deleted")),
    ).toBeNull();
    expect(table.current().byId[CHAT].title).toBe("stated");
  });

  it("is removed by an unstated removal, which blocks unstated rows and lets a stated row appear", () => {
    const table = freshTable(null);
    table.applyRecords([row({ ownerEpoch: "unstated" })], null);

    const removed = table.applyDelta(remove("host-A", "unstated", "revoked"));
    expect(removed?.chatRecords.allIds).toEqual([]);
    expect(removed?.chatRetractions).toEqual({
      [CHAT]: { "host-A": { [OWNER]: "revoked" } },
    });

    expect(table.applyDelta(upsert({ ownerEpoch: "unstated" }))).toBeNull();
    expect(
      table.applyRecords([row({ ownerEpoch: "unstated" })], null),
    ).toBeNull();

    const stated = table.applyRecords(
      [row({ ownerEpoch: 0, title: "stated" })],
      null,
    );
    expect(stated?.chatRecords.byId[CHAT].title).toBe("stated");
    expect(stated?.chatRetractions).toEqual({});
  });
});

describe("a list row that states no watermark (a host older than this app)", () => {
  it("records nothing, whether it arrives in an answer or a confirmed write", () => {
    const table = freshTable(null);

    expect(table.applyRecords([row({ ownerEpoch: null })], null)).toBeNull();
    expect(table.current().allIds).toEqual([]);
    expect(
      table.applyConfirmedMutation({
        kind: "upsert",
        record: row({ ownerEpoch: null }),
      }),
    ).toBeNull();
    expect(table.current().allIds).toEqual([]);
  });
});

describe("rows carried across a session replacement", () => {
  it("keep the host they were shown on, with an unknown home", () => {
    const earlier = freshTable(OWNER);
    earlier.applyRecords(
      [row({ originHostId: "host-B", ownerEpoch: 1 })],
      null,
    );
    const later = freshTable(OWNER);

    const carried = later.carryProvisionalRows(
      earlier.current(),
      EMPTY_RECORD_STAND_INS,
    );

    expect(carried?.chatRecords.byId[CHAT].hostId).toBe("host-B");
    expect(carried?.chatRecords.byId[CHAT].docResident).toBeNull();
  });
  it("retires a carried provisional row only when its own source host arrives", () => {
    const earlier = freshTable(OWNER);
    earlier.applyRecords(
      [row({ originHostId: "host-A", ownerEpoch: 0, title: "On A" })],
      null,
    );
    const later = freshTable(OWNER);
    later.carryProvisionalRows(earlier.current(), EMPTY_RECORD_STAND_INS);

    // A collaborator's non-visible same-id upsert on host-B must not retire A's stand-in.
    later.applyDelta(
      upsert({
        ownerUserId: "user-other",
        originHostId: "host-B",
        origin: "foreign",
        visibility: "private",
        ownerEpoch: 0,
      }),
    );
    expect(later.current().byId[CHAT]?.hostId).toBe("host-A");
    expect(later.standIns().provisionalChatSourceHosts[CHAT]).toBe("host-A");

    // Once host-A's own row arrives, the stand-in retires.
    later.applyDelta(
      upsert({ originHostId: "host-A", ownerEpoch: 0, title: "Live A" }),
    );
    expect(later.current().byId[CHAT]?.title).toBe("Live A");
    expect(later.standIns().provisionalChatSourceHosts[CHAT]).toBeUndefined();
  });
});

describe("a higher-epoch upsert does not inherit the prior copy's home or external link", () => {
  it("clears docResident to null and bumps deltaIncompleteSeq when replacing a retained prior epoch", () => {
    const table = freshTable(OWNER);
    table.applyRecords(
      [row({ originHostId: "host-A", ownerEpoch: 0, docResident: false })],
      null,
    );
    const incompleteBefore = table.deltaIncompleteSeq();

    // Same-epoch delta carries docResident forward without marking incomplete.
    table.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 0,
        revision: 2,
        title: "r2",
      }),
    );
    expect(table.current().byId[CHAT].docResident).toBe(false);
    expect(table.deltaIncompleteSeq()).toBe(incompleteBefore);

    // Higher-epoch delta does not inherit A/0's home and marks the delta incomplete.
    table.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 2,
        revision: 1,
        title: "epoch-2",
      }),
    );
    expect(table.current().byId[CHAT].docResident).toBeNull();
    expect(table.deltaIncompleteSeq()).toBe(incompleteBefore + 1);
  });

  it("does not fill a fenced older-epoch snapshot's external link onto a newer-epoch row, while still filling a same-epoch answer", () => {
    const table = freshTable(OWNER);
    const issuedBefore = table.ingestSeq();
    const externalLink: ExternalThreadOrigin = {
      provider: "slack",
      conversationId: "conv-1",
      title: "Slack thread",
      url: "https://slack.example/thread/1",
    };

    table.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 2,
        revision: 1,
        parentChatId: "bot-1",
        threadOf: "bot-1",
        chatKind: "thread",
      }),
    );

    // Fenced snapshot from before A/2 landed carries A/1 with external metadata at revision 1.
    table.applyRecords(
      [
        row({
          originHostId: "host-A",
          ownerEpoch: 1,
          revision: 1,
          parentChatId: "bot-1",
          threadOf: "bot-1",
          chatKind: "thread",
          external: externalLink,
        }),
      ],
      issuedBefore,
    );

    expect(table.current().byId[CHAT].external).toBeUndefined();

    // Control: on a fresh table at the same epoch, the identical fenced snapshot fills external.
    const sameEpochTable = freshTable(OWNER);
    const sameEpochIssuedBefore = sameEpochTable.ingestSeq();
    sameEpochTable.applyDelta(
      upsert({
        originHostId: "host-A",
        ownerEpoch: 2,
        revision: 1,
        parentChatId: "bot-1",
        threadOf: "bot-1",
        chatKind: "thread",
      }),
    );
    sameEpochTable.applyRecords(
      [
        row({
          originHostId: "host-A",
          ownerEpoch: 2,
          revision: 1,
          parentChatId: "bot-1",
          threadOf: "bot-1",
          chatKind: "thread",
          external: externalLink,
        }),
      ],
      sameEpochIssuedBefore,
    );
    expect(sameEpochTable.current().byId[CHAT].external).toEqual(externalLink);
  });
});

describe("a recency patch while a chat is held under two hosts", () => {
  it("lands on neither copy, and bumps snapshotIncompleteSeq so the next read is a snapshot", () => {
    const table = freshTable(null);
    table.applyRecords(
      [
        row({ originHostId: "host-A", ownerEpoch: 0, updatedAt: 2 }),
        row({ originHostId: "host-B", ownerEpoch: 1, updatedAt: 2 }),
      ],
      null,
    );
    const incompleteBefore = table.snapshotIncompleteSeq();

    const touched = table.applyTouches([
      { id: CHAT, ownerUserId: OWNER, updatedAt: 99, revision: 5 },
    ]);

    expect(touched).toBeNull();
    expect(table.current().byId[CHAT].updatedAt).toBe(2);
    expect(table.snapshotIncompleteSeq()).toBe(incompleteBefore + 1);
  });
});
