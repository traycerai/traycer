import {
  useDraggable,
  type DraggableAttributes,
  type DraggableSyntheticListeners,
} from "@dnd-kit/core";
import { useId, useMemo } from "react";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { HtmlArtifactVersionSelection } from "@traycer/protocol/host/epic/html-artifact-versions";
import {
  CHAT_ARTIFACT_DND_TYPE,
  getChatArtifactDragId,
  type EpicCanvasChatArtifactDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";

/**
 * Artifact identity a drag source carries. No `instanceId`: that is minted per
 * drop at commit time (constraint C2). `null` when the caller has no draggable
 * identity to offer.
 */
export interface ArtifactDragIdentity {
  readonly id: string;
  readonly type: EpicArtifactKind;
  readonly name: string;
  readonly hostId: string;
  /** {@link EpicCanvasChatArtifactDragData.artifact}'s field of this name. */
  readonly shownHtmlVersion?: HtmlArtifactVersionSelection | null;
}

/**
 * Shared artifact drag-source wiring for artifact references rendered outside
 * the sidebar tree - chat artifact cards, inline reference chips, and artifact
 * child-index rows. Owns the common core: the occurrence-unique drag id, the
 * exact owning `viewTabId`, the stable identity->payload memo, and the
 * `useDraggable` registration. Each caller keeps its own eligibility gate
 * (`enabled`) and attaches the returned wiring to its own element.
 *
 * - Callers supply their exact owning `viewTabId`; a missing owner makes the
 *   source non-draggable rather than resolving globally to an active/MRU tab.
 * - C2: the `instanceId` is minted per drop at commit time, so it is absent
 *   here.
 * - C3: the drag id keys on `useId()`, not the artifact id, because the same
 *   artifact can appear many times in one thread.
 */
export function useArtifactDragSource(args: {
  readonly epicId: string | undefined;
  readonly viewTabId: string | null;
  readonly identity: ArtifactDragIdentity | null;
  readonly enabled: boolean;
}): {
  readonly isDraggable: boolean;
  readonly setNodeRef: (element: HTMLElement | null) => void;
  readonly listeners: DraggableSyntheticListeners;
  readonly attributes: DraggableAttributes;
  readonly isDragging: boolean;
} {
  const { epicId, viewTabId, identity, enabled } = args;
  // C3 - occurrence-unique drag id.
  const occurrenceId = useId();
  // Depend the memo on the identity's PRIMITIVE fields, not the object: a caller
  // may hand a fresh identity object every render (e.g. a ref that mints a new
  // `instanceId`), and `useDraggable` must not see a new `data` reference each
  // render. Reading the primitives keeps the payload reference-stable.
  const id = identity === null ? null : identity.id;
  const type = identity === null ? null : identity.type;
  const name = identity === null ? null : identity.name;
  const hostId = identity === null ? null : identity.hostId;
  const shownHtmlVersion = identity?.shownHtmlVersion;
  const dragData = useMemo<EpicCanvasChatArtifactDragData | undefined>(() => {
    if (!enabled) return undefined;
    if (epicId === undefined || epicId.length === 0) return undefined;
    if (viewTabId === null) return undefined;
    if (id === null || type === null || name === null || hostId === null) {
      return undefined;
    }
    return {
      kind: CHAT_ARTIFACT_DND_TYPE,
      epicId,
      viewTabId,
      artifact: { id, type, name, hostId, shownHtmlVersion },
    };
  }, [enabled, epicId, viewTabId, id, type, name, hostId, shownHtmlVersion]);

  // Folded into `isDraggable` rather than only into `disabled`, so a caller's
  // grab cursor and drag chrome drop out with the gesture instead of advertising
  // an affordance a touch pointer can no longer reach.
  const dragDisabled = useDragSourceDisabled();
  const isDraggable = dragData !== undefined && !dragDisabled;
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: getChatArtifactDragId(occurrenceId),
    disabled: !isDraggable,
    data: dragData,
  });

  return { isDraggable, setNodeRef, listeners, attributes, isDragging };
}
