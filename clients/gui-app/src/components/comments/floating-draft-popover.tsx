import { useEditorOverlayAttachment } from "@/editor-core/editor-overlay-scope";
import { EditorOverlayPortal } from "@/editor-core/editor-overlay-portal";
import { useEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";
import type { EditorView } from "@tiptap/pm/view";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
} from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { type MarkdownArtifactKind } from "@traycer/protocol/common/registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { cn } from "@/lib/utils";
import {
  usePaneFocused,
  usePanePortalContainer,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  useCommentThreadsStore,
  useDraftRange,
} from "@/stores/comments/comment-threads-store";
import type { HostRpcRegistry } from "@/lib/host";
import { useCreateCommentThreadForClient } from "@/hooks/comments/use-comment-thread-mutations";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { CommentComposer } from "./comment-composer";

export interface FloatingDraftPopoverProps {
  readonly epicId: string;
  /** The host serving the TILE this draft was opened over - passed down by
   *  `collab-tile-body.tsx` from `useTabHostClient()`. The thread must be
   *  created on the host that serves the artifact being annotated, not on
   *  whichever one the app is currently pointed at (D15). */
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly artifactType: MarkdownArtifactKind;
  readonly artifactId: string;
  readonly tileId: string;
  /** Tiptap editor backing the active tile. The popover anchors to its
   *  selection coords and writes the `threadAnchor` mark on submit. */
  readonly editor: Editor;
  /** Triggered after the host ack so the parent can swap its sidebar to
   *  comments view + focus the freshly-created thread. */
  readonly onCreated: (threadId: string) => void;
}

/**
 * Selection-anchored floating draft surface.
 *
 * Lifecycle is store-driven: when `useDraftRange(epicId)` returns a non-null
 * range the popover renders, hosts a `<CommentComposer>`, and on submit fires
 * `epic.createCommentThread`. After the host ack we paint the
 * `threadAnchor` mark over the saved range, clear the draft, and bubble the
 * new threadId up so the sidebar can switch into comments view.
 *
 * Positioning uses `@floating-ui/dom`'s virtual reference pattern: the
 * editor's `coordsAtPos` produces the bounding rect, and `autoUpdate` keeps
 * the popover pinned while the user types or scrolls. Pointer-down on the
 * editor outside the saved range cancels the draft (with a confirm prompt
 * if the composer has content).
 */
export function FloatingDraftPopover(props: FloatingDraftPopoverProps) {
  const {
    epicId,
    hostClient,
    artifactType,
    artifactId,
    tileId,
    editor,
    onCreated,
  } = props;

  const draft = useDraftRange(epicId);
  const ownedDraft =
    draft !== null && draft.tileId === tileId && draft.artifactId === artifactId
      ? draft
      : null;
  const setDraft = useCommentThreadsStore((s) => s.setDraft);
  const createThread = useCreateCommentThreadForClient(hostClient);
  const floatingRef = useRef<HTMLDialogElement | null>(null);
  const attachment = useEditorOverlayAttachment(editor);
  const [authoredDraft, setAuthoredDraft] = useState<{
    readonly draftId: string;
    readonly content: JsonContent;
  } | null>(null);
  const draftId = ownedDraft?.draftId ?? null;
  const draftContent =
    draftId !== null && authoredDraft?.draftId === draftId
      ? authoredDraft.content
      : null;
  const rememberContent = useCallback(
    (content: JsonContent, empty: boolean) => {
      if (draftId === null) return;
      setAuthoredDraft(empty ? null : { draftId, content });
    },
    [draftId],
  );
  // One create mutation serves every draft this box shows, and its pending
  // state follows only the latest call. Only the draft whose create is in
  // flight is frozen and cannot be sent again; a draft opened after it was
  // cancelled is a new composer the reader can type into and send at once.
  const [savingDraftId, setSavingDraftId] = useState<string | null>(null);
  const sharedDraft = useMemo(
    () => ({
      content: draftContent,
      dirty: draftContent !== null,
      pending: draftId !== null && savingDraftId === draftId,
      onChange: rememberContent,
    }),
    [draftContent, draftId, rememberContent, savingDraftId],
  );
  // This component retains the text when the portal unmounts. Keep its park
  // veto in place for the lifetime of that text.
  useEpicDraftGuard(epicId, draftContent !== null);
  // Render into the pane's portal host so this kept-mounted composer (its typed
  // draft survives focus changes) is hidden with the pane instead of covering a
  // focused split partner. `null` outside a pane falls back to `document.body`.
  const paneContainer = usePanePortalContainer();
  // The kept-mounted draft stays MOUNTED while its pane is a background split
  // member, so its global (window, capture-phase) Escape listener must be gated
  // on pane focus — otherwise Escape typed in the focused partner would dismiss
  // this hidden draft.
  const paneFocused = usePaneFocused();
  const insets = useSafeAreaCollisionPadding();

  const dismiss = useCallback(
    (force: boolean) => {
      if (!force && draftContent !== null) {
        const confirmed = window.confirm(
          "Discard this comment draft? Unsaved text will be lost.",
        );
        if (!confirmed) return;
      }
      setAuthoredDraft(null);
      setDraft(epicId, null);
    },
    [draftContent, epicId, setDraft],
  );
  const draftActive = ownedDraft !== null;
  const handleDocumentKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      attachment?.read(() => floatingRef.current?.open) === true
    ) {
      event.preventDefault();
      dismiss(false);
    }
  });

  // Pin the dialog to a live selection range on its owning attachment.
  useLayoutEffect(() => {
    const floating = floatingRef.current;
    if (floating === null || ownedDraft === null || attachment === null) return;
    const contextElement = attachment.read((view) => view.dom);
    if (contextElement === null) return;
    const virtualReference = {
      contextElement,
      getBoundingClientRect: () =>
        attachment.read((view) =>
          coordsRectFor(view, ownedDraft.from, ownedDraft.to),
        ) ?? new DOMRect(),
    };
    let active = true;
    let positioning = 0;
    const reposition = () => {
      const attempt = ++positioning;
      if (!active || attachment.read(() => true) !== true) return;
      floating.open = true;
      void computePosition(virtualReference, floating, {
        placement: "bottom-start",
        // A selection taller than the pane has room neither below nor above
        // it, so the box moves over the selection rather than out of view,
        // clear of the device insets.
        middleware: [
          offset(8),
          flip(),
          shift({
            crossAxis: true,
            padding: {
              top: insets.top + 8,
              right: insets.right + 8,
              bottom: insets.bottom + 8,
              left: insets.left + 8,
            },
          }),
        ],
      })
        .then(({ x, y }) => {
          if (
            !active ||
            attempt !== positioning ||
            attachment.read(() => true) !== true
          )
            return;
          floating.style.visibility = "visible";
          floating.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
        })
        .catch(() => undefined);
    };
    reposition();
    const stopAutoUpdate = autoUpdate(virtualReference, floating, reposition);
    return () => {
      active = false;
      stopAutoUpdate();
    };
    // `paneContainer` is a dependency: when the portal host settles (initially
    // null → the pane container), createPortal remounts the floating node, so
    // the positioning effect must re-run to bind `autoUpdate` to the live node
    // instead of the detached first-mount node.
  }, [attachment, ownedDraft, paneContainer, insets]);

  // Esc cancels (with dirty-confirm) at the document level so the editor
  // doesn't have to forward keystrokes. The Tiptap editor's own Escape
  // handler already lets unhandled keys bubble.
  useEffect(() => {
    if (!draftActive || !paneFocused || attachment === null) return;
    window.addEventListener("keydown", handleDocumentKeyDown, {
      capture: true,
    });
    return () => {
      window.removeEventListener("keydown", handleDocumentKeyDown, {
        capture: true,
      });
    };
  }, [attachment, draftActive, paneFocused]);

  // Re-map the saved draft range through every editor transaction so local
  // and remote edits keep the from/to offsets aligned with the original
  // text. Without this, submitting after any intervening edit would write
  // the threadAnchor mark over the wrong characters (or fail outright when
  // the offsets fall outside the doc). When the entire range collapses
  // (the quoted text was deleted) we drop the draft so the user notices
  // and re-selects.
  useEffect(() => {
    if (!draftActive) return;
    const handleTransaction = (props: { transaction: Transaction }) => {
      if (!props.transaction.docChanged) return;
      const current =
        useCommentThreadsStore.getState().draftByEpicId[epicId] ?? null;
      if (
        current === null ||
        current.tileId !== tileId ||
        current.artifactId !== artifactId
      )
        return;
      const from = props.transaction.mapping.map(current.from, 1);
      const to = props.transaction.mapping.map(current.to, -1);
      if (from === current.from && to === current.to) return;
      if (from >= to) {
        setDraft(epicId, null);
        return;
      }
      setDraft(epicId, { ...current, from, to });
    };
    editor.on("transaction", handleTransaction);
    return () => {
      editor.off("transaction", handleTransaction);
    };
  }, [draftActive, editor, epicId, setDraft, tileId, artifactId]);

  const handleSubmit = useCallback(
    async (content: JsonContent) => {
      if (ownedDraft === null) return;
      // Track this submitted selection until its acknowledgement, including
      // while the draft UI is dismissed. Its original offsets can be invalid
      // by then, even though the thread has already been saved successfully.
      let from = ownedDraft.from;
      let to = ownedDraft.to;
      const mapSubmittedRange = ({
        transaction,
      }: {
        transaction: Transaction;
      }) => {
        from = transaction.mapping.map(from, 1);
        to = transaction.mapping.map(to, -1);
      };
      editor.on("transaction", mapSubmittedRange);
      setSavingDraftId(ownedDraft.draftId);
      // Anchor attachment belongs to this save's result. Per-call `mutate`
      // callbacks can be dropped when the observer switches or unmounts.
      const data = await createThread
        .mutateAsync({
          epicId,
          artifactType,
          artifactId,
          content,
          quotedText: ownedDraft.quotedText,
        })
        .finally(() => {
          editor.off("transaction", mapSubmittedRange);
          setSavingDraftId((saving) =>
            saving === ownedDraft.draftId ? null : saving,
          );
        });
      // The thread is saved even if decorating the document fails. Retiring
      // this draft first prevents an attachment failure from offering a retry
      // that would create another thread.
      const currentDraft =
        useCommentThreadsStore.getState().draftByEpicId[epicId];
      if (currentDraft?.draftId === ownedDraft.draftId) {
        setAuthoredDraft(null);
        setDraft(epicId, null);
      }
      if (editor.isDestroyed) return;
      applyThreadAnchorMark(editor, from, to, data.threadId);
      onCreated(data.threadId);
    },
    [
      ownedDraft,
      createThread,
      epicId,
      artifactType,
      artifactId,
      editor,
      setDraft,
      onCreated,
    ],
  );

  if (ownedDraft === null) return null;
  if (typeof document === "undefined") return null;

  return (
    <EditorOverlayPortal
      editor={editor}
      container={paneContainer ?? document.body}
    >
      <dialog
        ref={floatingRef}
        aria-label="New comment"
        data-slot="floating-draft-popover"
        className={cn(
          "absolute top-0 left-0 z-50 m-0 w-[min(90vw,22rem)] rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-lg outline-none",
        )}
      >
        <CommentComposer
          key={ownedDraft.draftId}
          epicId={epicId}
          hostClient={hostClient}
          initialContent={null}
          placeholder="Start a thread…"
          focusOnMount
          sharedDraft={sharedDraft}
          submitLabel="Comment"
          isPending={sharedDraft.pending}
          onSubmit={handleSubmit}
          onCancel={() => dismiss(false)}
          leadingActions={null}
          className={undefined}
        />
      </dialog>
    </EditorOverlayPortal>
  );
}

/**
 * Compute a screen-space DOMRect spanning the editor's `from`→`to` range so
 * Floating UI can anchor against the live selection without a real DOM ref.
 * Falls back to the editor wrapper's box if the positions aren't currently
 * paintable (e.g. the range was destroyed by a remote edit).
 */
function coordsRectFor(view: EditorView, from: number, to: number): DOMRect {
  if (view.isDestroyed) return new DOMRect();
  try {
    const start = view.coordsAtPos(from);
    const end = view.coordsAtPos(to);
    const left = Math.min(start.left, end.left);
    const right = Math.max(start.right, end.right);
    const top = Math.min(start.top, end.top);
    const bottom = Math.max(start.bottom, end.bottom);
    return new DOMRect(left, top, right - left, bottom - top);
  } catch {
    const fallback = view.dom.getBoundingClientRect();
    return fallback;
  }
}

function applyThreadAnchorMark(
  editor: Editor,
  from: number,
  to: number,
  threadId: string,
): void {
  if (from >= to) return;
  const markType = editor.schema.marks.threadAnchor;
  const tr = editor.state.tr.addMark(from, to, markType.create({ threadId }));
  editor.view.dispatch(tr);
}
