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
  /** A null slot is a named deletion pending the next authoritative layout. */
  readonly rows: readonly (EpicIndexLevelRow | null)[];
}

interface HeldArtifactLevel {
  readonly total: number;
  readonly folderCount: number;
  readonly revision: ArtifactPageRevision;
  readonly usedAt: number;
  readonly receivedAt: number;
  readonly pages: readonly HeldArtifactPage[];
  readonly points: ReadonlyMap<string, number | null>;
}

type HeldArtifactId =
  | {
      readonly kind: "answer";
      readonly revision: ArtifactPageRevision;
      readonly answer: HeldIdAnswer;
      readonly receivedAt: number;
    }
  | {
      readonly kind: "announced-deletion";
      readonly revision: ArtifactPageRevision;
    };

interface HeldArtifactReveal {
  readonly answer: NonNullable<EpicIndexReadResponse["reveal"]>;
  readonly revision: ArtifactPageRevision;
}

export interface ArtifactPageCache {
  readonly revision: ArtifactPageRevision | null;
  readonly noticedRevision: ArtifactPageRevision | null;
  readonly levels: ReadonlyMap<string, HeldArtifactLevel>;
  readonly ids: ReadonlyMap<string, HeldArtifactId>;
  readonly reveal: HeldArtifactReveal | null;
  readonly received: number;
  /** Pages dating from before an overflow can remain painted during refresh. */
  readonly firstReusableRead: number;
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
    firstReusableRead: 0,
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
  return level.points.get(artifactPagePointKey(point));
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

function boundPages(
  levels: ReadonlyMap<string, HeldArtifactLevel>,
  protection: ArtifactPageProtection,
  maxCachedRows: number,
): ReadonlyMap<string, HeldArtifactLevel> {
  const candidates: {
    key: string;
    page: HeldArtifactPage;
    anchors: readonly number[];
    levelRecency: number;
  }[] = [];
  let cachedRows = 0;
  for (const [key, level] of levels) {
    const windows = protection.get(key);
    for (const page of level.pages) {
      if (windows !== undefined && protectsPage(page, windows)) continue;
      const anchors =
        windows === undefined ? [] : pageAnchors(page, windows, level);
      const evictable = page.rows.length - anchors.length;
      if (evictable === 0) continue;
      cachedRows += evictable;
      candidates.push({
        key,
        page,
        anchors,
        levelRecency:
          windows === undefined ? level.usedAt : Number.POSITIVE_INFINITY,
      });
    }
  }

  const removed = new Map<HeldArtifactPage, readonly number[]>();
  if (cachedRows > maxCachedRows) {
    candidates.sort(
      (a, b) =>
        a.levelRecency - b.levelRecency ||
        a.page.receivedAt - b.page.receivedAt,
    );
    for (const { page, anchors } of candidates) {
      removed.set(page, anchors);
      cachedRows -= page.rows.length - anchors.length;
      if (cachedRows <= maxCachedRows) break;
    }
  }

  const next = new Map(levels);
  for (const [key, level] of levels) {
    const pages = level.pages.flatMap((page) => {
      const anchors = removed.get(page);
      return anchors === undefined
        ? [page]
        : anchors.map((offset) => slicePage(page, offset, offset + 1));
    });
    if (pages.length === 0 && !protection.has(key)) next.delete(key);
    else if (level.pages.some((page) => removed.has(page)))
      next.set(key, { ...level, pages });
  }
  return next;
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
    levels: boundPages(levels, protection, maxCachedRows),
    ids: retainIds(cache, next),
    reveal: sameReveal(previous.reveal, next.reveal) ? cache.reveal : null,
  };
}

function levelsAfterRead(
  cache: ArtifactPageCache,
  windows: readonly ArtifactPageWindow[],
  response: EpicIndexReadResponse,
): Map<string, HeldArtifactLevel> {
  const levels = new Map(cache.levels);
  const revision = response.revision;
  const received = cache.received + 1;
  for (const [index, window] of windows.entries()) {
    const key = canonicalIndexLevelKey(window);
    const held = levels.get(key);
    const answer = response.windows[index];
    const sameRevision =
      held?.revision.published === revision.published &&
      held.revision.edits === revision.edits;
    const points = sameRevision
      ? new Map(held.points)
      : new Map<string, number | null>();
    for (const [pointIndex, point] of (window.points ?? []).entries())
      points.set(artifactPagePointKey(point), answer.points[pointIndex]);
    const page: HeldArtifactPage = {
      offset: window.offset,
      rows: answer.rows,
      revision,
      receivedAt: received,
    };
    levels.set(key, {
      total: answer.total,
      folderCount: answer.folderCount,
      revision,
      usedAt: received,
      receivedAt: received,
      points,
      pages: pagesAfterRead(held?.pages ?? [], page, answer.total),
    });
  }

  return levels;
}

function idsAfterRead(
  cache: ArtifactPageCache,
  demand: ArtifactPageDemand,
  response: EpicIndexReadResponse,
): Map<string, HeldArtifactId> {
  const revision = response.revision;
  const received = cache.received + 1;
  // Retain the reachable parents of each held row. One released by-ID answer
  // can then drop its branch even when a sibling from the same reply stays held.
  const ancestors: HeldArtifactAncestor[] = [];
  for (const [node, parent] of response.ancestors)
    ancestors.push({
      node,
      parent: parent === null ? null : ancestors[parent],
    });

  const ids = retainIds(cache, demand);
  const wantedIds = new Set(demand.ids);
  for (const answer of response.ids) {
    if (!wantedIds.has(answer.artifactId)) continue;
    const held = ids.get(answer.artifactId);
    // A missing row never disproves an explicit deletion.
    if (
      answer.result === "unknown" &&
      (held?.kind === "announced-deletion" ||
        (held?.kind === "answer" && held.answer.result === "deleted"))
    )
      continue;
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
      receivedAt: received,
    });
  }
  return ids;
}

export function applyArtifactPageRead(
  cache: ArtifactPageCache,
  response: EpicIndexReadResponse,
  options: {
    readonly started: ArtifactPageDemand;
    readonly demand: ArtifactPageDemand;
    readonly maxCachedRows: number;
  },
): ArtifactPageCache {
  const { started, demand, maxCachedRows } = options;
  const levels = levelsAfterRead(cache, started.windows, response);
  const reveal =
    response.reveal !== null && sameReveal(started.reveal, demand.reveal)
      ? { answer: response.reveal, revision: response.revision }
      : cache.reveal;
  return {
    ...cache,
    levels: boundPages(levels, protectionFor(demand), maxCachedRows),
    ids: idsAfterRead(cache, demand, response),
    revision: response.revision,
    reveal,
    received: cache.received + 1,
  };
}

function withoutNamedDeletions(
  page: HeldArtifactPage,
  deleted: ReadonlySet<string>,
  publication: number,
): HeldArtifactPage {
  if (page.revision.published >= publication) return page;
  let rows: (EpicIndexLevelRow | null)[] | null = null;
  for (const [index, row] of page.rows.entries()) {
    if (row?.row !== "artifact" || !deleted.has(row.artifact.id)) continue;
    rows ??= [...page.rows];
    rows[index] = null;
  }
  return rows === null ? page : { ...page, rows };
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
    const updatedLevels = new Map(levels);
    for (const [key, level] of levels) {
      const pages = level.pages.map((page) =>
        withoutNamedDeletions(page, deleted, notice.revision.published),
      );
      if (pages.some((page, index) => page !== level.pages[index]))
        updatedLevels.set(key, { ...level, pages });
    }
    levels = updatedLevels;

    const updatedIds = new Map(ids);
    for (const id of demand.ids) {
      if (!deleted.has(id)) continue;
      const previous = ids.get(id);
      if (
        previous !== undefined &&
        previous.revision.published >= notice.revision.published
      )
        continue;
      updatedIds.set(id, {
        kind: "announced-deletion",
        revision: notice.revision,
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
    firstReusableRead: notice.deletionsOverflowed
      ? cache.received + 1
      : cache.firstReusableRead,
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
    level.receivedAt < cache.firstReusableRead ||
    !coversRevision(level.revision, cache.revision) ||
    !coversRevision(level.revision, cache.noticedRevision)
  )
    return false;
  if (
    (window.points ?? []).some(
      (point) => pointOffset(level, point) === undefined,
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
      page.receivedAt < cache.firstReusableRead ||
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
    held?.kind === "answer" &&
    held.receivedAt >= cache.firstReusableRead &&
    coversRevision(held.revision, cache.revision) &&
    coversRevision(held.revision, cache.noticedRevision)
  );
}
