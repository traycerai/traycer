import {
  queueEditDraftFingerprint,
  type QueueEditDraftEvidence,
} from "@traycer-clients/shared/landing-send-operations";
import type {
  OpenChatQueuedItem,
  OpenChatQueueState,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import {
  worktreeFolderIntentSchema,
  type WorktreeBinding,
  type WorktreeBindingEntry,
  type WorktreeFolderIntent,
  type WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import { stringValue } from "@/lib/composer/tiptap-json-content";
import type {
  ChatSendRestore,
  PendingChatAction,
} from "@/stores/chats/chat-session-store";

import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";

/**
 * What the user asked for when they submitted an edited queued prompt: plain
 * Enter saves the text with its settings, Mod-Enter saves it and asks the host
 * to steer it into the running turn.
 */
export type QueueEditIntent = "save" | "steer";

/**
 * A pending frame can still receive an ack. After disconnect, unconfirmed
 * frames need host evidence. A confirming steer awaits permission to end
 * the running turn, so keep its unsent settings and report no outcome.
 * Cancelling with no replacement marks it answered without reporting a
 * steer result. Unanswered text still needs its own outcome.
 */
export type QueueEditFrameOutcome =
  | "pending"
  | "accepted"
  | "rejected"
  | "unconfirmed"
  | "confirming"
  | "answered";

/**
 * The composer clears after dispatching two independent frames, queueEdit
 * for text and queueSettingsUpdate or queueSteerNow for the follow-up.
 * Keep the submission under queueEdit's clientActionId while accounting
 * for both. Only an ack or positive host evidence can confirm a change.
 * Old text may still change and transcript bodies may be unloaded.
 *
 * Keep edits separate from PendingChatAction.restore. Send recovery would
 * mistake an edit for the only copy of an unconfirmed send.
 */
export interface QueueEditRecord {
  readonly queueItemId: string;
  /**
   * The message the edited row will become, captured at dispatch. Once the row
   * leaves the queue this is the only way to find what the host ran.
   */
  readonly messageId: string;
  readonly intent: QueueEditIntent;
  /** The composer's own document plus its annotation cards - what goes back. */
  readonly restore: ChatSendRestore;
  /** The document the `queueEdit` frame carried - what the host would hold. */
  readonly wireContent: JsonContent;
  /**
   * Whether that document differs from the row's when the edit left. The host
   * commits an edit's text and folders in one step, so a changed text that is
   * seen on the row says the folders landed too; an edit that left the text as
   * it was can only be seen by its folders.
   */
  readonly changesText: boolean;
  /**
   * The folders the `queueEdit` frame carried, picked while the row was being
   * edited: only those the edit changes, `null` when it left the workspace as
   * it was. Handed back with the text, so a refused edit loses neither.
   */
  readonly worktreeIntent: WorktreeIntent | null;
  readonly settings: ChatRunSettings;
  /** The billing context the settings frame carried beside `settings`. */
  readonly accountContext: AccountContext;
  /**
   * Whether the row already held these settings and this account when the
   * submission left. The second frame then asks for nothing the host does not
   * have, so its answer cannot leave the submission half applied.
   */
  readonly followUpIsNoOp: boolean;
  /**
   * Each setting the submission asked the row to change, already named
   * ("model x", "billing team y"). Kept so a partial result can say what was
   * not applied after the row that showed the difference is gone.
   */
  readonly requestedChanges: ReadonlyArray<string>;
  readonly editActionId: string;
  /** The `queueSettingsUpdate` (save) or `queueSteerNow` (steer) action. */
  readonly followUpActionId: string;
  readonly edit: QueueEditFrameOutcome;
  readonly followUp: QueueEditFrameOutcome;
  /**
   * The host's reason for refusing the second frame, kept because that ack can
   * arrive BEFORE the text's own: the partial result is only stated once the
   * text is known saved, and by then the refusal's frame is gone.
   */
  readonly followUpReason: string | null;
  readonly followUpCode: string | null;
  /**
   * Whether the edited text has already been handed back. A refused content
   * edit returns it at once rather than waiting on the second frame, and an
   * unconfirmed one returns it while the record keeps watching for the host to
   * show what it did.
   */
  readonly contentReturned: boolean;
  /** Local dispatch time. Never shown as a host-confirmed transition. */
  readonly dispatchedAt: number;
}

export type QueueEditRecords = Readonly<
  Record<string, QueueEditRecord | undefined>
>;

/**
 * The host can refuse directly. Different comparable text on the same
 * message also proves the edit failed because started prompts reject edits.
 * Returned unconfirmed text may still have been saved.
 */
export type QueueEditReturnCause = "refused" | "not_applied" | "unconfirmed";

/** What accounting for a record owes the user. Nothing, for one that landed whole. */
export type QueueEditSettlement =
  /**
   * The edited draft goes back to the composer (or to a copyable entry when a
   * newer draft is there). The original prompt is left to whatever the host
   * did with it and is never re-sent from here.
   */
  | {
      readonly kind: "content_returned";
      readonly clientActionId: string;
      readonly restore: ChatSendRestore;
      /**
       * The document the frame carried. It can name images the composer's own
       * document does not (an annotation crop is added on the way out), and a
       * hand-back has to stop trusting the host to hold those as well.
       */
      readonly wireContent: JsonContent;
      /** See {@link QueueEditRecord.worktreeIntent}: goes back with the text. */
      readonly worktreeIntent: WorktreeIntent | null;
      readonly cause: QueueEditReturnCause;
      /** The host's refusal. `null` for every cause but `refused`. */
      readonly hostReason: string | null;
      readonly hostCode: string | null;
    }
  /**
   * Only the follow-up failed or remains unconfirmed. Keep a copyable
   * submission so the saved text does not appear unsent in the composer.
   */
  | {
      readonly kind: "partial";
      readonly clientActionId: string;
      readonly intent: QueueEditIntent;
      readonly restore: ChatSendRestore;
      /** See {@link QueueEditRecord.requestedChanges}. */
      readonly requestedChanges: ReadonlyArray<string>;
      /** `true` for a refusal the host stated, `false` for one never answered. */
      readonly refused: boolean;
      readonly hostReason: string | null;
      readonly hostCode: string | null;
    }
  /**
   * An edit handed back as unconfirmed that the host has since shown it did
   * save. The copy already returned is now a duplicate, and the user is told
   * so rather than left to send it a second time.
   */
  | {
      readonly kind: "saved_after_return";
      readonly clientActionId: string;
      readonly intent: QueueEditIntent;
      readonly followUpApplied: boolean;
      /**
       * A refusal can arrive before the text ack is lost. Preserve that
       * reason instead of reporting uncertainty.
       */
      readonly followUpRefused: boolean;
      /** The host's refusal of the second frame. `null` unless refused. */
      readonly hostReason: string | null;
      readonly hostCode: string | null;
    }
  /**
   * The host can apply settings or steer the original prompt even when
   * it refuses the edited text. The returned draft alone cannot show this.
   */
  | {
      readonly kind: "follow_up_alone";
      readonly clientActionId: string;
      readonly intent: QueueEditIntent;
      /** See {@link QueueEditRecord.requestedChanges}. */
      readonly requestedChanges: ReadonlyArray<string>;
    }
  /**
   * Folder-only edits need matching queued choices. Even saved text
   * leaves uncertainty if the row contradicts a sent choice. Report this
   * once with the follow-up outcome and retire the record. Returning the
   * same text would invite a duplicate send.
   */
  | {
      readonly kind: "workspace_unconfirmed";
      readonly clientActionId: string;
      readonly followUpApplied: boolean;
      /** See {@link QueueEditRecord.followUpIsNoOp}: an applied no-op is not told. */
      readonly followUpIsNoOp: boolean;
      /** `true` when the host is KNOWN to have refused the second frame. */
      readonly followUpRefused: boolean;
      /** The host's refusal of the second frame. `null` unless refused. */
      readonly hostReason: string | null;
      readonly hostCode: string | null;
    };

export interface QueueEditFold {
  readonly records: QueueEditRecords;
  readonly settlements: ReadonlyArray<QueueEditSettlement>;
}

const NO_SETTLEMENTS: ReadonlyArray<QueueEditSettlement> = [];

/** The record an action belongs to, as either of its two frames. */
export function queueEditRecordForAction(
  records: QueueEditRecords,
  clientActionId: string,
): QueueEditRecord | null {
  for (const record of Object.values(records)) {
    if (record === undefined) continue;
    if (
      record.editActionId === clientActionId ||
      record.followUpActionId === clientActionId
    ) {
      return record;
    }
  }
  return null;
}

export function withQueueEditRecord(
  records: QueueEditRecords,
  record: QueueEditRecord,
): QueueEditRecords {
  return { ...records, [record.editActionId]: record };
}

export function withoutQueueEditRecord(
  records: QueueEditRecords,
  editActionId: string,
): QueueEditRecords {
  return Object.fromEntries(
    Object.entries(records).filter(([id]) => id !== editActionId),
  );
}

/**
 * An accepted cancellation ends the duplicate watch for returned text.
 * The host removed the queued row and can no longer save or run that edit.
 * Keep unreturned drafts because the host still owes an edit ack even
 * if the cancellation arrived first.
 */
export function withoutReturnedQueueEditsForRow(
  records: QueueEditRecords,
  queueItemId: string,
): QueueEditRecords {
  const kept = Object.entries(records).filter(
    ([, record]) =>
      record === undefined ||
      !(record.contentReturned && record.queueItemId === queueItemId),
  );
  return kept.length === Object.keys(records).length
    ? records
    : Object.fromEntries(kept);
}

/**
 * Hand off unreturned records on disposal and defer eviction for them.
 * Even after the text is saved, only the record may hold the requested
 * settings and annotations until the second frame settles.
 */
export function queueEditRecordsInCustody(
  records: QueueEditRecords,
): ReadonlyArray<QueueEditRecord> {
  return Object.values(records).filter(
    (record): record is QueueEditRecord =>
      record !== undefined && !record.contentReturned,
  );
}

/** Whether any record is waiting on host evidence rather than on an ack. */
export function hasUnconfirmedQueueEdit(records: QueueEditRecords): boolean {
  for (const record of Object.values(records)) {
    if (record === undefined) continue;
    if (record.edit === "unconfirmed" || record.followUp === "unconfirmed") {
      return true;
    }
  }
  return false;
}

interface SettledQueueEditRecord {
  readonly record: QueueEditRecord | null;
  readonly settlements: ReadonlyArray<QueueEditSettlement>;
}

/**
 * Return refused or unconfirmed text immediately. The second frame cannot
 * decide who needs the only copy. Keep a refusal while the follow-up is
 * pending to avoid a second failure notice. Watch unconfirmed edits for
 * later host evidence.
 */
function settleQueueEditRecord(
  record: QueueEditRecord,
  returned: {
    readonly cause: QueueEditReturnCause;
    readonly hostReason: string | null;
    readonly hostCode: string | null;
  },
): SettledQueueEditRecord {
  const settlements: QueueEditSettlement[] = [];
  let next = record;
  if (
    (next.edit === "rejected" || next.edit === "unconfirmed") &&
    !next.contentReturned
  ) {
    settlements.push({
      kind: "content_returned",
      clientActionId: next.editActionId,
      restore: next.restore,
      wireContent: next.wireContent,
      worktreeIntent: next.worktreeIntent,
      cause: returned.cause,
      hostReason: returned.hostReason,
      hostCode: returned.hostCode,
    });
    next = { ...next, contentReturned: true };
  }
  if (
    next.edit === "accepted" &&
    (next.followUp === "rejected" || next.followUp === "unconfirmed")
  ) {
    settlements.push({
      kind: "partial",
      clientActionId: next.followUpActionId,
      intent: next.intent,
      restore: next.restore,
      requestedChanges: next.requestedChanges,
      refused: next.followUp === "rejected",
      hostReason: next.followUpReason,
      hostCode: next.followUpCode,
    });
    return { record: null, settlements };
  }
  // Not for a follow-up that asked the row to change nothing: there is no
  // second outcome to tell.
  if (
    next.edit === "rejected" &&
    next.followUp === "accepted" &&
    !next.followUpIsNoOp
  ) {
    settlements.push({
      kind: "follow_up_alone",
      clientActionId: next.followUpActionId,
      intent: next.intent,
      requestedChanges: next.requestedChanges,
    });
  }
  const landedWhole =
    next.edit === "accepted" &&
    (next.followUp === "accepted" || next.followUp === "answered");
  const refusedAndAnswered =
    next.edit === "rejected" && next.followUp !== "pending";
  return {
    record: landedWhole || refusedAndAnswered ? null : next,
    settlements,
  };
}

/**
 * Treat a refused no-op as accepted. The row may have started between
 * frames, but no settings change was requested or left unapplied.
 */
function followUpOutcomeForAck(
  record: QueueEditRecord,
  status: "accepted" | "rejected",
): QueueEditFrameOutcome {
  return status === "rejected" && record.followUpIsNoOp ? "accepted" : status;
}

/**
 * Fold one `actionAck` into the records. Unchanged (same reference, no
 * settlements) for an ack that names neither frame of any record.
 */
export function foldQueueEditAck(
  records: QueueEditRecords,
  ack: {
    readonly clientActionId: string;
    readonly status: "accepted" | "rejected";
    readonly reason: string | null;
    readonly code: string | null;
  },
): QueueEditFold {
  const record = queueEditRecordForAction(records, ack.clientActionId);
  if (record === null) return { records, settlements: NO_SETTLEMENTS };
  const answersEdit = record.editActionId === ack.clientActionId;
  const answered: QueueEditRecord = answersEdit
    ? { ...record, edit: ack.status }
    : {
        ...record,
        followUp: followUpOutcomeForAck(record, ack.status),
        followUpReason: ack.status === "rejected" ? ack.reason : null,
        followUpCode: ack.status === "rejected" ? ack.code : null,
      };
  const { record: next, settlements } = settleQueueEditRecord(answered, {
    cause: "refused",
    hostReason: answersEdit ? ack.reason : null,
    hostCode: answersEdit ? ack.code : null,
  });
  return {
    records:
      next === null
        ? withoutQueueEditRecord(records, record.editActionId)
        : withQueueEditRecord(records, next),
    settlements,
  };
}

/**
 * Fold a steer the host refused until the person confirms ending the turn.
 * Unchanged for an action id that is no record's steer.
 */
export function foldQueueEditSteerAwaitingConfirmation(
  records: QueueEditRecords,
  clientActionId: string,
): QueueEditFold {
  const record = queueEditRecordForAction(records, clientActionId);
  if (record === null || record.followUpActionId !== clientActionId) {
    return { records, settlements: NO_SETTLEMENTS };
  }
  const { record: next, settlements } = settleQueueEditRecord(
    { ...record, followUp: "confirming" },
    { cause: "refused", hostReason: null, hostCode: null },
  );
  return {
    records:
      next === null
        ? withoutQueueEditRecord(records, record.editActionId)
        : withQueueEditRecord(records, next),
    settlements,
  };
}

/**
 * The frame a confirm dialog's answer sent in place of the steer it asked
 * about: Restart's confirmed steer, or Cancel's save of the edit's settings.
 */
export interface QueueEditFollowUpReplacement {
  readonly clientActionId: string;
  readonly intent: QueueEditIntent;
}

/**
 * Only the matching confirmation can replace the steer. Track its
 * replacement until an ack or reconnect accounts for that new frame.
 * Cancel without settings needs no replacement. Retire a saved edit,
 * but keep unanswered text so a later refusal can still return it.
 */
export function answerQueueEditAwaitingConfirmation(
  records: QueueEditRecords,
  followUpActionId: string,
  replacement: QueueEditFollowUpReplacement | null,
): QueueEditRecords {
  const record = queueEditRecordForAction(records, followUpActionId);
  if (
    record === null ||
    record.followUpActionId !== followUpActionId ||
    record.followUp !== "confirming"
  ) {
    return records;
  }
  if (replacement !== null) {
    return withQueueEditRecord(records, {
      ...record,
      intent: replacement.intent,
      followUpActionId: replacement.clientActionId,
      followUp: "pending",
      followUpReason: null,
      followUpCode: null,
    });
  }
  return record.edit === "accepted"
    ? withoutQueueEditRecord(records, record.editActionId)
    : withQueueEditRecord(records, { ...record, followUp: "answered" });
}

/** An image node reduced to the one attribute that survives the host. */
function imageHashOf(node: JsonContent): string | null {
  return stringValue(node.attrs?.hash);
}

/** Whether every image in the document names its bytes by hash. */
function everyImageIsHashed(node: JsonContent): boolean {
  if (node.type === "imageAttachment") return imageHashOf(node) !== null;
  return (node.content ?? []).every(everyImageIsHashed);
}

/**
 * The document with each image reduced to its hash, IN PLACE: same node, same
 * position, same number of occurrences.
 */
function withImagesByHash(node: JsonContent): JsonContent {
  if (node.type === "imageAttachment") {
    return { type: "imageAttachment", attrs: { hash: imageHashOf(node) } };
  }
  if (node.content === undefined) return node;
  return { ...node, content: node.content.map(withImagesByHash) };
}

/** `JSON.stringify` with object keys ordered and absent values dropped. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (inner === null || typeof inner !== "object" || Array.isArray(inner)) {
      return inner;
    }
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(inner).sort()) {
      const entry: unknown = Reflect.get(inner, key);
      if (entry !== null && entry !== undefined) ordered[key] = entry;
    }
    return ordered;
  });
}

/**
 * Compare document structure in order. Images can travel inline but are
 * stored by hash. Compare their hashes in place so moves and repeats
 * still count as edits. A missing hash on either side prevents a match.
 */
export function queueEditContentMatches(
  sent: JsonContent,
  held: JsonContent,
): boolean {
  const submitted = comparableQueueEditContent(sent);
  return submitted !== null && submitted === comparableQueueEditContent(held);
}

function comparableQueueEditContent(content: JsonContent): string | null {
  return everyImageIsHashed(content)
    ? canonicalJson(withImagesByHash(content))
    : null;
}

/** Only comparable changed content can prove a live edit without its action ACK. */
export function queueEditDraftEvidence(
  messageId: string,
  sent: JsonContent,
  original: JsonContent,
): QueueEditDraftEvidence {
  const before = comparableQueueEditContent(original);
  const after = comparableQueueEditContent(sent);
  return before === null || after === null || before === after
    ? { messageId }
    : { messageId, fingerprint: queueEditDraftFingerprint(after) };
}

export function queueEditHostContentFingerprint(
  content: JsonContent,
): string | null {
  const comparable = comparableQueueEditContent(content);
  return comparable === null ? null : queueEditDraftFingerprint(comparable);
}

/**
 * A queued row's own folders as saving its edit would leave them, one entry
 * per folder: the edit's picks over the row's choice. A concatenation would
 * keep both, and a reader that takes a folder's first entry would see the
 * replaced one.
 */
export function queuedRowWorktreeIntentAfterEdit(
  rowIntent: WorktreeIntent | null,
  picked: WorktreeIntent | null,
): WorktreeIntent | null {
  const byPath = new Map<string, WorktreeFolderIntent>();
  for (const entry of [
    ...(rowIntent?.entries ?? []),
    ...(picked?.entries ?? []),
  ]) {
    byPath.set(entry.workspacePath, entry);
  }
  return byPath.size === 0 ? null : { entries: [...byPath.values()] };
}

/**
 * What a queued row runs a folder in when its own choice does not name that
 * folder, as the picker shows it beneath the row: the chat's owed request for
 * the folder, then the binding.
 */
export interface QueueEditFoldersBeneath {
  readonly owed: WorktreeIntent | null;
  readonly binding: WorktreeBinding | null;
}

/**
 * Compare picks against the row's own choice, then the chat's owed
 * request, then the binding. Send only changes, or null for unchanged.
 * Even a redundant explicit choice prevents joining a running turn.
 */
export function queueEditWorktreeIntent(
  picked: WorktreeIntent | null,
  held: WorktreeIntent | null,
  beneath: QueueEditFoldersBeneath,
): WorktreeIntent | null {
  if (picked === null) return null;
  const entries = picked.entries.filter(
    (entry) => !runsFolderChoice(held, beneath, entry),
  );
  return entries.length === 0 ? null : { entries };
}

function runsFolderChoice(
  held: WorktreeIntent | null,
  beneath: QueueEditFoldersBeneath,
  entry: WorktreeIntent["entries"][number],
): boolean {
  const own = folderChoiceFor(held, entry.workspacePath);
  if (own !== undefined) return sameFolderChoice(own, entry);
  const owed = folderChoiceFor(beneath.owed, entry.workspacePath);
  if (owed !== undefined) return sameFolderChoice(owed, entry);
  const bound = beneath.binding?.entries.find(
    (candidate) => candidate.workspacePath === entry.workspacePath,
  );
  return bound !== undefined && bindingRunsFolderChoice(bound, entry);
}

/**
 * Whether a bound folder already runs where `entry` would put it: Local on a
 * local entry, or adopting the very worktree the entry is bound to. A worktree
 * entry with no path yet runs nowhere a pick can name.
 */
function bindingRunsFolderChoice(
  bound: WorktreeBindingEntry,
  entry: WorktreeIntent["entries"][number],
): boolean {
  if (entry.kind === "local") return bound.mode === "local";
  return (
    entry.kind === "import" &&
    bound.mode === "worktree" &&
    bound.worktreePath === entry.worktreePath
  );
}

/**
 * Whether `held` already names `entry`'s choice for its folder, compared as
 * the wire carries both: each side parsed through the live schema first, which
 * strips what it does not keep (a new branch's implicit `collision: "fail"`).
 * A side the schema refuses matches nothing.
 */
function holdsFolderChoice(
  held: WorktreeIntent | null,
  entry: WorktreeIntent["entries"][number],
): boolean {
  const own = folderChoiceFor(held, entry.workspacePath);
  return own !== undefined && sameFolderChoice(own, entry);
}

/**
 * Whether `held` names `entry`'s folder with a different choice, compared as
 * {@link holdsFolderChoice} compares. A folder `held` does not name is no
 * contradiction.
 */
function contradictsFolderChoice(
  held: WorktreeIntent | null,
  entry: WorktreeIntent["entries"][number],
): boolean {
  const own = folderChoiceFor(held, entry.workspacePath);
  return own !== undefined && !sameFolderChoice(own, entry);
}

function folderChoiceFor(
  held: WorktreeIntent | null,
  workspacePath: string,
): WorktreeIntent["entries"][number] | undefined {
  return held?.entries.find(
    (candidate) => candidate.workspacePath === workspacePath,
  );
}

function sameFolderChoice(
  a: WorktreeIntent["entries"][number],
  b: WorktreeIntent["entries"][number],
): boolean {
  const aOnWire = worktreeFolderIntentSchema.safeParse(a);
  const bOnWire = worktreeFolderIntentSchema.safeParse(b);
  return (
    aOnWire.success &&
    bOnWire.success &&
    canonicalJson(aOnWire.data) === canonicalJson(bOnWire.data)
  );
}

/** What the host can be seen to hold, at the moment a record is accounted for. */
export interface QueueEditEvidence {
  readonly queue: OpenChatQueueState;
  /**
   * Missing bodies prove nothing. They may be outside the loaded window
   * or arrive a frame after their row leaves the queue.
   */
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly settingsEqual: (a: ChatRunSettings, b: ChatRunSettings) => boolean;
  readonly accountContextEqual: (
    a: AccountContext,
    b: AccountContext,
  ) => boolean;
}

/**
 * `unconfirmable`: an edit whose folders the host does not show on a
 * still-queued row - see the `workspace_unconfirmed` settlement.
 */
type QueueEditVerdict = "applied" | "not_applied" | "unknown" | "unconfirmable";

/**
 * Text and folders commit together. Matching changed text on the row or
 * resulting message confirms both unless the queued row contradicts a
 * sent folder. For already returned text the duplicate warning takes
 * priority over that conflict. Folder-only edits need folder evidence.
 *
 * The queued row may still change after disconnect. Once it leaves,
 * different comparable content on the resulting user message proves
 * failure because started prompts reject edits. A missing message or
 * incomparable images leave the text outcome unknown.
 */
function queueEditVerdict(
  record: QueueEditRecord,
  row: OpenChatQueuedItem | null,
  evidence: QueueEditEvidence,
): QueueEditVerdict {
  if (!record.changesText && record.worktreeIntent !== null) {
    return folderEditVerdict(record.worktreeIntent, row);
  }
  const verdict = textEditVerdict(record, row, evidence);
  return verdict === "applied" &&
    !record.contentReturned &&
    rowContradictsSentFolders(record.worktreeIntent, row)
    ? "unconfirmable"
    : verdict;
}

/** {@link queueEditVerdict} for an edit that changed the text, by the text. */
function textEditVerdict(
  record: QueueEditRecord,
  row: OpenChatQueuedItem | null,
  evidence: QueueEditEvidence,
): QueueEditVerdict {
  if (row !== null) {
    return row.kind === "prompt" &&
      queueEditContentMatches(record.wireContent, row.message.content)
      ? "applied"
      : "unknown";
  }
  const message = evidence.messages.find(
    (candidate) =>
      candidate.role === "user" && candidate.messageId === record.messageId,
  );
  if (message !== undefined && message.role === "user") {
    if (queueEditContentMatches(record.wireContent, message.message.content)) {
      return "applied";
    }
    // Inline bytes can replace a hash. Missing hashes cannot prove a mismatch.
    return everyImageIsHashed(record.wireContent) &&
      everyImageIsHashed(message.message.content)
      ? "not_applied"
      : "unknown";
  }
  return "unknown";
}

/**
 * A folders-only edit: applied when the row is still queued and holds every
 * folder the edit sent. Otherwise nothing can say: the row's text is the same
 * either way, and once it has left the queue the message it became carries no
 * folders to compare.
 */
function folderEditVerdict(
  sent: WorktreeIntent,
  row: OpenChatQueuedItem | null,
): QueueEditVerdict {
  return row !== null &&
    row.kind === "prompt" &&
    sent.entries.every((entry) =>
      holdsFolderChoice(row.worktreeIntent ?? null, entry),
    )
    ? "applied"
    : "unconfirmable";
}

/**
 * Whether a still-queued row publishes a choice that names one of the sent
 * folders differently. A row with no choice of its own contradicts nothing.
 */
function rowContradictsSentFolders(
  sent: WorktreeIntent | null,
  row: OpenChatQueuedItem | null,
): boolean {
  if (sent === null || row === null || row.kind !== "prompt") return false;
  const held = row.worktreeIntent ?? null;
  return sent.entries.some((entry) => contradictsFolderChoice(held, entry));
}

/**
 * Trust the current row's settings and account or evidence of a steer.
 * Paused status alone proves nothing. Another device may have changed
 * the row, so rely on a dispatch-time no-op only once the row is gone.
 */
function followUpShownApplied(
  record: QueueEditRecord,
  row: OpenChatQueuedItem | null,
  evidence: QueueEditEvidence,
): boolean {
  if (row === null) return record.followUpIsNoOp;
  if (row.kind !== "prompt") return false;
  if (record.intent === "save") {
    return (
      evidence.settingsEqual(row.settings, record.settings) &&
      evidence.accountContextEqual(row.accountContext, record.accountContext)
    );
  }
  return (
    row.steerRequest !== null ||
    row.status === "steering" ||
    row.status === "injected"
  );
}

function uncertainDesktopDraftEdit(
  record: QueueEditRecord,
  verdict: QueueEditVerdict | null,
): boolean {
  return (
    (verdict === "unknown" || verdict === "unconfirmable") &&
    record.restore.draftDeliveries?.some(
      ({ source }) => source !== undefined,
    ) === true
  );
}

function recoveredFollowUpRefusal(record: QueueEditRecord) {
  const followUpRefused = record.followUp === "rejected";
  return {
    followUpRefused,
    hostReason: followUpRefused ? record.followUpReason : null,
    hostCode: followUpRefused ? record.followUpCode : null,
  };
}

/**
 * Account for one record that has a frame no ack will answer, from what the
 * host shows now.
 */
function accountForUnconfirmedRecord(
  record: QueueEditRecord,
  evidence: QueueEditEvidence,
  mainOwnsDraft: boolean,
): SettledQueueEditRecord {
  const row =
    evidence.queue.items.find(
      (item) => item.queueItemId === record.queueItemId,
    ) ?? null;
  const verdict =
    record.edit === "unconfirmed"
      ? queueEditVerdict(record, row, evidence)
      : null;
  const followUpApplied =
    record.followUp === "accepted" ||
    (record.followUp === "unconfirmed" &&
      followUpShownApplied(record, row, evidence));
  const followUp = followUpApplied ? "accepted" : record.followUp;
  if (mainOwnsDraft && uncertainDesktopDraftEdit(record, verdict))
    // The take still holds the submitted text while the host can answer.
    return {
      record: followUp === record.followUp ? record : { ...record, followUp },
      settlements: [],
    };
  if (verdict === "unconfirmable") {
    return {
      record: null,
      settlements: [
        {
          kind: "workspace_unconfirmed",
          clientActionId: record.editActionId,
          followUpApplied,
          followUpIsNoOp: record.followUpIsNoOp,
          ...recoveredFollowUpRefusal(record),
        },
      ],
    };
  }
  if (verdict === "applied" && record.contentReturned) {
    return {
      record: null,
      settlements: [
        {
          kind: "saved_after_return",
          // The second frame's id, not the edit's: the hand-back this follows
          // was stated under the edit's id, and a notice that shared it would
          // be counted as already delivered the moment that one was shown.
          clientActionId: record.followUpActionId,
          intent: record.intent,
          followUpApplied,
          ...recoveredFollowUpRefusal(record),
        },
      ],
    };
  }
  const edit = editOutcomeForVerdict(record.edit, verdict);
  // Preserve follow-up evidence even while the text is unresolved.
  // The row may show new settings or a steer with old text, then vanish
  // before the transcript shows which text ran.
  if (edit === record.edit && followUp === record.followUp) {
    return settleQueueEditRecord(record, UNCONFIRMED_RETURN);
  }
  return settleQueueEditRecord(
    { ...record, edit, followUp },
    verdict === "not_applied" ? NOT_APPLIED_RETURN : UNCONFIRMED_RETURN,
  );
}

const UNCONFIRMED_RETURN = {
  cause: "unconfirmed",
  hostReason: null,
  hostCode: null,
} as const;
const NOT_APPLIED_RETURN = {
  cause: "not_applied",
  hostReason: null,
  hostCode: null,
} as const;

function editOutcomeForVerdict(
  current: QueueEditFrameOutcome,
  verdict: QueueEditVerdict | null,
): QueueEditFrameOutcome {
  if (verdict === "applied") return "accepted";
  if (verdict === "not_applied") return "rejected";
  return current;
}

/**
 * Pass swept IDs before dropping them on reconnect. Those pending frames
 * can no longer receive acks. Check unconfirmed frames against the queue,
 * snapshots and loaded bodies, calling again without IDs as evidence arrives.
 * Leave live pending frames for their acks because a snapshot can predate
 * the change. Never resend here.
 */
export function accountForQueueEdits(input: {
  readonly records: QueueEditRecords;
  readonly sweptActionIds: ReadonlySet<string>;
  readonly evidence: QueueEditEvidence;
  readonly mainOwnsDraft?: boolean;
}): QueueEditFold {
  let records = input.records;
  const settlements: QueueEditSettlement[] = [];
  for (const record of Object.values(input.records)) {
    if (record === undefined) continue;
    const swept = withSweptFramesUnconfirmed(record, input.sweptActionIds);
    if (swept.edit !== "unconfirmed" && swept.followUp !== "unconfirmed") {
      continue;
    }
    const accounted = accountForUnconfirmedRecord(
      swept,
      input.evidence,
      input.mainOwnsDraft === true,
    );
    if (accounted.record === record && accounted.settlements.length === 0) {
      continue;
    }
    records =
      accounted.record === null
        ? withoutQueueEditRecord(records, record.editActionId)
        : withQueueEditRecord(records, accounted.record);
    settlements.push(...accounted.settlements);
  }
  return { records, settlements };
}

/** The record with each swept, still-pending frame marked unanswerable. */
function withSweptFramesUnconfirmed(
  record: QueueEditRecord,
  sweptActionIds: ReadonlySet<string>,
): QueueEditRecord {
  const editSwept =
    record.edit === "pending" && sweptActionIds.has(record.editActionId);
  const followUpSwept =
    record.followUp === "pending" &&
    sweptActionIds.has(record.followUpActionId);
  if (!editSwept && !followUpSwept) return record;
  return {
    ...record,
    edit: editSwept ? "unconfirmed" : record.edit,
    followUp: followUpSwept ? "unconfirmed" : record.followUp,
  };
}

/** What a queued row's own control is doing while its frame is unanswered. */
export type QueueItemInFlight = "saving" | "requesting_steer" | "cancelling";

// Pending queueCancel hides the row until refusal, so the chat tile shows
// Cancelling for an aborted steer whose row stays visible.
const IN_FLIGHT_BY_ACTION: Partial<
  Record<PendingChatAction["action"], QueueItemInFlight>
> = {
  queueEdit: "saving",
  queueSettingsUpdate: "saving",
  queueReorder: "saving",
  queueSteerNow: "requesting_steer",
  queueCancel: "cancelling",
  queueAbortSteer: "cancelling",
};

/**
 * Derive display state from pending actions so acks and reconnect sweeps
 * clear it. A steer takes priority over a simultaneous save because a
 * save-and-steer submits both and the steer still needs a decision.
 */
export function queueItemsInFlight(
  pendingActions: Readonly<Record<string, PendingChatAction>>,
): ReadonlyMap<string, QueueItemInFlight> {
  const inFlight = new Map<string, QueueItemInFlight>();
  for (const pending of Object.values(pendingActions)) {
    if (pending.queueItemId === null) continue;
    const stage = IN_FLIGHT_BY_ACTION[pending.action];
    if (stage === undefined) continue;
    const current = inFlight.get(pending.queueItemId);
    if (current === undefined || stage === "requesting_steer") {
      inFlight.set(pending.queueItemId, stage);
    }
  }
  return inFlight;
}

/**
 * How long a `send` may stay unanswered before the row stops
 * claiming it is on its way. A DISPLAY deadline only: nothing is rejected,
 * nothing is retransmitted, and the send keeps every id it was dispatched with.
 */
export const UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS = 30_000;
