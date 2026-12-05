import {
  editorOverlayAttachment,
  observeEditorOverlay,
} from "@/editor-core/editor-overlay-scope";
import { EditorOverlayPortal } from "@/editor-core/editor-overlay-portal";
import { observeEditorHandoff } from "@/editor-core/editor-handoff-events";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
} from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import { type MarkdownArtifactKind } from "@traycer/protocol/common/registry";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { cn } from "@/lib/utils";
import { PersonAvatar } from "@/components/bots/bot-avatars";
import { usePersonIdentity } from "@/hooks/identity/use-person-identity";
import { usePanePortalContainer } from "@/components/epic-tabs/pane-visibility-context";
import type { HostRpcRegistry } from "@/lib/host";
import { useEpicCommentThreadsForClient } from "@/hooks/comments/use-epic-comment-threads";
import { resolveArtifactCommentThreads } from "@/hooks/comments/use-lane-comment-threads";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { CommentContent } from "./comment-content-renderer";

const HOVER_DELAY_MS = 300;

export interface ThreadAnchorHoverPopoverProps {
  readonly canInteract?: () => boolean;
  readonly blocked?: boolean;
  readonly epicId: string;
  /** The TILE's client, handed down by `collab-tile-body.tsx`. It must be the
   *  same one the tile's own threads query used or this cache-only read
   *  (`enabled: false`) lands on a different host's key and never resolves a
   *  thread (D15). */
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly artifactType: MarkdownArtifactKind;
  readonly artifactId: string;
  /** The state lane's comment records for this artifact, or `null` when the
   *  lane has said nothing about it. Resolved by the tile alongside the same
   *  value it feeds its own decoration layer, so a thread this preview can
   *  show can never be one the tile has stripped the anchor for. */
  readonly laneThreads: readonly CommentThreadWire[] | null;
  /** When the lane pushing {@link laneThreads} stopped, or `null` while it
   *  is up. */
  readonly laneDroppedAt: number | null;
  /** Tiptap editor for the active tile. We attach pointer listeners to
   *  `editor.view.dom` and read its DOM bounding rects for positioning. */
  readonly editor: Editor;
  readonly resolvedThreadIds: ReadonlySet<string>;
  /** Triggered when the user clicks the popover so the parent can swap the
   *  sidebar to comments view + focus the matching thread. */
  readonly onActivateThread: (threadId: string) => void;
}

interface HoverState {
  readonly threadId: string;
  readonly anchor: HTMLElement;
}

/**
 * Lightweight 300 ms-delayed preview that surfaces a thread's quoted snapshot
 * + most recent comment when the user dwells on a `[data-thread-id]` span.
 *
 * Dwelling is a pointing-device gesture, so the preview is offered to a mouse
 * only. A touch pointer emits `pointerout` immediately after `pointerup`, which
 * cancels the pending show - a tap could never open the preview - and there is
 * no hover state to reach it from either. A tap therefore skips the preview
 * entirely and activates the thread directly, which is what the preview's own
 * click does.
 *
 * Implementation notes:
 *  - We attach pointerdown / pointerover / pointerout / click listeners to the
 *    editor's root DOM rather than walking React refs - the `threadAnchor` mark
 *    is rendered by ProseMirror, not React, so a delegated DOM listener is the
 *    canonical bridge. `click` carries no `pointerType`, so the preceding
 *    `pointerdown` records which device produced it; the "mouse" default means
 *    an event with no pointer behind it takes the desktop path.
 *  - The hover threadId is mirrored into the Zustand store so the
 *    decoration plugin paints the matching anchor at the same time the
 *    popover appears.
 *  - The thread payload comes from the state lane's records when the lane has
 *    spoken about this artifact, and otherwise from the cached
 *    `epic.listCommentThreads` query - no extra RPC traffic either way. The
 *    lane arm also closes the cold-cache hole in the poll arm: the cached read
 *    is deliberately `enabled: false`, so before the lane it rendered nothing
 *    at all until some other surface had populated that exact cache key. With
 *    neither source holding the thread we still render nothing rather than
 *    blocking on a fetch; the click fallback works regardless, because the
 *    parent invokes the sidebar swap which lazily fetches.
 */
const hoverOwners = new Map<string, symbol>();

export function ThreadAnchorHoverPopover(props: ThreadAnchorHoverPopoverProps) {
  const {
    epicId,
    hostClient,
    artifactType,
    artifactId,
    laneThreads,
    laneDroppedAt,
    editor,
    resolvedThreadIds,
    onActivateThread,
    canInteract,
  } = props;

  const setHoverThread = useCommentThreadsStore((s) => s.setHoverThread);
  const hoverOwner = useRef(Symbol()).current;
  const [hover, setHover] = useState<HoverState | null>(null);
  const hoverRef = useRef<HoverState | null>(null);
  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const floatingRef = useRef<HTMLButtonElement | null>(null);
  // Which device produced the gesture in flight. `click` does not carry a
  // pointer type of its own, so it is read from the `pointerdown` that preceded
  // it.
  const lastPointerTypeRef = useRef<string>("mouse");
  // Render into the pane's portal host so a hover popover triggered inside a
  // background split pane is hidden with that pane, not shown over the partner.
  const paneContainer = usePanePortalContainer();

  // Read the cached thread snapshot without firing a fresh request - the
  // hover popover should never trigger network traffic.
  const threadsQuery = useEpicCommentThreadsForClient({
    client: hostClient,
    epicId,
    artifactType: artifactType,
    artifactId: artifactId,
    // `enabled: false` already means this surface never fires traffic, so the
    // cadence is inert here - passed because the option is required, and
    // required so no call site can silently omit the lane's liveness.
    options: { enabled: false, laneDroppedAt },
  });
  const threadsById = useMemo(() => {
    const map = new Map<string, CommentThreadWire>();
    const { threads } = resolveArtifactCommentThreads({
      laneThreads,
      laneDroppedAt,
      pollThreads:
        threadsQuery.data === undefined ? null : threadsQuery.data.threads,
      pollRequestedAt: threadsQuery.data?.requestedAt ?? null,
    });
    if (threads === null) return map;
    for (const thread of threads) {
      map.set(thread.threadId, thread);
    }
    return map;
  }, [laneDroppedAt, laneThreads, threadsQuery.data]);

  const cancelTimers = useCallback(() => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const clearHover = useCallback(() => {
    hoverRef.current = null;
    if (floatingRef.current !== null) {
      floatingRef.current.style.visibility = "hidden";
    }
    setHover(null);
    if (hoverOwners.get(epicId) === hoverOwner) {
      hoverOwners.delete(epicId);
      setHoverThread(epicId, null);
    }
  }, [epicId, hoverOwner, setHoverThread]);

  useEffect(
    () =>
      observeEditorHandoff(editor, () => {
        cancelTimers();
        clearHover();
      }),
    [editor, cancelTimers, clearHover],
  );

  const scheduleShow = useCallback(
    (threadId: string, anchor: HTMLElement) => {
      cancelTimers();
      const attachment = editorOverlayAttachment(editor);
      if (attachment === null) return;
      showTimerRef.current = window.setTimeout(() => {
        if (canInteract?.() === false) return;
        if (attachment.read((view) => view.dom.contains(anchor)) !== true)
          return;
        hoverOwners.set(epicId, hoverOwner);
        const next = { threadId, anchor };
        hoverRef.current = next;
        setHover(next);
        setHoverThread(epicId, threadId);
      }, HOVER_DELAY_MS);
    },
    [cancelTimers, editor, epicId, hoverOwner, setHoverThread, canInteract],
  );

  const scheduleHide = useCallback(() => {
    cancelTimers();
    hideTimerRef.current = window.setTimeout(clearHover, 100);
  }, [cancelTimers, clearHover]);

  const handlePointerDown = useEffectEvent((event: PointerEvent) => {
    if (canInteract?.() === false) return;
    lastPointerTypeRef.current = event.pointerType;
  });

  const handlePointerOver = useEffectEvent((event: PointerEvent) => {
    if (props.canInteract?.() === false) return;
    if (!isHoverCapablePointer(event.pointerType)) return;
    const anchor = findThreadAnchor(event.target);
    if (anchor === null) return;
    const threadId = anchor.dataset.threadId ?? "";
    if (threadId.length === 0) return;
    if (resolvedThreadIds.has(threadId)) return;
    scheduleShow(threadId, anchor);
  });

  const handlePointerOut = useEffectEvent((event: PointerEvent) => {
    if (props.canInteract?.() === false) return;
    const from = findThreadAnchor(event.target);
    const to = findThreadAnchor(event.relatedTarget);
    if (from !== null && from === to) return;
    scheduleHide();
  });

  const handleClick = useEffectEvent((event: MouseEvent) => {
    if (props.canInteract?.() === false) return;
    if (isHoverCapablePointer(lastPointerTypeRef.current)) return;
    // A thread anchor may sit ON a link: the `threadAnchor` mark sets
    // `excludes: ""`, so it deliberately overlaps other marks, and the artifact
    // link layer listens for `click` on this same editor root. A tap inside a
    // link therefore has two possible readings, and it is resolved in favour of
    // the link - the only one of the two with no other way to reach it. Every
    // thread on the artifact is listed in the comments panel, while a link
    // inside a document body has no affordance but its own text. Resolving it
    // here, on the shape of the DOM, is also what keeps the answer from
    // depending on which surface happened to register its listener first.
    if (findLinkAnchor(event.target) !== null) return;
    const anchor = findThreadAnchor(event.target);
    if (anchor === null) return;
    const threadId = anchor.dataset.threadId ?? "";
    if (threadId.length === 0) return;
    if (resolvedThreadIds.has(threadId)) return;
    cancelTimers();
    clearHover();
    onActivateThread(threadId);
  });

  // Delegate pointer events to the currently mounted editor root.
  useEffect(
    () =>
      observeEditorOverlay(editor, (attachment) => {
        const unsubscribe = [
          attachment.listen("pointerdown", handlePointerDown, undefined),
          attachment.listen("pointerover", handlePointerOver, undefined),
          attachment.listen("pointerout", handlePointerOut, undefined),
          attachment.listen("click", handleClick, undefined),
        ];
        return () => {
          for (const stop of unsubscribe) stop();
          cancelTimers();
          clearHover();
        };
      }),
    [editor, cancelTimers, clearHover],
  );

  // Position the popover against the live anchor DOM node using Floating UI.
  useLayoutEffect(() => {
    const floating = floatingRef.current;
    const attachment = editorOverlayAttachment(editor);
    if (floating === null || hover === null || attachment === null) return;
    let active = true;
    const reposition = () => {
      if (!active || attachment.read(() => hoverRef.current === hover) !== true)
        return;
      void computePosition(hover.anchor, floating, {
        placement: "top-start",
        middleware: [offset(6), flip(), shift({ padding: 8 })],
      })
        .then(({ x, y }) => {
          if (
            !active ||
            attachment.read(() => hoverRef.current === hover) !== true
          )
            return;
          floating.style.visibility = "visible";
          floating.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
        })
        .catch(() => undefined);
    };
    reposition();
    const stopAutoUpdate = autoUpdate(hover.anchor, floating, reposition);
    return () => {
      active = false;
      stopAutoUpdate();
    };
    // `paneContainer` dep: rebind positioning to the live node after the portal
    // host settles (initially null → the pane container).
  }, [editor, hover, paneContainer]);

  if (hover === null) return null;
  if (typeof document === "undefined") return null;

  const thread = threadsById.get(hover.threadId);
  if (thread === undefined) return null;

  const lastComment =
    thread.comments.length > 0
      ? thread.comments[thread.comments.length - 1]
      : null;
  const quotedText = thread.data.quotedText ?? "";

  return (
    <EditorOverlayPortal
      editor={editor}
      container={paneContainer ?? document.body}
    >
      <button
        ref={floatingRef}
        inert={props.blocked}
        type="button"
        aria-label="Open thread"
        data-slot="thread-hover-popover"
        onPointerEnter={() => {
          if (canInteract?.() !== false) cancelTimers();
        }}
        onPointerLeave={() => {
          if (canInteract?.() !== false) scheduleHide();
        }}
        onClick={() => {
          if (props.canInteract?.() === false) return;
          if (hoverRef.current !== hover) return;
          cancelTimers();
          clearHover();
          onActivateThread(hover.threadId);
        }}
        className={cn(
          "absolute top-0 left-0 z-50 w-[min(90vw,22rem)] cursor-pointer rounded-md border border-border bg-popover p-3 text-left text-popover-foreground shadow-lg outline-none",
        )}
      >
        {quotedText.length > 0 ? (
          <p className="mb-2 line-clamp-2 border-l-2 border-muted-foreground/40 pl-2 text-ui-xs italic text-muted-foreground">
            {quotedText}
          </p>
        ) : null}
        {lastComment === null ? (
          <p className="text-ui-xs text-muted-foreground">No comments yet.</p>
        ) : (
          <LastCommentPreview comment={lastComment} />
        )}
        <p className="mt-2 text-overline uppercase text-muted-foreground">
          {thread.comments.length} comment
          {thread.comments.length === 1 ? "" : "s"} · click to open
        </p>
      </button>
    </EditorOverlayPortal>
  );
}

/**
 * Whether this pointer can rest on a target without committing to it - the
 * precondition for a dwell-delayed preview. Only a mouse can: touch has no
 * hover state, and a pen reports one so briefly that the delay outlives it.
 * Everything else activates on the tap instead.
 */
function isHoverCapablePointer(pointerType: string): boolean {
  return pointerType === "mouse";
}

function findThreadAnchor(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  return target.closest<HTMLElement>("[data-thread-id]");
}

/**
 * The link the artifact link layer would consider this event to be on. The
 * selector matches that layer's own, so the two surfaces cannot disagree about
 * what counts as a link and leave a tap claimed by both or by neither.
 */
function findLinkAnchor(target: EventTarget | null): HTMLAnchorElement | null {
  if (!(target instanceof HTMLElement)) return null;
  return target.closest<HTMLAnchorElement>("a");
}

function LastCommentPreview(props: {
  readonly comment: CommentThreadWire["comments"][number];
}): ReactNode {
  const { author, content } = props.comment;
  const identity = usePersonIdentity(author.userId);
  const authorLabel =
    identity?.displayName ?? author.fallbackHandle ?? author.userId;
  return (
    <div className="flex items-start gap-2">
      <PersonAvatar
        userId={author.userId}
        name={authorLabel}
        avatarUrl={identity?.avatarUrl ?? null}
        size="sm"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-ui-xs font-medium">{authorLabel}</span>
        <CommentContent content={content} className="line-clamp-3 text-ui-xs" />
      </div>
    </div>
  );
}
