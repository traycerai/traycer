import { useMemo } from "react";
import { create } from "zustand";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EditCommentVariables,
  ReplyCommentVariables,
  ResolveCommentThreadVariables,
} from "@/hooks/comments/use-comment-thread-mutations";

type ThreadComment = CommentThreadWire["comments"][number];

/**
 * - `saving`: no answer yet.
 * - `saved`: the save succeeded and the thread list may not show it yet.
 * - `failed`: the save was refused or lost. A reply or an edit stays on screen,
 *   so its text is kept until the person sends it again or drops it.
 */
export type PendingThreadChangeStatus = "saving" | "saved" | "failed";

interface ChangeBase {
  readonly id: string;
  readonly status: PendingThreadChangeStatus;
}

/**
 * A reply, an edit or a resolve from the press until the thread list has it.
 * `variables` is the request, and the same object for every send of it, so a
 * retry keeps its write key.
 */
export type PendingThreadChange =
  | (ChangeBase & {
      readonly kind: "reply";
      readonly variables: ReplyCommentVariables;
      /** What the thread shows until the list has the reply. */
      readonly comment: ThreadComment;
      /** The thread's comments when the reply was sent: none of them is it. */
      readonly listedIds: readonly string[];
      /**
       * The thread's replies sent before this one that its list did not show
       * then: their comments come before its own. One leaves when its comment
       * is listed, and that comment joins `listedIds`. One that leaves the
       * screen unlisted stays here, as its comment can still arrive.
       */
      readonly ahead: readonly string[];
      /**
       * Failed because the session it was pressed in ended: its box takes the
       * text back as soon as the box is empty.
       */
      readonly returned: boolean;
    })
  | (ChangeBase & {
      readonly kind: "edit";
      readonly variables: EditCommentVariables;
      readonly editedAt: number;
      /** The comment as the thread list had it when the edit was sent. */
      readonly listed: Pick<ThreadComment, "content" | "updatedAt">;
      /** The submitted text belongs back in the edit box. */
      readonly returned: boolean;
    })
  | (ChangeBase & {
      readonly kind: "resolve";
      readonly variables: ResolveCommentThreadVariables;
    });

type ChangesByEpicId = Readonly<
  Record<string, readonly PendingThreadChange[] | undefined>
>;

interface PendingThreadChangeState {
  readonly byEpicId: ChangesByEpicId;
  readonly add: (change: PendingThreadChange) => void;
  readonly replace: (
    epicId: string,
    changes: readonly PendingThreadChange[],
  ) => void;
  /** Drops every change of the account that signed out. */
  readonly clear: () => void;
}

/**
 * Replies, edits and resolves that are on screen ahead of the thread list, for
 * the app's lifetime, oldest first.
 * `lib/comments/pending-thread-changes.ts` saves them.
 */
export const usePendingThreadChangeStore = create<PendingThreadChangeState>(
  (set) => ({
    byEpicId: {},
    add: (change) =>
      set((state) => {
        const { epicId } = change.variables;
        return {
          byEpicId: {
            ...state.byEpicId,
            [epicId]: [...(state.byEpicId[epicId] ?? []), change],
          },
        };
      }),
    replace: (epicId, changes) =>
      set((state) => ({
        byEpicId: {
          ...state.byEpicId,
          [epicId]: changes.length === 0 ? undefined : changes,
        },
      })),
    clear: () => set({ byEpicId: {} }),
  }),
);

const NO_CHANGES: readonly PendingThreadChange[] = [];

export function readPendingThreadChanges(
  epicId: string,
): readonly PendingThreadChange[] {
  return usePendingThreadChangeStore.getState().byEpicId[epicId] ?? NO_CHANGES;
}

export function usePendingThreadChanges(
  epicId: string,
  artifactId: string,
): readonly PendingThreadChange[] {
  const changes = usePendingThreadChangeStore(
    (state) => state.byEpicId[epicId] ?? NO_CHANGES,
  );
  return useMemo(
    () =>
      changes.some(({ variables }) => variables.artifactId === artifactId)
        ? changes.filter(({ variables }) => variables.artifactId === artifactId)
        : NO_CHANGES,
    [changes, artifactId],
  );
}
