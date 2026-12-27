import { useSyncExternalStore } from "react";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import { scopedPersistKey } from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

// The draft itself follows the normal owner-scoped mirror. Share only the
// exact edit that needs a warning, never the prompt or a dispatchable action.
const notices = new Map<string, string>();
const listeners = new Set<() => void>();

function noticeKey(owner: string, address: ChatDraftAddress): string {
  return scopedPersistKey(
    "unconfirmed-chat-edit",
    owner,
    chatDraftKey(address),
  );
}

function draftEdit(address: ChatDraftAddress): string | null {
  const draft = readComposerDraftSnapshot(address);
  if (draft.draftId === null) return null;
  return JSON.stringify([draft.draftId, draft.draftEditId ?? draft.revision]);
}

export function markUnconfirmedDraft(
  owner: string,
  address: ChatDraftAddress,
): void {
  const name = noticeKey(owner, address);
  const edit = draftEdit(address);
  if (edit === null) return;
  try {
    window.localStorage.setItem(name, edit);
  } catch {
    notices.set(name, edit);
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  const stop = useComposerDraftStore.subscribe(listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
    stop();
  };
}

export function useUnconfirmedDraft(address: ChatDraftAddress): boolean {
  const owner = useAuthStore((state) => state.profile?.userId);
  return useSyncExternalStore(subscribe, () => {
    if (!owner) return false;
    const name = noticeKey(owner, address);
    let edit: string | null;
    try {
      edit = window.localStorage.getItem(name);
    } catch {
      edit = notices.get(name) ?? null;
    }
    return edit !== null && edit === draftEdit(address);
  });
}
