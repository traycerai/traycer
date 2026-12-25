import type { ReactNode } from "react";
import type { ArtifactRowDisplay } from "@/components/chat/segments/use-artifact-row-display";
import { useClickNotDrag } from "@/components/chat/use-click-not-drag";
import { useArtifactDragSource } from "@/components/epic-canvas/dnd/use-artifact-drag-source";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { Button } from "@/components/ui/button";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { cn } from "@/lib/utils";

/**
 * A document's mark and title as the control that opens it: a click opens it,
 * and a drag opens it where it is dropped, as its card did.
 */
export function CourierDocumentOpenButton(props: {
  readonly display: ArtifactRowDisplay;
  /** Set when the button draws its own touch hit area. */
  readonly ownHitArea: boolean;
  readonly className: string;
  readonly children: ReactNode;
}): ReactNode {
  const { display } = props;
  const press = useClickNotDrag(() => {
    display.openArtifact();
  });
  const { isDraggable, setNodeRef, listeners, isDragging } =
    useArtifactDragSource({
      epicId: useMaybeOpenEpicId() ?? undefined,
      viewTabId: useEpicViewTabId(),
      identity: display.artifact,
      enabled: display.canOpen,
    });
  const grabCursor = isDragging ? "cursor-grabbing" : "cursor-grab";
  return (
    <Button
      ref={setNodeRef}
      {...listeners}
      // Enter and Space open the document. The root KeyboardSensor's listener
      // would make them start a drag instead.
      onKeyDown={undefined}
      type="button"
      variant="plain-link"
      size="inline"
      {...press}
      aria-label={`Open ${display.title}`}
      data-find-include="true"
      data-own-hit-area={props.ownHitArea ? "" : undefined}
      className={cn(props.className, isDraggable ? grabCursor : null)}
    >
      {props.children}
    </Button>
  );
}
