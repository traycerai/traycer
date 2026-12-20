/**
 * A host that answers the Bots panel's title searches and its message pages,
 * for the tests of the served search. Rows are drawn from what a person's
 * host would hold: a page is the rows in scope, from the cursor, `pageSize` at
 * a time.
 */
import type {
  ChatRecordSummaryV112,
  TaskChatRole,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import {
  chatRow,
  pageOf,
  type PageReply,
  type SearchSelect,
} from "@/hooks/chats/__tests__/title-search-host-fixture";
import {
  answer,
  HOST_ID,
  OWNER_ID,
  panel,
} from "./task-panel-bots-search-fixture";

function roleOf(row: ChatRecordSummaryV112): TaskChatRole {
  if (row.chatKind === "bot") return "bot";
  if (row.chatKind === "thread") return "thread";
  return "agent";
}

/** The person's own bot or thread on the session host, as `epic.listChatRecords` names it. */
export function ownRow(
  chatId: string,
  title: string,
  overrides: Partial<ChatRecordSummaryV112>,
): ChatRecordSummaryV112 {
  return chatRow({
    chatId,
    title,
    ownerUserId: OWNER_ID,
    originHostId: HOST_ID,
    chatKind: "bot",
    ...overrides,
  });
}

/** The page of `rows` a search asks for, `pageSize` rows at most. */
export function titlePage(
  rows: ReadonlyArray<ChatRecordSummaryV112>,
  pageSize: number,
  select: SearchSelect,
): PageReply {
  const needle = select.text.toLowerCase();
  const inScope = rows.filter(
    (row) =>
      row.archived === (select.archived === "only") &&
      (select.roles === null || select.roles.includes(roleOf(row))) &&
      row.title.toLowerCase().includes(needle),
  );
  const start = select.after === null ? 0 : Number(select.after.slice(1));
  const chats = inScope.slice(start, start + Math.min(select.limit, pageSize));
  const end = start + chats.length;
  return pageOf(chats, end < inScope.length ? `o${String(end)}` : null);
}

/** Answers every title search from `rows`. */
export function serveTitles(
  rows: ReadonlyArray<ChatRecordSummaryV112>,
  pageSize: number,
): void {
  panel.titleHandler = (select) => titlePage(rows, pageSize, select);
}

/** Answers message searches with `pages`, one per cursor, each naming the next. */
export function serveMessagePages(
  pages: ReadonlyArray<ReadonlyArray<ChatSearchMessageMatch>>,
): void {
  panel.searchHandler = (params) => {
    const index =
      params.messageCursor === null ? 0 : Number(params.messageCursor.slice(1));
    return {
      ...answer(pages[index]),
      messageNextCursor:
        index + 1 < pages.length ? `m${String(index + 1)}` : null,
    };
  };
}
