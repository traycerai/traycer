import { createContext } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";

export interface SharedCommentComposerDraft {
  readonly content: JsonContent | null;
  readonly dirty: boolean;
  readonly pending: boolean;
  readonly onChange: (content: JsonContent, empty: boolean) => void;
}

interface ThreadDraft {
  readonly reply: JsonContent | null;
  readonly edit: {
    readonly commentId: string;
    readonly content: JsonContent;
    readonly dirty: boolean;
  } | null;
}
export const EMPTY_THREAD_DRAFT: ThreadDraft = {
  reply: null,
  edit: null,
};
interface ThreadDraftState {
  readonly threads: Readonly<Record<string, ThreadDraft | undefined>>;
  readonly update: (threadId: string, draft: ThreadDraft) => void;
}
export type ThreadDraftStore = StoreApi<ThreadDraftState>;
export const ThreadDraftContext = createContext<ThreadDraftStore | null>(null);

// The normal and fullscreen sidebars belong to the same Epic session client.
// Weak ownership releases drafts with that session; panel unmounts do not.
const sessions = new WeakMap<
  HostClient<HostRpcRegistry>,
  Map<string, ThreadDraftStore>
>();
export function threadDraftStore(
  client: HostClient<HostRpcRegistry>,
  scope: string,
): ThreadDraftStore {
  let scopes = sessions.get(client);
  if (scopes === undefined) {
    scopes = new Map();
    sessions.set(client, scopes);
  }
  const existing = scopes.get(scope);
  if (existing !== undefined) return existing;
  const store = createStore<ThreadDraftState>((set) => ({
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
  scopes.set(scope, store);
  return store;
}
