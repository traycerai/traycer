import { useState, type MouseEvent, type ReactNode } from "react";
import { FileDiff, GripVertical } from "lucide-react";
import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import { v4 as uuidv4 } from "uuid";
import type {
  EpicArtifactKind,
  MarkdownArtifactKind,
} from "@traycer/protocol/common/registry";
import type { ArtifactOperationAction } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  FileArtifactIcon,
  StaticEpicNodeIcon,
} from "@/components/epic-canvas/epic-node-tab-icon";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { STATUS_LABELS } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  tileIntent,
  modifiersFromMouseEvent,
} from "@/lib/canvas/tile-open/intent";
import {
  EPIC_NODE_LABELS,
  isEpicArtifactKind,
  isMarkdownArtifactKind,
  EPIC_NODE_SENTENCE_NOUNS,
} from "@/lib/artifacts/node-display";
import { useOpenEpicId } from "@/lib/epic-selectors";
import { useArtifactCardFacts } from "./use-artifact-card-facts";
import type { ArtifactFileViewer } from "@/lib/files/artifact-file-viewer";
import { artifactDiffRenderable } from "@traycer/protocol/host/agent/gui/artifact-diff-renderable";
import { artifactOperationVerb } from "@/lib/chat/artifact-operation-verb";
import { cn } from "@/lib/utils";
import type { ArtifactSegmentChange } from "@/stores/composer/chat-store";
import { useArtifactDragSource } from "@/components/epic-canvas/dnd/use-artifact-drag-source";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { OpenFullDiffControl } from "./open-full-diff-control";
import { SnapshotHashInlineDiff } from "./snapshot-hash-inline-diff";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { EpicSessionGate } from "@/providers/epic-session-gate";
interface ArtifactCardSegmentProps {
  readonly operation: ArtifactOperationAction;
  readonly artifactKind: EpicArtifactKind;
  readonly artifactId: string;
  readonly title: string | null;
  // The turn's merged change for this artifact, or null while streaming / when
  // uncaptured. When present, a file-diff toggle appears in the header and opens
  // the merged diff flush-connected below the card.
  readonly change: ArtifactSegmentChange | null;
  readonly findUnitId: string | null;
}

type MarkdownArtifactCardSegmentProps = Omit<
  ArtifactCardSegmentProps,
  "artifactKind"
> & { readonly artifactKind: MarkdownArtifactKind };

/**
 * File-diff toggle shown in the header, just left of the operation badge. A
 * real button, sibling to the open-artifact button, so the header has valid
 * interactive markup. Opens / closes the merged diff connected below the card.
 */
export function ArtifactDiffToggle(props: {
  readonly open: boolean;
  readonly onToggle: () => void;
  /** What the diff is of, for its name among several; `null` on a card. */
  readonly subject: string | null;
}) {
  const label = props.open ? "Hide diff" : "View diff";
  const name = props.subject === null ? label : `${label}: ${props.subject}`;
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        type="button"
        aria-label={name}
        aria-expanded={props.open}
        onClick={(event) => {
          event.stopPropagation();
          props.onToggle();
        }}
        className={cn(
          "flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors",
          "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
          // muted-fill-ok: open, a border-border outlines the toggle and its glyph swings to text-foreground
          props.open
            ? "border-border bg-muted/60 text-foreground"
            : "border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground",
        )}
      >
        <FileDiff aria-hidden className="size-3.5" />
      </button>
    </TooltipWrapper>
  );
}

/**
 * The card's header row, and the drag surface for the card. The open-artifact
 * action is a child button, while the diff toggle and full-diff control are
 * siblings, avoiding nested interactive content. Drag lives on this whole row
 * (never the outer card) so an expanded diff body below stays free for text
 * selection, and the whole row shows the grab cursor on hover. The overlay chip
 * is centered on the pointer by the root DragOverlay's `snapCenterToCursor`
 * modifier, so a full-width row does not leave the chip offset from the hand.
 *
 * A `GripVertical` fades in on hover to signal draggability. It lives in a
 * reserved IN-FLOW column (never absolutely positioned), so it can never overlap
 * the artifact icon, and it is `pointer-events-none` decoration - the row, not
 * the grip, is the drag node. The column is reserved even for a non-draggable
 * card (rendered empty) so icons stay aligned across a mixed list.
 *
 * Only `setNodeRef` + the pointer listeners are attached: the row wraps a
 * real open button, so spreading dnd-kit's default `attributes` (which set
 * `role="button"` + `tabIndex` on this div) would nest interactive/focusable
 * elements, and the keyboard activator is stripped because keydowns from the
 * nested buttons bubble here. The card stays keyboard-openable via its inner
 * buttons.
 */
function ArtifactCardHeaderRow(props: {
  readonly sticky: boolean;
  readonly surfaceClassName: string;
  readonly stickySurfaceClassName: string;
  readonly hoverClassName: string | null;
  readonly dragRef: (element: HTMLElement | null) => void;
  readonly dragListeners: DraggableSyntheticListeners;
  readonly draggable: boolean;
  readonly isDragging: boolean;
  readonly children: ReactNode;
}) {
  const {
    sticky,
    surfaceClassName,
    stickySurfaceClassName,
    hoverClassName,
    dragRef,
    dragListeners,
    draggable,
    isDragging,
    children,
  } = props;
  const className = cn(
    "flex w-full items-center gap-2 px-2.5 py-2 text-left",
    sticky ? stickySurfaceClassName : surfaceClassName,
    !sticky && hoverClassName,
    sticky && "sticky top-0 z-20 border-b border-border/40 shadow-sm",
    draggable && (isDragging ? "cursor-grabbing" : "cursor-grab"),
  );
  // The KeyboardSensor's Enter/Space activator rides in the listeners, and
  // keydowns from the nested open/diff buttons bubble to this row: strip it
  // so those keys keep operating the buttons.
  const pointerDragListeners = { ...dragListeners };
  delete pointerDragListeners.onKeyDown;
  return (
    <div ref={dragRef} className={className} {...pointerDragListeners}>
      <span
        aria-hidden
        className="flex w-4 shrink-0 items-center justify-center"
      >
        {draggable ? (
          <GripVertical
            className={cn(
              "pointer-events-none size-3.5 text-muted-foreground/45 transition-opacity",
              isDragging
                ? "opacity-100"
                : "opacity-0 group-hover/artifact-card:opacity-100",
            )}
          />
        ) : null}
      </span>
      {children}
    </div>
  );
}

const ARTIFACT_KIND_CARD_CLASSES: Readonly<
  Record<MarkdownArtifactKind, string>
> = {
  spec: "border-amber-400/45 border-l-2 shadow-sm shadow-amber-950/5 dark:border-amber-300/45",
  ticket:
    "border-violet-400/45 border-l-2 shadow-sm shadow-violet-950/5 dark:border-violet-300/45",
  story:
    "border-emerald-400/45 border-l-2 shadow-sm shadow-emerald-950/5 dark:border-emerald-300/45",
  review:
    "border-rose-400/45 border-l-2 shadow-sm shadow-rose-950/5 dark:border-rose-300/45",
};

const ARTIFACT_KIND_SURFACE_CLASSES: Readonly<
  Record<MarkdownArtifactKind, string>
> = {
  spec: "bg-amber-400/[0.07] dark:bg-amber-300/[0.08]",
  ticket: "bg-violet-400/[0.07] dark:bg-violet-300/[0.08]",
  story: "bg-emerald-400/[0.07] dark:bg-emerald-300/[0.08]",
  review: "bg-rose-400/[0.07] dark:bg-rose-300/[0.08]",
};

// Opaque equivalent of the collapsed card's surface, for the sticky header. A
// sticky header floats over the scrolling diff, so a translucent tint lets the
// diff rows bleed through - it must be opaque. The collapsed card applies the
// kind tint TWICE (the outer card AND the header each carry
// ARTIFACT_KIND_SURFACE_CLASSES), so the visible color is the tint composited
// over itself: 1-(1-0.07)^2 = 13.5% light, 1-(1-0.08)^2 = 15.4% dark. These mix
// that exact effective weight into an opaque `--background` so the expanded
// header keeps the collapsed card's color. The mix is `in srgb` - NOT `in oklch`
// - because Tailwind's `bg-<hue>/[a]` is an sRGB alpha-composite, so an `in srgb`
// color-mix is the exact opaque match.
const ARTIFACT_KIND_STICKY_SURFACE_CLASSES: Readonly<
  Record<MarkdownArtifactKind, string>
> = {
  spec: "bg-[color-mix(in_srgb,var(--background)_86.5%,var(--color-amber-400))] dark:bg-[color-mix(in_srgb,var(--background)_84.6%,var(--color-amber-300))]",
  ticket:
    "bg-[color-mix(in_srgb,var(--background)_86.5%,var(--color-violet-400))] dark:bg-[color-mix(in_srgb,var(--background)_84.6%,var(--color-violet-300))]",
  story:
    "bg-[color-mix(in_srgb,var(--background)_86.5%,var(--color-emerald-400))] dark:bg-[color-mix(in_srgb,var(--background)_84.6%,var(--color-emerald-300))]",
  review:
    "bg-[color-mix(in_srgb,var(--background)_86.5%,var(--color-rose-400))] dark:bg-[color-mix(in_srgb,var(--background)_84.6%,var(--color-rose-300))]",
};

const ARTIFACT_KIND_ICON_CLASSES: Readonly<
  Record<MarkdownArtifactKind, string>
> = {
  spec: "border-amber-400/25 bg-amber-400/10 text-amber-700 dark:border-amber-300/25 dark:bg-amber-300/10 dark:text-amber-300",
  ticket:
    "border-violet-400/25 bg-violet-400/10 text-violet-700 dark:border-violet-300/25 dark:bg-violet-300/10 dark:text-violet-300",
  story:
    "border-emerald-400/25 bg-emerald-400/10 text-emerald-700 dark:border-emerald-300/25 dark:bg-emerald-300/10 dark:text-emerald-300",
  review:
    "border-rose-400/25 bg-rose-400/10 text-rose-700 dark:border-rose-300/25 dark:bg-rose-300/10 dark:text-rose-300",
};

const ARTIFACT_KIND_HOVER_CLASSES: Readonly<
  Record<MarkdownArtifactKind, string>
> = {
  spec: "group-hover/artifact-card:bg-amber-400/[0.11]",
  ticket: "group-hover/artifact-card:bg-violet-400/[0.11]",
  story: "group-hover/artifact-card:bg-emerald-400/[0.11]",
  review: "group-hover/artifact-card:bg-rose-400/[0.11]",
};

/**
 * Operation glyph ported from the old VS Code webview
 * `operation-status-indicator`: create→`+` (green), update→dot (amber),
 * delete→`−` (red). A fixed 20px badge - an inherently-sized chrome element,
 * so the literal `size-*` is intentional (not a layout surface).
 */
function ArtifactOperationBadge(props: {
  readonly operation: ArtifactOperationAction;
  /** Its tooltip and accessible name. */
  readonly label: string;
}) {
  const base =
    "flex size-5 shrink-0 items-center justify-center rounded-md border text-ui-base font-semibold leading-none shadow-sm";
  const { label } = props;
  if (props.operation === "create") {
    return (
      <TooltipWrapper
        label={label}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span
          className={cn(
            base,
            "border-success bg-success/10 text-success-foreground",
          )}
        >
          <span className="sr-only">{label}</span>
          <span aria-hidden>+</span>
        </span>
      </TooltipWrapper>
    );
  }
  if (props.operation === "update") {
    return (
      <TooltipWrapper
        label={label}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span
          className={cn(base, "border-warning bg-warning/10 shadow-warning/5")}
        >
          <span className="sr-only">{label}</span>
          <span className="size-1.5 rounded-sm bg-warning" aria-hidden />
        </span>
      </TooltipWrapper>
    );
  }
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        className={cn(
          base,
          "border-destructive bg-destructive/10 text-destructive",
        )}
      >
        <span className="sr-only">{label}</span>
        <span aria-hidden>−</span>
      </span>
    </TooltipWrapper>
  );
}

function ArtifactKindIconTile(props: {
  readonly displayKind: MarkdownArtifactKind;
}) {
  return (
    <span
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-md border",
        ARTIFACT_KIND_ICON_CLASSES[props.displayKind],
      )}
      aria-hidden
    >
      <StaticEpicNodeIcon type={props.displayKind} className="size-3.5" />
    </span>
  );
}

/**
 * Secondary kind + status line shown below the title.
 * Tickets additionally show their live status: "Ticket · In Progress".
 * Other kinds show just the short kind label: "Spec", "Story", "Review".
 */
function ArtifactKindMeta(props: {
  readonly displayKind: MarkdownArtifactKind;
  readonly status: number | null;
}) {
  const kindLabel = EPIC_NODE_LABELS[props.displayKind];
  const statusLabel =
    props.displayKind === "ticket" && props.status !== null
      ? (STATUS_LABELS[props.status] ?? null)
      : null;
  return (
    <span
      data-find-skip=""
      className="truncate text-ui-xs text-muted-foreground"
    >
      {statusLabel !== null ? `${kindLabel} · ${statusLabel}` : kindLabel}
    </span>
  );
}

function ArtifactSummaryControl(props: {
  readonly canOpen: boolean;
  readonly openTitle: string;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly displayKind: MarkdownArtifactKind;
  readonly title: string | null;
  readonly isDeleted: boolean;
  readonly status: number | null;
}) {
  const content = (
    <>
      <ArtifactKindIconTile displayKind={props.displayKind} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <ArtifactTitle
          title={props.title}
          displayKind={props.displayKind}
          isDeleted={props.isDeleted}
        />
        <ArtifactKindMeta
          displayKind={props.displayKind}
          status={props.status}
        />
      </span>
    </>
  );
  const className = cn(
    "flex min-w-0 flex-1 items-center gap-2.5 text-left",
    "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
    props.canOpen && "cursor-pointer",
  );
  if (props.canOpen) {
    return (
      <button
        type="button"
        onClick={props.onOpen}
        onAuxClick={onMiddleClick(props.onOpen)}
        aria-label={`Open ${props.openTitle}`}
        data-find-include="true"
        className={className}
      >
        {content}
      </button>
    );
  }
  return <span className={className}>{content}</span>;
}

function ArtifactDiffControls(props: {
  readonly hasDiff: boolean;
  readonly diffOpen: boolean;
  readonly onToggleDiff: () => void;
  readonly change: ArtifactSegmentChange | null;
  readonly openTitle: string;
}) {
  return (
    <>
      {props.hasDiff ? (
        <ArtifactDiffToggle
          open={props.diffOpen}
          onToggle={props.onToggleDiff}
          subject={null}
        />
      ) : null}
      {props.diffOpen && props.change !== null ? (
        <OpenFullDiffControl
          filePath="index.md"
          beforeHash={props.change.beforeHash}
          afterHash={props.change.afterHash}
          title={props.openTitle}
          subject={null}
        />
      ) : null}
    </>
  );
}

function resolveArtifactTitle(
  projectionTitle: string | null,
  fallbackTitle: string | null,
): string | null {
  if (projectionTitle !== null && projectionTitle.length > 0) {
    return projectionTitle;
  }
  if (fallbackTitle !== null && fallbackTitle.length > 0) {
    return fallbackTitle;
  }
  return null;
}

function ArtifactTitle(props: {
  readonly title: string | null;
  readonly displayKind: MarkdownArtifactKind;
  readonly isDeleted: boolean;
}) {
  if (props.title === null) {
    return (
      <span className="min-w-0 flex-1 truncate text-ui-sm text-muted-foreground/70 italic">
        {EPIC_NODE_LABELS[props.displayKind]}
      </span>
    );
  }
  return (
    <TooltipWrapper
      label={props.isDeleted ? "This artifact was deleted." : undefined}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-ui-base font-semibold text-foreground/95",
          props.isDeleted && "text-muted-foreground line-through",
        )}
      >
        {props.title}
      </span>
    </TooltipWrapper>
  );
}

function isUnavailableDeletedArtifact(input: {
  readonly hasLiveArtifact: boolean;
  readonly hasTombstone: boolean;
  readonly title: string | null;
}): boolean {
  return !input.hasLiveArtifact && !input.hasTombstone && input.title !== null;
}

function isArtifactCardDeleted(input: {
  readonly operation: ArtifactOperationAction;
  readonly hasTombstone: boolean;
  readonly unavailableWithTitle: boolean;
}): boolean {
  return (
    input.operation === "delete" ||
    input.hasTombstone ||
    input.unavailableWithTitle
  );
}

function canOpenArtifactCard(input: {
  readonly isDeleted: boolean;
  readonly hasLiveArtifact: boolean;
  readonly hasHost: boolean;
}): boolean {
  return input.hasLiveArtifact && input.hasHost && !input.isDeleted;
}

/**
 * Lighter single-row card for one artifact create / update / delete (no group
 * header / count). Resolution is REACTIVE: the live title / ticket status and
 * the deletion tombstone come from `useArtifactCardFacts`, subscribed - so a
 * just-minted or cross-host-synced id that is absent at first render fills in
 * (pending → resolved) without a remount, and a later rename/status-change/
 * delete reflects live. The whole card opens the artifact in the epic's canvas (a tombstone has
 * no body, so a deleted card is not openable).
 */
export function ArtifactCardSegment(props: ArtifactCardSegmentProps) {
  const { artifactKind } = props;
  if (!isEpicArtifactKind(artifactKind)) return null;
  if (!isMarkdownArtifactKind(artifactKind)) {
    return (
      <EpicSessionGate
        fallback={
          <ObjectArtifactCardLabel
            {...props}
            artifactKind={artifactKind}
            fileViewer={null}
          />
        }
      >
        <ObjectArtifactCard {...props} artifactKind={artifactKind} />
      </EpicSessionGate>
    );
  }
  // The card's projection, drag source and open action are the Epic's. A
  // transcript outside an Epic session (a bot's, Tracy Bots) gets the inert
  // form: the operation and the title the row recorded, nothing to act on.
  return (
    <EpicSessionGate
      fallback={<ArtifactCardInert {...props} artifactKind={artifactKind} />}
    >
      <ArtifactCardSegmentContent
        key={artifactCardDiffStateKey(props)}
        {...props}
        artifactKind={artifactKind}
      />
    </EpicSessionGate>
  );
}

type ObjectArtifactCardProps = ArtifactCardSegmentProps & {
  readonly artifactKind: EpicArtifactKind;
};

function ObjectArtifactCardLabel(
  props: ObjectArtifactCardProps & {
    readonly fileViewer: ArtifactFileViewer | null;
  },
) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {props.artifactKind === "file" ? (
        <FileArtifactIcon
          viewer={props.fileViewer}
          className="size-4 shrink-0"
        />
      ) : (
        <StaticEpicNodeIcon
          type={props.artifactKind}
          className="size-4 shrink-0"
        />
      )}
      <span className="min-w-0 flex-1 truncate">
        {props.title || EPIC_NODE_LABELS[props.artifactKind]}
      </span>
      <span data-find-skip="" className="text-muted-foreground">
        {EPIC_NODE_SENTENCE_NOUNS[props.artifactKind]}
      </span>
    </span>
  );
}

type ObjectCardKind = "html" | "canvas";

function isObjectCardKind(kind: EpicArtifactKind): kind is ObjectCardKind {
  return kind === "html" || kind === "canvas";
}

/** What a one-row card shows: an html page, a canvas, or a changed skill. */
export type ObjectCardTone = ObjectCardKind | "skill";

// The same card language as the markdown kinds above, in the hues the icon
// colors already give these kinds: html sky, canvas violet; a skill teal.
const OBJECT_KIND_CARD_CLASSES: Readonly<Record<ObjectCardTone, string>> = {
  html: "border-sky-400/45 border-l-2 shadow-sm shadow-sky-950/5 dark:border-sky-300/45",
  canvas:
    "border-violet-400/45 border-l-2 shadow-sm shadow-violet-950/5 dark:border-violet-300/45",
  skill:
    "border-teal-400/45 border-l-2 shadow-sm shadow-teal-950/5 dark:border-teal-300/45",
};
const OBJECT_KIND_SURFACE_CLASSES: Readonly<Record<ObjectCardTone, string>> = {
  html: "bg-sky-400/[0.07] dark:bg-sky-300/[0.08]",
  canvas: "bg-violet-400/[0.07] dark:bg-violet-300/[0.08]",
  skill: "bg-teal-400/[0.07] dark:bg-teal-300/[0.08]",
};
const OBJECT_KIND_ICON_CLASSES: Readonly<Record<ObjectCardTone, string>> = {
  html: "border-sky-400/25 bg-sky-400/10 text-sky-700 dark:border-sky-300/25 dark:bg-sky-300/10 dark:text-sky-300",
  canvas:
    "border-violet-400/25 bg-violet-400/10 text-violet-700 dark:border-violet-300/25 dark:bg-violet-300/10 dark:text-violet-300",
  skill:
    "border-teal-400/25 bg-teal-400/10 text-teal-700 dark:border-teal-300/25 dark:bg-teal-300/10 dark:text-teal-300",
};
const OBJECT_KIND_HOVER_CLASSES: Readonly<Record<ObjectCardTone, string>> = {
  html: "group-hover/artifact-card:bg-sky-400/[0.11]",
  canvas: "group-hover/artifact-card:bg-violet-400/[0.11]",
  skill: "group-hover/artifact-card:bg-teal-400/[0.11]",
};

/** A card's drag source: the row it is attached to and its pointer listeners. */
interface ObjectCardDrag {
  readonly ref: (element: HTMLElement | null) => void;
  readonly listeners: DraggableSyntheticListeners;
  readonly draggable: boolean;
  readonly isDragging: boolean;
}

const NO_CARD_DRAG: ObjectCardDrag = {
  ref: () => undefined,
  listeners: undefined,
  draggable: false,
  isDragging: false,
};

/**
 * The frame of a one-row card: an html page's or a canvas's, and a changed
 * skill's (`SkillChangeCard`). The icon, the title over its kind line, an
 * action beside the badge, and the badge, named `label`. `onOpen` null: the
 * title opens nothing. `drag` null: nothing is dragged from the card (a
 * changed skill's). `badge` null: no badge (a change that has not taken
 * effect).
 */
export function ObjectCardFrame(props: {
  readonly tone: ObjectCardTone;
  readonly findUnitId: string | null;
  readonly icon: ReactNode;
  readonly title: string;
  readonly struck: boolean;
  readonly kindLine: ReactNode;
  readonly onOpen: ((event: MouseEvent<HTMLButtonElement>) => void) | null;
  readonly drag: ObjectCardDrag | null;
  readonly action: ReactNode;
  readonly badge: {
    readonly operation: ArtifactOperationAction;
    readonly label: string;
  } | null;
}): ReactNode {
  const { tone, onOpen } = props;
  const drag = props.drag ?? NO_CARD_DRAG;
  const content = (
    <>
      <span
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-md border",
          OBJECT_KIND_ICON_CLASSES[tone],
        )}
        aria-hidden
      >
        {props.icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-ui-base font-semibold text-foreground/95",
            props.struck && "text-muted-foreground line-through",
          )}
        >
          {props.title}
        </span>
        <span
          data-find-skip=""
          className="truncate text-ui-xs text-muted-foreground"
        >
          {props.kindLine}
        </span>
      </span>
    </>
  );
  return (
    <div
      data-chat-find-unit={props.findUnitId ?? undefined}
      className={cn(
        "group/artifact-card rounded-md border text-ui-sm transition-colors",
        OBJECT_KIND_CARD_CLASSES[tone],
        OBJECT_KIND_SURFACE_CLASSES[tone],
      )}
    >
      <ArtifactCardHeaderRow
        sticky={false}
        surfaceClassName={OBJECT_KIND_SURFACE_CLASSES[tone]}
        stickySurfaceClassName={OBJECT_KIND_SURFACE_CLASSES[tone]}
        hoverClassName={
          onOpen === null ? null : OBJECT_KIND_HOVER_CLASSES[tone]
        }
        dragRef={drag.ref}
        dragListeners={drag.listeners}
        draggable={drag.draggable}
        isDragging={drag.isDragging}
      >
        {onOpen === null ? (
          <span className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
            {content}
          </span>
        ) : (
          <button
            type="button"
            onClick={onOpen}
            onAuxClick={onMiddleClick(onOpen)}
            aria-label={`Open ${props.title}`}
            data-find-include="true"
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            {content}
          </button>
        )}
        {props.action}
        {props.badge === null ? null : (
          <ArtifactOperationBadge
            operation={props.badge.operation}
            label={props.badge.label}
          />
        )}
      </ArtifactCardHeaderRow>
    </div>
  );
}

// A file artifact keeps the simpler visual treatment, but opening it from
// the transcript card and dragging it to the canvas work the same as for
// the object kinds.
function FileArtifactCardShell(props: {
  readonly findUnitId: string | undefined;
  readonly canOpen: boolean;
  readonly openTitle: string;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly dragRef: (element: HTMLElement | null) => void;
  readonly dragListeners: DraggableSyntheticListeners;
  readonly isDragging: boolean;
  readonly children: ReactNode;
}) {
  const {
    findUnitId,
    canOpen,
    openTitle,
    onOpen,
    dragRef,
    dragListeners,
    isDragging,
    children,
  } = props;
  // The KeyboardSensor's Enter/Space activator rides in the listeners; on a
  // focusable open button it would start a drag where the key must open the
  // artifact, so only the pointer activators are attached.
  const pointerDragListeners = { ...dragListeners };
  delete pointerDragListeners.onKeyDown;
  if (!canOpen)
    return (
      <div
        data-chat-find-unit={findUnitId}
        className="w-full rounded-md border border-border/60 px-2.5 py-2 text-left text-ui-sm opacity-60"
      >
        {children}
      </div>
    );
  return (
    <button
      type="button"
      ref={dragRef}
      data-chat-find-unit={findUnitId}
      onClick={onOpen}
      onAuxClick={onMiddleClick(onOpen)}
      aria-label={`Open ${openTitle}`}
      data-find-include="true"
      className={cn(
        "w-full rounded-md border border-border/60 px-2.5 py-2 text-left text-ui-sm hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
        isDragging ? "cursor-grabbing" : "cursor-pointer",
      )}
      {...pointerDragListeners}
    >
      {children}
    </button>
  );
}

function ObjectArtifactCard(props: ObjectArtifactCardProps) {
  const { live, shown, tombstone, fileViewer } = useArtifactCardFacts(
    props.artifactId,
  );
  const epicId = useOpenEpicId();
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const { openTile } = useEpicTileNavigation();
  const kind = props.artifactKind;
  const unavailable = tombstone !== null || props.operation === "delete";
  const canOpen = live !== null && !unavailable;
  const title = shown?.title ?? tombstone?.title ?? props.title;
  const openTitle =
    title !== null && title.length > 0 ? title : EPIC_NODE_LABELS[kind];
  const {
    isDraggable: canDrag,
    setNodeRef: dragRef,
    listeners: dragListeners,
    isDragging,
  } = useArtifactDragSource({
    epicId,
    viewTabId,
    identity: {
      id: props.artifactId,
      type: kind,
      name: openTitle,
      hostId,
    },
    enabled: canOpen,
  });
  const openArtifact = (event: MouseEvent<HTMLButtonElement>): void => {
    if (live === null || !canOpen) return;
    openTile(
      {
        ...tileIntent(
          {
            id: live.id,
            instanceId: uuidv4(),
            type: live.kind,
            name: live.title,
            hostId,
          },
          { epicId },
          "single",
          "direct_ui",
        ),
        modifiers: modifiersFromMouseEvent(event),
      },
      "user",
    );
  };
  if (!isObjectCardKind(kind))
    return (
      <FileArtifactCardShell
        findUnitId={props.findUnitId ?? undefined}
        canOpen={canOpen}
        openTitle={openTitle}
        onOpen={openArtifact}
        dragRef={dragRef}
        dragListeners={dragListeners}
        isDragging={isDragging}
      >
        <ObjectArtifactCardLabel
          {...props}
          title={title}
          fileViewer={fileViewer}
        />
      </FileArtifactCardShell>
    );
  return (
    <ObjectCardFrame
      tone={kind}
      findUnitId={props.findUnitId}
      icon={<StaticEpicNodeIcon type={kind} className="size-3.5" />}
      title={openTitle}
      struck={unavailable}
      kindLine={
        unavailable
          ? `${EPIC_NODE_LABELS[kind]} · Unavailable`
          : EPIC_NODE_LABELS[kind]
      }
      onOpen={canOpen ? openArtifact : null}
      drag={{
        ref: dragRef,
        listeners: dragListeners,
        draggable: canDrag,
        isDragging,
      }}
      action={null}
      badge={{
        operation: props.operation,
        label: artifactOperationVerb(props.operation),
      }}
    />
  );
}

function ArtifactCardInert(props: MarkdownArtifactCardSegmentProps) {
  const title = resolveArtifactTitle(null, props.title);
  return (
    <div
      data-chat-find-unit={props.findUnitId ?? undefined}
      data-testid="artifact-card-inert"
      className="flex w-full items-center gap-2 rounded-md border border-border/60 px-2.5 py-2 text-left text-ui-sm"
    >
      <ArtifactOperationBadge
        operation={props.operation}
        label={artifactOperationVerb(props.operation)}
      />
      <span className="min-w-0 flex-1 truncate">
        {title ?? EPIC_NODE_LABELS[props.artifactKind]}
      </span>
    </div>
  );
}

function artifactCardDiffStateKey(props: ArtifactCardSegmentProps): string {
  if (
    props.change === null ||
    !artifactDiffRenderable({
      operation: props.operation,
      beforeHash: props.change.beforeHash,
      afterHash: props.change.afterHash,
    })
  ) {
    return "no-diff";
  }
  return `${props.change.beforeHash ?? "null"}:${props.change.afterHash ?? "null"}`;
}

function ArtifactCardSegmentContent(props: MarkdownArtifactCardSegmentProps) {
  const { operation, artifactKind, artifactId } = props;
  const { live, shown, tombstone, absenceIsDeletion } =
    useArtifactCardFacts(artifactId);
  const epicId = useOpenEpicId();
  const activeHostId = useTabHostId();
  const { openTile } = useEpicTileNavigation();
  const [diffOpen, setDiffOpen] = useState(false);

  // Prefer the tombstone for a delete (the live entry is already gone); else the
  // artifact as shown. Both null ⇒ pending/unavailable - render a graceful
  // placeholder; the subscription fills it in when the id syncs.
  const resolved = tombstone ?? shown;
  const displayKind = isMarkdownArtifactKind(resolved?.kind)
    ? resolved.kind
    : artifactKind;
  const projectionTitle = resolved === null ? null : resolved.title;
  const title = resolveArtifactTitle(projectionTitle, props.title);
  const hasLiveArtifact = live !== null;
  const hasTombstone = tombstone !== null;
  // Through the index lane only a deletion marker says it was deleted: a pin
  // that waits, or one answered `unknownId`, keeps the card's own label.
  const unavailableWithTitle =
    absenceIsDeletion &&
    isUnavailableDeletedArtifact({
      hasLiveArtifact,
      hasTombstone,
      title,
    });
  // A delete can race tombstone projection, and older history may point at an
  // artifact that no longer exists. If the artifact is already unavailable and
  // we still have a title, show the missing/deleted title treatment while
  // preserving the card's original operation badge.
  const isDeleted = isArtifactCardDeleted({
    operation,
    hasTombstone,
    unavailableWithTitle,
  });
  const status = isDeleted ? null : (resolved?.status ?? null);
  const openTitle = title ?? EPIC_NODE_LABELS[displayKind];
  const viewTabId = useEpicViewTabId();

  // Only a live artifact can open in the canvas; a tombstone has no body, and a
  // not-yet-resolved id has no host binding target.
  const canOpen = canOpenArtifactCard({
    isDeleted,
    hasLiveArtifact,
    hasHost: true,
  });

  // Drag source (mirrors the sidebar): the card opens its artifact in the
  // canvas. Identity is present only when a host is bound (`activeHostId`);
  // `enabled` reuses the `canOpen` gate (live artifact + host + not deleted).
  // The surrounding Epic surface supplies the exact owning view tab; the
  // shared hook owns the occurrence-unique drag id (C3) and identity payload. The card
  // attaches `setNodeRef` + `listeners` to the whole header row (no
  // `attributes`).
  const {
    isDraggable: canDrag,
    setNodeRef: dragRef,
    listeners: dragListeners,
    isDragging,
  } = useArtifactDragSource({
    epicId,
    viewTabId,
    identity: {
      id: artifactId,
      type: displayKind,
      name: openTitle,
      hostId: activeHostId,
    },
    enabled: canOpen,
  });

  const openArtifact = (event: MouseEvent<HTMLButtonElement>): void => {
    // Re-check the raw conditions so the host id narrows to a non-null string.
    if (isDeleted || live === null) return;
    openTile(
      {
        node: {
          id: artifactId,
          instanceId: uuidv4(),
          type: displayKind,
          name: openTitle,
          hostId: activeHostId,
        },
        target: { epicId },
        gesture: "explicit",
        modifiers: modifiersFromMouseEvent(event),
        placement: null,
        dedupe: true,
        source: "direct_ui",
      },
      "user",
    );
  };

  const change = props.change;
  const hasDiff =
    change !== null &&
    artifactDiffRenderable({
      operation,
      beforeHash: change.beforeHash,
      afterHash: change.afterHash,
    });
  const toggleDiff = (): void => {
    if (!hasDiff) return;
    setDiffOpen((prev) => !prev);
  };

  const header = (
    <>
      <ArtifactSummaryControl
        canOpen={canOpen}
        openTitle={openTitle}
        onOpen={openArtifact}
        displayKind={displayKind}
        title={title}
        isDeleted={isDeleted}
        status={status}
      />
      <ArtifactDiffControls
        hasDiff={hasDiff}
        diffOpen={diffOpen}
        onToggleDiff={toggleDiff}
        change={change}
        openTitle={openTitle}
      />
      <ArtifactOperationBadge
        operation={operation}
        label={artifactOperationVerb(operation)}
      />
    </>
  );

  // The title/icon region opens the artifact (when openable); the diff controls
  // are sibling buttons in the same header row. The diff body is a sibling row
  // INSIDE the same bordered container, so it reads as one connected card (no
  // gap). When open, the header sticks while the main chat scrolls, matching
  // file-change cards with large diffs.
  return (
    <div
      data-chat-find-unit={props.findUnitId ?? undefined}
      className={cn(
        "group/artifact-card rounded-md border text-ui-sm transition-colors",
        ARTIFACT_KIND_CARD_CLASSES[displayKind],
        ARTIFACT_KIND_SURFACE_CLASSES[displayKind],
      )}
    >
      <ArtifactCardHeaderRow
        sticky={diffOpen}
        surfaceClassName={ARTIFACT_KIND_SURFACE_CLASSES[displayKind]}
        stickySurfaceClassName={
          ARTIFACT_KIND_STICKY_SURFACE_CLASSES[displayKind]
        }
        hoverClassName={
          canOpen ? ARTIFACT_KIND_HOVER_CLASSES[displayKind] : null
        }
        dragRef={dragRef}
        dragListeners={dragListeners}
        draggable={canDrag}
        isDragging={isDragging}
      >
        {header}
      </ArtifactCardHeaderRow>
      {diffOpen && change !== null ? (
        <div data-find-skip="" className="px-2.5 py-2.5">
          <SnapshotHashInlineDiff
            filePath="index.md"
            beforeHash={change.beforeHash}
            afterHash={change.afterHash}
            cacheScope={`artifact-card:${artifactId}`}
          />
        </div>
      ) : null}
    </div>
  );
}
