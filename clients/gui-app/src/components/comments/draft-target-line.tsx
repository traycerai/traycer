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
 * into view, which a docked box does by itself.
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
      className="mb-2 flex w-full min-w-0 cursor-pointer gap-1 text-left text-ui-xs text-muted-foreground hover:text-foreground"
      onClick={() => {
        surface.bringIntoView(draft);
        props.focusComment();
      }}
    >
      <span className="truncate">{label}</span>
      {boardName === null ? null : (
        <span className="max-w-1/2 shrink-0 truncate">· {boardName}</span>
      )}
    </button>
  );
}
