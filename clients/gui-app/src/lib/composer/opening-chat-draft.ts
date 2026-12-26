import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";

export interface OpeningChatDraft {
  readonly mayEdit: () => boolean;
  readonly onConfirmation?: (confirm: () => void) => () => void;
  readonly unsent: UnsentChatDraft;
}

/** What an unsent chat's box shows and keeps before the chat exists. */
export interface UnsentChatDraft {
  /** The document the box starts from when it mounts meanwhile. */
  readonly start: JsonContent | null;
  /** Where the caret was in `start`. */
  readonly startSelection: DraftSelection | null;
  /** Keeps each edit's document, the box's only copy outside the editor. */
  readonly hold: (content: JsonContent) => void;
  /** Keeps where the caret is in the document `hold` kept. */
  readonly holdSelection: (selection: DraftSelection) => void;
  /** What the empty box says, or `null` for the chat's own words. */
  readonly placeholder: string | null;
  /** The box draws Send alone, without the pickers that wait for a chat. */
  readonly sendOnly: boolean;
}
