import type { CreateCommentThreadVariables } from "@/hooks/comments/use-comment-thread-mutations";
/**
 * Per-epic ephemeral UI state for the comments surface. Server-state (the
 * actual `CommentThread[]` payloads) is owned by TanStack Query and read via
 * `use-epic-comment-threads` - this store holds only the bits that drive the
 * editor decoration plugin and the floating draft popover:
 *
 *   - `activeThreadId`  - currently expanded thread in the sidebar
 *   - `hoverThreadId`   - anchor under the cursor (for the hover popover)
 *   - `flashThread`     - transient visual ping when navigation reveals an
 *                          anchor without selecting text
 *   - `openedThread`    - the thread that navigation opened last, which stays
 *                          once its flash is over
 *   - `draftRange`      - saved selection range + owning tile/artifact while
 *                          the draft popover is open (so the user can
 *                          interact with the composer without losing the
 *                          original target range)
 *   - `currentArtifactId` - which artifact's threads the sidebar is showing
 *
 * Keyed by `epicId` so opening multiple epics in different windows /
 * tabs keeps each one's UI state isolated. Not persisted - pure ephemeral.
 */
import { create } from "zustand";
import type { Doc, RelativePosition } from "yjs";
import type { Editor } from "@tiptap/core";
import type { JsonContent } from "@traycer/protocol/common/registry";

const editorIdentities = new WeakMap<Editor, symbol>();

export function commentDraftEditorIdentity(editor: Editor): symbol {
  const existing = editorIdentities.get(editor);
  if (existing !== undefined) return existing;
  const identity = Symbol();
  editorIdentities.set(editor, identity);
  return identity;
}

export interface FlashThread {
  readonly threadId: string;
  readonly nonce: number;
}

export interface DraftRange {
  readonly draftId: string;
  readonly tileId: string;
  readonly artifactId: string;
  /** The body document in which these offsets were captured. */
  readonly bodyDoc: Doc;
  readonly bodyEditor?: symbol;
  /** Anchors owned by bodyDoc. A replacement document gets new anchors. */
  readonly bodyRelativeRange?: {
    readonly from: RelativePosition;
    readonly to: RelativePosition;
  } | null;
  /** Composer state survives a body/editor remount, but never this draft ID. */
  readonly composer?: {
    readonly content: JsonContent | null;
    readonly dirty: boolean;
    readonly pending: boolean;
    readonly submission?: CreateCommentThreadVariables;
  };
  readonly from: number;
  readonly to: number;
  /** Snapshot of the selected text at draft-open time; used as the
   *  thread's frozen `quotedText` if the user submits. */
  readonly quotedText: string;
}

export interface CommentThreadsStore {
  readonly activeByEpicId: Readonly<Record<string, string | null>>;
  readonly hoverByEpicId: Readonly<Record<string, string | null>>;
  readonly flashByEpicId: Readonly<Record<string, FlashThread | null>>;
  readonly openedByEpicId: Readonly<Record<string, FlashThread | undefined>>;
  readonly draftByEpicId: Readonly<Record<string, DraftRange | null>>;
  readonly artifactByEpicId: Readonly<Record<string, string | null>>;

  readonly setActiveThread: (epicId: string, threadId: string | null) => void;
  readonly setHoverThread: (epicId: string, threadId: string | null) => void;
  readonly setFlashThread: (epicId: string, threadId: string) => void;
  readonly clearFlashThread: (epicId: string, nonce: number) => void;
  readonly setDraft: (epicId: string, draft: DraftRange | null) => void;
  readonly clearDraft: (epicId: string) => void;
  readonly updateDraft: (
    epicId: string,
    draftId: string,
    patch: Partial<
      Pick<
        DraftRange,
        | "bodyDoc"
        | "bodyEditor"
        | "bodyRelativeRange"
        | "composer"
        | "from"
        | "to"
      >
    >,
  ) => void;
  readonly setCurrentArtifact: (
    epicId: string,
    artifactId: string | null,
  ) => void;
}

let flashNonce = 0;

function patchById<T>(
  map: Readonly<Record<string, T>>,
  id: string,
  next: T,
  prevDefault: T,
): Readonly<Record<string, T>> | null {
  const current = map[id] ?? prevDefault;
  if (current === next) return null;
  return { ...map, [id]: next };
}

export const useCommentThreadsStore = create<CommentThreadsStore>((set) => ({
  activeByEpicId: {},
  hoverByEpicId: {},
  flashByEpicId: {},
  openedByEpicId: {},
  draftByEpicId: {},
  artifactByEpicId: {},

  setActiveThread: (epicId, threadId) => {
    set((state) => {
      const next = patchById(state.activeByEpicId, epicId, threadId, null);
      return next === null ? {} : { activeByEpicId: next };
    });
  },

  setHoverThread: (epicId, threadId) => {
    set((state) => {
      const next = patchById(state.hoverByEpicId, epicId, threadId, null);
      return next === null ? {} : { hoverByEpicId: next };
    });
  },

  setFlashThread: (epicId, threadId) => {
    const opened = { threadId, nonce: ++flashNonce };
    set((state) => ({
      flashByEpicId: { ...state.flashByEpicId, [epicId]: opened },
      openedByEpicId: { ...state.openedByEpicId, [epicId]: opened },
    }));
  },

  clearFlashThread: (epicId, nonce) => {
    set((state) => {
      const current = state.flashByEpicId[epicId] ?? null;
      if (current === null || current.nonce !== nonce) return {};
      const next = patchById(state.flashByEpicId, epicId, null, null);
      return next === null ? {} : { flashByEpicId: next };
    });
  },

  setDraft: (epicId, draft) => {
    set((state) => {
      const next = patchById(state.draftByEpicId, epicId, draft, null);
      return next === null ? {} : { draftByEpicId: next };
    });
  },

  clearDraft: (epicId) => {
    set((state) => {
      const next = patchById(state.draftByEpicId, epicId, null, null);
      return next === null ? {} : { draftByEpicId: next };
    });
  },

  updateDraft: (epicId, draftId, patch) =>
    set((state) => {
      const current = state.draftByEpicId[epicId];
      if (current?.draftId !== draftId) return state;
      return {
        draftByEpicId: {
          ...state.draftByEpicId,
          [epicId]: { ...current, ...patch },
        },
      };
    }),

  setCurrentArtifact: (epicId, artifactId) => {
    set((state) => {
      const next = patchById(state.artifactByEpicId, epicId, artifactId, null);
      return next === null ? {} : { artifactByEpicId: next };
    });
  },
}));

export function useActiveThreadId(epicId: string): string | null {
  return useCommentThreadsStore((s) => s.activeByEpicId[epicId] ?? null);
}

export function useHoverThreadId(epicId: string): string | null {
  return useCommentThreadsStore((s) => s.hoverByEpicId[epicId] ?? null);
}

export function useFlashThread(epicId: string): FlashThread | null {
  return useCommentThreadsStore((s) => s.flashByEpicId[epicId] ?? null);
}

export function useOpenedThread(epicId: string): FlashThread | undefined {
  return useCommentThreadsStore((s) => s.openedByEpicId[epicId]);
}

/** Changes each time that thread is opened, `null` while another was last. */
export function useOpenedNonce(
  epicId: string,
  threadId: string,
): number | null {
  return useCommentThreadsStore((s) => {
    const opened = s.openedByEpicId[epicId];
    return opened?.threadId === threadId ? opened.nonce : null;
  });
}

export function useDraftRange(epicId: string): DraftRange | null {
  return useCommentThreadsStore((s) => s.draftByEpicId[epicId] ?? null);
}
