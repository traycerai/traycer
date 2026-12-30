import { type EpicIndexArtifact } from "@traycer/protocol/host/epic/index-shapes";
import type { DrawnPinAnswer } from "./artifact-index-store";
import type { ArtifactIndexMemory } from "./artifact-index-memory";
import {
  estimatedArrayShellBytes,
  estimatedMapShellBytes,
  estimatedObjectShellBytes,
  estimatedHeapBytes,
} from "@/stores/replica-memory/retained-value-size";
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
  readonly rows: readonly EpicIndexLevelRow[];
}

interface HeldArtifactPoint {
  readonly row: EpicIndexLevelRow | null;
  readonly offset: number | null;
  readonly refreshGeneration: number;
}

export interface HeldArtifactLevel {
  readonly key: Pick<ArtifactPageWindow, "position" | "sort">;
  readonly total: number;
  readonly folderCount: number;
  readonly revision: ArtifactPageRevision;
  readonly usedAt: number;
  readonly refreshGeneration: number;
  readonly pages: readonly HeldArtifactPage[];
  readonly points: ReadonlyMap<string, HeldArtifactPoint>;
}

export type HeldArtifactId =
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
  readonly sort: NonNullable<ArtifactPageDemand["reveal"]>["sort"];
  readonly answer: NonNullable<EpicIndexReadResponse["reveal"]>;
  readonly revision: ArtifactPageRevision;
  readonly refreshGeneration: number;
}

/** Compare a durable receipt with an accepted page under the same authority. */
export function artifactPublicationCovers(
  published: number | null,
  committedSeq: number,
): boolean {
  return published !== null && published >= committedSeq;
}

// Keep provenance with immutable row payloads as pages are sliced or retained.
const artifactPublications = new WeakMap<EpicIndexArtifact, number>();

export function artifactCopyPublication(
  artifact: EpicIndexArtifact,
): number | null {
  return artifactPublications.get(artifact) ?? null;
}

function atPublication(
  artifact: EpicIndexArtifact,
  published: number,
): EpicIndexArtifact {
  const previous = artifactPublications.get(artifact);
  const copy =
    previous === undefined || previous === published
      ? artifact
      : { ...artifact };
  artifactPublications.set(copy, published);
  return copy;
}

function rowAtPublication(
  row: EpicIndexLevelRow,
  published: number,
): EpicIndexLevelRow {
  if (row.row !== "artifact") return row;
  const artifact = atPublication(row.artifact, published);
  return artifact === row.artifact ? row : { ...row, artifact };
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

export function sameReveal(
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

/** The released wire makes a point unique across the windows of one read. */
export function artifactPageWirePointKey(
  window: ArtifactPageWindow,
  point: Point,
): string {
  if (point.row === "artifact") return artifactPagePointKey(point);
  const owner =
    window.position.kind === "folder"
      ? window.position.parent
      : window.position;
  return JSON.stringify([point.row, owner, point.path]);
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
  let next: Map<string, HeldArtifactLevel> | null = null;
  for (const [key, level] of levels) {
    const windows = protection.get(key);
    const pagesChanged = level.pages.some((page) => removed.has(page));
    const pages = pagesChanged
      ? level.pages.flatMap((page) => removed.get(page) ?? [page])
      : level.pages;
    if (pages.length === 0 && windows === undefined) {
      (next ??= new Map(levels)).delete(key);
      continue;
    }
    const points = retainedPoints(level, pages, windows ?? []);
    if (pagesChanged || points !== level.points)
      (next ??= new Map(levels)).set(key, { ...level, pages, points });
  }
  return { levels: next ?? levels, freedBytes };
}

export function measureArtifactPages(
  cache: ArtifactPageCache,
  demand: ArtifactPageDemand,
  size: (value: object) => number,
): ArtifactIndexMemory {
  const protection = protectionFor(demand);
  let heapBytes =
    estimatedObjectShellBytes(8) + estimatedMapShellBytes(cache.levels.size);
  let cacheBytes = 0;
  for (const [key, level] of cache.levels) {
    heapBytes +=
      estimatedObjectShellBytes(7) +
      size(level.points) +
      estimatedArrayShellBytes(level.pages.length);
    const windows = protection.get(key);
    for (const page of level.pages) {
      const bytes = size(page);
      heapBytes += bytes;
      if (windows === undefined) cacheBytes += bytes;
      else if (!protectsPage(page, windows)) {
        const anchors = pageAnchors(page, windows, level);
        if (anchors.length === 0) cacheBytes += bytes;
        else if (anchors.length < page.rows.length) {
          const kept = anchors.map((offset) =>
            slicePage(page, offset, offset + 1),
          );
          cacheBytes += Math.max(0, bytes - estimatedHeapBytes(kept));
        }
      }
    }
  }
  const pinBytes =
    size(cache.ids) + (cache.reveal === null ? 0 : size(cache.reveal));
  return { heapBytes: heapBytes + pinBytes, cacheBytes, pinBytes };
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
  let released: Map<string, HeldArtifactLevel> | null = null;
  for (const key of protectionFor(previous).keys()) {
    if (protection.has(key)) continue;
    const level = cache.levels.get(key);
    if (level !== undefined)
      (released ??= new Map(cache.levels)).set(key, {
        ...level,
        usedAt: cache.received,
      });
  }
  const { levels } = boundPages(released ?? cache.levels, protection, {
    rows: maxCachedRows,
    bytes: 0,
  });
  const keptIds = retainIds(cache, next);
  const ids = keptIds.size === cache.ids.size ? cache.ids : keptIds;
  const reveal = sameReveal(previous.reveal, next.reveal) ? cache.reveal : null;
  if (levels === cache.levels && ids === cache.ids && reveal === cache.reveal)
    return cache;
  return { ...cache, levels, ids, reveal };
}

type DeletedRanks = ReadonlyMap<string, ReadonlyMap<string, number>>;

export type ArtifactPageReadDeletionRanks = Map<string, Map<string, number>>;

function placementKey(level: string, revision: ArtifactPageRevision): string {
  return JSON.stringify([level, revision.published, revision.edits]);
}

interface ArtifactPageReadOptions {
  readonly alreadyCompacted: DeletedRanks;
  readonly started: ArtifactPageDemand;
  readonly demand: ArtifactPageDemand;
  readonly maxCachedRows: number;
  readonly deleted: ReadonlySet<string>;
  readonly refreshGeneration: number;
  readonly idRefreshGeneration: number;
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

function expandedPointRow(
  held: HeldArtifactLevel | undefined,
  point: Point,
  key: string,
): EpicIndexLevelRow | null {
  const remembered = held?.points.get(key)?.row;
  if (remembered !== undefined && remembered !== null) return remembered;
  for (const page of held?.pages ?? []) {
    const match = page.rows.find((row) =>
      point.row === "artifact"
        ? row.row === "artifact" && row.artifact.id === point.artifactId
        : row.row === "folder" && row.path === point.path,
    );
    if (match !== undefined) return match;
  }
  return null;
}

function applyWantedPoints(
  input: {
    readonly held: HeldArtifactLevel | undefined;
    readonly request: ArtifactPageWindow;
    readonly answer: EpicIndexReadResponse["windows"][number];
    readonly deletionOffsets: readonly number[];
    readonly wanted: readonly ArtifactPageWindow[];
  },
  points: Map<string, HeldArtifactPoint>,
  { deleted, refreshGeneration }: ArtifactPageReadOptions,
): void {
  const { held, request, answer, deletionOffsets, wanted } = input;
  const wantedPoints = new Set(
    wanted.flatMap(({ points }) => (points ?? []).map(artifactPagePointKey)),
  );
  for (const [pointIndex, point] of (request.points ?? []).entries()) {
    const pointKey = artifactPagePointKey(point);
    if (!wantedPoints.has(pointKey)) continue;
    const served =
      point.row === "artifact" && deleted.has(point.artifactId)
        ? null
        : answer.points[pointIndex];
    const returned =
      served === null ? null : answer.rows[served - request.offset];
    const row =
      served === null
        ? null
        : (returned ?? expandedPointRow(held, point, pointKey));
    const offset =
      served === null ? null : shiftedOffset(served, deletionOffsets);
    points.set(pointKey, { offset, row, refreshGeneration });
  }
}

function shiftedOffset(offset: number, deleted: readonly number[]): number {
  let shift = 0;
  for (const rank of deleted) {
    if (rank >= offset) break;
    shift += 1;
  }
  return offset - shift;
}

function rememberRemovedRow(
  found: Map<string, number>,
  deleted: ReadonlySet<string>,
  row: EpicIndexLevelRow | null,
  offset: number,
): void {
  if (row?.row === "artifact" && deleted.has(row.artifact.id))
    found.set(row.artifact.id, offset);
}

function readDeletionOffsets(
  options: ArtifactPageReadOptions,
  response: EpicIndexReadResponse,
): DeletedRanks {
  const { deleted, started } = options;
  const positions = new Map<string, Map<string, number>>();
  if (deleted.size > 0) {
    started.windows.forEach((window, index) => {
      const key = canonicalIndexLevelKey(window);
      const found =
        positions.get(key) ??
        new Map(
          [
            ...(options.alreadyCompacted.get(
              placementKey(key, response.revision),
            ) ?? []),
          ].filter(([id]) => deleted.has(id)),
        );
      positions.set(key, found);
      const answer = response.windows[index];
      answer.rows.forEach((row, index) =>
        rememberRemovedRow(found, deleted, row, window.offset + index),
      );
      window.points?.forEach((point, index) => {
        const offset = answer.points[index];
        if (
          offset !== null &&
          point.row === "artifact" &&
          deleted.has(point.artifactId)
        )
          found.set(point.artifactId, offset);
      });
    });
  }
  return positions;
}

function levelsAfterRead(
  cache: ArtifactPageCache,
  protection: ArtifactPageProtection,
  response: EpicIndexReadResponse,
  options: ArtifactPageReadOptions,
): ReadonlyMap<string, HeldArtifactLevel> {
  const { started, deleted, refreshGeneration } = options;
  const deletions = readDeletionOffsets(options, response);
  const corrected = new Set<string>();
  let levels: Map<string, HeldArtifactLevel> | null = null;
  const revision = response.revision;
  const received = cache.received + 1;
  for (const [index, window] of started.windows.entries()) {
    const key = canonicalIndexLevelKey(window);
    const wanted = protection.get(key);
    if (wanted === undefined) continue;
    const held = (levels ?? cache.levels).get(key);
    const answer = response.windows[index];
    const ranks = deletions.get(key);
    const deletionOffsets = sortedRanks(ranks);
    const total = answer.total - deletionOffsets.length;
    const known = options.alreadyCompacted.get(placementKey(key, revision));
    const missing = corrected.has(key)
      ? new Map<string, number>()
      : newlyFoundRanks(ranks, known);
    const retained =
      held === undefined || missing.size === 0
        ? held
        : compactLevel(
            held,
            key,
            new Map([[placementKey(key, revision), missing]]),
            total,
          );
    corrected.add(key);
    const shiftedWanted = shiftWantedWindows(wanted, deletionOffsets);
    const points =
      retained !== undefined &&
      sameArtifactPageRevision(revision, retained.revision)
        ? new Map(retained.points)
        : new Map<string, HeldArtifactPoint>();
    const rows = answer.rows.map((row) =>
      rowAtPublication(row, revision.published),
    );
    applyWantedPoints(
      {
        held: retained,
        request: window,
        answer: { ...answer, rows },
        deletionOffsets,
        wanted,
      },
      points,
      options,
    );
    const page: HeldArtifactPage = {
      offset: shiftedOffset(window.offset, deletionOffsets),
      rows: withoutDeletedRows(rows, deleted),
      revision,
      receivedAt: received,
      refreshGeneration,
    };
    levels ??= new Map(cache.levels);
    levels.set(key, {
      key: { position: window.position, sort: window.sort },
      total,
      folderCount: answer.folderCount,
      revision,
      usedAt: received,
      refreshGeneration,
      points,
      pages: applyWantedPage(retained?.pages ?? [], page, shiftedWanted, total),
    });
  }

  return levels ?? cache.levels;
}

function idsAfterRead(
  cache: ArtifactPageCache,
  response: EpicIndexReadResponse,
  {
    demand,
    deleted,
    idRefreshGeneration: refreshGeneration,
  }: ArtifactPageReadOptions,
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
              artifact: atPublication(answer.row.artifact, revision.published),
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
  let reveal = cache.reveal;
  if (
    response.reveal !== null &&
    !deleted.has(response.reveal.artifactId) &&
    started.reveal !== undefined &&
    sameReveal(started.reveal, demand.reveal)
  ) {
    reveal = {
      answer: response.reveal,
      sort: started.reveal.sort,
      revision: response.revision,
      refreshGeneration,
    };
  } else if (
    reveal !== null &&
    !sameArtifactPageRevision(reveal.revision, response.revision)
  ) {
    reveal = null;
  }
  if (levels === cache.levels && ids === cache.ids && reveal === cache.reveal)
    return cache;
  return {
    ...cache,
    levels: boundPages(levels, protection, {
      rows: maxCachedRows,
      bytes: 0,
    }).levels,
    ids,
    revision:
      cache.revision !== null &&
      sameArtifactPageRevision(cache.revision, response.revision)
        ? cache.revision
        : response.revision,
    reveal,
    received: cache.received + 1,
  };
}

function withoutDeletedRows(
  held: readonly EpicIndexLevelRow[],
  deleted: ReadonlySet<string>,
): readonly EpicIndexLevelRow[] {
  if (
    !held.some((row) => row.row === "artifact" && deleted.has(row.artifact.id))
  )
    return held;
  return held.filter(
    (row) => row.row !== "artifact" || !deleted.has(row.artifact.id),
  );
}

function sortedRanks(ranks: ReadonlyMap<string, number> | undefined): number[] {
  return [...new Set(ranks?.values())].sort((a, b) => a - b);
}

function shiftWantedWindows(
  windows: readonly ArtifactPageWindow[],
  ranks: readonly number[],
): readonly ArtifactPageWindow[] {
  if (ranks.length === 0) return windows;
  return windows.map((window) => {
    const offset = shiftedOffset(window.offset, ranks);
    return {
      ...window,
      offset,
      limit: shiftedOffset(window.offset + window.limit, ranks) - offset,
    };
  });
}

function newlyFoundRanks(
  ranks: ReadonlyMap<string, number> | undefined,
  known: ReadonlyMap<string, number> | undefined,
): Map<string, number> {
  const newRanks = new Map<string, number>();
  const earlier = sortedRanks(known);
  for (const [id, rank] of ranks ?? []) {
    if (!known?.has(id)) newRanks.set(id, shiftedOffset(rank, earlier));
  }
  return newRanks;
}

function collectNoticeRanks(
  level: HeldArtifactLevel,
  canonical: string,
  deleted: ReadonlySet<string>,
  published: number,
): ArtifactPageReadDeletionRanks {
  const grouped = new Map<string, Map<string, number>>();
  function ranks(revision: ArtifactPageRevision): Map<string, number> {
    const key = placementKey(canonical, revision);
    const group = grouped.get(key) ?? new Map<string, number>();
    grouped.set(key, group);
    return group;
  }
  for (const page of level.pages) {
    if (page.revision.published >= published) continue;
    const found = ranks(page.revision);
    page.rows.forEach((row, index) =>
      rememberRemovedRow(found, deleted, row, page.offset + index),
    );
  }
  if (level.revision.published < published) {
    const found = ranks(level.revision);
    for (const id of deleted) {
      const point = level.points.get(
        artifactPagePointKey({ row: "artifact", artifactId: id }),
      );
      if (point?.offset !== undefined && point.offset !== null)
        found.set(id, point.offset);
    }
  }
  for (const [key, group] of grouped) {
    if (group.size === 0) grouped.delete(key);
  }
  return grouped;
}

function recordCompaction(
  target: ArtifactPageReadDeletionRanks,
  groups: DeletedRanks,
): void {
  for (const [key, ranks] of groups) {
    const known = target.get(key) ?? new Map<string, number>();
    const previous = sortedRanks(known);
    for (const [id, rank] of ranks) {
      if (known.has(id)) continue;
      let original = rank;
      for (const offset of previous) {
        if (offset > original) break;
        original += 1;
      }
      known.set(id, original);
    }
    target.set(key, known);
  }
}

function compactPoints(
  points: HeldArtifactLevel["points"],
  ranks: ReadonlyMap<string, number>,
): HeldArtifactLevel["points"] {
  const offsets = sortedRanks(ranks);
  const removed = new Set(
    [...ranks.keys()].map((id) =>
      artifactPagePointKey({ row: "artifact", artifactId: id }),
    ),
  );
  return new Map(
    [...points].map(([key, point]) => {
      if (point.offset === null) return [key, point];
      if (removed.has(key)) return [key, { ...point, offset: null, row: null }];
      return [key, { ...point, offset: shiftedOffset(point.offset, offsets) }];
    }),
  );
}

function compactLevel(
  level: HeldArtifactLevel,
  canonical: string,
  groups: DeletedRanks,
  total: number,
): HeldArtifactLevel {
  const pages = level.pages
    .flatMap((page) => {
      const ranks = groups.get(placementKey(canonical, page.revision));
      if (ranks === undefined) return [page];
      const rows = withoutDeletedRows(page.rows, new Set(ranks.keys()));
      if (rows.length === 0) return [];
      return [
        {
          ...page,
          offset: shiftedOffset(page.offset, sortedRanks(ranks)),
          rows,
        },
      ];
    })
    .sort((a, b) => a.offset - b.offset);
  let compaction: readonly HeldArtifactPage[] = pages;
  if (
    pages.some(
      (page, index) => index > 0 && endOf(pages[index - 1]) > page.offset,
    )
  ) {
    const oldestFirst = [...pages].sort(
      (a, b) =>
        a.revision.published - b.revision.published ||
        a.revision.edits - b.revision.edits ||
        a.receivedAt - b.receivedAt,
    );
    compaction = oldestFirst.reduce<readonly HeldArtifactPage[]>(
      (held, page) => pagesAfterRead(held, page, total),
      [],
    );
  }
  const ranks = groups.get(placementKey(canonical, level.revision));
  return {
    ...level,
    total,
    pages: compaction,
    points:
      ranks === undefined ? level.points : compactPoints(level.points, ranks),
  };
}

function removeDeletionsFromLevels(
  levels: ArtifactPageCache["levels"],
  deleted: ReadonlySet<string>,
  published: number,
  remembered: ArtifactPageReadDeletionRanks | undefined,
): ArtifactPageCache["levels"] {
  let changed: Map<string, HeldArtifactLevel> | null = null;
  for (const [key, level] of levels) {
    const groups = collectNoticeRanks(level, key, deleted, published);
    if (groups.size === 0) continue;
    if (remembered !== undefined) recordCompaction(remembered, groups);
    const group = groups.get(placementKey(key, level.revision));
    const total = Math.max(0, level.total - sortedRanks(group).length);
    (changed ??= new Map(levels)).set(
      key,
      compactLevel(level, key, groups, total),
    );
  }
  return changed ?? levels;
}

export function applyArtifactPageNotice(
  cache: ArtifactPageCache,
  demand: ArtifactPageDemand,
  notice: EpicArtifactsChanged,
  remembered: ArtifactPageReadDeletionRanks | undefined,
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
      remembered,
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

function reusableLevel(
  cache: ArtifactPageCache,
  window: ArtifactPageWindow,
): HeldArtifactLevel | undefined {
  const level = cache.levels.get(canonicalIndexLevelKey(window));
  return level !== undefined &&
    level.refreshGeneration >= cache.refreshGeneration &&
    coversRevision(level.revision, cache.revision) &&
    coversRevision(level.revision, cache.noticedRevision)
    ? level
    : undefined;
}

export function artifactPagePointIsReusable(
  cache: ArtifactPageCache,
  window: ArtifactPageWindow,
  point: Point,
): boolean {
  return (
    reusableLevel(cache, window)?.points.get(artifactPagePointKey(point))
      ?.refreshGeneration === cache.refreshGeneration
  );
}

/** A drawn page may stay on screen while an invalidated cache waits for a read. */
export function artifactPageWindowIsReusable(
  cache: ArtifactPageCache,
  window: ArtifactPageWindow,
): boolean {
  const level = reusableLevel(cache, window);
  if (level === undefined) return false;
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

/** A held window copy, with its own standing for write evidence. */
export interface ArtifactPageRowSighting {
  readonly artifact: EpicIndexArtifact;
  readonly childCount: number;
  readonly revision: ArtifactPageRevision;
  readonly current: boolean;
}

function isCurrentPage(
  cache: ArtifactPageCache,
  page: HeldArtifactPage,
): boolean {
  return (
    page.refreshGeneration >= cache.refreshGeneration &&
    coversRevision(page.revision, cache.revision) &&
    coversRevision(page.revision, cache.noticedRevision)
  );
}

export function* drawablePageArtifacts(
  cache: ArtifactPageCache,
): Iterable<EpicIndexArtifact> {
  for (const level of cache.levels.values()) {
    for (const page of level.pages)
      for (const row of page.rows)
        if (row.row === "artifact") yield row.artifact;
    for (const { row } of level.points.values())
      if (row?.row === "artifact") yield row.artifact;
  }
  for (const pin of cache.ids.values())
    if (pin.kind === "answer" && pin.answer.result === "live")
      yield pin.answer.row.artifact;
}

export function oldestArtifactCopy(
  cache: ArtifactPageCache,
  artifactId: string,
): number | null {
  let oldest: number | null = null;
  for (const artifact of drawablePageArtifacts(cache)) {
    if (artifact.id !== artifactId) continue;
    const seq = artifactCopyPublication(artifact);
    if (seq !== null && (oldest === null || seq < oldest)) oldest = seq;
  }
  return oldest;
}

/** A destination can still draw before a receipt even if another read has covered it. */
export function artifactDestinationLags(
  cache: ArtifactPageCache,
  parentId: string | null,
  committedSeq: number,
  folderPath: string,
): boolean {
  for (const level of cache.levels.values()) {
    const position = level.key.position;
    if (position.kind === "folder" && position.path !== folderPath) continue;
    const parent = position.kind === "folder" ? position.parent : position;
    const destination =
      parent.kind === "root"
        ? parentId === null
        : parent.artifactId === parentId;
    if (destination && level.revision.published < committedSeq) return true;
  }
  return false;
}

function cachedFolderCount(
  level: HeldArtifactLevel,
  path: string,
): number | null {
  let next = 0;
  for (const page of level.pages) {
    if (
      page.revision.published !== level.revision.published ||
      page.revision.edits !== level.revision.edits ||
      page.refreshGeneration !== level.refreshGeneration ||
      page.offset >= level.folderCount
    )
      continue;
    for (const row of page.rows) {
      if (row.row !== "folder") break;
      if (row.path === path) return row.childCount;
    }
    if (page.offset === next) next = Math.min(level.folderCount, endOf(page));
  }
  return next === level.folderCount ? 0 : null;
}

function listsFoldersOf(
  level: HeldArtifactLevel,
  parentId: string,
  directory: string,
): boolean {
  const { position } = level.key;
  if (directory === "")
    return position.kind === "artifact" && position.artifactId === parentId;
  return (
    position.kind === "folder" &&
    position.parent.kind === "artifact" &&
    position.parent.artifactId === parentId &&
    position.path === directory
  );
}

/**
 * A folder row's count at the publication of a parent's copy. Absence is
 * known only when that publication states all the leading folder rows or the
 * parent itself counts zero children.
 */
export function artifactPageFolderCount(
  cache: ArtifactPageCache,
  parentId: string,
  path: string,
  publication: number,
): number | null {
  const slash = path.lastIndexOf("/");
  const directory = slash === -1 ? "" : path.slice(0, slash);
  for (const level of cache.levels.values()) {
    if (
      level.revision.published !== publication ||
      !listsFoldersOf(level, parentId, directory)
    )
      continue;
    const count = cachedFolderCount(level, path);
    if (count !== null) return count;
  }
  if (slash !== -1) return null;
  const pin = cache.ids.get(parentId);
  if (
    pin?.kind === "answer" &&
    pin.revision.published === publication &&
    pin.answer.result === "live" &&
    pin.answer.row.childCount === 0
  )
    return 0;
  return artifactPageRowSightings(cache, parentId).some(
    (row) => row.revision.published === publication && row.childCount === 0,
  )
    ? 0
    : null;
}

export function* confirmedPageArtifacts(
  cache: ArtifactPageCache,
): Iterable<EpicIndexArtifact> {
  for (const level of cache.levels.values()) {
    for (const page of level.pages) {
      if (!isCurrentPage(cache, page)) continue;
      for (const [index, row] of page.rows.entries()) {
        if (page.offset + index >= level.total) break;
        if (row.row === "artifact") yield row.artifact;
      }
    }
  }
}

export function artifactPageRowSightings(
  cache: ArtifactPageCache,
  artifactId: string,
): readonly ArtifactPageRowSighting[] {
  const sightings: ArtifactPageRowSighting[] = [];
  for (const level of cache.levels.values()) {
    for (const page of level.pages) {
      const row = page.rows.find(
        (row, offset) =>
          page.offset + offset < level.total &&
          row.row === "artifact" &&
          row.artifact.id === artifactId,
      );
      if (row?.row !== "artifact") continue;
      sightings.push({
        artifact: row.artifact,
        childCount: row.childCount,
        revision: page.revision,
        current: isCurrentPage(cache, page),
      });
    }
  }
  return sightings;
}

/** Rebuild the chain only for an ID a reader holds. The cache keeps shared nodes. */
export function artifactPagePinAnswer(entry: HeldArtifactId): DrawnPinAnswer {
  if (entry.kind === "announced-deletion")
    return { state: "deleted", marker: null };
  const { answer } = entry;
  if (answer.result === "deleted")
    return { state: "deleted", marker: answer.marker };
  if (answer.result === "unknown") return { state: "unknownId" };
  const { artifact, childCount, parent, refs } = answer.row;
  const ancestors: EpicIndexAncestor[] = [];
  for (let node = parent; node !== null; node = node.parent)
    ancestors.push(node.node);
  return {
    state: "live",
    row: { artifact, childCount, ancestors: ancestors.reverse() },
    content:
      refs === null ? { coverage: "unavailable" } : { coverage: "local", refs },
  };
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

function pointsHaveCurrentPlacements(
  previous: HeldArtifactLevel,
  next: HeldArtifactLevel,
  window: ArtifactPageWindow,
  answeredPoints: ReadonlyMap<string, string>,
): boolean {
  const key = canonicalIndexLevelKey(window);
  for (const point of window.points ?? []) {
    const pointKey = artifactPagePointKey(point);
    if (!previous.points.has(pointKey) || next.points.has(pointKey)) continue;
    // This point was asked under a different sort in the same read.
    // Its other placement needs a separate request on the released wire.
    const answeredLevel = answeredPoints.get(
      artifactPageWirePointKey(window, point),
    );
    if (answeredLevel === undefined || answeredLevel === key) return false;
  }
  return true;
}

/** A later reply must replace every older part that would still be visible. */
export function artifactPageReadIsCoherent(
  previous: ArtifactPageCache,
  next: ArtifactPageCache,
  demand: ArtifactPageDemand,
  answer: {
    readonly revision: ArtifactPageRevision;
    readonly windows: readonly ArtifactPageWindow[];
    readonly idBatchSize: number;
  },
): boolean {
  const { revision } = answer;
  const answeredPoints = new Map<string, string>();
  for (const window of answer.windows) {
    const level = canonicalIndexLevelKey(window);
    for (const point of window.points ?? [])
      answeredPoints.set(artifactPageWirePointKey(window, point), level);
  }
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
    if (!pointsHaveCurrentPlacements(held, level, window, answeredPoints))
      return false;
  }
  // A task can hold more ids than one answer fits. Proof for the remaining
  // ids is withdrawn by their revision until the following batches arrive.
  if (demand.ids.length <= answer.idBatchSize) {
    for (const held of next.ids.values())
      if (
        held.kind === "answer" &&
        !sameArtifactPageRevision(revision, held.revision)
      )
        return false;
  }
  return (
    next.reveal === null ||
    sameArtifactPageRevision(revision, next.reveal.revision)
  );
}
