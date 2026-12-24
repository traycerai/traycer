import { describe, expect, it } from "vitest";
import { upgradeResponseToVersion } from "@traycer/protocol/framework/index";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/index";

const listLine = hostRpcRegistry["epic.listChatRecords"][1];
const listV115 = listLine.versions[15].contract;
const listV116 = listLine.versions[16].contract;
const streamV114 =
  hostStreamRpcRegistry["host.chatRecords.subscribe"][1].versions[14].contract;
const streamV115 =
  hostStreamRpcRegistry["host.chatRecords.subscribe"][1].versions[15].contract;

const row = {
  chatId: "chat-1",
  ownerUserId: "user-1",
  originHostId: "host-1",
  title: "A chat",
  isTitleEditedByUser: false,
  parentChatId: null,
  createdAt: 1,
  updatedAt: 2,
  archived: false,
  archivedAt: null,
  runSettingsSummary: "claude",
  revision: 7,
  visibility: "private",
  origin: "own",
  head: null,
  starterUserId: "user-1",
  pendingMove: false,
  initialPermissionMode: null,
  publicId: null,
  ownerEpoch: 0,
} as const;

const listRow = { ...row, docResident: false, evicted: false } as const;

const stamp = { epoch: "epoch-1", revision: 3, touchRevision: 0 } as const;

const upsert = {
  kind: "upsert",
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: row.chatId,
  revision: row.revision,
  listRevision: stamp,
  record: row,
} as const;

const PARENT_NAMING_KINDS = ["artifact", "deleted-artifact", "chat"] as const;
const PARENTLESS_KINDS = ["none", "unconfirmed"] as const;

function withParent<Row extends object>(
  base: Row,
  parentKind:
    | (typeof PARENT_NAMING_KINDS)[number]
    | (typeof PARENTLESS_KINDS)[number],
) {
  return { ...base, parentChatId: "parent-1", parentKind };
}

describe("parentKind on the chat list at epic.listChatRecords@1.16", () => {
  const snapshot = (chats: readonly object[]) => ({
    kind: "snapshot",
    listStamp: stamp,
    chats,
    publicationRedirectRevision: null,
  });

  it("is required on every snapshot row and takes each parent kind", () => {
    for (const parentKind of [...PARENT_NAMING_KINDS, ...PARENTLESS_KINDS]) {
      expect(
        listV116.responseSchema.safeParse(
          snapshot([withParent(listRow, parentKind)]),
        ).success,
      ).toBe(true);
    }
    expect(listV116.responseSchema.safeParse(snapshot([listRow])).success).toBe(
      false,
    );
    expect(
      listV116.responseSchema.safeParse(
        snapshot([{ ...listRow, parentKind: "folder" }]),
      ).success,
    ).toBe(false);
  });

  it("names a parent for artifact, deleted-artifact and chat, and accepts none and unconfirmed without one", () => {
    const parse = (parentKind: string) =>
      listV116.responseSchema.safeParse(
        snapshot([{ ...listRow, parentChatId: null, parentKind }]),
      ).success;
    for (const parentKind of PARENT_NAMING_KINDS) {
      expect(parse(parentKind)).toBe(false);
    }
    for (const parentKind of PARENTLESS_KINDS) {
      expect(parse(parentKind)).toBe(true);
    }
  });

  it("is filled as unconfirmed when a @1.15 snapshot is upgraded", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["epic.listChatRecords"],
      { major: 1, minor: 15 },
      { major: 1, minor: 16 },
      listV115.responseSchema.parse(
        snapshot([listRow, { ...listRow, chatId: "c2" }]),
      ),
    );
    if (upgraded.kind !== "snapshot") throw new Error("expected snapshot");
    expect(upgraded.chats.map((chat) => chat.parentKind)).toEqual([
      "unconfirmed",
      "unconfirmed",
    ]);
    expect(listV116.responseSchema.safeParse(upgraded).success).toBe(true);
  });

  it("passes an unchanged answer through the upgrade", () => {
    const unchanged = listV115.responseSchema.parse({
      kind: "unchanged",
      listStamp: stamp,
      touched: [],
      publicationRedirectRevision: null,
    });
    expect(
      upgradeResponseToVersion(
        hostRpcRegistry["epic.listChatRecords"],
        { major: 1, minor: 15 },
        { major: 1, minor: 16 },
        unchanged,
      ),
    ).toEqual(unchanged);
  });
});

describe("parentKind on host.chatRecords.subscribe@1.15", () => {
  it("is required on an upsert row", () => {
    expect(
      streamV115.serverFrameSchema.safeParse({
        ...upsert,
        record: withParent(row, "chat"),
      }).success,
    ).toBe(true);
    expect(streamV115.serverFrameSchema.safeParse(upsert).success).toBe(false);
  });

  it("names a parent for artifact, deleted-artifact and chat, and accepts none and unconfirmed without one", () => {
    const parse = (parentKind: string) =>
      streamV115.serverFrameSchema.safeParse({
        ...upsert,
        record: { ...row, parentChatId: null, parentKind },
      }).success;
    for (const parentKind of PARENT_NAMING_KINDS) {
      expect(parse(parentKind)).toBe(false);
    }
    for (const parentKind of PARENTLESS_KINDS) {
      expect(parse(parentKind)).toBe(true);
    }
  });

  it("is stripped by a @1.14 reader", () => {
    const parsed = streamV114.serverFrameSchema.parse({
      ...upsert,
      record: withParent(row, "chat"),
    });
    if (parsed.kind !== "upsert") throw new Error("expected upsert");
    expect(parsed.record).not.toHaveProperty("parentKind");
  });
});
