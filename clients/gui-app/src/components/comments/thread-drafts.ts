import { createContext } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { WrittenEdit } from "@/lib/comments/newer-comment-text";

export interface SharedCommentComposerDraft {
  readonly content: JsonContent | null;
  readonly dirty: boolean;
  readonly pending: boolean;
  readonly onChange: (content: JsonContent, empty: boolean) => void;
}

export interface CommentEditDraft {
  readonly commentId: string;
  /** `null` until something is typed: the box then shows the comment as it is. */
  readonly typed: WrittenEdit | null;
}

interface ThreadDraft {
  readonly reply: JsonContent | null;
  readonly edit: CommentEditDraft | null;
}
export const EMPTY_THREAD_DRAFT: ThreadDraft = {
  reply: null,
  edit: null,
};
export type ThreadDrafts = Readonly<Record<string, ThreadDraft | undefined>>;
interface ThreadDraftState {
  readonly threads: ThreadDrafts;
  readonly update: (threadId: string, draft: ThreadDraft) => void;
}
export type ThreadDraftStore = StoreApi<ThreadDraftState>;
export const ThreadDraftContext = createContext<ThreadDraftStore | null>(null);

export function createThreadDraftStore(): ThreadDraftStore {
  return createStore<ThreadDraftState>((set) => ({
    threads: {},
    update: (threadId, draft) =>
      set((state) => {
        const threads = { ...state.threads };
        if (draft.reply === null && draft.edit === null)
          delete threads[threadId];
        else threads[threadId] = draft;
        return { threads };
      }),
  }));
}

/** Whose drafts they are, and which threads they are in. */
interface ThreadDraftScope {
  readonly userId: string | null;
  readonly viewTabId: string;
  readonly epicId: string;
  readonly artifactId: string;
}

const stores = new Map<string, ThreadDraftStore>();

/**
 * The replies and edits being written there. The normal and the fullscreen
 * panel share them, and they outlast both, and the task's session too, which
 * can be replaced while a panel is open.
 */
export function threadDraftStore(scope: ThreadDraftScope): ThreadDraftStore {
  const { userId, viewTabId, epicId, artifactId } = scope;
  const key = JSON.stringify([userId, viewTabId, epicId, artifactId]);
  const store = stores.get(key) ?? createThreadDraftStore();
  stores.set(key, store);
  return store;
}

/** Drops every draft of the account that signed out. */
export function clearThreadDrafts(): void {
  stores.clear();
}
