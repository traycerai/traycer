import type { JsonContent } from "@traycer/protocol/common/registry";
import { containsFileAttachments } from "@/lib/composer/file-attachments";
import { containsImageAtoms } from "@/lib/composer/image-atoms";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";

/**
 * Whether a draft's first message can leave before the draft is saved: it is a
 * new chat's, never sent before, with only the text `typed` in it. A thread
 * can be answered with another chat than the one asked for, a retry sends what
 * its first press saved, and an attachment's bytes are read before they go.
 *
 * A computer that only the task's rule chose is not enough: were the app to
 * end before the save, the rule could choose another the next time, and the
 * message would make a second chat there.
 */
export function sendsBeforeSaving(
  draft: ChatDraft,
  typed: JsonContent,
): boolean {
  return (
    draft.thread === null &&
    draft.fork === null &&
    draft.submission === null &&
    draft.destination === null &&
    draft.transfer === null &&
    draft.issue === null &&
    draft.hostChosenBy !== "rule" &&
    draft.files.length === 0 &&
    draft.crops.length === 0 &&
    draft.browserAnnotations.length === 0 &&
    !containsFileAttachments(typed) &&
    !containsImageAtoms(typed)
  );
}
