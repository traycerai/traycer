import { useMemo } from "react";
import { create } from "zustand";
import type {
  CommentThreadWire,
  CreateCommentThreadRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { AnchoredCommentDraft } from "./anchored-draft-store";

/** A create that carries the ids this app chose for the thread and comment. */
export type PendingCommentRequest = CreateCommentThreadRequest & {
  readonly ids: NonNullable<CreateCommentThreadRequest["ids"]>;
};

/** The answers that prove nothing was written for these ids. */
export const PENDING_COMMENT_REFUSALS = [
  "FORBIDDEN",
  "E_EPIC_READ_ONLY",
  "E_INVALID_ARGUMENT",
  "E_COMMENT_BOARD_STALE",
  "E_COMMENT_BOARD_UNAVAILABLE",
  "E_COMMENT_TID_COLLISION",
  "E_COMMENT_THREAD_ID_TAKEN",
  "E_COMMENT_ARTIFACT_FULL",
  "E_COMMENT_QUOTE_TOO_LONG",
] as const;
export type PendingCommentRefusal = (typeof PENDING_COMMENT_REFUSALS)[number];

/**
 * - `saving`: no answer yet.
 * - `checking`: the answer is late or lost, and the comment may be saved.
 * - `saved`: the save succeeded and the thread list does not have it yet.
 * - `failed`: refused, or `unconfirmed` when no send settled it in time. An
 *   unconfirmed comment may still have been saved.
 */
export type PendingCommentStatus =
  | { readonly state: "saving" | "checking" | "saved" }
  | {
      readonly state: "failed";
      readonly reason: PendingCommentRefusal | "unconfirmed";
    };

export interface PendingComment {
  readonly request: PendingCommentRequest;
  /** What every surface shows until the thread list has the thread. */
  readonly thread: CommentThreadWire;
  /** The box this came from. Its `selection` names the board and element. */
  readonly draft: AnchoredCommentDraft;
  readonly status: PendingCommentStatus;
}

type PendingByThreadId = Readonly<Record<string, PendingComment>>;

interface PendingCommentState {
  readonly byEpicId: Readonly<Record<string, PendingByThreadId | undefined>>;
  readonly add: (entry: PendingComment) => void;
  readonly setStatus: (
    epicId: string,
    threadId: string,
    status: PendingCommentStatus,
  ) => void;
  readonly remove: (epicId: string, threadId: string) => void;
  /** Drops every comment of the account that signed out. */
  readonly clear: () => void;
}

/**
 * Comments shown from the press until the thread list has them, for the app's
 * lifetime. `lib/comments/pending-comment-sender.ts` saves them; removing an
 * entry here ends its sending.
 */
export const usePendingCommentStore = create<PendingCommentState>((set) => ({
  byEpicId: {},
  add: (entry) =>
    set((state) => {
      const { epicId, ids } = entry.request;
      return {
        byEpicId: {
          ...state.byEpicId,
          [epicId]: { ...state.byEpicId[epicId], [ids.threadId]: entry },
        },
      };
    }),
  setStatus: (epicId, threadId, status) =>
    set((state) => {
      const entries = state.byEpicId[epicId];
      if (entries === undefined || !Object.hasOwn(entries, threadId))
        return state;
      return {
        byEpicId: {
          ...state.byEpicId,
          [epicId]: {
            ...entries,
            [threadId]: { ...entries[threadId], status },
          },
        },
      };
    }),
  remove: (epicId, threadId) =>
    set((state) => {
      const entries = state.byEpicId[epicId];
      if (entries === undefined || !Object.hasOwn(entries, threadId))
        return state;
      const rest: Record<string, PendingComment> = { ...entries };
      delete rest[threadId];
      return {
        byEpicId: {
          ...state.byEpicId,
          [epicId]: Object.keys(rest).length === 0 ? undefined : rest,
        },
      };
    }),
  clear: () => set({ byEpicId: {} }),
}));

export function readPendingComment(
  epicId: string,
  threadId: string,
): PendingComment | null {
  return usePendingCommentStore.getState().byEpicId[epicId]?.[threadId] ?? null;
}

export function usePendingComment(
  epicId: string,
  threadId: string,
): PendingComment | null {
  return usePendingCommentStore(
    (state) => state.byEpicId[epicId]?.[threadId] ?? null,
  );
}

const NO_PENDING: readonly PendingComment[] = [];

export function usePendingComments(
  epicId: string,
  artifactId: string,
): readonly PendingComment[] {
  const entries = usePendingCommentStore((state) => state.byEpicId[epicId]);
  return useMemo(
    () =>
      entries === undefined
        ? NO_PENDING
        : Object.values(entries).filter(
            (entry) => entry.request.artifactId === artifactId,
          ),
    [entries, artifactId],
  );
}

/** Each pending comment's state, by its thread id. */
export function usePendingCommentStatuses(
  epicId: string,
  artifactId: string,
): ReadonlyMap<string, PendingCommentStatus> {
  const pending = usePendingComments(epicId, artifactId);
  return useMemo(
    () =>
      new Map(
        pending.map(({ request, status }) => [request.ids.threadId, status]),
      ),
    [pending],
  );
}
