import { v4 as uuidv4 } from "uuid";
import {
  chatTabStanding,
  type ChatTabStanding,
} from "@/lib/chats/known-chat-tile-owner";
import type { ChatPublication } from "@/lib/chats/chat-publication";
import { finishedChatMoveHost } from "@/lib/chats/chat-live-move-state";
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
  const { live, asksCopy, openTabFirst, fresh, readingHostId } = question;
  const { ownerUserId } = chat;
  if (ownerUserId === null) return { kind: "live", tile: live, takes: [] };
  const tabs = liveTabsOf(chat, ownerUserId, question.canvas);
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
  if (copyDue && chat.publication.kind === "unanswered" && question.canAsk)
    return { kind: "ask-first" };
  if (
    current !== undefined &&
    (copyDue || (openTabFirst && !question.connected))
  )
    return { kind: "open-copy", tile: current, takes: [] };
  if (!copyDue) return openLive(opensLive, chat, question);
  const copy = makePublishedChatTileRef({
    taskId: chat.taskId,
    chatId: publishedIdOf(chat),
    ownerUserId,
    ownerHostId: chat.hostId,
    name: live.name,
    hostId: readingHostId,
  });
  return {
    kind: "new-copy",
    tile: copy,
    // Those made before its computer could say which id its copy is under.
    takes: copies.map((outdated) => issue(outdated, copy)),
  };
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

/** What a task and this device know of where a copy's chat has moved to. */
export interface CopyMoveEvidence {
  readonly refs: Readonly<Record<string, ChatRecordRef>>;
  readonly viewerUserId: string | null;
  /**
   * The chat is known to be published under another id than the copy's, so
   * what bears the copy's id is another chat.
   */
  readonly publishedUnderAnotherId: boolean;
}

/**
 * `copy` on the computer its chat moved to, for the same tab. `null` where
 * nothing records a move: a move this window saw finish, or a record of the
 * chat there with a later transfer than any on the copy's computer. That the
 * same person has a chat of that id on another computer is no sign of one.
 */
export function movedCopy(
  copy: PublishedChatTileRef,
  evidence: CopyMoveEvidence,
): CopyReplacement | null {
  if (evidence.publishedUnderAnotherId) return null;
  const finished =
    copy.ownerUserId === evidence.viewerUserId
      ? finishedChatMoveHost(copy.taskId, copy.chatId, copy.ownerHostId)
      : null;
  const ownerHostId = finished ?? laterTransferHost(copy, evidence.refs);
  return ownerHostId === null || ownerHostId === copy.ownerHostId
    ? null
    : issue(copy, { ...copy, ownerHostId });
}

function laterTransferHost(
  copy: PublishedChatTileRef,
  refs: Readonly<Record<string, ChatRecordRef>>,
): string | null {
  const records = Object.values(refs).filter(
    (ref) =>
      ref.chatId === copy.chatId &&
      ref.ownerUserId === copy.ownerUserId &&
      !ref.pendingMove,
  );
  const here = records.filter((ref) => ref.hostId === copy.ownerHostId);
  // A chat its computer made and never gave away is at 0, so a record there is
  // no transfer, also where the copy's computer has none left.
  const least = Math.max(0, ...here.map(transferOf));
  const later = records
    .filter((ref) => transferOf(ref) > least)
    .sort((a, b) => transferOf(b) - transferOf(a));
  return later.at(0)?.hostId ?? null;
}

function transferOf(ref: ChatRecordRef): number {
  return chatRecordWatermarkRank(ref.ownerEpoch);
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
