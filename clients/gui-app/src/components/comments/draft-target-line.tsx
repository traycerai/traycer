import { ArrowUp, Locate, SearchX } from "lucide-react";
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
 * into view, which a docked box does by itself. While it cannot be seen the
 * line says why, and an arrow that points to it takes the place of its mark.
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
      className="mb-1.5 flex w-full min-w-0 cursor-pointer items-center gap-1 rounded-sm border border-transparent px-1 py-0.5 text-left text-ui-xs text-muted-foreground transition-colors group-data-subject/comment-box:border-info/50 group-data-subject/comment-box:bg-info/20 group-data-subject/comment-box:text-info-foreground"
      onClick={() => {
        surface.bringIntoView(draft);
        props.focusComment();
      }}
    >
      <Locate
        aria-hidden
        className="size-4 shrink-0 group-data-[subject=not-found]/comment-box:hidden group-data-[subject=out-of-view]/comment-box:hidden"
      />
      <SearchX
        aria-hidden
        className="hidden size-4 shrink-0 group-data-[subject=not-found]/comment-box:block"
      />
      <ArrowUp
        aria-hidden
        className="hidden size-4 shrink-0 rotate-(--toward-subject) group-data-[subject=out-of-view]/comment-box:block"
      />
      <span className="hidden shrink-0 group-data-[subject=not-shown]/comment-box:inline group-data-[subject=out-of-view]/comment-box:inline">
        Out of view ·
      </span>
      <span className="hidden shrink-0 group-data-[subject=another-page]/comment-box:inline">
        On another page ·
      </span>
      <span className="hidden shrink-0 group-data-[subject=page-changed]/comment-box:inline">
        Page changed ·
      </span>
      <span className="hidden shrink-0 group-data-[subject=not-found]/comment-box:inline">
        Not found ·
      </span>
      <span className="truncate">{label}</span>
      {boardName === null ? null : (
        <span className="max-w-1/2 shrink-0 truncate">· {boardName}</span>
      )}
    </button>
  );
}
