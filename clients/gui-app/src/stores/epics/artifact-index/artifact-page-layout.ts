import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  type EpicIndexLevelKey,
  type EpicIndexLevelRow,
  type EpicIndexPosition,
  type EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  artifactIndexTreeLevelWindows,
  artifactIndexTreeRowAt,
  type ArtifactIndexTreeLayout,
  type ArtifactIndexTreeRow,
} from "./artifact-index-tree";
import {
  canonicalIndexLevelKey,
  type ArtifactIndexState,
  type HeldIndexRange,
  type IndexLevel,
} from "./artifact-index-store";
import {
  planIndexLevelPages,
  planIndexVisibleRanges,
  type LeadWindow,
} from "./artifact-index-page-plan";
import {
  sameArtifactPageRevision,
  type ArtifactPageCache,
  type ArtifactPageRevision,
  type ArtifactPageWindow,
  type HeldArtifactLevel,
} from "./artifact-page-cache";
import type { ArtifactPageViewportDemand } from "./artifact-page-session";
import type { IndexLevelWindow } from "./artifact-index-session";

type PagePoint = NonNullable<ArtifactPageWindow["points"]>[number];
type FoundReveal = Extract<
  NonNullable<ArtifactPageCache["reveal"]>["answer"],
  { result: "found" }
>;

export interface PageTreeLevels {
  readonly levels: ArtifactIndexState["levels"];
  readonly anchorSlots: ReadonlyMap<string, ReadonlySet<number>>;
}

function revisionKey(revision: ArtifactPageRevision): string {
  return `${revision.published}:${revision.edits}`;
}

function range(
  start: number,
  rows: readonly EpicIndexLevelRow[],
  revision: string,
  level: HeldArtifactLevel,
): HeldIndexRange {
  return {
    start,
    count: rows.length,
    revision,
    total: level.total,
    folders: level.folderCount,
    rows,
    readWhole: false,
    readAt: level.usedAt,
    answeredUnder: null,
  };
}

interface DrawnArtifactCopy {
  readonly level: string;
  readonly offset: number;
  readonly revision: ArtifactPageRevision;
  readonly receivedAt: number;
}

function compareCopy(a: DrawnArtifactCopy, b: DrawnArtifactCopy): number {
  return (
    a.revision.published - b.revision.published ||
    a.revision.edits - b.revision.edits ||
    a.receivedAt - b.receivedAt
  );
}

function belongsToSort(level: HeldArtifactLevel, sort: EpicIndexSort): boolean {
  return (
    level.key.sort.field === sort.field &&
    level.key.sort.direction === sort.direction
  );
}

function presentedCopies(
  levels: ArtifactPageCache["levels"],
  sort: EpicIndexSort,
) {
  const latest = new Map<string, DrawnArtifactCopy>();
  function remember(
    row: EpicIndexLevelRow | null,
    copy: DrawnArtifactCopy,
  ): void {
    if (row?.row !== "artifact") return;
    const previous = latest.get(row.artifact.id);
    if (previous === undefined || compareCopy(copy, previous) > 0)
      latest.set(row.artifact.id, copy);
  }
  for (const [canonical, level] of levels) {
    if (!belongsToSort(level, sort)) continue;
    for (const page of level.pages) {
      page.rows.forEach((row, index) =>
        remember(row, {
          level: canonical,
          offset: page.offset + index,
          revision: page.revision,
          receivedAt: page.receivedAt,
        }),
      );
    }
    for (const { offset, row } of level.points.values()) {
      if (offset !== null)
        remember(row, {
          level: canonical,
          offset,
          revision: level.revision,
          receivedAt: level.usedAt,
        });
    }
  }
  return latest;
}

function isAtWinningPlace(
  row: EpicIndexLevelRow,
  level: string,
  offset: number,
  latest: ReadonlyMap<string, DrawnArtifactCopy>,
): boolean {
  const copy = row.row === "artifact" ? latest.get(row.artifact.id) : undefined;
  return copy === undefined || (copy.level === level && copy.offset === offset);
}

function heldRanges(
  canonical: string,
  level: HeldArtifactLevel,
  latest: ReadonlyMap<string, DrawnArtifactCopy>,
): HeldIndexRange[] {
  const ranges: HeldIndexRange[] = [];
  let priorEnd = -1;
  let priorRevision: ArtifactPageRevision | null = null;
  let shift = 0;
  for (const page of level.pages) {
    // Each cached run keeps its own coordinate basis. In particular a
    // duplicate on an older page cannot move a freshly answered slot.
    if (
      priorEnd !== page.offset ||
      !sameArtifactPageRevision(page.revision, priorRevision)
    )
      shift = 0;
    const key = revisionKey(page.revision);
    const start = page.offset - shift;
    const rows = page.rows.filter((row, index) => {
      if (isAtWinningPlace(row, canonical, page.offset + index, latest))
        return true;
      shift += 1;
      return false;
    });
    if (rows.length > 0)
      ranges.push({
        ...range(start, rows, key, level),
        pageGeneration: page.refreshGeneration,
      });
    priorEnd = page.offset + page.rows.length;
    priorRevision = page.revision;
  }
  return ranges;
}

/** Lay out drawable copies while the request planner refreshes old slots. */
export function pageTreeLevels(
  held: Pick<ArtifactPageCache, "levels" | "revision">,
  sort: EpicIndexSort,
): PageTreeLevels {
  const { revision } = held;
  const levels: Record<string, IndexLevel> = {};
  const anchorSlots = new Map<string, ReadonlySet<number>>();
  const latest = presentedCopies(held.levels, sort);
  if (revision === null) return { levels, anchorSlots };

  for (const [canonical, level] of held.levels) {
    if (!belongsToSort(level, sort)) continue;
    const ranges = heldRanges(canonical, level, latest);
    const synthetic = new Set<number>();
    for (const { offset, row } of level.points.values()) {
      if (offset === null || row === null || offset >= level.total) continue;
      if (!isAtWinningPlace(row, canonical, offset, latest)) continue;
      if (
        ranges.some(
          ({ start, count }) => start <= offset && offset < start + count,
        )
      )
        continue;
      // The point locates an opening for geometry. Its old row payload
      // cannot draw or act as a current row at that position.
      ranges.push(range(offset, [row], "anchor", level));
      synthetic.add(offset);
    }
    if (synthetic.size > 0) anchorSlots.set(canonical, synthetic);
    levels[canonical] = {
      key: level.key,
      revision: revisionKey(revision),
      totalRevision: revisionKey(level.revision),
      total: level.total,
      folders: level.folderCount,
      ranges: ranges.sort((a, b) => a.start - b.start),
      coverage: { state: "covered" },
      usedAt: level.usedAt,
    };
  }
  return { levels, anchorSlots };
}

export function pageTreeRowAt(
  layout: ArtifactIndexTreeLayout,
  anchorSlots: PageTreeLevels["anchorSlots"],
  index: number,
): ArtifactIndexTreeRow | null {
  const row = artifactIndexTreeRowAt(layout, index);
  if (row === null || row.kind === "loading" || row.kind === "pending")
    return row;
  const drawn = layout.levels.get(row.level)?.level.drawn;
  const served =
    drawn === undefined || drawn === null
      ? row.offset
      : drawn.levelOffset(row.offset);
  if (served === null || !anchorSlots.get(row.level)?.has(served)) return row;
  return {
    kind: "loading",
    key: `page-anchor:${row.level}:${row.offset}`,
    level: row.level,
    offset: row.offset,
    depth: row.depth,
  };
}

function pointOf(position: EpicIndexPosition): PagePoint | null {
  if (position.kind === "artifact")
    return { row: "artifact", artifactId: position.artifactId };
  if (position.kind === "folder") return { row: "folder", path: position.path };
  return null;
}

interface LevelPlan {
  readonly key: EpicIndexLevelKey;
  readonly total: number | null;
  readonly required: IndexLevelWindow[];
  readonly points: PagePoint[];
  lead: IndexLevelWindow | null;
}

interface PageWindowGeometry {
  readonly layout: ArtifactIndexTreeLayout;
  readonly window: IndexLevelWindow | null;
  readonly heldRows: readonly string[];
  readonly reveal: FoundReveal | null;
  readonly revealViewportRows: number;
}

function levelPlans(geometry: PageWindowGeometry): Map<string, LevelPlan> {
  const { layout, window, heldRows, reveal, revealViewportRows } = geometry;
  const plans = new Map<string, LevelPlan>();
  const plan = (
    key: EpicIndexLevelKey,
    total: number | null,
  ): LevelPlan | null => {
    const canonical = canonicalIndexLevelKey(key);
    const known = plans.get(canonical);
    if (known !== undefined) return known;
    if (plans.size >= EPIC_INDEX_MAX_LEVELS + 1) return null;
    const next = { key, total, points: [], required: [], lead: null };
    plans.set(canonical, next);
    return next;
  };
  const revealSteps = reveal?.steps ?? [];
  const lastStep = revealSteps.at(-1);
  for (const step of revealSteps) {
    const next = plan(
      { position: step.position, sort: layout.root.key.sort },
      step.total,
    );
    // Scroll-into-view may put the target at either edge of the pane.
    const neighbors = step === lastStep ? revealViewportRows : 0;
    next?.required.push({
      start: Math.max(0, step.offset - neighbors),
      end: Math.min(step.total, step.offset + neighbors + 1),
    });
  }
  const visible =
    window === null
      ? new Map<string, IndexLevelWindow>()
      : artifactIndexTreeLevelWindows(layout, window.start, window.end);
  // The viewport and reveal reserve slots before requesting offscreen totals.
  for (const [canonical, span] of visible) {
    const laid = layout.levels.get(canonical);
    if (laid === undefined) continue;
    const next = plan(laid.level.key, laid.level.drawn?.total ?? null);
    if (next === null) continue;
    next.required.push(span);
    next.lead = span;
  }
  includeOffscreenLevels(layout, plan, plans);
  includeHeldRows(layout, plans, heldRows);
  return plans;
}

function includeOffscreenLevels(
  layout: ArtifactIndexTreeLayout,
  plan: (key: EpicIndexLevelKey, total: number | null) => LevelPlan | null,
  plans: ReadonlyMap<string, LevelPlan>,
): void {
  let points = 0;
  for (const { level } of layout.levels.values()) {
    const next = plan(level.key, level.drawn?.total ?? null);
    if (next === null) continue;
    if (level.depth === 0 && layout.rootTotal === null)
      next.required.push({ start: 0, end: 1 });
    for (const anchor of level.anchors) {
      if (points >= EPIC_INDEX_MAX_LEVELS) break;
      const point = pointOf(anchor.child.key.position);
      if (
        point === null ||
        (!plans.has(anchor.child.canonicalKey) &&
          plans.size >= EPIC_INDEX_MAX_LEVELS + 1)
      )
        continue;
      next.points.push(point);
      points += 1;
    }
  }
}

function includeHeldRows(
  layout: ArtifactIndexTreeLayout,
  plans: ReadonlyMap<string, LevelPlan>,
  heldRows: readonly string[],
): void {
  for (const key of heldRows) {
    const row = layout.loadedByKey.get(key);
    const drawn =
      row === undefined
        ? null
        : (layout.levels.get(row.level)?.level.drawn ?? null);
    if (row === undefined || drawn === null) continue;
    const offset = drawn.levelOffset(row.offset);
    if (offset !== null)
      plans.get(row.level)?.required.push({ start: offset, end: offset + 1 });
  }
}

function withoutLead(window: IndexLevelWindow): LeadWindow {
  return { window, before: 0, after: 0 };
}

/** Grid reads first for the viewport, reveal and focus. Offscreen levels carry totals and points. */
export function planArtifactPageWindows(
  input: PageWindowGeometry & {
    readonly before: number;
    readonly after: number;
    readonly rows: number;
  },
): Pick<ArtifactPageViewportDemand, "windows" | "reducedWindows"> {
  const plans = levelPlans(input);
  const windows: ArtifactPageWindow[] = [];
  const additional: ArtifactPageWindow[] = [];
  const choices: { grid: ArtifactPageWindow[]; tight: ArtifactPageWindow[] }[] =
    [];
  for (const { key, total, points, required, lead } of plans.values()) {
    const ranges =
      required.length === 0
        ? [{ start: 0, count: 0 }]
        : planIndexLevelPages(required.map(withoutLead), total, input.rows);
    if (windows.length + ranges.length > EPIC_INDEX_MAX_RANGES) continue;
    const toWindow = (
      { start, count }: { start: number; count: number },
      index: number,
    ) => ({
      ...key,
      offset: start,
      limit: count,
      ...(index === 0 && points.length > 0 ? { points } : {}),
    });
    const grid = ranges.map(toWindow);
    windows.push(...grid);
    choices.push({
      grid,
      tight: planIndexVisibleRanges(required, ranges).map(toWindow),
    });
    if (lead === null) continue;
    const extras = planIndexLevelPages(
      [{ window: lead, before: input.before, after: input.after }],
      total,
      input.rows,
    ).filter(({ start }) => !ranges.some((kept) => kept.start === start));
    for (const { start, count } of extras.slice(
      0,
      EPIC_INDEX_MAX_RANGES_PER_LEVEL - ranges.length,
    ))
      additional.push({ ...key, offset: start, limit: count });
  }
  let spareRanges = EPIC_INDEX_MAX_RANGES - windows.length;
  const visible = choices.flatMap(({ grid, tight }) => {
    const extra = tight.length - grid.length;
    if (extra > spareRanges) return grid;
    spareRanges -= extra;
    return tight;
  });
  return {
    windows: [
      ...windows,
      ...additional.slice(0, EPIC_INDEX_MAX_RANGES - windows.length),
    ],
    reducedWindows: { withoutReadAhead: windows, visible },
  };
}
