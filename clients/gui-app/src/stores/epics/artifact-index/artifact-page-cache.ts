import { estimatedHeapBytes } from "@/stores/replica-memory/retained-value-size";
import type {
  EpicArtifactsChanged,
  EpicIndexReadRequest,
  EpicIndexReadResponse,
} from "@traycer/protocol/host/epic/index-read";
import type {
  EpicIndexAncestor,
  EpicIndexLevelRow,
} from "@traycer/protocol/host/epic/index-shapes";
import { canonicalIndexLevelKey } from "./artifact-index-store";

export type ArtifactPageRevision = EpicIndexReadResponse["revision"];
export type ArtifactPageWindow = EpicIndexReadRequest["windows"][number];
type Point = NonNullable<ArtifactPageWindow["points"]>[number];
type IdAnswer = EpicIndexReadResponse["ids"][number];
type LiveIdAnswer = Extract<IdAnswer, { result: "live" }>;

interface HeldArtifactAncestor {
  readonly node: EpicIndexAncestor;
  readonly parent: HeldArtifactAncestor | null;
}

type HeldIdAnswer =
  | Exclude<IdAnswer, LiveIdAnswer>
  | (Omit<LiveIdAnswer, "row"> & {
      readonly row: Omit<LiveIdAnswer["row"], "parent"> & {
        readonly parent: HeldArtifactAncestor | null;
      };
    });

export type ArtifactPageDemand = Pick<
  EpicIndexReadRequest,
  "windows" | "ids" | "reveal"
>;

interface HeldArtifactPage {
  readonly offset: number;
  readonly revision: ArtifactPageRevision;
  readonly receivedAt: number;
  readonly refreshGeneration: number;
  /** A null slot is a named deletion pending the next authoritative layout. */
  readonly rows: readonly (EpicIndexLevelRow | null)[];
}

interface HeldArtifactPoint {
  readonly offset: number | null;
  readonly refreshGeneration: number;
}

interface HeldArtifactLevel {
  readonly total: number;
  readonly folderCount: number;
  readonly revision: ArtifactPageRevision;
  readonly usedAt: number;
  readonly refreshGeneration: number;
  readonly pages: readonly HeldArtifactPage[];
  readonly points: ReadonlyMap<string, HeldArtifactPoint>;
}

type HeldArtifactId =
  | {
      readonly kind: "answer";
      readonly revision: ArtifactPageRevision;
      readonly answer: HeldIdAnswer;
      readonly refreshGeneration: number;
    }
  | {
      readonly kind: "announced-deletion";
      readonly revision: ArtifactPageRevision;
      readonly refreshGeneration: number;
    };

interface HeldArtifactReveal {
  readonly answer: NonNullable<EpicIndexReadResponse["reveal"]>;
  readonly revision: ArtifactPageRevision;
  readonly refreshGeneration: number;
}

export interface ArtifactPageCache {
  readonly revision: ArtifactPageRevision | null;
  readonly noticedRevision: ArtifactPageRevision | null;
  readonly levels: ReadonlyMap<string, HeldArtifactLevel>;
  readonly ids: ReadonlyMap<string, HeldArtifactId>;
  readonly reveal: HeldArtifactReveal | null;
  readonly received: number;
  /** The refresh is owed until each wanted part has a reply from this generation. */
  readonly refreshGeneration: number;
}

function sameReveal(
  a: ArtifactPageDemand["reveal"],
  b: ArtifactPageDemand["reveal"],
): boolean {
  return (
    a?.artifactId === b?.artifactId &&
    a?.sort.field === b?.sort.field &&
    a?.sort.direction === b?.sort.direction
  );
}

type ArtifactPageProtection = ReadonlyMap<
  string,
  readonly ArtifactPageWindow[]
>;

export function emptyArtifactPageCache(): ArtifactPageCache {
  return {
    revision: null,
    noticedRevision: null,
    levels: new Map(),
    ids: new Map(),
    reveal: null,
    received: 0,
    refreshGeneration: 0,
  };
}

export function coversRevision(
  candidate: ArtifactPageRevision,
  minimum: ArtifactPageRevision | null,
): boolean {
  return (
    minimum === null ||
    (candidate.published >= minimum.published &&
      candidate.edits >= minimum.edits)
  );
}

export function sameArtifactPageRevision(
  a: ArtifactPageRevision,
  b: ArtifactPageRevision | null,
): boolean {
  return b !== null && a.published === b.published && a.edits === b.edits;
}

export function joinArtifactPageRevisions(
  left: ArtifactPageRevision | null,
  right: ArtifactPageRevision,
): ArtifactPageRevision {
  if (left === null) return right;
  return {
    published: Math.max(left.published, right.published),
    edits: Math.max(left.edits, right.edits),
  };
}

function artifactPagePointKey(point: Point): string {
  return JSON.stringify(
    point.row === "artifact"
      ? [point.row, point.artifactId]
      : [point.row, point.path],
  );
}

function pointOffset(
  level: HeldArtifactLevel,
  point: Point,
): number | null | undefined {
  return level.points.get(artifactPagePointKey(point))?.offset;
}

function endOf(page: HeldArtifactPage): number {
  return page.offset + page.rows.length;
}

function slicePage(
  page: HeldArtifactPage,
  start: number,
  end: number,
): HeldArtifactPage {
  return {
    ...page,
    offset: start,
    rows: page.rows.slice(start - page.offset, end - page.offset),
  };
}

function pagesAfterRead(
  held: readonly HeldArtifactPage[],
  incoming: HeldArtifactPage,
  total: number,
): HeldArtifactPage[] {
  const next: HeldArtifactPage[] = [];
  const incomingEnd = endOf(incoming);
  for (const page of held) {
    const end = Math.min(endOf(page), total);
    if (end <= page.offset) continue;
    if (
      incoming.rows.length === 0 ||
      end <= incoming.offset ||
      page.offset >= incomingEnd
    ) {
      next.push(end === endOf(page) ? page : slicePage(page, page.offset, end));
      continue;
    }
    if (page.offset < incoming.offset)
      next.push(slicePage(page, page.offset, incoming.offset));
    if (incomingEnd < end) next.push(slicePage(page, incomingEnd, end));
  }
  if (incoming.rows.length > 0) next.push(incoming);
  return next.sort((a, b) => a.offset - b.offset);
}

function protectionFor(demand: ArtifactPageDemand): ArtifactPageProtection {
  const levels = new Map<string, ArtifactPageWindow[]>();
  for (const window of demand.windows) {
    const key = canonicalIndexLevelKey(window);
    const windows = levels.get(key);
    if (windows === undefined) levels.set(key, [window]);
    else windows.push(window);
  }
  return levels;
}

function protectsPage(
  page: HeldArtifactPage,
  windows: readonly ArtifactPageWindow[],
): boolean {
  return windows.some(
    ({ offset, limit }) =>
      limit > 0 && offset < endOf(page) && page.offset < offset + limit,
  );
}

function pageAnchors(
  page: HeldArtifactPage,
  windows: readonly ArtifactPageWindow[],
  level: HeldArtifactLevel,
): number[] {
  const offsets = new Set<number>();
  for (const window of windows) {
    for (const point of window.points ?? []) {
      const offset = pointOffset(level, point);
      if (
        offset !== null &&
        offset !== undefined &&
        page.offset <= offset &&
        offset < endOf(page)
      )
        offsets.add(offset);
    }
  }
  return [...offsets].sort((a, b) => a - b);
}

function retainedPoints(
  level: HeldArtifactLevel,
  pages: readonly HeldArtifactPage[],
  windows: readonly ArtifactPageWindow[],
): HeldArtifactLevel["points"] {
  if (level.points.size === 0) return level.points;
  const points = new Map<string, HeldArtifactPoint>();
  for (const window of windows) {
    for (const point of window.points ?? []) {
      const key = artifactPagePointKey(point);
      const held = level.points.get(key);
      if (held !== undefined) points.set(key, held);
    }
  }
  if (points.size === level.points.size) return level.points;

  for (const page of pages) {
    if (!sameArtifactPageRevision(page.revision, level.revision)) continue;
    for (const [index, row] of page.rows.entries()) {
      if (row === null) continue;
      const key = artifactPagePointKey(
        row.row === "artifact"
          ? { row: "artifact", artifactId: row.artifact.id }
          : { row: "folder", path: row.path },
      );
      const offset = page.offset + index;
      const held = level.points.get(key);
      if (held?.offset === offset) points.set(key, held);
    }
  }
  return points.size === level.points.size ? level.points : points;
}

interface CacheTrim {
  readonly levels: ReadonlyMap<string, HeldArtifactLevel>;
  readonly freedBytes: number;
}

interface TrimmablePage {
  readonly page: HeldArtifactPage;
  readonly anchors: readonly number[];
  readonly levelRecency: number;
}

function trimmablePages(
  levels: ReadonlyMap<string, HeldArtifactLevel>,
  protection: ArtifactPageProtection,
): TrimmablePage[] {
  const candidates: TrimmablePage[] = [];
  for (const [key, level] of levels) {
    const windows = protection.get(key);
    for (const page of level.pages) {
      if (windows !== undefined && protectsPage(page, windows)) continue;
      const anchors =
        windows === undefined ? [] : pageAnchors(page, windows, level);
      if (page.rows.length === anchors.length) continue;
      candidates.push({
        page,
        anchors,
        levelRecency:
          windows === undefined ? level.usedAt : Number.POSITIVE_INFINITY,
      });
    }
  }
  return candidates;
}

function evictions(
  candidates: TrimmablePage[],
  target: { readonly rows: number; readonly bytes: number },
) {
  const removed = new Map<HeldArtifactPage, readonly HeldArtifactPage[]>();
  let cachedRows = candidates.reduce(
    (rows, { page, anchors }) => rows + page.rows.length - anchors.length,
    0,
  );
  let freedBytes = 0;
  const fits = () => cachedRows <= target.rows && freedBytes >= target.bytes;
  if (fits()) return { removed, freedBytes };

  candidates.sort(
    (a, b) =>
      a.levelRecency - b.levelRecency || a.page.receivedAt - b.page.receivedAt,
  );
  for (const { page, anchors } of candidates) {
    const keep = anchors.map((offset) => slicePage(page, offset, offset + 1));
    if (target.bytes > 0 || anchors.length > 0) {
      const savings = estimatedHeapBytes(page) - estimatedHeapBytes(keep);
      if (savings <= 0) continue;
      freedBytes += savings;
    }
    removed.set(page, keep);
    cachedRows -= page.rows.length - anchors.length;
    if (fits()) break;
  }
  return { removed, freedBytes };
}

function boundPages(
  levels: ReadonlyMap<string, HeldArtifactLevel>,
  protection: ArtifactPageProtection,
  target: { readonly rows: number; readonly bytes: number },
): CacheTrim {
  const { removed, freedBytes } = evictions(
    trimmablePages(levels, protection),
    target,
  );
  const next = new Map(levels);
  for (const [key, level] of levels) {
    const windows = protection.get(key);
    const pagesChanged = level.pages.some((page) => removed.has(page));
    const pages = pagesChanged
      ? level.pages.flatMap((page) => removed.get(page) ?? [page])
      : level.pages;
    if (pages.length === 0 && windows === undefined) {
      next.delete(key);
      continue;
    }
    const points = retainedPoints(level, pages, windows ?? []);
    if (pagesChanged || points !== level.points)
      next.set(key, { ...level, pages, points });
  }
  return { levels: next, freedBytes };
}

export function shedArtifactPages(
  cache: ArtifactPageCache,
  demand: ArtifactPageDemand,
  rows: number,
  bytes: number,
): { readonly cache: ArtifactPageCache; readonly freedBytes: number } {
  const { levels, freedBytes } = boundPages(
    cache.levels,
    protectionFor(demand),
    { rows, bytes },
  );
  return { cache: freedBytes > 0 ? { ...cache, levels } : cache, freedBytes };
}

function retainIds(
  cache: ArtifactPageCache,
  demand: ArtifactPageDemand,
): Map<string, HeldArtifactId> {
  const ids = new Map<string, HeldArtifactId>();
  for (const id of demand.ids) {
    const held = cache.ids.get(id);
    if (held !== undefined) ids.set(id, held);
  }
  return ids;
}

export function releaseArtifactPageDemand(
  cache: ArtifactPageCache,
  previous: ArtifactPageDemand,
  next: ArtifactPageDemand,
  maxCachedRows: number,
): ArtifactPageCache {
  const protection = protectionFor(next);
  const levels = new Map(cache.levels);
  for (const key of protectionFor(previous).keys()) {
    if (protection.has(key)) continue;
    const level = levels.get(key);
    if (level !== undefined)
      levels.set(key, { ...level, usedAt: cache.received });
  }
  return {
    ...cache,
    levels: boundPages(levels, protection, { rows: maxCachedRows, bytes: 0 })
      .levels,
    ids: retainIds(cache, next),
    reveal: sameReveal(previous.reveal, next.reveal) ? cache.reveal : null,
  };
}

interface ArtifactPageReadOptions {
  readonly started: ArtifactPageDemand;
  readonly demand: ArtifactPageDemand;
  readonly maxCachedRows: number;
  readonly deleted: ReadonlySet<string>;
  readonly refreshGeneration: number;
}

function applyWantedPage(
  held: readonly HeldArtifactPage[],
  page: HeldArtifactPage,
  wanted: readonly ArtifactPageWindow[],
  total: number,
): readonly HeldArtifactPage[] {
  let pages = held;
  for (const { offset, limit } of wanted) {
    const start = Math.max(offset, page.offset);
    const end = Math.min(offset + limit, endOf(page));
    if (start < end) {
      const slice =
        start === page.offset && end === endOf(page)
          ? page
          : slicePage(page, start, end);
      pages = pagesAfterRead(pages, slice, total);
    }
  }
  return pages === held
    ? pagesAfterRead(held, { ...page, rows: [] }, total)
    : pages;
}

function levelsAfterRead(
  cache: ArtifactPageCache,
  protection: ArtifactPageProtection,
  response: EpicIndexReadResponse,
  { started, deleted, refreshGeneration }: ArtifactPageReadOptions,
): ReadonlyMap<string, HeldArtifactLevel> {
  let levels: Map<string, HeldArtifactLevel> | null = null;
  const revision = response.revision;
  const received = cache.received + 1;
  for (const [index, window] of started.windows.entries()) {
    const key = canonicalIndexLevelKey(window);
    const wanted = protection.get(key);
    if (wanted === undefined) continue;
    const held = (levels ?? cache.levels).get(key);
    const answer = response.windows[index];
    const points =
      held !== undefined && sameArtifactPageRevision(revision, held.revision)
        ? new Map(held.points)
        : new Map<string, HeldArtifactPoint>();
    const wantedPoints = new Set(
      wanted.flatMap(({ points }) => (points ?? []).map(artifactPagePointKey)),
    );
    for (const [pointIndex, point] of (window.points ?? []).entries()) {
      const pointKey = artifactPagePointKey(point);
      if (!wantedPoints.has(pointKey)) continue;
      const offset =
        point.row === "artifact" && deleted.has(point.artifactId)
          ? null
          : answer.points[pointIndex];
      points.set(pointKey, { offset, refreshGeneration });
    }
    const page: HeldArtifactPage = {
      offset: window.offset,
      rows: withoutDeletedRows(answer.rows, deleted),
      revision,
      receivedAt: received,
      refreshGeneration,
    };
    levels ??= new Map(cache.levels);
    levels.set(key, {
      total: answer.total,
      folderCount: answer.folderCount,
      revision,
      usedAt: received,
      refreshGeneration,
      points,
      pages: applyWantedPage(held?.pages ?? [], page, wanted, answer.total),
    });
  }

  return levels ?? cache.levels;
}

function idsAfterRead(
  cache: ArtifactPageCache,
  response: EpicIndexReadResponse,
  { demand, deleted, refreshGeneration }: ArtifactPageReadOptions,
): ReadonlyMap<string, HeldArtifactId> {
  const revision = response.revision;
  const wantedIds = new Set(demand.ids);
  const answers = response.ids.filter(({ artifactId }) =>
    wantedIds.has(artifactId),
  );
  if (answers.length === 0) return cache.ids;
  // Retain the reachable parents of each held row. One released by-ID answer
  // can then drop its branch even when a sibling from the same reply stays held.
  const ancestors: HeldArtifactAncestor[] = [];
  for (const [node, parent] of response.ancestors)
    ancestors.push({
      node,
      parent: parent === null ? null : ancestors[parent],
    });

  const ids = retainIds(cache, demand);
  for (const answer of answers) {
    if (deleted.has(answer.artifactId)) continue;
    const held = ids.get(answer.artifactId);
    // A missing row never disproves an explicit deletion.
    if (
      answer.result === "unknown" &&
      (held?.kind === "announced-deletion" ||
        (held?.kind === "answer" && held.answer.result === "deleted"))
    ) {
      ids.set(answer.artifactId, { ...held, revision, refreshGeneration });
      continue;
    }
    const retained: HeldIdAnswer =
      answer.result === "live"
        ? {
            ...answer,
            row: {
              ...answer.row,
              parent:
                answer.row.parent === null
                  ? null
                  : ancestors[answer.row.parent],
            },
          }
        : answer;
    ids.set(answer.artifactId, {
      kind: "answer",
      revision,
      answer: retained,
      refreshGeneration,
    });
  }
  return ids;
}

export function applyArtifactPageRead(
  cache: ArtifactPageCache,
  response: EpicIndexReadResponse,
  options: ArtifactPageReadOptions,
): ArtifactPageCache {
  const { started, demand, maxCachedRows, deleted, refreshGeneration } =
    options;
  const protection = protectionFor(demand);
  const levels = levelsAfterRead(cache, protection, response, options);
  const ids = idsAfterRead(cache, response, options);
  const reveal =
    response.reveal !== null &&
    !deleted.has(response.reveal.artifactId) &&
    sameReveal(started.reveal, demand.reveal)
      ? {
          answer: response.reveal,
          revision: response.revision,
          refreshGeneration,
        }
      : cache.reveal;
  if (levels === cache.levels && ids === cache.ids && reveal === cache.reveal)
    return cache;
  return {
    ...cache,
    levels: boundPages(levels, protection, {
      rows: maxCachedRows,
      bytes: 0,
    }).levels,
    ids,
    revision: response.revision,
    reveal,
    received: cache.received + 1,
  };
}

function withoutDeletedRows(
  held: readonly (EpicIndexLevelRow | null)[],
  deleted: ReadonlySet<string>,
): readonly (EpicIndexLevelRow | null)[] {
  if (deleted.size === 0) return held;
  let rows: (EpicIndexLevelRow | null)[] | null = null;
  for (const [index, row] of held.entries()) {
    if (row?.row !== "artifact" || !deleted.has(row.artifact.id)) continue;
    rows ??= [...held];
    rows[index] = null;
  }
  return rows ?? held;
}

function removeDeletionsFromLevels(
  levels: ArtifactPageCache["levels"],
  deleted: ReadonlySet<string>,
  published: number,
): ArtifactPageCache["levels"] {
  const keys = new Set(
    Array.from(deleted, (artifactId) =>
      artifactPagePointKey({ row: "artifact", artifactId }),
    ),
  );
  const changed = new Map(levels);
  for (const [key, level] of levels) {
    const pages = level.pages.map((page) => {
      if (page.revision.published >= published) return page;
      const rows = withoutDeletedRows(page.rows, deleted);
      if (rows === page.rows) return page;
      return { ...page, rows };
    });
    let points: Map<string, HeldArtifactPoint> | null = null;
    if (level.revision.published < published) {
      for (const [point, held] of level.points) {
        if (held.offset === null || !keys.has(point)) continue;
        points ??= new Map(level.points);
        points.set(point, { ...held, offset: null });
      }
    }
    if (
      points !== null ||
      pages.some((page, index) => page !== level.pages[index])
    )
      changed.set(key, { ...level, pages, points: points ?? level.points });
  }
  return changed;
}

export function applyArtifactPageNotice(
  cache: ArtifactPageCache,
  demand: ArtifactPageDemand,
  notice: EpicArtifactsChanged,
): ArtifactPageCache {
  let levels = cache.levels;
  let ids = cache.ids;
  let reveal = cache.reveal;
  if (notice.deletedIds.length > 0) {
    const deleted = new Set(notice.deletedIds);
    levels = removeDeletionsFromLevels(
      levels,
      deleted,
      notice.revision.published,
    );

    const updatedIds = new Map(ids);
    for (const id of demand.ids) {
      if (!deleted.has(id)) continue;
      const previous = ids.get(id);
      if (
        previous?.kind !== "answer" ||
        previous.answer.result !== "live" ||
        previous.revision.published >= notice.revision.published
      )
        continue;
      updatedIds.set(id, {
        kind: "announced-deletion",
        revision: notice.revision,
        refreshGeneration: previous.refreshGeneration,
      });
    }
    ids = updatedIds;
    if (
      reveal?.answer.result === "found" &&
      deleted.has(reveal.answer.artifactId) &&
      reveal.revision.published < notice.revision.published
    )
      reveal = null;
  }

  return {
    ...cache,
    levels,
    ids,
    reveal,
    noticedRevision: joinArtifactPageRevisions(
      cache.noticedRevision,
      notice.revision,
    ),
    refreshGeneration: cache.refreshGeneration + 1,
  };
}

/** A drawn page may stay on screen while an invalidated cache waits for a read. */
export function artifactPageWindowIsReusable(
  cache: ArtifactPageCache,
  window: ArtifactPageWindow,
): boolean {
  const level = cache.levels.get(canonicalIndexLevelKey(window));
  if (
    level === undefined ||
    level.refreshGeneration < cache.refreshGeneration ||
    !coversRevision(level.revision, cache.revision) ||
    !coversRevision(level.revision, cache.noticedRevision)
  )
    return false;
  if (
    (window.points ?? []).some(
      (point) =>
        level.points.get(artifactPagePointKey(point))?.refreshGeneration !==
        cache.refreshGeneration,
    )
  )
    return false;
  let next = window.offset;
  const end = Math.min(level.total, window.offset + window.limit);
  if (next >= end) return true;
  for (const page of level.pages) {
    const pageEnd = endOf(page);
    if (pageEnd <= next) continue;
    if (
      page.offset > next ||
      page.refreshGeneration < cache.refreshGeneration ||
      !coversRevision(page.revision, cache.revision) ||
      !coversRevision(page.revision, cache.noticedRevision)
    )
      return false;
    next = pageEnd;
    if (next >= end) return true;
  }
  return false;
}

export function artifactPageIdIsReusable(
  cache: ArtifactPageCache,
  id: string,
): boolean {
  const held = cache.ids.get(id);
  return (
    held !== undefined &&
    held.refreshGeneration >= cache.refreshGeneration &&
    coversRevision(held.revision, cache.revision) &&
    coversRevision(held.revision, cache.noticedRevision)
  );
}
export function artifactPageRevealIsReusable(
  cache: ArtifactPageCache,
): boolean {
  const { reveal } = cache;
  return (
    reveal !== null &&
    reveal.refreshGeneration >= cache.refreshGeneration &&
    coversRevision(reveal.revision, cache.revision) &&
    coversRevision(reveal.revision, cache.noticedRevision)
  );
}

/** A later reply must replace every older part that would still be visible. */
export function artifactPageReadIsCoherent(
  previous: ArtifactPageCache,
  next: ArtifactPageCache,
  demand: ArtifactPageDemand,
  revision: ArtifactPageRevision,
): boolean {
  for (const window of demand.windows) {
    const key = canonicalIndexLevelKey(window);
    const held = previous.levels.get(key);
    const level = next.levels.get(key);
    if (held === undefined || level === undefined) continue;
    if (!sameArtifactPageRevision(revision, level.revision)) return false;
    if (
      level.pages.some(
        (page) =>
          !sameArtifactPageRevision(revision, page.revision) &&
          protectsPage(page, [window]),
      )
    )
      return false;
    for (const point of window.points ?? []) {
      const pointKey = artifactPagePointKey(point);
      if (held.points.has(pointKey) && !level.points.has(pointKey))
        return false;
    }
  }
  for (const held of next.ids.values())
    if (
      held.kind === "answer" &&
      !sameArtifactPageRevision(revision, held.revision)
    )
      return false;
  return (
    next.reveal === null ||
    sameArtifactPageRevision(revision, next.reveal.revision)
  );
}
