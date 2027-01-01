import type { JsonContent } from "@traycer/protocol/common/registry";
import type { PendingLocalDraftEdit } from "@/lib/bots-in-tasks/first-send";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";

export const EMPTY_BOX: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

/**
 * The message box of a draft whose first message is on its way. The box holds
 * only what is typed after the press, saved as the draft's `later`; the
 * message itself stays the saved draft's content.
 */
interface SentDraftBox {
  /** What the box held at the press. */
  readonly pressed: JsonContent;
  /**
   * What the press took out of the box, to go back above the later text if
   * the send fails; `null` when the box kept all of its text.
   */
  readonly taken: JsonContent | null;
  /** What another window left in the saved draft before a retry's press. */
  readonly unseen: JsonContent;
  /** A terminal refusal returns accepted messages ahead of further typing.
   * A non-null value also closes this box to new sends. */
  readonly returned: JsonContent | null;
  readonly later: JsonContent;
  /** Whether the draft's saved `later` is this box's, not another window's. */
  readonly laterSaved: boolean;
  /** The later text the new chat's box already holds. */
  readonly handedOver: HandedOver | null;
  /** The saved draft's revision that `taken` and `unseen` are from, once read. */
  readonly revision: number | null;
}

interface HandedOver {
  readonly text: JsonContent;
  /** Whether that box was saved, `null` when it already is. */
  readonly saving: Promise<boolean> | null;
}

// Outlives the tile: a tab moved to another pane remounts it mid-send.
const boxes = new Map<string, SentDraftBox>();
/** The text each failed send put back in its box, until the next press. */
const restored = new Map<string, JsonContent>();

/** Takes the message out of the box at the press, and says what stays in it. */
export function takeSentText(
  draft: ChatDraft,
  typed: JsonContent,
): JsonContent {
  const box = boxAfterSend(draft, typed);
  boxes.set(draft.id, {
    ...box,
    pressed: typed,
    returned: null,
    unseen: EMPTY_BOX,
    laterSaved: false,
    handedOver: null,
    revision: null,
  });
  restored.delete(draft.id);
  return box.later;
}

function boxAfterSend(
  { submission, revision }: ChatDraft,
  typed: JsonContent,
): Pick<SentDraftBox, "taken" | "later"> {
  if (submission === null) return { taken: typed, later: EMPTY_BOX };
  // A retry sends the first press's message again, not what was added since.
  if (submission.typed === undefined)
    return revision === submission.revision
      ? { taken: typed, later: EMPTY_BOX }
      : { taken: null, later: typed };
  const added = textAfter(typed, submission.typed);
  return added === null
    ? { taken: null, later: typed }
    : { taken: submission.typed, later: added };
}

/** The blocks of `content` that follow all of `start`'s, or `null` when it does not begin with them. */
function textAfter(
  content: JsonContent,
  start: JsonContent,
): JsonContent | null {
  const blocks = content.content ?? [];
  const first = start.content ?? [];
  if (!jsonValuesEqual(blocks.slice(0, first.length), first)) return null;
  const rest = blocks.slice(first.length);
  return rest.length === 0 ? EMPTY_BOX : { ...content, content: rest };
}

/**
 * Notes what the saved draft held at the press, which another window may have
 * edited while this one's box showed something else. In a retry that edit is
 * not in the message, which is still the first press's.
 */
export function noteSavedText(saved: ChatDraft | undefined): void {
  if (saved === undefined) return;
  const box = boxes.get(saved.id);
  if (box === undefined) return;
  if (saved.submission === null) {
    // The saved text is what is sent, so it is what a failed send gives back.
    boxes.set(saved.id, {
      ...box,
      taken: saved.content,
      revision: saved.revision,
    });
    return;
  }
  boxes.set(saved.id, { ...box, revision: saved.revision });
  const held = box.laterSaved ? saved.content : openedText(saved);
  // The box showed all of it.
  if (textAfter(box.pressed, held) !== null) return;
  const unseen =
    textAfter(held, box.pressed) ??
    textAfter(held, saved.submission.typed ?? box.pressed) ??
    held;
  boxes.set(saved.id, { ...box, unseen, revision: saved.revision });
}

/**
 * Reads what was typed since the press, for the box of the chat the draft
 * creates (`FirstSend.readLaterText`), or `undefined` when the draft holds
 * another window's edit too, which stays the draft's to move.
 */
export function laterTextReader(
  draftId: string,
): (() => JsonContent | null) | undefined {
  const box = boxes.get(draftId);
  return box === undefined || isEmptyLandingDraftContent(box.unseen)
    ? () => laterText(draftId)
    : undefined;
}

/** What the box holds while its message is on its way, or `null` at any other time. */
export function sentBoxText(draftId: string): JsonContent | null {
  return boxes.get(draftId)?.later ?? null;
}

export function holdReturnedMessages(
  draftId: string,
  content: JsonContent,
): void {
  const box = boxes.get(draftId);
  if (box) boxes.set(draftId, { ...box, returned: content });
}

export function returningMessages(draftId: string): boolean {
  return (boxes.get(draftId)?.returned ?? null) !== null;
}

export function writeLaterText(draftId: string, later: JsonContent): void {
  const box = boxes.get(draftId);
  if (box !== undefined) boxes.set(draftId, { ...box, later });
}

/** What was typed since the press, or `null` when that is nothing. */
export function laterText(draftId: string): JsonContent | null {
  const later = boxes.get(draftId)?.later;
  return later === undefined || isEmptyLandingDraftContent(later)
    ? null
    : later;
}

/** What was typed since the press, for the write that saves it as the draft's `later`. */
export function laterTextToSave(draftId: string): JsonContent | null {
  const box = boxes.get(draftId);
  if (box !== undefined) boxes.set(draftId, { ...box, laterSaved: true });
  return laterText(draftId);
}

export function markHandedOver(
  draftId: string,
  text: JsonContent,
  saving: Promise<boolean> | null,
): void {
  const box = boxes.get(draftId) ?? {
    pressed: EMPTY_BOX,
    taken: null,
    returned: null,
    unseen: EMPTY_BOX,
    later: text,
    laterSaved: false,
    revision: null,
  };
  boxes.set(draftId, { ...box, handedOver: { text, saving } });
}

export function handedOver(draftId: string): HandedOver | null {
  return boxes.get(draftId)?.handedOver ?? null;
}

/** The new chat's box was not saved: the draft still owes the text. */
export function takeBackHandedOver(draftId: string): void {
  const box = boxes.get(draftId);
  if (box !== undefined) boxes.set(draftId, { ...box, handedOver: null });
}

/** A window that removed the draft already took its saved follow-up. */
export function laterTextAfterRemoval(
  delivered: ChatDraft,
  local: JsonContent | null,
): JsonContent | null {
  return handedOver(delivered.id) !== null ||
    jsonValuesEqual(local, delivered.later)
    ? null
    : local;
}

/** The box as it reads when the message did not go: the message, another window's edit, then what was typed since. */
function unsentText(draftId: string): JsonContent | null {
  const box = boxes.get(draftId);
  if (box === undefined) return null;
  return joined(
    joined(
      joined(box.taken ?? EMPTY_BOX, box.unseen),
      box.returned ?? EMPTY_BOX,
    ),
    box.later,
  );
}

function joined(first: JsonContent, then: JsonContent): JsonContent {
  if (isEmptyLandingDraftContent(then)) return first;
  if (isEmptyLandingDraftContent(first)) return then;
  return {
    ...first,
    content: [...(first.content ?? []), ...(then.content ?? [])],
  };
}

/** What the box of a draft that is not being sent holds when it opens. */
export function openedText({
  content,
  later,
}: Pick<ChatDraft, "content" | "later">): JsonContent {
  return joined(content, later ?? EMPTY_BOX);
}

/** The saved draft's revision that the box of a send was made on. */
export function sentRevision(draftId: string): number | null {
  return boxes.get(draftId)?.revision ?? null;
}

/** Ends a failed send's box, and says what goes back in it. */
export function restoreSentText(draftId: string): JsonContent | null {
  const content = unsentText(draftId);
  boxes.delete(draftId);
  if (content !== null) restored.set(draftId, content);
  return content;
}

/** What a failed send put back in the box. */
export function restoredText(draftId: string): JsonContent | null {
  return restored.get(draftId) ?? null;
}

export function forgetSentText(draftId: string): void {
  boxes.delete(draftId);
  restored.delete(draftId);
}

/**
 * The edit the draft saves with its send's outcome (`FirstSend.readPendingEdit`)
 * when the later text is not handed to the chat it creates: what was typed
 * since the press, after another window's edit, and both after the message
 * when that did not go. `pressed` is the draft as it was sent.
 */
export function laterEdit(
  pressed: ChatDraft,
  current: ChatDraft,
  destination: string | null,
): PendingLocalDraftEdit | null {
  const box = boxes.get(pressed.id);
  if (box === undefined) return null;
  const elsewhere =
    current.revision === pressed.revision
      ? box.unseen
      : editedElsewhere(pressed, current, box.unseen);
  // The other window may have opened the draft with the later text under it.
  const later =
    textAfter(elsewhere, box.later) === null ? box.later : EMPTY_BOX;
  if (
    isEmptyLandingDraftContent(later) &&
    isEmptyLandingDraftContent(elsewhere) &&
    box.returned === null
  )
    return null;
  const taken =
    destination === null
      ? joined(
          joined(box.taken ?? EMPTY_BOX, elsewhere),
          box.returned ?? EMPTY_BOX,
        )
      : elsewhere;
  return {
    content: joined(taken, later),
    selection: null,
    markSaved: (saved) => {
      // The draft holds it now, so the chat it leads to must not be given it again.
      if (saved.destination !== null) {
        forgetSentText(pressed.id);
        return;
      }
      // The box gets back what the draft now holds.
      const latest = boxes.get(pressed.id);
      if (latest !== undefined)
        boxes.set(pressed.id, {
          ...latest,
          taken,
          // The saved text is now in taken. Keep the box closed until
          // restoreSentText retires it, even if queue cleanup must wait.
          returned: latest.returned === null ? null : EMPTY_BOX,
          unseen: EMPTY_BOX,
          later: latest.later === box.later ? later : latest.later,
          revision: saved.revision,
        });
    },
  };
}

/**
 * What another window left in the draft, edited since `before` was read, when
 * `unseen` of it was there already.
 */
function editedElsewhere(
  before: ChatDraft,
  current: ChatDraft,
  unseen: JsonContent,
): JsonContent {
  const since = textAfter(current.content, before.content);
  return since === null ? current.content : joined(unseen, since);
}

/**
 * The draft with `later`, which its chat's box could not take, as its unsent
 * edit. What another window left in it since `delivered` was read goes above;
 * the message and captures `delivered` has are in the chat.
 */
export function withUnsentLaterText(
  delivered: ChatDraft,
  current: ChatDraft,
  later: JsonContent,
): Pick<ChatDraft, "content" | "browserAnnotations" | "crops"> {
  const annotations = new Set(
    delivered.browserAnnotations.map((record) => record.annotationId),
  );
  const crops = new Set(delivered.crops.map((crop) => crop.hash));
  return {
    content:
      current.revision === delivered.revision
        ? later
        : joined(editedElsewhere(delivered, current, EMPTY_BOX), later),
    browserAnnotations: current.browserAnnotations.filter(
      (record) => !annotations.has(record.annotationId),
    ),
    crops: current.crops.filter((crop) => !crops.has(crop.hash)),
  };
}
