import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
} from "@/lib/drafts/chat-draft-address";
import { submitComposerDraft } from "@/lib/drafts/draft-mirror-coordinator";
import {
  EMPTY_COMPOSER_DRAFT,
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

export interface PictureHome {
  readonly taskId: string;
  readonly chatId: string;
}

const CHAT = "chat:";
const LANDING = "landing:";

/** The draft of a chat in a task. */
export function chatKey(taskId: string, chatId: string): string {
  return CHAT + chatDraftKey({ epicId: taskId, chatId });
}

/** The chat whose messages may hold the pictures of this draft. */
export function pictureHome(key: string): PictureHome | null {
  const address = key.startsWith(CHAT)
    ? chatDraftAddressFromKey(key.slice(CHAT.length))
    : null;
  return address === null
    ? null
    : { taskId: address.epicId, chatId: address.chatId };
}

/** The draft of a new task, one row of `useLandingDraftStore`. */
export function landingDraftKey(draftId: string): string {
  return LANDING + draftId;
}

/** One draft in the store that keeps it. */
export interface DraftPort {
  readonly read: () => JsonContent;
  readonly write: (content: JsonContent) => void;
  /** Empties the draft after its message was accepted, and its stored copy. */
  readonly clear: () => void;
  /** Calls back when the draft was replaced by something other than `write`. */
  readonly onReplaced: (listener: () => void) => () => void;
}

function chatPort(key: string): DraftPort {
  const address = chatDraftAddressFromKey(key);
  if (address === null) throw new Error("Not a chat draft key");
  const row = () =>
    selectComposerDraft(useComposerDraftStore.getState().drafts, address);
  return {
    read: () => row()?.content ?? EMPTY_COMPOSER_DRAFT.content,
    write: (content) =>
      useComposerDraftStore.getState().setSnapshot(address, content, null),
    clear: () => void submitComposerDraft(address),
    onReplaced: (listener) => {
      let epoch = row()?.resetEpoch ?? 0;
      return useComposerDraftStore.subscribe(() => {
        const next = row()?.resetEpoch ?? 0;
        if (next === epoch) return;
        epoch = next;
        listener();
      });
    },
  };
}

function landingPort(draftId: string): DraftPort {
  const row = () =>
    useLandingDraftStore.getState().drafts.find((item) => item.id === draftId);
  let own = row()?.content;
  const write = (content: JsonContent) => {
    own = content;
    useLandingDraftStore.getState().setDraftContent(draftId, content, null);
  };
  return {
    read: () => row()?.content ?? EMPTY_COMPOSER_DRAFT.content,
    write,
    clear: () => write(EMPTY_COMPOSER_DRAFT.content),
    onReplaced: (listener) =>
      useLandingDraftStore.subscribe(() => {
        const next = row()?.content;
        if (next === undefined || next === own) return;
        own = next;
        listener();
      }),
  };
}

export function draftPort(key: string): DraftPort {
  if (key.startsWith(CHAT)) return chatPort(key.slice(CHAT.length));
  if (key.startsWith(LANDING)) return landingPort(key.slice(LANDING.length));
  throw new Error("Unknown draft key");
}
