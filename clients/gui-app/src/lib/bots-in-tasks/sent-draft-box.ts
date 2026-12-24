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
  /**
   * What the press took out of the box, to go back above the later text if
   * the send fails; `null` when the box kept all of its text.
   */
  readonly taken: JsonContent | null;
  readonly later: JsonContent;
  /** The later text the new chat's box already holds. */
  readonly handedOver: JsonContent | null;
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
  boxes.set(draft.id, { ...box, handedOver: null });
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

/** What the box holds while its message is on its way, or `null` at any other time. */
export function sentBoxText(draftId: string): JsonContent | null {
  return boxes.get(draftId)?.later ?? null;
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

export function markHandedOver(draftId: string, text: JsonContent): void {
  const box = boxes.get(draftId) ?? { taken: null, later: text };
  boxes.set(draftId, { ...box, handedOver: text });
}

export function handedOverText(draftId: string): JsonContent | null {
  return boxes.get(draftId)?.handedOver ?? null;
}

/** The box as it reads when the message did not go: the message, then what was typed since. */
function unsentText(draftId: string): JsonContent | null {
  const box = boxes.get(draftId);
  if (box === undefined) return null;
  return box.taken === null ? box.later : joined(box.taken, box.later);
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
export function openedText({ content, later }: ChatDraft): JsonContent {
  return joined(content, later ?? EMPTY_BOX);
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
  const elsewhere = editedElsewhere(pressed, current);
  // The other window may have opened the draft with the later text under it.
  const later =
    textAfter(elsewhere, box.later) === null ? box.later : EMPTY_BOX;
  if (
    isEmptyLandingDraftContent(later) &&
    isEmptyLandingDraftContent(elsewhere)
  )
    return null;
  const taken =
    destination === null
      ? joined(box.taken ?? EMPTY_BOX, elsewhere)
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
          later: latest.later === box.later ? later : latest.later,
        });
    },
  };
}

/** What another window left in the draft while its message was on its way. */
function editedElsewhere(pressed: ChatDraft, current: ChatDraft): JsonContent {
  if (current.revision === pressed.revision) return EMPTY_BOX;
  return textAfter(current.content, pressed.content) ?? current.content;
}
