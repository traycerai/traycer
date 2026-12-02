import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { BOT_CONVERSATION_ATTACHMENTS_MAX } from "@traycer/protocol/host/bot/conversation-schemas";
import {
  botBoxDraftCleared,
  botBoxDraftsCleared,
  botBoxDraftsForgotten,
  botBoxDraftsRead,
  botBoxDraftsReading,
  createBotBoxDraftStorage,
  isCurrentBotBoxDraftsRead,
  replyOnStoredBotBoxDraft,
  retireBotBoxDraftWrites,
  storedBotBoxDrafts,
  storedBoxDraftsOf,
  type BotBoxDraftImagesRead,
  type BotBoxDraftsTextRead,
  type PersistedBotBoxDrafts,
  type StoredBoxDrafts,
} from "@/lib/bots/bot-box-draft-storage";
import type { BotReplyTarget } from "@/lib/bots/bot-reply-target";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { basePersistOptions, botBoxDraftsKey } from "@/lib/persist";
import { draftsServedByMainProcess } from "@/lib/persist/desktop-drafts";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { BOT_BOX_DRAFTS_ROUTE_KEY } from "@traycer-clients/shared/bot-box-draft-operations";

/**
 * A member's answer to one question of a bot's question card (Tracy Bots,
 * decisions 121 and 122) as they are making it, and the answer they sent
 * while the question waits for the bot's host to settle it.
 */
export interface BotAnswerDraft {
  readonly chosen: ReadonlyArray<string>;
  readonly typed: string;
  /**
   * The answer sent: held from the send until the question shows settled,
   * whether the host took it at once or queued it for a bot's host that is
   * away; `null` before a send, and again after a send that failed.
   */
  readonly sent: BotSentAnswer | null;
  /**
   * For a sent answer whose send failed after it may have reached the host:
   * the transcript's baseline when it was sent. A later baseline - the
   * subscription resynced, or a new session subscribed - shows whether it
   * landed: settled, or still open and given back to edit. `null` otherwise.
   */
  readonly unsureSince: BotTranscriptBaseline | null;
  /**
   * For a sent answer the bot's host refused because a question of that send
   * was settled already (`E_BOT_QUESTION_ALREADY_SETTLED`): the send's
   * questions, by their keys joined with newlines. The answer stays held as
   * sent until one of those questions shows settled here, which moves it or
   * spends it; any of them still open then go back to edit. `null` otherwise.
   */
  readonly heldForSettlement: string | null;
}

/**
 * A transcript's baseline (`transcriptBaselineEpoch`) and the session store
 * that seated it. A store the registry replaces, evicted while idle, starts
 * its epochs again, so the epoch alone cannot tell its baseline from the one
 * before.
 */
export interface BotTranscriptBaseline {
  /** The session's `sessionGeneration`. */
  readonly store: number;
  /** `NO_TRANSCRIPT_BASELINE` until the store seats one. */
  readonly epoch: number;
}

export interface BotSentAnswer {
  readonly text: string;
  readonly skipped: boolean;
}

/** What a thread's box holds unsent. */
export interface BotThreadBoxDraft {
  readonly text: string;
  /** The box's document, images and chips included; `null` for text put there from outside it. */
  readonly content: JsonContent | null;
  /** Kept as stored, never bumped by typing, so the box loads its draft once. */
  readonly seedId: number;
  /**
   * The message of the box's conversation the member chose to reply to,
   * kept with the draft until it is sent or the reply is cancelled;
   * `null` for none. A box holding nothing else keeps it too.
   */
  readonly replyTo: BotReplyTarget | null;
}

/**
 * One move of a member's answers that someone else's settlement overtook,
 * taken off their question cards: its block of lines, waiting for the
 * box. The store keeps it until a send that carried it went, so it is never
 * in neither: waiting for a box, then beside the kept draft that holds it
 * (`draftMoves`), which a send of that draft carries again. A box cleared by
 * the person drops it.
 */
export interface BotCarriedBlock {
  /** Which move it is: the box adds each id once, and says by it what it holds. */
  readonly id: number;
  readonly block: string;
  /** Carried by a send still out: no box adds it until that send failed. */
  readonly sending: boolean;
}

/**
 * Where a send that carries moves is: `out` until the host answers, then
 * `went`, which lets them go, or `failed`, which gives them back.
 */
export type BotCarrySend = "out" | "went" | "failed";

/** A signed-in identity, by its account id: `null` for one without. */
export interface BotDraftsOwner {
  readonly userId: string | null;
}

/**
 * What an account's retirement adds below a box's kept draft: a move's
 * lines, or a failed send offered back, with the message it replied to.
 */
export type BotRetiredPart =
  | { readonly kind: "move"; readonly block: string }
  | {
      readonly kind: "unsent";
      readonly content: JsonContent;
      readonly replyTo: BotReplyTarget | null;
    };

/** A box's kept draft, `null` for none, with `parts` added below it. */
export type BotRetireFold = (
  kept: BotThreadBoxDraft | null,
  parts: ReadonlyArray<BotRetiredPart>,
) => BotThreadBoxDraft;

/** What a box holds as the person types, and the moves whose lines it holds (`held`). */
export interface BotBoxTyped {
  readonly text: string;
  /** The box's document, images and chips included; `null` for an empty box. */
  readonly content: JsonContent | null;
  readonly held: ReadonlyArray<number>;
}

/**
 * What a box says under it about a question card's answers, until the box
 * sends or another takes its place: who settled them first, the person's
 * answers now in the box; that answers did not reach the bot's host, by
 * their {@link answerDraftKey}s (`keys`), still on their cards; or both, the
 * failure under the moved line, never in its place. The failure goes once
 * the person types or a card sends again, or once none of its answers is on
 * a card any more, moved, spent or dropped; the moved line stays.
 */
export type BotBoxNotice =
  | { readonly kind: "moved"; readonly text: string }
  | { readonly kind: "answer-failed"; readonly keys: ReadonlyArray<string> }
  | {
      readonly kind: "moved-answer-failed";
      readonly text: string;
      readonly keys: ReadonlyArray<string>;
    };

/** `notice` without the failure it says, `null` where that was all it said. */
export function withoutAnswerFailure(
  notice: BotBoxNotice,
): BotBoxNotice | null {
  if (notice.kind === "answer-failed") return null;
  if (notice.kind === "moved-answer-failed") {
    return { kind: "moved", text: notice.text };
  }
  return notice;
}

/** What one move takes off its cards: its block of lines and the line under the box. */
export interface BotAnswersMove {
  readonly block: string;
  readonly notice: string;
}

/**
 * A box whose stored draft names images still being read back: it
 * waits, read-only, while every other box holds its draft.
 */
export interface BotReadingBox {
  /** The stored draft's text. */
  readonly text: string;
  /**
   * The message the draft replies to: the stored draft's, or the one chosen
   * or cancelled for the box while it waits, which its draft takes
   * once read back.
   */
  readonly replyTo: BotReplyTarget | null;
}

/** A message a box sent that never reached the conversation. */
export interface BotUnsentMessage {
  /** The replacement's original session: null is trunk; absent is unknown. */
  readonly sessionThreadId?: string | null;
  /** As the box showed it. */
  readonly text: string;
  /** As it was sent: each mention as its member's token. */
  readonly wire: string;
  /** The failed message it was to replace; `null` for a new message. */
  readonly supersedes: string | null;
  /** The box's document as it was sent: its chips, and its images' bytes. */
  readonly content: JsonContent;
  /** The moves whose lines `content` holds: whatever holds the message holds them. */
  readonly held: ReadonlyArray<number>;
  /** The message it replied to, as the box named it; `null` for none. */
  readonly replyTo: BotReplyTarget | null;
}

/**
 * Files dropped or picked onto a box while it read its draft's images,
 * waiting for its editor. `claimed` while the box has taken them and is
 * preparing and inserting them.
 */
export interface BotHeldDrop {
  readonly id: number;
  readonly files: ReadonlyArray<File>;
  readonly fileUrlPaths: ReadonlyArray<string>;
  readonly claimed: boolean;
}

/** A held batch's entries: its files, then its file references. */
function heldEntryCount(
  drop: Pick<BotHeldDrop, "files" | "fileUrlPaths">,
): number {
  return drop.files.length + drop.fileUrlPaths.length;
}

/** A lookup misses for a bot or key with nothing kept. */
type ByBot<T> = Readonly<
  Partial<Record<string, Readonly<Partial<Record<string, T>>>>>
>;

interface BotDraftsState {
  /** By bot, then by {@link answerDraftKey}. */
  readonly answers: ByBot<BotAnswerDraft>;
  /**
   * By bot, then by the message the thread hangs off, or by the channel's
   * conversation for the channel's own box.
   */
  readonly threadBoxes: ByBot<BotThreadBoxDraft>;
  /**
   * A box's send that failed while the box held a newer draft, or after the
   * box was gone, offered back beside that draft; keyed as `threadBoxes`.
   */
  readonly unsentBoxes: ByBot<BotUnsentMessage>;
  /** Answers moved off question cards, in order, until a box holds them; keyed as `threadBoxes`. */
  readonly boxCarries: ByBot<ReadonlyArray<BotCarriedBlock>>;
  /**
   * The moves each box's kept draft holds, let go when the draft took them:
   * a send of that draft carries them back into `boxCarries` (`sendCarry`),
   * since the box empties as it sends. Keyed as `threadBoxes`.
   */
  readonly draftMoves: ByBot<ReadonlyArray<BotCarriedBlock>>;
  /** What each box says under it about question cards' answers; keyed as `threadBoxes`. */
  readonly boxNotices: ByBot<BotBoxNotice>;
  /**
   * Bumped each time the account signed in retires (`retire`): a change made
   * for an earlier one does nothing ({@link useBotDraftActions}).
   */
  readonly generation: number;
  /**
   * The identity whose drafts the store holds, named at each retirement
   * (`retire`); `null` while none is signed in, and before the first is. The
   * bot tab shows none of the store while another is signed in
   * (`useBotDraftsAdmitted`).
   */
  readonly owner: BotDraftsOwner | null;
  /**
   * Whether `owner`'s own stored drafts are read: `false` from the retirement
   * that names an account until that account's read ends, read or failed, or
   * until their text is read where some have images still to read back
   * (`boxesReading`). The bot tab shows none of the store until then
   * (`useBotDraftsAdmitted`), so nothing typed in an empty box replaces a
   * draft it never showed.
   */
  readonly ownDraftsRead: boolean;
  /**
   * The boxes whose stored drafts name images still being read back, keyed
   * as `threadBoxes`, which holds none of them until its own images are. Each
   * waits on its own (`useKeptBoxDraft`): a read that never ends holds that
   * box, never the tab or another box.
   */
  readonly boxesReading: ByBot<BotReadingBox>;
  /**
   * Files held for a box that was still reading its draft's images when they
   * were dropped or picked, in drop order, keyed as `threadBoxes`; never
   * stored. The box takes them into its editor one batch at a time once it is
   * ready (`claimDrop`). An account's retirement drops them all, and
   * forgetting a bot drops its own.
   */
  readonly boxDrops: ByBot<ReadonlyArray<BotHeldDrop>>;
  /**
   * Bumped for a bot each time it is forgotten: files picked through a picker
   * opened on one of its boxes before then are held nowhere (`holdDrop`).
   */
  readonly dropEpochs: Readonly<Partial<Record<string, number>>>;
  /** Keeps a card's draft; `null` drops it, and any failure's word of it. */
  readonly setAnswer: (
    botId: string,
    key: string,
    draft: BotAnswerDraft | null,
  ) => void;
  /**
   * Takes the card drafts `keys` that are still kept off their cards, at
   * once, into the box `boxKey`: `compose` makes the move from them, or
   * `null` where none holds anything of the person's, and the drafts are
   * dropped either way. A card drawn twice moves its drafts once: the second
   * finds them gone and changes nothing.
   */
  readonly moveAnswers: (
    botId: string,
    boxKey: string,
    keys: ReadonlyArray<string>,
    compose: (
      drafts: ReadonlyArray<readonly [string, BotAnswerDraft]>,
    ) => BotAnswersMove | null,
  ) => void;
  /** The box's send carries the moves `held`; `stage` says where it is. */
  readonly sendCarry: (
    botId: string,
    boxKey: string,
    held: ReadonlyArray<number>,
    stage: BotCarrySend,
  ) => void;
  /**
   * Says `notice` under the box; `null` says nothing. A failure said where
   * the box says who answered first goes under that line.
   */
  readonly noticeBox: (
    botId: string,
    boxKey: string,
    notice: BotBoxNotice | null,
  ) => void;
  /**
   * Keeps what the person put in that box, with the message it replies to,
   * and the moves `box.held` it now holds stop waiting, in the one change:
   * from then on the kept draft is their copy, until a send of it carries
   * them again (`draftMoves`). An empty box drops them, and keeps nothing
   * where it replies to none.
   */
  readonly typeThreadBox: (
    botId: string,
    anchorMessageId: string,
    box: BotBoxTyped,
  ) => void;
  /** Sets the message that box replies to, its draft left as it is; `null` cancels the reply. */
  readonly setReplyTarget: (
    botId: string,
    anchorMessageId: string,
    target: BotReplyTarget | null,
  ) => void;
  /** Offers `unsent` back in that box; `null` takes the offer away. */
  readonly offerUnsent: (
    botId: string,
    anchorMessageId: string,
    unsent: BotUnsentMessage | null,
  ) => void;
  /**
   * Drops the stored draft of a box still waiting for its images
   * (`boxesReading`), images and all: the box is empty from then on.
   */
  readonly discardReadingBox: (botId: string, key: string) => void;
  /**
   * Holds a drop's or a pick's entries for that box, files first, as many as
   * fit under a message's image count with the entries held for it already,
   * taken or not; how many it held. `null` where the bot was forgotten since
   * `epoch` was read (`dropEpochs`): nothing is held then, and nothing is
   * refused.
   */
  readonly holdDrop: (
    botId: string,
    key: string,
    epoch: number,
    transfer: Pick<BotHeldDrop, "files" | "fileUrlPaths">,
  ) => number | null;
  /**
   * Takes the first batch held for that box, where it is not taken already;
   * `null` where nothing is held or the first batch is taken. Only the first
   * is ever taken, so batches land in drop order.
   */
  readonly claimDrop: (botId: string, key: string) => BotHeldDrop | null;
  /** Whether that batch is still held for that box, and taken. */
  readonly dropClaimHolds: (botId: string, key: string, id: number) => boolean;
  /** That batch landed or was refused: it is held no more. */
  readonly settleDrop: (botId: string, key: string, id: number) => void;
  /** None of that batch landed: it waits to be taken again. */
  readonly releaseDrop: (botId: string, key: string, id: number) => void;
  /** Drops every draft of the bot: it is gone. */
  readonly forgetBot: (botId: string) => void;
  /**
   * Drops the bot's card answers, and any failure's word of them: the Tracy
   * surface closed. Its boxes' drafts and moved lines stay.
   */
  readonly closeBot: (botId: string) => void;
  /**
   * The account signed in is retiring - it signed out, or another signed in
   * (`BotDraftsPersistLifecycleBridge`). Each box's failed send offered back,
   * then the moves still in the store that it does not hold, a send's still
   * out included, go below that box's kept draft (`fold` makes it), or below
   * the one stored for it where the account's drafts are still being read and
   * the box did not change meanwhile; what it keeps is written under the
   * account's own key at once, and then the store holds nothing: no card
   * answer, draft, move or line of that account's reaches the next. `owner`,
   * the identity signed in next (`null` for none), owns it from then.
   */
  readonly retire: (fold: BotRetireFold, owner: BotDraftsOwner | null) => void;
}

/** The store's changes a component makes, for {@link useBotDraftActions}. */
export type BotDraftActions = Pick<
  BotDraftsState,
  | "setAnswer"
  | "moveAnswers"
  | "sendCarry"
  | "noticeBox"
  | "typeThreadBox"
  | "setReplyTarget"
  | "offerUnsent"
  | "discardReadingBox"
  | "holdDrop"
  | "claimDrop"
  | "dropClaimHolds"
  | "settleDrop"
  | "releaseDrop"
>;

/** Which question of which bot row a card draft answers. */
export function answerDraftKey(
  questionMessageId: string,
  questionIndex: number,
): string {
  return `${questionMessageId}#${String(questionIndex)}`;
}

function withEntry<T>(
  byBot: ByBot<T>,
  botId: string,
  key: string,
  entry: T | null,
): ByBot<T> {
  const entries = { ...byBot[botId] };
  if (entry === null) delete entries[key];
  else entries[key] = entry;
  const next = { ...byBot };
  if (Object.keys(entries).length === 0) delete next[botId];
  else next[botId] = entries;
  return next;
}

/**
 * The boxes' drafts the store changed while the stored ones were being read,
 * by bot and box (`boxKey`), and the bots it forgot then, until that read
 * ends: neither the merge nor a waiting box's images read back
 * (`storedBoxRead`) brings back a stored draft they name, a cleared or
 * forgotten one included, however many writes landed since. The merged
 * drafts are written as soon as they are read, or their text is, since
 * nothing was written before. A box whose reply alone changed then
 * (`targets`) keeps its stored draft under the reply chosen
 * (`withTargetsOnStored`), as do its images read back.
 */
const changedDuringRead = {
  keys: new Set<string>(),
  bots: new Set<string>(),
  targets: new Map<string, TargetChange>(),
};

/** A reply chosen or cancelled for a box while the stored drafts were read. */
interface TargetChange {
  readonly botId: string;
  readonly key: string;
  readonly target: BotReplyTarget | null;
}
let readingStoredDrafts = false;
/** The newest read's number: a read an account's retirement overtook merges nothing. */
let storedRead = 0;

function boxKey(botId: string, key: string): string {
  return JSON.stringify([botId, key]);
}

function noteBoxChange(botId: string, key: string | null): void {
  if (!readingStoredDrafts) return;
  if (key === null) changedDuringRead.bots.add(botId);
  else changedDuringRead.keys.add(boxKey(botId, key));
}

/**
 * Notes a reply chosen or cancelled for a box while the stored drafts are
 * being read: choosing whom to reply to is no edit of the box's
 * draft, so the stored one stays, under that reply. `false` once they were
 * read.
 */
function noteTargetChange(
  botId: string,
  key: string,
  target: BotReplyTarget | null,
): boolean {
  if (!readingStoredDrafts) return false;
  changedDuringRead.targets.set(boxKey(botId, key), { botId, key, target });
  return true;
}

/**
 * `threadBoxes` with each box whose reply alone changed during the read
 * holding its stored draft under the reply chosen then; a box with nothing
 * stored keeps what it holds, as does a box typed in, cleared or forgotten
 * then, whose own draft wins over the stored one. The same object where
 * none changes.
 */
function withTargetsOnStored(
  threadBoxes: ByBot<BotThreadBoxDraft>,
  stored: StoredBoxDrafts,
): ByBot<BotThreadBoxDraft> {
  let next = threadBoxes;
  for (const [at, { botId, key, target }] of changedDuringRead.targets) {
    if (changedDuringRead.bots.has(botId) || changedDuringRead.keys.has(at)) {
      continue;
    }
    const draft = stored[botId]?.[key];
    if (draft !== undefined) {
      next = withEntry(next, botId, key, { ...draft, replyTo: target });
    }
  }
  return next;
}

/**
 * `threadBoxes` without the box of each reply that alone changed during the
 * read, for a retirement that cannot read what is stored: such an entry holds
 * the reply alone, and written over the stored draft it is unknown to, it
 * would replace that draft. The reply goes with the account's other unsaved
 * state, and the stored draft stays as stored. The same object where none is
 * dropped, so nothing is written for it.
 */
function withoutTargetsOnly(
  threadBoxes: ByBot<BotThreadBoxDraft>,
): ByBot<BotThreadBoxDraft> {
  let next = threadBoxes;
  for (const [at, { botId, key }] of changedDuringRead.targets) {
    if (changedDuringRead.bots.has(botId) || changedDuringRead.keys.has(at)) {
      continue;
    }
    if (next[botId]?.[key] !== undefined) {
      next = withEntry(next, botId, key, null);
    }
  }
  return next;
}

function clearChangedDuringRead(): void {
  changedDuringRead.keys.clear();
  changedDuringRead.bots.clear();
  changedDuringRead.targets.clear();
}

// No account's drafts until one signs in: the bridge points the store at that
// account's key and reads it.
const PERSIST_OPTIONS = basePersistOptions(botBoxDraftsKey(null));

/** Numbers each move of card answers into a box, so the box adds each once. */
let carryCount = 0;

/** Numbers each batch held for a box (`holdDrop`). */
let heldDropCount = 0;

/** The carries without the moves `held` for that box; `null` where it holds none of them. */
function carriesWithout(
  carries: ByBot<ReadonlyArray<BotCarriedBlock>>,
  botId: string,
  key: string,
  held: ReadonlyArray<number>,
): ByBot<ReadonlyArray<BotCarriedBlock>> | null {
  const blocks = carries[botId]?.[key];
  const left = withoutHeld(blocks, held);
  return left === (blocks ?? null)
    ? null
    : withEntry(carries, botId, key, left);
}

/** `blocks` without the moves `held`, the same array where it holds none of them. */
function withoutHeld(
  blocks: ReadonlyArray<BotCarriedBlock> | undefined,
  held: ReadonlyArray<number>,
): ReadonlyArray<BotCarriedBlock> | null {
  if (blocks === undefined) return null;
  const left = blocks.filter((item) => !held.includes(item.id));
  if (left.length === blocks.length) return blocks;
  return left.length === 0 ? null : left;
}

/** A box, by its bot and its key. */
interface BoxAt {
  readonly botId: string;
  readonly key: string;
}

/**
 * What a box's keep changes of the moves: those `held` leave the carries
 * for its draft's moves, which a cleared draft drops. Empty where neither
 * changes.
 */
function keptMoves(
  state: BotDraftsState,
  at: BoxAt,
  held: ReadonlyArray<number>,
  cleared: boolean,
): Partial<Pick<BotDraftsState, "boxCarries" | "draftMoves">> {
  const blocks = state.boxCarries[at.botId]?.[at.key] ?? [];
  const taken = blocks.filter((item) => held.includes(item.id));
  const kept = state.draftMoves[at.botId]?.[at.key];
  const carried: Partial<Pick<BotDraftsState, "boxCarries">> =
    taken.length === 0
      ? {}
      : {
          boxCarries: withEntry(
            state.boxCarries,
            at.botId,
            at.key,
            withoutHeld(blocks, held),
          ),
        };
  if (cleared) {
    return kept === undefined
      ? carried
      : {
          ...carried,
          draftMoves: withEntry(state.draftMoves, at.botId, at.key, null),
        };
  }
  if (taken.length === 0) return carried;
  return {
    ...carried,
    draftMoves: withEntry(state.draftMoves, at.botId, at.key, [
      ...(kept ?? []),
      ...taken.map((item) => ({ ...item, sending: false })),
    ]),
  };
}

/**
 * The moves `held` for that box carried by a send now out: back from its
 * draft's moves where the draft took them, and marked `sending`. `null`
 * where none changes.
 */
function sentMoves(
  state: BotDraftsState,
  at: BoxAt,
  held: ReadonlyArray<number>,
): Partial<Pick<BotDraftsState, "boxCarries" | "draftMoves">> | null {
  const fromDraft =
    state.draftMoves[at.botId]?.[at.key]?.filter((item) =>
      held.includes(item.id),
    ) ?? [];
  const carries =
    fromDraft.length === 0
      ? state.boxCarries
      : withEntry(state.boxCarries, at.botId, at.key, [
          ...(state.boxCarries[at.botId]?.[at.key] ?? []),
          ...fromDraft,
        ]);
  const boxCarries = carriesMarked(carries, at, held, true) ?? carries;
  if (fromDraft.length === 0) {
    return boxCarries === state.boxCarries ? null : { boxCarries };
  }
  return {
    boxCarries,
    draftMoves: withEntry(
      state.draftMoves,
      at.botId,
      at.key,
      withoutHeld(state.draftMoves[at.botId]?.[at.key], held),
    ),
  };
}

/** The carries with the moves `held` for that box marked `sending`; `null` where none changes. */
function carriesMarked(
  carries: ByBot<ReadonlyArray<BotCarriedBlock>>,
  at: BoxAt,
  held: ReadonlyArray<number>,
  sending: boolean,
): ByBot<ReadonlyArray<BotCarriedBlock>> | null {
  const blocks = carries[at.botId]?.[at.key];
  if (
    blocks?.some(
      (item) => held.includes(item.id) && item.sending !== sending,
    ) !== true
  ) {
    return null;
  }
  return withEntry(
    carries,
    at.botId,
    at.key,
    blocks.map((item) =>
      held.includes(item.id) ? { ...item, sending } : item,
    ),
  );
}

/**
 * The boxes' drafts with what retirement adds below each (`retiredParts`):
 * below the draft the store keeps for that box, else below `unread`'s, the
 * one stored for it that the store has not read yet. A box whose stored draft
 * storage could not read (`"unknown"`) takes nothing: what is stored for it
 * stays as it is, and its parts go with the account's other unsaved state.
 */
function retiredThreadBoxes(
  state: BotDraftsState,
  fold: BotRetireFold,
  unread: (botId: string, key: string) => BotThreadBoxDraft | null | "unknown",
): ByBot<BotThreadBoxDraft> {
  let threadBoxes = state.threadBoxes;
  for (const botId of new Set([
    ...Object.keys(state.boxCarries),
    ...Object.keys(state.unsentBoxes),
  ])) {
    const carries = state.boxCarries[botId] ?? {};
    const offers = state.unsentBoxes[botId] ?? {};
    for (const key of new Set([
      ...Object.keys(carries),
      ...Object.keys(offers),
    ])) {
      const parts = retiredParts(offers[key], carries[key]);
      if (parts.length === 0) continue;
      const below = threadBoxes[botId]?.[key] ?? unread(botId, key);
      if (below === "unknown") continue;
      threadBoxes = withEntry(threadBoxes, botId, key, fold(below, parts));
    }
  }
  return threadBoxes;
}

/** What a box says once `notice` comes: a failure goes under a moved line, never in its place. */
function noticeAfter(
  said: BotBoxNotice | undefined,
  notice: BotBoxNotice | null,
): BotBoxNotice | null {
  if (notice?.kind !== "answer-failed" || said === undefined) return notice;
  if (said.kind === "moved") {
    return { kind: "moved-answer-failed", text: said.text, keys: notice.keys };
  }
  return { ...said, keys: [...new Set([...said.keys, ...notice.keys])] };
}

/**
 * The bot's box notices once its card answers are `answers`: each failure
 * names only the answers still on their cards, and one left naming none
 * goes, the moved line it was under staying. A failure lives no longer than
 * its answers on the cards, however they left: moved, spent, or dropped.
 * The same object where nothing changes.
 */
function failuresStillOnCards(
  boxNotices: ByBot<BotBoxNotice>,
  botId: string,
  answers: ByBot<BotAnswerDraft>,
): ByBot<BotBoxNotice> {
  const onCards = answers[botId] ?? {};
  let next = boxNotices;
  for (const [key, said] of Object.entries(boxNotices[botId] ?? {})) {
    if (said === undefined || said.kind === "moved") continue;
    const keys = said.keys.filter((answer) => onCards[answer] !== undefined);
    if (keys.length === said.keys.length) continue;
    next = withEntry(
      next,
      botId,
      key,
      keys.length === 0 ? withoutAnswerFailure(said) : { ...said, keys },
    );
  }
  return next;
}

/**
 * The draft a box holds; for a box still waiting for its draft's images,
 * which holds none of it, the reply its waiting mark holds alone, so
 * what is typed there goes under that reply.
 */
function heldDraft(
  state: BotDraftsState,
  botId: string,
  key: string,
): BotThreadBoxDraft | undefined {
  const draft = state.threadBoxes[botId]?.[key];
  if (draft !== undefined) return draft;
  const waiting = state.boxesReading[botId]?.[key];
  return waiting === undefined
    ? undefined
    : { text: "", content: null, seedId: 0, replyTo: waiting.replyTo };
}

/**
 * What a box keeps once the person typed `text` and `content` in it: that,
 * under the message its draft replies to; nothing for an empty box that
 * replies to none.
 */
function typedDraft(
  current: BotThreadBoxDraft | undefined,
  text: string,
  content: JsonContent | null,
): BotThreadBoxDraft | null {
  const replyTo = current?.replyTo ?? null;
  if (text.length === 0 && content === null && replyTo === null) return null;
  return { text, content, seedId: current?.seedId ?? 0, replyTo };
}

/**
 * What retirement adds below a box's kept draft: the failed send it offers
 * back, then the moves still waiting that the send does not hold.
 */
function retiredParts(
  offer: BotUnsentMessage | undefined,
  blocks: ReadonlyArray<BotCarriedBlock> | undefined,
): ReadonlyArray<BotRetiredPart> {
  const parts: Array<BotRetiredPart> =
    offer === undefined
      ? []
      : [{ kind: "unsent", content: offer.content, replyTo: offer.replyTo }];
  for (const item of blocks ?? []) {
    if (offer?.held.includes(item.id) !== true) {
      parts.push({ kind: "move", block: item.block });
    }
  }
  return parts;
}

/**
 * What a member has not sent yet: a card's answer, and what a thread's box
 * or the channel's holds, typed or moved there off a card someone else
 * settled first. Kept above the channel panes, so switching channels or
 * reopening a thread preserves it; a send consumes what it carried.
 * Forgetting a bot drops its drafts; closing the Tracy surface drops its
 * card answers only. Moves waiting for their box, failed sends offered back,
 * and what each box says under it, are kept in memory only, until the
 * account retires: its offers and moves go into its boxes' drafts then.
 *
 * The boxes' drafts are kept on this device too (Tracy Bots T158), so a box
 * shows what it held after the app restarts: stored under the signed-in
 * account's key as the person types, read back once that account signs in
 * (`createBotBoxDraftStorage`, `BotDraftsPersistLifecycleBridge`). What a box
 * did while they were read, typing or clearing, wins over what was stored
 * for it. A box whose stored draft names images waits for them on its own
 * (`boxesReading`).
 */
export const useBotDraftsStore = create<BotDraftsState>()(
  persist(
    (set, get) => ({
      answers: {},
      threadBoxes: {},
      unsentBoxes: {},
      boxCarries: {},
      draftMoves: {},
      boxNotices: {},
      generation: 0,
      owner: null,
      ownDraftsRead: true,
      boxesReading: {},
      boxDrops: {},
      dropEpochs: {},
      setAnswer: (botId, key, draft) =>
        set((state) => {
          const answers = withEntry(state.answers, botId, key, draft);
          if (draft !== null) return { answers };
          return {
            answers,
            boxNotices: failuresStillOnCards(state.boxNotices, botId, answers),
          };
        }),
      moveAnswers: (botId, boxKey, keys, compose) =>
        set((state) => {
          const kept = state.answers[botId] ?? {};
          const taken: Array<readonly [string, BotAnswerDraft]> = [];
          for (const key of keys) {
            const draft = kept[key];
            if (draft !== undefined) taken.push([key, draft]);
          }
          if (taken.length === 0) return state;
          let answers = state.answers;
          for (const [key] of taken) {
            answers = withEntry(answers, botId, key, null);
          }
          const boxNotices = failuresStillOnCards(
            state.boxNotices,
            botId,
            answers,
          );
          const move = compose(taken);
          if (move === null) return { answers, boxNotices };
          carryCount += 1;
          const earlier = state.boxCarries[botId]?.[boxKey] ?? [];
          // A failure the box says stays under the new line while an answer
          // it was about is still on a card.
          const said = boxNotices[botId]?.[boxKey];
          return {
            answers,
            boxCarries: withEntry(state.boxCarries, botId, boxKey, [
              ...earlier,
              { id: carryCount, block: move.block, sending: false },
            ]),
            boxNotices: withEntry(
              boxNotices,
              botId,
              boxKey,
              said === undefined || said.kind === "moved"
                ? { kind: "moved", text: move.notice }
                : {
                    kind: "moved-answer-failed",
                    text: move.notice,
                    keys: said.keys,
                  },
            ),
          };
        }),
      sendCarry: (botId, boxKey, held, stage) =>
        set((state) => {
          const at = { botId, key: boxKey };
          if (stage === "out") return sentMoves(state, at, held) ?? state;
          const boxCarries =
            stage === "went"
              ? carriesWithout(state.boxCarries, botId, boxKey, held)
              : carriesMarked(state.boxCarries, at, held, false);
          return boxCarries === null ? state : { boxCarries };
        }),
      noticeBox: (botId, boxKey, notice) =>
        set((state) => {
          const said = state.boxNotices[botId]?.[boxKey];
          if (notice === null && said === undefined) return state;
          return {
            boxNotices: withEntry(
              state.boxNotices,
              botId,
              boxKey,
              noticeAfter(said, notice),
            ),
          };
        }),
      typeThreadBox: (botId, anchorMessageId, box) => {
        const { text, content, held } = box;
        const state = get();
        const cleared = text.length === 0 && content === null;
        const carried = keptMoves(
          state,
          { botId, key: anchorMessageId },
          held,
          cleared,
        );
        const current = heldDraft(state, botId, anchorMessageId);
        if (
          (current?.text ?? "") === text &&
          (current?.content ?? null) === content
        ) {
          if (Object.keys(carried).length > 0) set(carried);
          return;
        }
        noteBoxChange(botId, anchorMessageId);
        // Cleared or sent: what it kept that this window could not show goes too.
        if (cleared) botBoxDraftCleared(botId, anchorMessageId);
        set({
          ...carried,
          threadBoxes: withEntry(
            state.threadBoxes,
            botId,
            anchorMessageId,
            typedDraft(current, text, content),
          ),
        });
      },
      setReplyTarget: (botId, anchorMessageId, target) => {
        const waiting = get().boxesReading[botId]?.[anchorMessageId];
        if (waiting === undefined) {
          replyOnKeptBox(botId, anchorMessageId, target);
        } else {
          replyOnWaitingBox(botId, anchorMessageId, waiting, target);
        }
      },
      offerUnsent: (botId, anchorMessageId, unsent) =>
        set((state) =>
          unsent === null &&
          state.unsentBoxes[botId]?.[anchorMessageId] === undefined
            ? state
            : {
                unsentBoxes: withEntry(
                  state.unsentBoxes,
                  botId,
                  anchorMessageId,
                  unsent,
                ),
              },
        ),
      discardReadingBox: (botId, key) => {
        if (get().boxesReading[botId]?.[key] === undefined) return;
        // Changed while the stored drafts are read: the merge keeps none of
        // its stored draft, and the write after it removes that. A reply
        // chosen for it goes with it.
        noteBoxChange(botId, key);
        botBoxDraftCleared(botId, key);
        set((state) => ({
          boxesReading: withEntry(state.boxesReading, botId, key, null),
        }));
      },
      holdDrop: (botId, key, epoch, transfer) => {
        const state = get();
        if ((state.dropEpochs[botId] ?? 0) !== epoch) return null;
        const held = state.boxDrops[botId]?.[key] ?? [];
        const room = Math.max(
          0,
          BOT_CONVERSATION_ATTACHMENTS_MAX -
            held.reduce((count, drop) => count + heldEntryCount(drop), 0),
        );
        const files = transfer.files.slice(0, room);
        const fileUrlPaths = transfer.fileUrlPaths.slice(
          0,
          room - files.length,
        );
        const taken = files.length + fileUrlPaths.length;
        if (taken === 0) return 0;
        heldDropCount += 1;
        set({
          boxDrops: withEntry(state.boxDrops, botId, key, [
            ...held,
            { id: heldDropCount, files, fileUrlPaths, claimed: false },
          ]),
        });
        return taken;
      },
      claimDrop: (botId, key) => {
        const state = get();
        const held = state.boxDrops[botId]?.[key] ?? [];
        if (held.length === 0) return null;
        const [first, ...rest] = held;
        if (first.claimed) return null;
        const taken: BotHeldDrop = { ...first, claimed: true };
        set({
          boxDrops: withEntry(state.boxDrops, botId, key, [taken, ...rest]),
        });
        return taken;
      },
      dropClaimHolds: (botId, key, id) =>
        (get().boxDrops[botId]?.[key] ?? []).some(
          (drop) => drop.id === id && drop.claimed,
        ),
      settleDrop: (botId, key, id) =>
        set((state) => {
          const held = state.boxDrops[botId]?.[key] ?? [];
          const rest = held.filter((drop) => drop.id !== id);
          if (rest.length === held.length) return state;
          return {
            boxDrops: withEntry(
              state.boxDrops,
              botId,
              key,
              rest.length === 0 ? null : rest,
            ),
          };
        }),
      releaseDrop: (botId, key, id) =>
        set((state) => {
          const held = state.boxDrops[botId]?.[key] ?? [];
          if (!held.some((drop) => drop.id === id && drop.claimed)) {
            return state;
          }
          return {
            boxDrops: withEntry(
              state.boxDrops,
              botId,
              key,
              held.map((drop) =>
                drop.id === id ? { ...drop, claimed: false } : drop,
              ),
            ),
          };
        }),
      forgetBot: (botId) => {
        noteBoxChange(botId, null);
        botBoxDraftsForgotten(botId);
        set((state) => ({
          answers: withoutBot(state.answers, botId),
          threadBoxes: withoutBot(state.threadBoxes, botId),
          unsentBoxes: withoutBot(state.unsentBoxes, botId),
          boxCarries: withoutBot(state.boxCarries, botId),
          draftMoves: withoutBot(state.draftMoves, botId),
          boxNotices: withoutBot(state.boxNotices, botId),
          boxesReading: withoutBot(state.boxesReading, botId),
          boxDrops: withoutBot(state.boxDrops, botId),
          dropEpochs: {
            ...state.dropEpochs,
            [botId]: (state.dropEpochs[botId] ?? 0) + 1,
          },
        }));
      },
      closeBot: (botId) =>
        set((state) => {
          const answers = withoutBot(state.answers, botId);
          return {
            answers,
            boxNotices: failuresStillOnCards(state.boxNotices, botId, answers),
          };
        }),
      retire: (fold, owner) => {
        const state = get();
        const name =
          useBotDraftsStore.persist.getOptions().name ?? PERSIST_OPTIONS.name;
        // Still being read: a box this window did not change holds what is
        // stored for it, images by their hash, which the write keeps. Where
        // storage cannot read that, what it holds is unknown, not nothing.
        const stored = readingStoredDrafts ? storedBotBoxDrafts(name) : {};
        const threadBoxes = retiredThreadBoxes(
          {
            ...state,
            threadBoxes:
              stored === null
                ? withoutTargetsOnly(state.threadBoxes)
                : withTargetsOnStored(state.threadBoxes, stored),
          },
          fold,
          (botId, key) => {
            if (
              changedDuringRead.bots.has(botId) ||
              changedDuringRead.keys.has(boxKey(botId, key))
            ) {
              return null;
            }
            return stored === null ? "unknown" : (stored[botId]?.[key] ?? null);
          },
        );
        // Written under the retiring account's key, then nothing more is.
        if (threadBoxes !== state.threadBoxes) set({ threadBoxes });
        retireBotBoxDraftWrites(
          readingStoredDrafts
            ? {
                name,
                value: {
                  state: { threadBoxes },
                  version: PERSIST_OPTIONS.version,
                },
              }
            : null,
        );
        readingStoredDrafts = false;
        clearChangedDuringRead();
        set({
          answers: {},
          threadBoxes: {},
          unsentBoxes: {},
          boxCarries: {},
          draftMoves: {},
          boxNotices: {},
          boxesReading: {},
          boxDrops: {},
          generation: state.generation + 1,
          owner,
          // One without an account id has no drafts of its own to read.
          ownDraftsRead: owner === null || owner.userId === null,
        });
      },
    }),
    {
      ...PERSIST_OPTIONS,
      skipHydration: true,
      storage: createBotBoxDraftStorage({
        textRead: storedTextRead,
        boxRead: storedBoxRead,
      }),
      partialize: (state): PersistedBotBoxDrafts => ({
        threadBoxes: state.threadBoxes,
      }),
      merge: (persisted, current) => {
        // Nothing stored, or every box handed over as its images were read
        // back: the read ends with what the store holds.
        if (!isRecord(persisted) || !isCurrentBotBoxDraftsRead(storedRead)) {
          return current;
        }
        return {
          ...current,
          threadBoxes: mergedThreadBoxes(
            storedBoxDraftsOf(persisted.threadBoxes),
            current.threadBoxes,
          ),
        };
      },
      onRehydrateStorage: () => {
        readingStoredDrafts = true;
        const read = botBoxDraftsReading();
        storedRead = read;
        return (state, error) => {
          // An account that retired meanwhile, or a newer read, took it over.
          if (!isCurrentBotBoxDraftsRead(read)) return;
          readingStoredDrafts = false;
          const changed =
            changedDuringRead.keys.size > 0 ||
            changedDuringRead.bots.size > 0 ||
            changedDuringRead.targets.size > 0;
          clearChangedDuringRead();
          // Read or failed, the bot tab shows the store now, no box waiting:
          // after a failed read its boxes are empty, and nothing is written
          // over the stored.
          useBotDraftsStore.setState({ ownDraftsRead: true, boxesReading: {} });
          if (state === undefined || error !== undefined) return;
          // Where the text read already started the writes, this does nothing.
          botBoxDraftsRead({
            // The account's own key, which the bridge set before this read.
            name:
              useBotDraftsStore.persist.getOptions().name ??
              PERSIST_OPTIONS.name,
            version: PERSIST_OPTIONS.version,
            threadBoxes: state.threadBoxes,
            changedDuringRead: changed,
          });
        };
      },
    },
  ),
);

// A clear in any window empties every box this window shows, with the card
// answers, failed sends offered back, moves and files waiting for a box, and
// what each box says about them; its next keystroke writes nothing the clear
// removed. A change begun before it (a send's failure offered back, a file
// picked) does nothing, as after a retirement. A read of the stored drafts
// still in flight comes to nothing and starts again, so it reads what the
// clear left: drafts written after it, never one from before.
if (draftsServedByMainProcess()) {
  preferenceStorage.subscribe(BOT_BOX_DRAFTS_ROUTE_KEY, (notice) => {
    if (notice !== "reset") return;
    const readInFlight = readingStoredDrafts;
    readingStoredDrafts = false;
    clearChangedDuringRead();
    useBotDraftsStore.setState((state) => ({
      answers: {},
      threadBoxes: {},
      unsentBoxes: {},
      boxCarries: {},
      draftMoves: {},
      boxNotices: {},
      boxesReading: {},
      boxDrops: {},
      generation: state.generation + 1,
    }));
    botBoxDraftsCleared();
    // A record served after the reset was written after the clear, by another
    // window whose boxes this one had already read: read them back.
    if (
      readInFlight ||
      preferenceStorage.getItem(BOT_BOX_DRAFTS_ROUTE_KEY) !== null
    )
      void useBotDraftsStore.persist.rehydrate();
  });
}

/**
 * The reply chosen or cancelled for a box holding its draft, kept with that
 * draft.
 */
function replyOnKeptBox(
  botId: string,
  key: string,
  target: BotReplyTarget | null,
): void {
  const state = useBotDraftsStore.getState();
  const current = state.threadBoxes[botId]?.[key];
  if ((current?.replyTo ?? null) === target) return;
  const text = current?.text ?? "";
  const content = current?.content ?? null;
  const cleared = target === null && text.length === 0 && content === null;
  // A reply cancelled in an empty box empties it, as clearing it does,
  // unless the box's stored draft is still being read: that draft keeps
  // its text and images then, under no reply.
  if (!noteTargetChange(botId, key, target) && cleared) {
    botBoxDraftCleared(botId, key);
  }
  useBotDraftsStore.setState({
    threadBoxes: withEntry(
      state.threadBoxes,
      botId,
      key,
      cleared
        ? null
        : { text, content, seedId: current?.seedId ?? 0, replyTo: target },
    ),
  });
}

/**
 * The reply chosen or cancelled for a box still waiting for its draft's
 * images, which holds none of that draft: kept on its waiting mark, which
 * the box shows, put on its stored draft at once, and on the draft once it
 * is read back (`storedBoxRead`). No entry is made for the box, which a
 * write of the store's drafts would put over what is stored for it.
 */
function replyOnWaitingBox(
  botId: string,
  key: string,
  waiting: BotReadingBox,
  target: BotReplyTarget | null,
): void {
  if (waiting.replyTo === target) return;
  noteTargetChange(botId, key, target);
  replyOnStoredBotBoxDraft(storedDraftsAt(), botId, key, target);
  useBotDraftsStore.setState((state) => ({
    boxesReading: withEntry(state.boxesReading, botId, key, {
      ...waiting,
      replyTo: target,
    }),
  }));
}

/** Where the store's drafts are stored, and the version they are written under. */
function storedDraftsAt(): { readonly name: string; readonly version: number } {
  return {
    name: useBotDraftsStore.persist.getOptions().name ?? PERSIST_OPTIONS.name,
    version: PERSIST_OPTIONS.version,
  };
}

/**
 * The account's stored drafts' text is read and some still have images to
 * read back: every other box's draft is the store's now and the tab shows
 * (`ownDraftsRead`), those boxes waiting on their own (`boxesReading`). The
 * store's changes are written from here on; a waiting box is in none of its
 * drafts, so no write touches what is stored for it.
 */
function storedTextRead(textRead: BotBoxDraftsTextRead): void {
  // A reply chosen before the text read for a box that turns out to wait goes
  // on its waiting mark.
  let boxesReading = readingBoxesOf(textRead.waiting);
  const waitingTargets: TargetChange[] = [];
  for (const change of changedDuringRead.targets.values()) {
    const mark = boxesReading[change.botId]?.[change.key];
    if (mark === undefined) continue;
    waitingTargets.push(change);
    boxesReading = withEntry(boxesReading, change.botId, change.key, {
      ...mark,
      replyTo: change.target,
    });
  }
  useBotDraftsStore.setState((state) => {
    // Such a box holds none of its draft yet, and an entry for it would be
    // written over what is stored for it.
    let threadBoxes = mergedThreadBoxes(
      textRead.threadBoxes,
      state.threadBoxes,
    );
    for (const { botId, key } of waitingTargets) {
      threadBoxes = withEntry(threadBoxes, botId, key, null);
    }
    return { threadBoxes, boxesReading, ownDraftsRead: true };
  });
  const at = storedDraftsAt();
  botBoxDraftsRead({
    ...at,
    threadBoxes: useBotDraftsStore.getState().threadBoxes,
    changedDuringRead:
      changedDuringRead.keys.size > 0 ||
      changedDuringRead.bots.size > 0 ||
      changedDuringRead.targets.size > 0,
  });
  // Now that writes go to storage, each such reply goes on its stored draft.
  for (const { botId, key, target } of waitingTargets) {
    replyOnStoredBotBoxDraft(at, botId, key, target);
  }
}

/**
 * A waiting box's images are read back: the box holds its draft now, unless
 * the person changed it, or forgot its bot, while the drafts were read (its
 * waiting mark went with that change), under the reply its waiting mark
 * holds. Whether the store took it.
 */
function storedBoxRead(boxRead: BotBoxDraftImagesRead): boolean {
  const { botId, key, draft } = boxRead;
  if (
    changedDuringRead.bots.has(botId) ||
    changedDuringRead.keys.has(boxKey(botId, key))
  ) {
    return false;
  }
  useBotDraftsStore.setState((state) => {
    const waiting = state.boxesReading[botId]?.[key];
    return {
      threadBoxes: withEntry(
        state.threadBoxes,
        botId,
        key,
        waiting === undefined ? draft : underReply(draft, waiting.replyTo),
      ),
      boxesReading: withEntry(state.boxesReading, botId, key, null),
    };
  });
  return true;
}

/**
 * A box's draft read back under the reply chosen while it was read: a reply
 * alone where nothing is left of the draft, and nothing where the reply was
 * cancelled and the draft holds neither text nor a document.
 */
function underReply(
  draft: BotThreadBoxDraft | null,
  target: BotReplyTarget | null,
): BotThreadBoxDraft | null {
  if (draft === null) {
    return target === null
      ? null
      : { text: "", content: null, seedId: 0, replyTo: target };
  }
  if (target === null && draft.text.length === 0 && draft.content === null) {
    return null;
  }
  return { ...draft, replyTo: target };
}

/**
 * The stored drafts `stored` under the store's `current`: what a box did
 * while they were read, typing or clearing, wins over what was stored for it,
 * as does a bot forgotten meanwhile. A box whose reply alone changed holds
 * its stored draft under that reply (`withTargetsOnStored`).
 */
function mergedThreadBoxes(
  stored: StoredBoxDrafts,
  current: ByBot<BotThreadBoxDraft>,
): ByBot<BotThreadBoxDraft> {
  const boxes = withTargetsOnStored(current, stored);
  const threadBoxes: Record<
    string,
    Readonly<Partial<Record<string, BotThreadBoxDraft>>>
  > = {};
  for (const botId of new Set([
    ...Object.keys(stored),
    ...Object.keys(boxes),
  ])) {
    const kept: Partial<Record<string, BotThreadBoxDraft>> = {};
    if (!changedDuringRead.bots.has(botId)) {
      for (const [key, draft] of Object.entries(stored[botId] ?? {})) {
        if (!changedDuringRead.keys.has(boxKey(botId, key))) {
          kept[key] = draft;
        }
      }
    }
    const merged = { ...kept, ...boxes[botId] };
    if (Object.keys(merged).length > 0) threadBoxes[botId] = merged;
  }
  return threadBoxes;
}

/** Each waiting box's stored text and reply, but for a box or bot that changed while they were read. */
function readingBoxesOf(waiting: StoredBoxDrafts): ByBot<BotReadingBox> {
  let reading: ByBot<BotReadingBox> = {};
  for (const [botId, byKey] of Object.entries(waiting)) {
    if (byKey === undefined || changedDuringRead.bots.has(botId)) continue;
    for (const [key, draft] of Object.entries(byKey)) {
      if (draft === undefined) continue;
      if (changedDuringRead.keys.has(boxKey(botId, key))) continue;
      reading = withEntry(reading, botId, key, {
        text: draft.text,
        replyTo: draft.replyTo,
      });
    }
  }
  return reading;
}

/**
 * The store's changes, made for the account signed in now: once it retires
 * (`retire`), each does nothing, so a card, a send or a box's keep that
 * answers late never puts the retired account's answer, draft or move in
 * front of the account signed in after it.
 */
export function useBotDraftActions(): BotDraftActions {
  const generation = useBotDraftsStore((state) => state.generation);
  return useMemo(() => draftActionsOf(generation), [generation]);
}

function draftActionsOf(generation: number): BotDraftActions {
  const live = (): BotDraftsState | null => {
    const state = useBotDraftsStore.getState();
    return state.generation === generation ? state : null;
  };
  return {
    setAnswer: (botId, key, draft) => {
      live()?.setAnswer(botId, key, draft);
    },
    moveAnswers: (botId, boxKey, keys, compose) => {
      live()?.moveAnswers(botId, boxKey, keys, compose);
    },
    sendCarry: (botId, boxKey, held, stage) => {
      live()?.sendCarry(botId, boxKey, held, stage);
    },
    noticeBox: (botId, boxKey, notice) => {
      live()?.noticeBox(botId, boxKey, notice);
    },
    typeThreadBox: (botId, anchorMessageId, box) => {
      live()?.typeThreadBox(botId, anchorMessageId, box);
    },
    setReplyTarget: (botId, anchorMessageId, target) => {
      live()?.setReplyTarget(botId, anchorMessageId, target);
    },
    offerUnsent: (botId, anchorMessageId, unsent) => {
      live()?.offerUnsent(botId, anchorMessageId, unsent);
    },
    discardReadingBox: (botId, key) => {
      live()?.discardReadingBox(botId, key);
    },
    holdDrop: (botId, key, epoch, transfer) =>
      live()?.holdDrop(botId, key, epoch, transfer) ?? null,
    claimDrop: (botId, key) => live()?.claimDrop(botId, key) ?? null,
    dropClaimHolds: (botId, key, id) =>
      live()?.dropClaimHolds(botId, key, id) ?? false,
    settleDrop: (botId, key, id) => {
      live()?.settleDrop(botId, key, id);
    },
    releaseDrop: (botId, key, id) => {
      live()?.releaseDrop(botId, key, id);
    },
  };
}

/** `byBot` without the bot, the same object where it holds nothing of it. */
function withoutBot<T>(byBot: ByBot<T>, botId: string): ByBot<T> {
  if (byBot[botId] === undefined) return byBot;
  const next = { ...byBot };
  delete next[botId];
  return next;
}
