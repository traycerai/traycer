import { use, useEffect, useEffectEvent } from "react";
import { TileDockContext } from "@/components/epic-canvas/mobile/tile-dock-context";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useSystemBackClaim } from "@/lib/system-back-claims";

// The text gives up more of its height here than in a floating box, which
// covers the page where this one shrinks it.
const DOCKED_CLASS =
  "@container/comment-box static m-0 w-full max-w-none border-0 bg-transparent px-3 pt-2 pb-0 text-inherit outline-none **:data-[slot=comment-composer-editor]:max-h-[max(4rem,calc(var(--spacing-safe-dvh)*0.25))]";

/** Where a new comment's box goes, and its look there. */
export interface NewCommentBoxPlace {
  readonly docked: boolean;
  readonly container: HTMLElement;
  readonly className: string;
  readonly onPosted: (threadId: string) => void;
}

const stayOnThePage = (): void => undefined;

/**
 * Puts a new comment's box in the dock where there is one, and lets the
 * phone's Back answer for it.
 */
export function useNewCommentBoxPlace(options: {
  readonly draft: { readonly draftId: string } | null;
  readonly floating: Pick<NewCommentBoxPlace, "container" | "className">;
  /**
   * Brings what the comment is on into view: asked as the docked box opens,
   * and each time the room above it changes, by the keyboard or by the box
   * growing with its text.
   */
  readonly bringIntoView: () => void;
  readonly onBack: () => void;
  /**
   * Brings the posted thread forward. A phone's comments open over the page,
   * so there the reader stays on it, and the thread's own mark opens it.
   */
  readonly onCreated: (threadId: string) => void;
}): NewCommentBoxPlace {
  const dock = use(TileDockContext);
  const draftId = options.draft?.draftId ?? null;
  const focused = usePaneFocused();
  useSystemBackClaim(draftId !== null && focused, options.onBack);
  const onRoomChange = useEffectEvent(options.bringIntoView);
  useEffect(() => {
    if (dock === null || draftId === null) return;
    const observer = new ResizeObserver(() => onRoomChange());
    observer.observe(dock);
    if (dock.parentElement !== null) observer.observe(dock.parentElement);
    return () => observer.disconnect();
  }, [dock, draftId]);
  return dock === null
    ? { docked: false, onPosted: options.onCreated, ...options.floating }
    : {
        docked: true,
        container: dock,
        className: DOCKED_CLASS,
        onPosted: stayOnThePage,
      };
}
