import { describe, expect, it } from "vitest";
import { CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR } from "@traycer/protocol/host/epic/chat-records";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { row, stamp } from "./chat-record-row-fixture";

const listLine = hostRpcRegistry["epic.listChatRecords"][1];
const listV116 = listLine.versions[16].contract;
const listV117 = listLine.versions[17].contract;
const listV118 = listLine.versions[18];
const requestSchema = listV118.contract.requestSchema;
const responseSchema = listV118.contract.responseSchema;

const streamVersions =
  hostStreamRpcRegistry["host.chatRecords.subscribe"][1].versions;
const streamV115 = streamVersions[15].contract.serverFrameSchema;
const streamV116 = streamVersions[16].contract.serverFrameSchema;

const wholeRead = { epicId: "epic-1", hasDocReplica: true } as const;

const withoutAgents = {
  ...wholeRead,
  knownRevision: null,
  select: { kind: "without-agents" },
} as const;

const idsRead = {
  ...wholeRead,
  knownRevision: null,
  select: { kind: "ids", ids: ["chat-1"] },
} as const;

const snapshot = {
  kind: "snapshot",
  listStamp: stamp,
  chats: [row],
  publicationRedirectRevision: null,
} as const;

const unchanged = {
  kind: "unchanged",
  listStamp: stamp,
  touched: [],
  publicationRedirectRevision: null,
} as const;

const emptyRows = {
  kind: "rows",
  chats: [],
  absent: [],
  notChat: [],
  undecided: [],
} as const;

const listRevision = { epoch: "epoch-1", revision: 3 } as const;
const withoutAgentsRevision = { epoch: "epoch-2", revision: 9 } as const;

// `docResident` is a field of the list row alone.
const { docResident: _docResident, ...streamRow } = row;

const upsert = {
  kind: "upsert",
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: row.chatId,
  revision: row.revision,
  listRevision,
  listRevisionWithoutAgents: withoutAgentsRevision,
  record: streamRow,
} as const;

const remove = {
  kind: "remove",
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: row.chatId,
  ownerUserId: "user-1",
  originHostId: "host-1",
  ownerEpoch: 1,
  listRevision,
  listRevisionWithoutAgents: withoutAgentsRevision,
  reason: "deleted",
} as const;

function without(value: object, key: string): object {
  return Object.fromEntries(
    Object.entries(value).filter(([name]) => name !== key),
  );
}

describe("the epic.listChatRecords@1.18 request", () => {
  it("is the minor that serves the list without agents", () => {
    expect(listV118.contract.schemaVersion).toEqual({
      major: 1,
      minor: CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR,
    });
    expect(CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR).toBe(18);
  });

  it.each([
    ["a stamp", stamp],
    ["no stamp", null],
  ])("takes without-agents with %s", (_label, knownRevision) => {
    const request = { ...withoutAgents, knownRevision };
    expect(requestSchema.parse(request)).toStrictEqual(request);
  });

  it("still takes the whole read, with its stamp", () => {
    const request = { ...wholeRead, knownRevision: stamp };
    expect(requestSchema.parse(request)).toStrictEqual(request);
  });

  it("still takes ids, and still without a stamp", () => {
    expect(requestSchema.parse(idsRead)).toStrictEqual(idsRead);
    expect(
      requestSchema.safeParse({ ...idsRead, knownRevision: stamp }).success,
    ).toBe(false);
  });
});

describe("the epic.listChatRecords@1.18 answer", () => {
  it.each([snapshot, unchanged])(
    "takes a $kind with appliedSelect, without it, and with no other value",
    (answer) => {
      const applied = { ...answer, appliedSelect: "without-agents" };
      expect(responseSchema.parse(applied)).toStrictEqual(applied);
      expect(responseSchema.parse(answer)).toStrictEqual(answer);
      expect(
        responseSchema.safeParse({ ...answer, appliedSelect: "ids" }).success,
      ).toBe(false);
    },
  );

  it("takes a rows answer, and refuses one that names an id twice", () => {
    const rows = { ...emptyRows, chats: [row] };
    expect(responseSchema.parse(rows)).toStrictEqual(rows);
    expect(
      responseSchema.safeParse({ ...rows, absent: [row.chatId] }).success,
    ).toBe(false);
  });
});

describe("the list without agents with an older peer", () => {
  it("is refused by the 1.17 request schema", () => {
    expect(listV117.requestSchema.safeParse(withoutAgents).success).toBe(false);
  });

  it("leaves the whole read, stamp and all, through the 1.16 schema", () => {
    expect(
      listV116.requestSchema.parse({
        ...withoutAgents,
        knownRevision: stamp,
      }),
    ).toStrictEqual({ ...wholeRead, knownRevision: stamp });
  });

  it("upgrades a 1.17 request unchanged", () => {
    expect(
      listV118.upgradeFromPreviousVersion.upgradeRequest(
        listV117.requestSchema.parse(idsRead),
      ),
    ).toStrictEqual(idsRead);
  });

  it.each([snapshot, unchanged, emptyRows])(
    "upgrades a 1.17 $kind answer unchanged, with no appliedSelect",
    (answer) => {
      const previous = listV117.responseSchema.parse(answer);
      expect(
        responseSchema.parse(
          listV118.upgradeFromPreviousVersion.upgradeResponse(previous),
        ),
      ).toStrictEqual(answer);
    },
  );

  it.each([snapshot, unchanged])(
    "has appliedSelect stripped from a $kind by the 1.17 schema",
    (answer) => {
      expect(
        listV117.responseSchema.parse({
          ...answer,
          appliedSelect: "without-agents",
        }),
      ).toStrictEqual(answer);
    },
  );
});

describe("host.chatRecords.subscribe@1.16", () => {
  it.each([upsert, remove, { kind: "pong", hasBinaryPayload: false }])(
    "takes the $kind frame whole",
    (frame) => {
      expect(streamV116.parse(frame)).toStrictEqual(frame);
    },
  );

  it.each([upsert, remove])(
    "requires listRevisionWithoutAgents on $kind",
    (frame) => {
      expect(
        streamV116.safeParse(without(frame, "listRevisionWithoutAgents"))
          .success,
      ).toBe(false);
    },
  );

  it("requires evicted on the upsert's row", () => {
    expect(
      streamV116.safeParse({ ...upsert, record: without(streamRow, "evicted") })
        .success,
    ).toBe(false);
  });

  it.each([
    ["chatId", { chatId: "chat-2" }],
    ["revision", { revision: row.revision + 1 }],
  ])("refuses an upsert whose %s differs from its row's", (_key, envelope) => {
    expect(streamV116.safeParse({ ...upsert, ...envelope }).success).toBe(
      false,
    );
  });

  it("has both new keys stripped by a 1.15 reader", () => {
    const parsed = streamV115.parse(upsert);
    if (parsed.kind !== "upsert") throw new Error("expected upsert");
    expect(parsed).not.toHaveProperty("listRevisionWithoutAgents");
    expect(parsed.record).not.toHaveProperty("evicted");
    expect(streamV115.parse(remove)).not.toHaveProperty(
      "listRevisionWithoutAgents",
    );
  });
});

describe("the epic.listChatRecords@1.19 unarchived selection", () => {
  const selected = {
    ...wholeRead,
    knownRevision: stamp,
    select: { kind: "unarchived" },
  } as const;
  const contract = listLine.versions[19].contract;

  it("accepts the new select while 1.18 rejects it", () => {
    expect(contract.requestSchema.parse(selected)).toEqual(selected);
    expect(requestSchema.safeParse(selected).success).toBe(false);
    expect(contract.requestSchema.parse(withoutAgents)).toEqual(withoutAgents);
    expect(contract.requestSchema.parse(idsRead)).toEqual(idsRead);
  });

  it("requires a stamp and unarchived rows on the new selection alone", () => {
    const answer = {
      ...snapshot,
      appliedSelect: "unarchived",
      chats: [{ ...row, chatKind: "agent" }],
    };
    expect(contract.responseSchema.parse(answer)).toEqual(answer);
    expect(responseSchema.safeParse(answer).success).toBe(false);
    expect(
      contract.responseSchema.safeParse({ ...answer, listStamp: null }).success,
    ).toBe(false);
    const archived = [{ ...row, archived: true }];
    expect(
      contract.responseSchema.safeParse({ ...answer, chats: archived }).success,
    ).toBe(false);
    expect(
      contract.responseSchema.parse({ ...snapshot, chats: archived }),
    ).toEqual({
      ...snapshot,
      chats: archived,
    });
    expect(
      contract.responseSchema.parse({
        ...unchanged,
        appliedSelect: "unarchived",
      }),
    ).toEqual({ ...unchanged, appliedSelect: "unarchived" });
  });
});
