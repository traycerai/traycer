import { describe, expect, it } from "vitest";
import { rowsAnswerForIds } from "@traycer/protocol/host/epic/chat-records";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const line = hostRpcRegistry["epic.listChatRecords"][1];
const previousVersion = line.versions[16];
const selectVersion = line.versions[17];
const requestSchema = selectVersion.contract.requestSchema;
const responseSchema = selectVersion.contract.responseSchema;

const stamp = { epoch: "epoch-1", revision: 3, touchRevision: 0 } as const;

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
  docResident: false,
  evicted: false,
  parentKind: "none",
} as const;

function idsNamed(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
}

const wholeRead = { epicId: "epic-1", hasDocReplica: true } as const;

const selectRequest = (ids: readonly string[]) => ({
  ...wholeRead,
  knownRevision: null,
  select: { kind: "ids", ids },
});

const emptyRows = {
  kind: "rows",
  chats: [],
  absent: [],
  notChat: [],
  undecided: [],
} as const;

const fullRows = {
  kind: "rows",
  chats: [row],
  absent: ["chat-2"],
  notChat: ["agent-1"],
  undecided: ["chat-3"],
} as const;

const snapshot = {
  kind: "snapshot",
  listStamp: stamp,
  chats: [row],
  publicationRedirectRevision: null,
} as const;

describe("the epic.listChatRecords@1.17 request", () => {
  it("takes from 1 to 50 ids", () => {
    for (const count of [1, 50]) {
      const request = selectRequest(idsNamed("chat", count));
      expect(requestSchema.parse(request)).toEqual(request);
    }
  });

  it.each([
    ["no ids", []],
    ["51 ids", idsNamed("chat", 51)],
    ["a repeated id", ["chat-1", "chat-1"]],
    ["an empty id", [""]],
  ])("refuses %s", (_label, ids) => {
    expect(requestSchema.safeParse(selectRequest(ids)).success).toBe(false);
  });

  it("refuses an unknown select kind", () => {
    expect(
      requestSchema.safeParse({
        ...selectRequest(["chat-1"]),
        select: { kind: "titles", ids: ["chat-1"] },
      }).success,
    ).toBe(false);
  });

  it("refuses a knownRevision beside select", () => {
    expect(
      requestSchema.safeParse({
        ...selectRequest(["chat-1"]),
        knownRevision: stamp,
      }).success,
    ).toBe(false);
  });

  it("still takes a stamp on the whole read", () => {
    const request = { ...wholeRead, knownRevision: stamp };
    expect(requestSchema.parse(request)).toEqual(request);
  });
});

describe("the epic.listChatRecords@1.17 rows answer", () => {
  it("round-trips all four parts", () => {
    expect(responseSchema.parse(fullRows)).toEqual(fullRows);
  });

  it.each(["chats", "absent", "notChat", "undecided"] as const)(
    "requires %s",
    (part) => {
      const answer = Object.fromEntries(
        Object.entries(fullRows).filter(([key]) => key !== part),
      );
      expect(responseSchema.safeParse(answer).success).toBe(false);
    },
  );

  it.each([
    ["chats and absent", { chats: [row], absent: [row.chatId] }],
    ["chats and notChat", { chats: [row], notChat: [row.chatId] }],
    ["chats and undecided", { chats: [row], undecided: [row.chatId] }],
    ["absent and undecided", { absent: ["chat-2"], undecided: ["chat-2"] }],
    ["chats twice", { chats: [row, row] }],
    ["absent twice", { absent: ["chat-2", "chat-2"] }],
  ])("refuses an id named in %s", (_label, parts) => {
    expect(responseSchema.safeParse({ ...emptyRows, ...parts }).success).toBe(
      false,
    );
  });

  it("refuses an empty id", () => {
    expect(
      responseSchema.safeParse({ ...emptyRows, absent: [""] }).success,
    ).toBe(false);
  });

  it("names at most 50 ids across the four parts", () => {
    const named = (undecided: number) => ({
      kind: "rows",
      chats: idsNamed("chat", 20).map((chatId) => ({ ...row, chatId })),
      absent: idsNamed("absent", 10),
      notChat: idsNamed("agent", 10),
      undecided: idsNamed("undecided", undecided),
    });
    expect(responseSchema.safeParse(named(10)).success).toBe(true);
    expect(responseSchema.safeParse(named(11)).success).toBe(false);
  });
});

describe("epic.listChatRecords@1.17 with a 1.16 peer", () => {
  it("leaves a whole read with no stamp of a select request", () => {
    const projected = previousVersion.contract.requestSchema.parse(
      selectRequest(["chat-1"]),
    );
    const expected = { ...wholeRead, knownRevision: null };
    expect(projected).toStrictEqual(expected);
    expect(
      selectVersion.upgradeFromPreviousVersion.upgradeRequest(projected),
    ).toStrictEqual(expected);
    expect(requestSchema.parse(expected)).toStrictEqual(expected);
  });

  it.each([
    snapshot,
    {
      kind: "unchanged",
      listStamp: stamp,
      touched: [],
      publicationRedirectRevision: null,
    },
  ])("upgrades a 1.16 $kind answer unchanged", (answer) => {
    const previous = previousVersion.contract.responseSchema.parse(answer);
    expect(
      responseSchema.parse(
        selectVersion.upgradeFromPreviousVersion.upgradeResponse(previous),
      ),
    ).toStrictEqual(answer);
  });
});

describe("rowsAnswerForIds", () => {
  const asked = ["chat-3", "agent-1", "chat-2", "chat-1"];

  it("returns the answer whatever order the ids come back in", () => {
    expect(rowsAnswerForIds(asked, fullRows)).toEqual(fullRows);
  });

  it.each([
    ["a missing id", [...asked, "chat-4"], fullRows],
    ["an extra id", asked.slice(1), fullRows],
    ["another spelling", ["Chat-3", "agent-1", "chat-2", "chat-1"], fullRows],
    ["a snapshot answer", [row.chatId], snapshot],
    // Names exactly the asked id, so only the schema can refuse it.
    [
      "a malformed row",
      [row.chatId],
      { ...emptyRows, chats: [{ chatId: row.chatId }] },
    ],
  ])("returns null for %s", (_label, ids, value) => {
    expect(rowsAnswerForIds(ids, value)).toBeNull();
  });
});
