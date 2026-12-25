import { describe, expect, it } from "vitest";
import {
  chatRecordRowFixture,
  recordListStampFixture,
} from "@traycer/protocol/host/epic/__fixtures__/chat-record-rows";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  LIST_CHAT_RECORDS_MAX_IDS,
  LIST_CHAT_RECORDS_PAGE_MAX_BYTES,
  LIST_CHAT_RECORDS_PAGE_MAX_ROWS,
  rowsAnswerForIds,
} from "@traycer/protocol/host/epic/chat-records";
import { LIST_CLOUD_CHATS_ARCHIVED_FILTER_MINOR } from "@traycer/protocol/host/epic/cloud-chat";
import { CHAT_SEARCH_MAX_QUERY_CHARS } from "@traycer/protocol/host/chat-search/schemas";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const recordLine = hostRpcRegistry["epic.listChatRecords"][1];
const selectVersion = recordLine.versions[CHAT_RECORD_SELECT_LIST_MINOR];
const belowSelectVersion =
  recordLine.versions[selectVersion.upgradeFromPreviousVersion.from.minor];
const cloudLine = hostRpcRegistry["epic.listCloudChats"][1];
const archivedFilterVersion =
  cloudLine.versions[LIST_CLOUD_CHATS_ARCHIVED_FILTER_MINOR];
const belowArchivedFilterVersion =
  cloudLine.versions[
    archivedFilterVersion.upgradeFromPreviousVersion.from.minor
  ];

const requestSchema = selectVersion.contract.requestSchema;
const responseSchema = selectVersion.contract.responseSchema;

const wholeStamp = recordListStampFixture;
const unarchivedStamp = { scope: "unarchived", cutAt: wholeStamp } as const;

const row = {
  ...chatRecordRowFixture,
  publicId: null,
  ownerEpoch: null,
  parentKind: "none",
} as const;
const archivedRow = {
  ...row,
  chatId: "chat-2",
  ownerUserId: "user-2",
  archived: true,
  archivedAt: 1_753_000_200_000,
};

type NamedRow = Omit<typeof row, "chatId"> & { readonly chatId: string };

function rowsNamed(count: number): NamedRow[] {
  return Array.from({ length: count }, (_, index) => ({
    ...row,
    chatId: `chat-${index}`,
  }));
}
function idsNamed(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `chat-${index}`);
}

const base = { epicId: "epic-1", hasDocReplica: true };
const selectRequest = (select: Record<string, unknown>) => ({
  ...base,
  knownRevision: null,
  select,
});
const search = {
  kind: "search",
  text: "proto",
  roles: ["bot", "thread"],
  archived: "exclude",
  after: null,
  limit: 20,
} as const;
const archived = { kind: "archived", after: "cursor-1", limit: 20 } as const;

describe("epic.listChatRecords select", () => {
  it("round-trips each select request", () => {
    for (const select of [
      { kind: "unarchived", knownRevision: unarchivedStamp },
      { kind: "unarchived", knownRevision: null },
      archived,
      { ...archived, after: null },
      { kind: "ids", ids: ["chat-1", "chat-2"] },
      search,
      { ...search, roles: null, archived: "only", after: "cursor-2" },
    ]) {
      const request = selectRequest(select);
      expect(requestSchema.parse(request)).toEqual(request);
    }
  });

  it("round-trips each reply arm", () => {
    for (const response of [
      {
        kind: "snapshot",
        listStamp: wholeStamp,
        chats: [row, archivedRow],
        publicationRedirectRevision: null,
      },
      {
        kind: "unchanged",
        listStamp: wholeStamp,
        touched: [],
        publicationRedirectRevision: null,
      },
      {
        kind: "unarchivedSnapshot",
        listStamp: unarchivedStamp,
        chats: [row],
        publicationRedirectRevision: null,
      },
      {
        kind: "unarchivedSnapshot",
        listStamp: null,
        chats: [],
        publicationRedirectRevision: "redirect-1",
      },
      {
        kind: "unarchivedUnchanged",
        listStamp: unarchivedStamp,
        touched: [],
        publicationRedirectRevision: null,
      },
      { kind: "page", chats: [archivedRow], next: "cursor-2" },
      { kind: "page", chats: [], next: null },
      { kind: "rows", chats: [row], absent: ["chat-9"] },
    ]) {
      expect(responseSchema.parse(response)).toEqual(response);
    }
  });

  it("refuses a knownRevision from the other namespace", () => {
    expect(
      requestSchema.safeParse(
        selectRequest({ kind: "unarchived", knownRevision: wholeStamp }),
      ).success,
    ).toBe(false);
    expect(
      requestSchema.safeParse({
        ...base,
        knownRevision: unarchivedStamp,
      }).success,
    ).toBe(false);
  });

  it("refuses an object carrying the keys of both stamps, where either stamp sits", () => {
    const merged = { ...unarchivedStamp, ...wholeStamp };
    expect(
      requestSchema.safeParse({ ...base, knownRevision: merged }).success,
    ).toBe(false);
    expect(
      requestSchema.safeParse(
        selectRequest({ kind: "unarchived", knownRevision: merged }),
      ).success,
    ).toBe(false);
  });

  it("refuses a non-null top-level knownRevision on every select", () => {
    for (const select of [
      { kind: "unarchived", knownRevision: null },
      archived,
      { kind: "ids", ids: ["chat-1"] },
      search,
    ]) {
      expect(
        requestSchema.safeParse({
          ...base,
          knownRevision: wholeStamp,
          select,
        }).success,
      ).toBe(false);
    }
  });

  it("accepts a request with no select as the whole read", () => {
    for (const request of [
      { ...base, knownRevision: null },
      { ...base, knownRevision: wholeStamp },
    ]) {
      const parsed = requestSchema.parse(request);
      expect(parsed).toEqual(request);
      expect(parsed).not.toHaveProperty("select");
      expect(
        selectVersion.upgradeFromPreviousVersion.upgradeRequest(request),
      ).toEqual(request);
    }
  });

  it("a @1.16 answer to the whole read parses unchanged under the select minor", () => {
    for (const response of [
      {
        kind: "snapshot",
        listStamp: wholeStamp,
        chats: [row],
        publicationRedirectRevision: null,
      },
      {
        kind: "unchanged",
        listStamp: wholeStamp,
        touched: [],
        publicationRedirectRevision: null,
      },
    ]) {
      const previous =
        belowSelectVersion.contract.responseSchema.parse(response);
      expect(
        responseSchema.parse(
          selectVersion.upgradeFromPreviousVersion.upgradeResponse(previous),
        ),
      ).toEqual(response);
    }
  });

  it("projects a select request onto the previous minor as a whole read with no stamp", () => {
    expect(
      belowSelectVersion.contract.requestSchema.parse(selectRequest(search)),
    ).toEqual({ ...base, knownRevision: null });
  });
});

describe("epic.listChatRecords select bounds", () => {
  const accepts = (select: Record<string, unknown>): boolean =>
    requestSchema.safeParse(selectRequest(select)).success;

  it("bounds ids", () => {
    expect(
      accepts({ kind: "ids", ids: idsNamed(LIST_CHAT_RECORDS_MAX_IDS) }),
    ).toBe(true);
    expect(
      accepts({ kind: "ids", ids: idsNamed(LIST_CHAT_RECORDS_MAX_IDS + 1) }),
    ).toBe(false);
    expect(accepts({ kind: "ids", ids: [] })).toBe(false);
    expect(accepts({ kind: "ids", ids: ["chat-1", "chat-1"] })).toBe(false);
  });

  it("bounds search text", () => {
    expect(
      accepts({
        ...search,
        text: "x".repeat(CHAT_SEARCH_MAX_QUERY_CHARS),
      }),
    ).toBe(true);
    expect(
      accepts({
        ...search,
        text: "x".repeat(CHAT_SEARCH_MAX_QUERY_CHARS + 1),
      }),
    ).toBe(false);
  });

  it("bounds the page limit of archived and search", () => {
    for (const select of [archived, search]) {
      expect(
        accepts({ ...select, limit: LIST_CHAT_RECORDS_PAGE_MAX_ROWS }),
      ).toBe(true);
      expect(
        accepts({ ...select, limit: LIST_CHAT_RECORDS_PAGE_MAX_ROWS + 1 }),
      ).toBe(false);
      expect(accepts({ ...select, limit: 0 })).toBe(false);
    }
  });

  it("names roles from the role set, at least one", () => {
    for (const role of ["bot", "thread", "agent", "artifact-chat"]) {
      expect(accepts({ ...search, roles: [role] })).toBe(true);
    }
    expect(accepts({ ...search, roles: [] })).toBe(false);
    expect(accepts({ ...search, roles: ["owner"] })).toBe(false);
  });

  it("bounds the rows of a page and of a rows answer", () => {
    const page = (count: number): boolean =>
      responseSchema.safeParse({
        kind: "page",
        chats: rowsNamed(count),
        next: null,
      }).success;
    expect(page(LIST_CHAT_RECORDS_PAGE_MAX_ROWS)).toBe(true);
    expect(page(LIST_CHAT_RECORDS_PAGE_MAX_ROWS + 1)).toBe(false);

    const rows = (chatCount: number, absentCount: number): boolean =>
      responseSchema.safeParse({
        kind: "rows",
        chats: rowsNamed(chatCount),
        absent: idsNamed(absentCount).map((id) => `absent-${id}`),
      }).success;
    const half = LIST_CHAT_RECORDS_MAX_IDS / 2;
    expect(rows(half, half)).toBe(true);
    expect(rows(half + 1, half)).toBe(false);
    expect(rows(LIST_CHAT_RECORDS_MAX_IDS + 1, 0)).toBe(false);
    expect(rows(0, LIST_CHAT_RECORDS_MAX_IDS + 1)).toBe(false);
  });

  describe("the encoded bytes of a page", () => {
    const encode = new TextEncoder();
    const pageWithTitles = (
      titles: readonly string[],
      next: string | null,
    ) => ({
      kind: "page",
      chats: titles.map((title, index) => ({
        ...row,
        chatId: `chat-${index}`,
        title,
      })),
      next,
    });
    const bytesOf = (page: unknown): number =>
      encode.encode(JSON.stringify(page)).length;
    const accepts = (titles: readonly string[], next: string | null): boolean =>
      responseSchema.safeParse(pageWithTitles(titles, next)).success;
    const emptyTitles = ["", ""];
    const titlesTotalling = (bytes: number, next: string | null): string[] => {
      const room = bytes - bytesOf(pageWithTitles(emptyTitles, next));
      return [
        "x".repeat(Math.floor(room / 2)),
        "x".repeat(Math.ceil(room / 2)),
      ];
    };

    it("fits exactly the bound for more than one row, and refuses a byte more", () => {
      const atBound = titlesTotalling(LIST_CHAT_RECORDS_PAGE_MAX_BYTES, null);
      expect(bytesOf(pageWithTitles(atBound, null))).toBe(
        LIST_CHAT_RECORDS_PAGE_MAX_BYTES,
      );
      expect(accepts(atBound, null)).toBe(true);
      expect(
        accepts(
          titlesTotalling(LIST_CHAT_RECORDS_PAGE_MAX_BYTES + 1, null),
          null,
        ),
      ).toBe(false);
    });

    it("counts UTF-8 bytes, not string length", () => {
      const room =
        LIST_CHAT_RECORDS_PAGE_MAX_BYTES -
        bytesOf(pageWithTitles(emptyTitles, null));
      const wide = "é".repeat(Math.ceil(room / 4) + 1);
      const page = pageWithTitles([wide, wide], null);
      expect(JSON.stringify(page).length).toBeLessThan(
        LIST_CHAT_RECORDS_PAGE_MAX_BYTES,
      );
      expect(bytesOf(page)).toBeGreaterThan(LIST_CHAT_RECORDS_PAGE_MAX_BYTES);
      expect(accepts([wide, wide], null)).toBe(false);
    });

    it("counts the cursor the page carries", () => {
      const titles = titlesTotalling(
        LIST_CHAT_RECORDS_PAGE_MAX_BYTES - 1,
        null,
      );
      expect(accepts(titles, null)).toBe(true);
      expect(accepts(titles, "cursor-1")).toBe(false);
    });

    it("lets a single row exceed the bound, with a cursor after it", () => {
      expect(
        accepts(["x".repeat(LIST_CHAT_RECORDS_PAGE_MAX_BYTES + 1)], "cursor-1"),
      ).toBe(true);
    });
  });
});

describe("epic.listChatRecords select reply invariants", () => {
  const accepts = (response: Record<string, unknown>): boolean =>
    responseSchema.safeParse(response).success;

  it("an unarchived snapshot carries no archived row", () => {
    expect(
      accepts({
        kind: "unarchivedSnapshot",
        listStamp: unarchivedStamp,
        chats: [row, archivedRow],
        publicationRedirectRevision: null,
      }),
    ).toBe(false);
  });

  it("a page with a next cursor holds a row, and the last page may be empty", () => {
    expect(accepts({ kind: "page", chats: [], next: "cursor-1" })).toBe(false);
    expect(accepts({ kind: "page", chats: [], next: null })).toBe(true);
  });

  it("a chat id appears once in a page or a rows answer", () => {
    expect(accepts({ kind: "page", chats: [row, row], next: null })).toBe(
      false,
    );
    expect(accepts({ kind: "rows", chats: [row, row], absent: [] })).toBe(
      false,
    );
    expect(
      accepts({ kind: "rows", chats: [], absent: ["chat-2", "chat-2"] }),
    ).toBe(false);
  });

  it("an id is not both answered and absent", () => {
    expect(accepts({ kind: "rows", chats: [row], absent: [row.chatId] })).toBe(
      false,
    );
  });

  describe("notChat", () => {
    it("parses back as sent when present", () => {
      const named = {
        kind: "rows",
        chats: [row],
        absent: ["chat-9"],
        notChat: ["agent-1"],
      };
      expect(responseSchema.parse(named)).toEqual(named);
    });

    it("names an id once, and never one in chats or absent", () => {
      expect(
        accepts({
          kind: "rows",
          chats: [],
          absent: [],
          notChat: ["agent-1", "agent-1"],
        }),
      ).toBe(false);
      expect(
        accepts({
          kind: "rows",
          chats: [row],
          absent: [],
          notChat: [row.chatId],
        }),
      ).toBe(false);
      expect(
        accepts({
          kind: "rows",
          chats: [],
          absent: ["chat-9"],
          notChat: ["chat-9"],
        }),
      ).toBe(false);
    });

    it("treats ids differing only in case as different ids", () => {
      expect(
        accepts({
          kind: "rows",
          chats: [{ ...row, chatId: "chat-a" }],
          absent: ["Chat-A"],
          notChat: ["CHAT-A"],
        }),
      ).toBe(true);
    });

    it("counts toward the ids a rows answer may name", () => {
      const rows = (chats: number, absent: number, notChat: number) =>
        accepts({
          kind: "rows",
          chats: rowsNamed(chats),
          absent: idsNamed(absent).map((id) => `absent-${id}`),
          notChat: idsNamed(notChat).map((id) => `agent-${id}`),
        });
      expect(rows(20, 20, 10)).toBe(true);
      expect(rows(20, 20, 11)).toBe(false);
      expect(rows(0, 0, LIST_CHAT_RECORDS_MAX_IDS)).toBe(true);
      expect(rows(0, 0, LIST_CHAT_RECORDS_MAX_IDS + 1)).toBe(false);
    });
  });
});

describe("a rows answer against the ids it was asked for", () => {
  const asked = ["chat-0", "chat-1", "agent-2"];

  it("accepts each asked id exactly once across chats, absent and notChat", () => {
    const answer = {
      kind: "rows",
      chats: rowsNamed(1),
      absent: ["chat-1"],
      notChat: ["agent-2"],
    };
    expect(rowsAnswerForIds(asked, answer)).toEqual(answer);
    const withoutNotChat = {
      kind: "rows",
      chats: rowsNamed(1),
      absent: ["chat-1"],
    };
    expect(rowsAnswerForIds(["chat-0", "chat-1"], withoutNotChat)).toEqual(
      withoutNotChat,
    );
  });

  it("accepts the ids in any order, each under its own spelling", () => {
    const answer = {
      kind: "rows",
      chats: [{ ...row, chatId: "Chat-A" }],
      absent: ["chat-a"],
      notChat: ["CHAT-A"],
    };
    expect(rowsAnswerForIds(["CHAT-A", "chat-a", "Chat-A"], answer)).toEqual(
      answer,
    );
  });

  it("refuses an answer that leaves out an asked id or names another", () => {
    expect(
      rowsAnswerForIds(asked, {
        kind: "rows",
        chats: rowsNamed(1),
        absent: ["chat-1"],
      }),
    ).toBeNull();
    expect(
      rowsAnswerForIds(asked, {
        kind: "rows",
        chats: rowsNamed(1),
        absent: ["chat-1"],
        notChat: ["agent-3"],
      }),
    ).toBeNull();
  });

  it("refuses an id answered under another spelling", () => {
    expect(
      rowsAnswerForIds(asked, {
        kind: "rows",
        chats: rowsNamed(1),
        absent: ["Chat-1"],
        notChat: ["agent-2"],
      }),
    ).toBeNull();
  });

  it("refuses a reply the response schema does not accept, or another arm", () => {
    expect(
      rowsAnswerForIds(["chat-1"], {
        kind: "rows",
        chats: [],
        absent: ["chat-1"],
        notChat: null,
      }),
    ).toBeNull();
    expect(
      rowsAnswerForIds([row.chatId], {
        kind: "page",
        chats: [row],
        next: null,
      }),
    ).toBeNull();
  });
});

describe("epic.listCloudChats archive filter", () => {
  const request = { taskId: "task-1" };

  it("accepts exclude or no key from the filter minor", () => {
    const schema = archivedFilterVersion.contract.requestSchema;
    expect(schema.parse(request)).toEqual(request);
    expect(schema.parse({ ...request, archived: "exclude" })).toEqual({
      ...request,
      archived: "exclude",
    });
  });

  it("refuses any other value", () => {
    const schema = archivedFilterVersion.contract.requestSchema;
    for (const archivedValue of ["only", "include", "", null]) {
      expect(
        schema.safeParse({ ...request, archived: archivedValue }).success,
      ).toBe(false);
    }
  });

  it("strips the key below the filter minor", () => {
    expect(
      belowArchivedFilterVersion.contract.requestSchema.parse({
        ...request,
        archived: "exclude",
      }),
    ).toEqual(request);
  });
});
