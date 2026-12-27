import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { v4 as uuidv4 } from "uuid";
import {
  chatTabStanding,
  type ChatTabStanding,
} from "@/lib/chats/known-chat-tile-owner";
import type { ChatPublication, ListedCopy } from "@/lib/chats/chat-publication";
import {
  finishedChatMove,
  type FinishedChatMove,
} from "@/lib/chats/chat-live-move-state";
import type { ChatTabReading } from "@/stores/chats/chat-tab-reading";
import { findPaneTabForRef } from "@/stores/epics/canvas/actions";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import {
  isPublishedChatTileRef,
  type EpicArtifactRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
  type PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import { chatRecordWatermarkRank } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRef } from "@/stores/epics/open-epic/chat-record-refs";

/**
 * The chat an open is for. Several chats can share an id: two people's on one
 * computer, and one person's on two of theirs.
 */
export interface RequestedChat {
  readonly taskId: string;
  /** Whose it is, or `null` where the task's records cannot say. */
  readonly ownerUserId: string | null;
  /** The computer it lives on. */
  readonly hostId: string;
  /** Its id there, the first of the two a chat can have. */
  readonly chatId: string;
  /** The id its copy in Traycer cloud is under. */
  readonly publication: ChatPublication;
  /** Whether Traycer cloud lists a copy of it under that id. */
  readonly listedCopy: ListedCopy;
}

/** Where and how a chat is asked for. */
export interface ChatPlaceQuestion {
  readonly canvas: EpicCanvasState | undefined;
  /** The tile it opens as when it opens live. */
  readonly live: EpicArtifactRef;
  /**
   * The computer a new copy is read on: the one that serves the task. `null`
   * while the task is not open, and then no copy opens.
   */
  readonly readingHostId: string | null;
  /** Asked as a second view, which no open tab answers. */
  readonly fresh: boolean;
  /** Its computer cannot be read, so its copy is asked for. */
  readonly asksCopy: boolean;
  /**
   * Any tab of it that is open is wanted, live or copy, before a new one: a
   * copy only until its computer is {@link connected}.
   */
  readonly openTabFirst: boolean;
  /**
   * It takes its copy's tab also where the live tile names no owner: the
   * opener knows it opens live.
   */
  readonly takesCopysTab: boolean;
  /** Its computer is connected, and serves the asker its chats. */
  readonly connected: boolean;
  /** Its computer can be asked which id its copy is under. */
  readonly canAsk: boolean;
  /**
   * What a tab has to read, while the chat's computer refuses the task's data.
   * `null` while it does not.
   */
  readonly readingWhileRefused: ((instanceId: string) => ChatTabReading) | null;
  /** Its opener has proven the owner, and puts a live tab at the address. */
  readonly byAddress: boolean;
}

const ISSUED: unique symbol = Symbol("issued by the chat placement");

/**
 * Leave to put `chat` in the tab of `copy`, as the canvas held that copy when
 * the placement was asked. The canvas store takes nothing else for that, and
 * knows a leave by the object itself: a copy of one is none, and one that was
 * issued cannot be changed. Only an answer below holds one.
 */
export interface CopyReplacement {
  readonly [ISSUED]: true;
  readonly copy: PublishedChatTileRef;
  readonly chat: EpicCanvasTileRef;
}

/** Where a chat shows. `takes` are the copies that give their tab to it. */
export type ChatPlacement =
  | {
      /** `open`: its own live tab. `live`: a new one. */
      readonly kind: "open" | "live";
      readonly tile: EpicArtifactRef;
      readonly takes: readonly CopyReplacement[];
    }
  | {
      readonly kind: "open-copy" | "new-copy";
      readonly tile: PublishedChatTileRef;
      readonly takes: readonly CopyReplacement[];
      /** Live tabs of it that show only a refusal, and give theirs to it too. */
      readonly takesLive: readonly EpicArtifactRef[];
    }
  /** A copy is due, and its computer has to say first which id it is under. */
  | { readonly kind: "ask-first" };

/**
 * Where `chat` shows: the one answer to which open tab is this chat's, which
 * copy is, and whether it opens live or as a copy.
 *
 * - Nobody can be named: the live open at its address, never a copy.
 * - Its owner's own live tab is open: that tab, unless its copy is asked for.
 * - Another owner's tab holds the address, or its copy is asked for: the copy
 *   under the id it is published under. One owner's tab holds an address, and
 *   another owner's chat opens beside it read-only.
 * - Else the live open, which can take the tab of a copy that is open.
 *
 * With no other owner's tab at the address, a computer that refuses the task's
 * data decides first: {@link placeRefused}.
 *
 * Whose a tab is: {@link chatTabStanding}. One that names one owner and shows
 * another's chat is another owner's to both, and each gets the copy.
 *
 * A fresh open is never turned into a focus: one owner may hold two live tabs
 * at an address. Asking again with the answer gives the same answer.
 */
export function placeChat(
  chat: RequestedChat,
  question: ChatPlaceQuestion,
): ChatPlacement {
  const { live, readingHostId, readingWhileRefused } = question;
  const { ownerUserId } = chat;
  if (ownerUserId === null) return { kind: "live", tile: live, takes: [] };
  const tabs = liveTabsOf(chat, ownerUserId, question.canvas);
  const besideAnother = tabs.some((tab) => tab.standing === "other");
  if (besideAnother || readingWhileRefused === null || readingHostId === null)
    return placeServed(chat, ownerUserId, tabs, question);
  return placeRefused(chat, tabs, question, {
    ownerUserId,
    readingHostId,
    reads: ({ instanceId }) => readingWhileRefused(instanceId),
  });
}

/** {@link placeChat} by whose tabs are open and what the opener asks. */
function placeServed(
  chat: RequestedChat,
  ownerUserId: string,
  tabs: readonly LiveChatTab[],
  question: ChatPlaceQuestion,
): ChatPlacement {
  const { live, asksCopy, openTabFirst, fresh, readingHostId } = question;
  const besideAnother = tabs.some((tab) => tab.standing === "other");
  const own = fresh ? undefined : tabToOpen(tabs, question);
  if (own !== undefined)
    return openLive(
      { kind: "open", tile: own.tile, besideAnother, forItsCopy: false },
      chat,
      question,
    );
  const opensLive = {
    kind: "live",
    tile: live,
    besideAnother,
    forItsCopy: openTabFirst && question.connected,
  } as const;
  // While the task is not open, nothing serves a copy.
  if (readingHostId === null) return openLive(opensLive, chat, question);
  const copies = fresh ? [] : openCopiesOf(chat, ownerUserId, question.canvas);
  const current = copies.find((copy) => copy.chatId === publishedIdOf(chat));
  const copyDue = asksCopy || besideAnother;
  if (copyDue && canNameCopy(chat, question)) return { kind: "ask-first" };
  if (
    current !== undefined &&
    (copyDue || (openTabFirst && !question.connected))
  )
    return {
      kind: "open-copy",
      tile: copyOf(chat, current),
      takes: [],
      takesLive: [],
    };
  if (!copyDue) return openLive(opensLive, chat, question);
  const copy = newCopyOf(chat, ownerUserId, { live, readingHostId });
  return {
    kind: "new-copy",
    tile: copy,
    // Those made before its computer could say which id its copy is under.
    takes: copies.map((outdated) => issue(outdated, copy)),
    takesLive: [],
  };
}

/**
 * {@link placeChat} while the chat's computer refuses the task's data, whatever
 * the opener asks. A tab that can be read stays. Else the chat's place is its
 * copy when that is published, and the live tab otherwise. A tab already open
 * is replaced only on positive knowledge: a live tab only when it is known to
 * show nothing but the refusal and the list says a copy is published, or a
 * readable copy is open; a copy only when it is known unreadable and the list
 * says none is published.
 *
 * A tab nothing is known of is drawn when it comes to the front, and the next
 * open knows. An open by address always gets a live tab. A computer that
 * refuses the chat can still say which id its copy is under, and is asked
 * before a copy opens that is not known to be readable.
 */
function placeRefused(
  chat: RequestedChat,
  tabs: readonly LiveChatTab[],
  question: ChatPlaceQuestion,
  known: {
    readonly ownerUserId: string;
    readonly readingHostId: string;
    readonly reads: (tab: EpicCanvasTileRef) => ChatTabReading;
  },
): ChatPlacement {
  const { live, fresh } = question;
  const { ownerUserId, readingHostId, reads } = known;
  const copies = fresh ? [] : openCopiesOf(chat, ownerUserId, question.canvas);
  const shown = fresh ? undefined : liveTabToShow(tabs, reads);
  const readable = copies.find((copy) => reads(copy) === "readable");
  // The copy to show: `null` for a new one, `undefined` for the live tab.
  const copy =
    question.byAddress || (shown !== undefined && reads(shown) !== "unreadable")
      ? undefined
      : (readable ?? copyToRead(chat, copies, shown !== undefined, reads));
  if (copy === undefined) {
    const tile = shown ?? live;
    const empty = copies.filter(
      (open) => chat.listedCopy === "none" && reads(open) === "unreadable",
    );
    return {
      kind: shown === undefined ? "live" : "open",
      tile,
      takes: empty.map((open) => issue(open, tile)),
    };
  }
  if (readable === undefined && canNameCopy(chat, question))
    return { kind: "ask-first" };
  const takesLive =
    fresh || (readable === undefined && chat.listedCopy !== "published")
      ? []
      : tabs
          .map((tab) => tab.tile)
          .filter((tile) => reads(tile) === "unreadable");
  if (copy !== null)
    return {
      kind: "open-copy",
      tile: copyOf(chat, copy),
      takes: [],
      takesLive,
    };
  const tile = newCopyOf(chat, ownerUserId, { live, readingHostId });
  return {
    kind: "new-copy",
    tile,
    takes: copies.map((outdated) => issue(outdated, tile)),
    takesLive,
  };
}

/**
 * The copy to show where no tab of the chat is known to have something to
 * read: an open one, `null` for a new one, or `undefined` for none.
 */
function copyToRead(
  chat: RequestedChat,
  copies: readonly PublishedChatTileRef[],
  besideLiveTab: boolean,
  reads: (tab: EpicCanvasTileRef) => ChatTabReading,
): PublishedChatTileRef | null | undefined {
  const { listedCopy } = chat;
  if (listedCopy === "none") return undefined;
  const current = copies.find((copy) => copy.chatId === publishedIdOf(chat));
  if (listedCopy === "published") return current ?? null;
  // It may still have something: it is drawn when it comes to the front.
  if (current !== undefined && reads(current) === "unknown") return current;
  return besideLiveTab ? undefined : (current ?? null);
}

/** Its computer can say which id the chat's copy is under, and has not yet. */
function canNameCopy(
  chat: RequestedChat,
  question: ChatPlaceQuestion,
): boolean {
  return chat.publication.kind === "unanswered" && question.canAsk;
}

/** The live tab an open while refused lands on: one to read, where one is. */
function liveTabToShow(
  tabs: readonly LiveChatTab[],
  reads: (tile: EpicCanvasTileRef) => ChatTabReading,
): EpicArtifactRef | undefined {
  const found = tabs.filter((tab) => tab.found);
  const live = [
    ...found.filter((tab) => tab.standing === "own"),
    ...found.filter((tab) => tab.standing === "unknown"),
  ].map((tab) => tab.tile);
  return live.find((tile) => reads(tile) !== "unreadable") ?? live.at(0);
}

function newCopyOf(
  chat: RequestedChat,
  ownerUserId: string,
  made: { readonly live: EpicArtifactRef; readonly readingHostId: string },
): PublishedChatTileRef {
  return copyOf(
    chat,
    makePublishedChatTileRef({
      taskId: chat.taskId,
      chatId: publishedIdOf(chat),
      ownerUserId,
      ownerHostId: chat.hostId,
      name: made.live.name,
      hostId: made.readingHostId,
    }),
  );
}

/** Which of the live tabs at the chat's address answers for it, if one does. */
function tabToOpen(
  tabs: readonly LiveChatTab[],
  question: ChatPlaceQuestion,
): LiveChatTab | undefined {
  const { openTabFirst, asksCopy } = question;
  if (asksCopy && !openTabFirst) return undefined;
  const own = tabs.find((tab) => tab.standing === "own" && tab.found);
  if (own !== undefined || !openTabFirst) return own;
  return tabs.some((tab) => tab.standing === "other") ? undefined : tabs.at(0);
}

/**
 * Its copies give their tab to it, but not beside another owner's tab: the
 * canvas can take that one for the chat's own.
 */
function openLive(
  opened: {
    readonly kind: "open" | "live";
    readonly tile: EpicArtifactRef;
    readonly besideAnother: boolean;
    /** Opened for the tab of its copy, which its computer can now replace. */
    readonly forItsCopy: boolean;
  },
  chat: RequestedChat,
  question: ChatPlaceQuestion,
): ChatPlacement {
  const { kind, tile, besideAnother, forItsCopy } = opened;
  // The tile of a chat with nothing in Traycer cloud names no owner, and may
  // have nothing to show where its copy still has.
  const takesCopy =
    !question.fresh &&
    !besideAnother &&
    (forItsCopy || question.takesCopysTab || tile.ownerUserId !== undefined);
  const copies =
    takesCopy && chat.ownerUserId !== null
      ? openCopiesOf(chat, chat.ownerUserId, question.canvas)
      : [];
  return { kind, tile, takes: copies.map((copy) => issue(copy, tile)) };
}

/** Which of the open copies `move` takes along: those of its chat on the computer it left. */
export function copiesOfMovedChat(
  move: FinishedChatMove,
  canvas: EpicCanvasState,
): readonly CopyReplacement[] {
  return tilesOf(canvas)
    .filter(isPublishedChatTileRef)
    .filter(
      (copy) =>
        copy.taskId === move.epicId &&
        copy.chatId === move.chatId &&
        copy.ownerUserId === move.ownerUserId &&
        copy.ownerHostId === move.sourceHostId,
    )
    .map((copy) => issue(copy, { ...copy, ownerHostId: move.targetHostId }));
}

/**
 * `copy` on the computer the task's records `refs` say its chat went to, for
 * the same tab, or `null`. They say so only where nothing has the chat on the
 * copy's computer any more, no record and no row of the cloud lists `rows`, and
 * one other computer has it by a transfer. Until then it is a chat of its own
 * there, whatever another computer took under the id. A copy that names no
 * computer is of none of them. After a move this window saw finish, a record
 * elsewhere can be from before it: they say so only of the computer they have
 * that move on, or a later one ({@link noteRecordsOfFinishedMoves}).
 */
export function copyMovedByRecords(
  copy: PublishedChatTileRef,
  refs: Readonly<Record<string, ChatRecordRef>>,
  rows: readonly CloudChatSummary[],
): CopyReplacement | null {
  const { chatId, ownerUserId, ownerHostId } = copy;
  if (ownerHostId === "") return null;
  const records = Object.values(refs).filter(
    (ref) => ref.chatId === chatId && ref.ownerUserId === ownerUserId,
  );
  const listed = rows.some(
    ({ identity, ownerHostId: hostId }) =>
      identity.chatId === chatId &&
      identity.ownerUserId === ownerUserId &&
      hostId === ownerHostId,
  );
  if (listed || records.some((ref) => ref.hostId === ownerHostId)) return null;
  const taken = records.filter(
    (ref) => chatRecordWatermarkRank(ref.ownerEpoch) > 0,
  );
  const [ref] = taken;
  if (taken.length !== 1 || ref.pendingMove) return null;
  const move = finishedChatMove({ epicId: copy.taskId, chatId, ownerUserId });
  if (move !== null && ref.hostId !== move.hostId) return null;
  return issue(copy, { ...copy, ownerHostId: ref.hostId });
}

/** `copy`, naming the id of the chat's live tab where that is another than its own. */
function copyOf(
  chat: RequestedChat,
  copy: PublishedChatTileRef,
): PublishedChatTileRef {
  return copy.chatId === chat.chatId || copy.firstChatId === chat.chatId
    ? copy
    : { ...copy, firstChatId: chat.chatId };
}

/** The id a copy of the chat is read under. */
function publishedIdOf(chat: RequestedChat): string {
  return chat.publication.kind === "known"
    ? chat.publication.chatId
    : chat.chatId;
}

/** The open copies of the chat, under its first id or the one it is published under. */
function openCopiesOf(
  chat: RequestedChat,
  ownerUserId: string,
  canvas: EpicCanvasState | undefined,
): readonly PublishedChatTileRef[] {
  return tilesOf(canvas)
    .filter(isPublishedChatTileRef)
    .filter(
      (copy) =>
        copy.ownerUserId === ownerUserId &&
        copy.ownerHostId === chat.hostId &&
        (copy.chatId === chat.chatId || copy.chatId === publishedIdOf(chat)),
    );
}

export interface LiveChatTab {
  readonly tile: EpicArtifactRef;
  readonly standing: ChatTabStanding;
  /**
   * The canvas finds this tab by its own ref. An earlier tab at the address can
   * match that ref too, and would come to the front in its place.
   */
  readonly found: boolean;
}

/** The live tabs at the chat's address, each with what it is to `ownerUserId`. */
export function liveTabsOf(
  chat: Pick<RequestedChat, "taskId" | "hostId" | "chatId">,
  ownerUserId: string,
  canvas: EpicCanvasState | undefined,
): readonly LiveChatTab[] {
  if (canvas === undefined) return [];
  return tilesOf(canvas).flatMap((tile) => {
    if (
      tile.type !== "chat" ||
      tile.id !== chat.chatId ||
      tile.hostId !== chat.hostId
    )
      return [];
    const tab = {
      epicId: chat.taskId,
      chatId: tile.id,
      hostId: tile.hostId,
      instanceId: tile.instanceId,
      ownerUserId: tile.ownerUserId,
    };
    return [
      {
        tile,
        standing: chatTabStanding(tab, ownerUserId),
        found: findPaneTabForRef(canvas, tile)?.instanceId === tile.instanceId,
      },
    ];
  });
}

function tilesOf(
  canvas: EpicCanvasState | undefined,
): ReadonlyArray<EpicCanvasTileRef> {
  return Object.values(canvas?.tilesByInstanceId ?? {}).filter(
    (tile) => tile !== undefined,
  );
}

const issued = new WeakSet<CopyReplacement>();

function issue(
  copy: PublishedChatTileRef,
  chat: EpicCanvasTileRef,
): CopyReplacement {
  const replacement = Object.freeze({
    [ISSUED]: true as const,
    copy,
    chat: Object.freeze({ ...chat, instanceId: uuidv4() }),
  });
  issued.add(replacement);
  return replacement;
}

export function isIssuedCopyReplacement(replacement: CopyReplacement): boolean {
  return issued.has(replacement);
}
