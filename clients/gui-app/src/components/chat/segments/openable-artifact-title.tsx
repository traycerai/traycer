import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import { useArtifactDragSource } from "@/components/epic-canvas/dnd/use-artifact-drag-source";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useOpenEpicId } from "@/lib/epic-selectors";
import { cn } from "@/lib/utils";
import type { ArtifactRowDisplay } from "./use-artifact-row-display";

/**
 * The title of a change row whose artifact can be opened (`display.canOpen`),
 * by a click or by a drag onto the canvas.
 *
 * A role=button span rather than a nested <button>: a transcript row already
 * wraps its header in a CollapsibleTrigger button.
 */
export function OpenableArtifactTitle(props: {
  readonly display: ArtifactRowDisplay;
  readonly className: string;
}) {
  const { display } = props;
  const { isDraggable, setNodeRef, listeners, isDragging } =
    useArtifactDragSource({
      epicId: useOpenEpicId(),
      viewTabId: useEpicViewTabId(),
      identity: display.artifact,
      enabled: display.canOpen,
    });
  const grabCursor = isDragging ? "cursor-grabbing" : "cursor-grab";
  return (
    <StartTruncatedText
      ref={setNodeRef}
      {...listeners}
      role="button"
      tabIndex={0}
      onClick={(event) => {
        event.stopPropagation();
        display.openArtifact();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        display.openArtifact();
      }}
      className={cn(
        "min-w-0 flex-1 text-foreground/85",
        "hover:text-foreground hover:underline underline-offset-2",
        "focus-visible:underline focus-visible:outline-none",
        isDraggable ? grabCursor : "cursor-pointer",
        props.className,
      )}
    >
      {display.title}
    </StartTruncatedText>
  );
}
