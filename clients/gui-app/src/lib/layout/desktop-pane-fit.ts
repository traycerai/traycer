import { sizesForGroup } from "@/stores/epics/canvas/tile-tree";
import type {
  SizesByGroupId,
  TileLayoutNode,
} from "@/stores/epics/canvas/types";

/** The least width a pane is kept at while folding a rail beside it can do so. */
const PANE_TARGET_PX = 360;
/** The same for a task that is alone on screen with one pane. */
const SINGLE_PANE_TARGET_PX = 480;
/** The line between the task strip and the content beside it. */
const SEAM_PX = 1;
/** What a pane must have past the target before a folded rail opens again. */
const PANE_RECOVER_PX = 16;

export interface PaneFitTask {
  readonly tabId: string;
  /** Its part of the width beside the task strip: 1, or its side of a split. */
  readonly share: number;
  readonly panel: {
    /** Its width open, at the person's own setting. */
    readonly openPx: number;
    readonly railPx: number;
    /** Whether the person keeps it collapsed. */
    readonly collapsed: boolean;
    /** Whether it is folded for room now. */
    readonly folded: boolean;
  };
  readonly root: TileLayoutNode | null;
  readonly sizesByGroupId: SizesByGroupId;
}

export interface DesktopPaneFitInput {
  /** The window's row: the task strip and everything beside it. */
  readonly rowPx: number;
  /** Whether `rowPx` has changed since the last fit. */
  readonly resized: boolean;
  readonly dividerPx: number;
  readonly strip: {
    readonly openPx: number;
    readonly railPx: number;
    /** Whether the person keeps it collapsed. */
    readonly collapsed: boolean;
  };
  readonly visible: ReadonlyArray<PaneFitTask>;
  /** The strip's fold as it stands, or `null`. */
  readonly stripFold: {
    /** The tasks it was folded for, as they are now. */
    readonly heldBy: ReadonlyArray<PaneFitTask>;
    /** Whether the person has opened the strip again since. */
    readonly reopened: boolean;
  } | null;
}

export interface DesktopPaneFit {
  /**
   * What the strip's fold is for: the visible tasks, tasks that needed it
   * before and still hold it, or `null` for no fold.
   */
  readonly foldStrip: "visible" | "held" | null;
  /** The tabs whose panel is folded. */
  readonly foldPanels: ReadonlyArray<string>;
}

/**
 * The narrowest pane of a canvas `widthPx` wide. A pane its person has made
 * narrower than an equal share counts at the equal share: that split is their
 * choice, not a lack of room.
 */
function narrowestPanePx(
  node: TileLayoutNode | null,
  task: PaneFitTask,
  widthPx: number,
  dividerPx: number,
): number {
  if (node === null || node.kind === "pane") return widthPx;
  const count = node.children.length;
  const sizes = sizesForGroup(task.sizesByGroupId, node);
  const roomPx = widthPx - dividerPx * (count - 1);
  return Math.min(
    ...node.children.map((child, index) =>
      narrowestPanePx(
        child,
        task,
        node.direction === "vertical"
          ? widthPx
          : roomPx * Math.max(sizes[index], 1 / count),
        dividerPx,
      ),
    ),
  );
}

function paneTargetPx(task: PaneFitTask): number {
  const alone =
    task.share === 1 && (task.root === null || task.root.kind === "pane");
  return alone ? SINGLE_PANE_TARGET_PX : PANE_TARGET_PX;
}

/**
 * Which rails a desktop window folds so that no pane is under its target: a
 * crowded task's own panel first, then the task strip. Every answer starts
 * from the widths the person has set, never from what is folded now, so one
 * rail opening cannot close another.
 *
 * The strip's fold outlives the switch to a task that has room for it: only a
 * resize that gives the tasks it was folded for their room ends it.
 */
export function fitDesktopPanes(input: DesktopPaneFitInput): DesktopPaneFit {
  const { strip, stripFold } = input;
  const fits = (
    task: PaneFitTask,
    stripPx: number,
    panelPx: number,
    folded: boolean,
  ): boolean =>
    narrowestPanePx(
      task.root,
      task,
      (input.rowPx - stripPx - SEAM_PX) * task.share - panelPx,
      input.dividerPx,
    ) >=
    paneTargetPx(task) + (folded ? PANE_RECOVER_PX : 0);
  const needStrip = (tasks: ReadonlyArray<PaneFitTask>): boolean =>
    !strip.collapsed &&
    tasks.some(
      (task) =>
        !fits(task, strip.openPx, task.panel.railPx, stripFold !== null),
    );

  const visibleNeedIt = needStrip(input.visible);
  const held =
    stripFold !== null &&
    !strip.collapsed &&
    stripFold.heldBy.length > 0 &&
    (!input.resized || needStrip(stripFold.heldBy));
  const stripIsRail =
    strip.collapsed || (!visibleNeedIt && held && !stripFold.reopened);
  const stripPx = stripIsRail ? strip.railPx : strip.openPx;
  const heldFold = held ? "held" : null;
  return {
    foldStrip: visibleNeedIt ? "visible" : heldFold,
    foldPanels: input.visible
      .filter(
        (task) =>
          !task.panel.collapsed &&
          !fits(task, stripPx, task.panel.openPx, task.panel.folded),
      )
      .map((task) => task.tabId),
  };
}
