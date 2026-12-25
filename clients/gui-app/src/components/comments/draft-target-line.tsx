import { ArrowUp } from "lucide-react";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";
import type { CommentedSurface } from "./commented-surface";
import { useShortKeyboardViewport } from "@/hooks/ui/use-keyboard-focus-layout";

/** What the comment is on, which a short viewport has no line to spare for. */
export function DraftTargetLine(props: { readonly label: string }) {
  const shortOfHeight = useShortKeyboardViewport();
  if (shortOfHeight) return null;
  return (
    <p className="mb-2 truncate text-ui-xs text-muted-foreground">
      {props.label}
    </p>
  );
}

/**
 * What the comment is on and the board that is on. Pressed, it brings that back
 * into view, which a docked box does by itself. While it is out of view the
 * line says so and points to it, in the room the arrow has in either state.
 */
export function DraftTarget(props: {
  readonly draft: AnchoredCommentDraft;
  readonly surface: CommentedSurface;
  readonly docked: boolean;
  /** Gives the keyboard back to the comment, which the press took it from. */
  readonly focusComment: () => void;
}) {
  const { draft, surface, docked } = props;
  let label = draft.artifactType === "canvas" ? "Whole canvas" : "Whole page";
  if (draft.anchor.kind !== "artifact") label = draft.anchor.label;
  if (docked) return <DraftTargetLine label={label} />;
  const boardName = surface.boardName(draft);
  return (
    <button
      type="button"
      className="mb-1.5 flex w-full min-w-0 cursor-pointer items-center gap-1 rounded-sm border border-transparent px-1 py-0.5 text-left text-ui-xs text-muted-foreground transition-colors group-data-out-of-view/comment-box:border-info/30 group-data-out-of-view/comment-box:bg-info/10 group-data-out-of-view/comment-box:text-info-foreground"
      onClick={() => {
        surface.bringIntoView(draft);
        props.focusComment();
      }}
    >
      <ArrowUp
        aria-hidden
        className="size-3 shrink-0 rotate-(--toward-subject) opacity-0 group-data-[out-of-view=pointed-to]/comment-box:opacity-100"
      />
      <span className="hidden shrink-0 group-data-out-of-view/comment-box:inline">
        Out of view ·
      </span>
      <span className="truncate">{label}</span>
      {boardName === null ? null : (
        <span className="max-w-1/2 shrink-0 truncate">· {boardName}</span>
      )}
    </button>
  );
}
