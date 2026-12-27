import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import { type MouseEvent, type ReactNode } from "react";
import {
  useArtifactDragSource,
  type ArtifactDragIdentity,
} from "@/components/epic-canvas/dnd/use-artifact-drag-source";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { cn } from "@/lib/utils";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
interface TraycerReferenceChipProps {
  readonly icon: ReactNode;
  readonly children: ReactNode;
  readonly title: string | undefined;
  readonly refKind: "spec" | "ticket" | "chat" | "epic" | "artifact";
  readonly onOpen: ((event: MouseEvent<HTMLButtonElement>) => void) | null;
  readonly sameEpicNodeRef: EpicNodeRef | null;
  readonly epicId: string | undefined;
  /** Drawn from the artifact's last answer: neither opens nor drags now. */
  readonly withheld?: boolean;
  /** The caller's own drag source, for a reference it resolved itself. */
  readonly drag?: ReferenceChipDragWiring | null;
  readonly onPointerEnter?: () => void;
}

/**
 * Shared inline chip for the legacy `<traycer-*>` reference components. Mirrors
 * the visual treatment of the prior `TraycerFileReference` chip: a small inline
 * button with an icon and the model-authored label.
 *
 * When `onOpen` is `null` the reference is not openable (missing id, or an
 * unresolved same-epic node) and the chip degrades to the plain label text - no
 * button, no dead click.
 *
 * A same-epic `spec` / `ticket` reference doubles as a drag source into the
 * canvas (mirroring the sidebar): the whole pill is the drag surface. Only that
 * case mounts `DraggableReferenceChip`, which owns the canvas-store subscription
 * and the `useDraggable` registration. Every other openable chip (chat, epic,
 * cross-epic `navigate`) renders the plain, presentational button, a drag source
 * only through the wiring its caller hands in - so the generic chip never couples
 * to the canvas for references that can never be dragged.
 */
export function TraycerReferenceChip(props: TraycerReferenceChipProps) {
  // Inert reference: plain label text, no button, no canvas/DnD coupling.
  if (props.onOpen === null) {
    return <span>{props.children}</span>;
  }
  if (isChatArtifactDragCandidate(props)) {
    return <DraggableReferenceChip {...props} onOpen={props.onOpen} />;
  }
  return (
    <ReferenceChipButton
      tooltip={props.title}
      icon={props.icon}
      refKind={props.refKind}
      onOpen={props.onOpen}
      drag={props.drag ?? null}
      withheld={props.withheld === true}
      onPointerEnter={props.onPointerEnter}
    >
      {props.children}
    </ReferenceChipButton>
  );
}

/**
 * Drag eligibility narrower than click: only a resolved same-epic `spec` /
 * `ticket` node is a canvas drag source. Computed from props alone (no hooks),
 * so the parent can decide whether to mount the drag-capable child without
 * itself subscribing to the canvas store.
 */
function isChatArtifactDragCandidate(
  props: TraycerReferenceChipProps,
): boolean {
  return (
    (props.refKind === "spec" || props.refKind === "ticket") &&
    props.sameEpicNodeRef !== null &&
    props.epicId !== undefined &&
    props.epicId.length > 0
  );
}

/**
 * The drag-capable variant, mounted only for same-epic spec/ticket references.
 * Delegates the canvas-store subscription (`viewTabId`) and the `useDraggable`
 * registration to the shared `useArtifactDragSource` hook; a non-draggable
 * result (e.g. no open tab for the epic) still renders the same button but
 * disables the drag surface.
 */
function DraggableReferenceChip(
  props: TraycerReferenceChipProps & {
    readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
  },
) {
  const { refKind, sameEpicNodeRef, epicId } = props;
  const withheld = props.withheld === true;
  const viewTabId = useEpicViewTabId();
  // Build the artifact identity from the resolved same-epic ref, guarding the
  // kind to the artifact-only payload type. `null` when the ref is absent or is
  // not an artifact kind, which disables the drag surface. This component only
  // mounts for spec/ticket candidates (see `isChatArtifactDragCandidate`), so
  // the shared hook's own gate is only whether the artifact is withheld.
  const identity: ArtifactDragIdentity | null =
    sameEpicNodeRef === null || !isEpicArtifactKind(sameEpicNodeRef.type)
      ? null
      : {
          id: sameEpicNodeRef.id,
          type: sameEpicNodeRef.type,
          name: sameEpicNodeRef.name,
          hostId: sameEpicNodeRef.hostId,
        };
  const { isDraggable, setNodeRef, listeners, isDragging } =
    useArtifactDragSource({
      epicId,
      viewTabId,
      identity,
      enabled: !withheld,
    });

  return (
    <ReferenceChipButton
      tooltip={props.title}
      icon={props.icon}
      refKind={refKind}
      onOpen={props.onOpen}
      drag={isDraggable ? { ref: setNodeRef, listeners, isDragging } : null}
      withheld={withheld}
      onPointerEnter={undefined}
    >
      {props.children}
    </ReferenceChipButton>
  );
}

/** dnd-kit wiring the button spreads when it is an active drag surface. */
export interface ReferenceChipDragWiring {
  readonly ref: (element: HTMLElement | null) => void;
  readonly listeners: DraggableSyntheticListeners;
  readonly isDragging: boolean;
}

/**
 * The presentational reference button. `drag` is `null` for click-only chips and
 * carries the dnd-kit wiring for an active drag source. The drag surface is
 * attached only when `drag` is non-null, and takes the pointer alone: dnd-kit's
 * ARIA attributes would announce keys that start no drag here.
 */
function ReferenceChipButton(props: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
  /** Hover label; `tooltip` not `title` so the call site cannot read as the
   *  native attribute. */
  readonly tooltip: string | undefined;
  readonly refKind: "spec" | "ticket" | "chat" | "epic" | "artifact";
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly drag: ReferenceChipDragWiring | null;
  readonly withheld: boolean;
  readonly onPointerEnter: (() => void) | undefined;
}) {
  const drag = props.drag;
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        ref={drag === null ? undefined : drag.ref}
        {...(drag === null ? undefined : drag.listeners)}
        onPointerEnter={props.onPointerEnter}
        // Enter and Space open the reference. The root KeyboardSensor's
        // listener would make them start a drag instead.
        onKeyDown={undefined}
        type="button"
        aria-disabled={props.withheld}
        onClick={props.onOpen}
        // Its name is a word of the reply it stands in.
        data-find-include="true"
        data-traycer-ref={props.refKind}
        // Excluded from quote selection: it's an interactive chip inside quotable
        // prose, so a drag across it must not append its label as quoted text.
        data-quote-exclude=""
        className={cn(
          "mx-px inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-muted/60 px-1.5 py-0.5 align-baseline text-ui-sm font-medium text-foreground/90 no-underline",
          "transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
          // Affordance: whole pill is the drag surface -
          // grab cursor + a subtle border/ring emphasis on hover, no inline grip.
          drag !== null &&
            "cursor-grab hover:border-primary/40 hover:ring-1 hover:ring-primary/40",
          drag !== null && drag.isDragging && "cursor-grabbing opacity-60",
        )}
      >
        <span
          aria-hidden
          className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
        >
          {props.icon}
        </span>
        <span className="truncate">{props.children}</span>
      </button>
    </TooltipWrapper>
  );
}
