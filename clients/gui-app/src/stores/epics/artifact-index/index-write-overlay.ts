/**
 * This device's artifact writes in flight on the index lane, drawn over what
 * the lane serves. A rename or a status change patches the row where it is
 * drawn; a reparent moves the row between loaded levels. Creates are drawn by
 * the tree's own pending rows, and a checked delete by the lane's next read.
 *
 * Display only. A selection, an export, a write's adoption proof and every
 * authority check (a tab's liveness, a body's writer) read the lane's own rows
 * and pins.
 *
 * Each write is judged against each source on its own, by the chain rule of
 * the metadata overlay (`resolvePendingField`): a pin and a level row that
 * hold the same artifact can disagree while one of them has not been read
 * again, and each shows the write until it has. A row draws only the writes
 * made on the artifact it shows: another artifact once under the same id
 * draws none of them.
 */
import {
  artifactCopyPublication,
  artifactPublicationCovers,
} from "./artifact-page-cache";
import { compareEpicIndexArtifacts } from "@traycer/protocol/host/epic/index-order";
import type {
  EpicIndexArtifact,
  EpicIndexLevelRow,
  EpicIndexPinnedRow,
  EpicIndexPosition,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { TicketStatus } from "@traycer/protocol/common/registry";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  EMPTY_PENDING_OVERLAY,
  mutationNodeId,
  resolvePendingField,
  type PendingFieldWrites,
  type PendingMetadataMutation,
  type PendingMetadataOverlay,
} from "@/stores/epics/open-epic/pending-metadata-overlay";
import {
  indexLevelRowAt,
  isHeldRangeCurrent,
  type IndexLevel,
  type IndexLevelRowAt,
} from "./artifact-index-store";

/** The writes a reader draws: rename, status and reparent, on the lane. */
export interface IndexWrites extends PendingFieldWrites {
  /** Each write's target and the value it was stamped against, in stamp order. */
  readonly overlay: PendingMetadataOverlay;
  readonly awaitingPublication: ReadonlyMap<string, number>;
  readonly deletedIds: ReadonlyMap<string, number>;
  readonly deletedFrom: ReadonlyMap<string, HeldDelete>;
  readonly movePaths: ReadonlyMap<string, string | null>;
  readonly folderChildChanges: readonly FolderChildChange[];
  readonly created: ReadonlyMap<string, HeldCreate>;

  /**
   * The artifact each write was made on, by write: a write is drawn only on
   * a row of that artifact, never on another under the same id.
   */
  readonly identities: ReadonlyMap<string, LaneArtifactIdentity>;
  /**
   * The live pinned row of each artifact a move in flight names: what a
   * level the move brings it into draws, and whether the move shows yet.
   */
  readonly pinnedRows: ReadonlyMap<string, EpicIndexPinnedRow>;
  /**
   * How far each parent's `childCount` moves for the moves in flight that no
   * source shows yet: no answer, a pin and no current level showing the
   * artifact under its new parent. Once one does, the lane's counts stand.
   */
  readonly childDeltas: ReadonlyMap<string, number>;
}

export interface HeldCreate {
  readonly title: string;
  readonly parentId: string | null;
  readonly committedSeq: number;
}

export interface HeldDelete {
  readonly parentId: string | null;
  readonly relativePath: string | null | undefined;
  readonly committedSeq: number;
}

/**
 * Changes inside a plain folder affect its parent's row count only when the
 * folder becomes empty or gains its first child at the copy's publication.
 */
export type FolderChildChange = readonly [
  parentId: string,
  folder: string,
  before: number,
  publication: number,
  committedSeq: number | null,
  delta: -1 | 1,
];

export function plainFolderPath(relativePath: string | null): string {
  return relativePath?.split("/").slice(0, -1).join("/") ?? "";
}

export const NO_INDEX_WRITES: IndexWrites = {
  overlay: EMPTY_PENDING_OVERLAY,
  awaitingPublication: new Map(),
  deletedIds: new Map(),
  deletedFrom: new Map(),
  movePaths: new Map(),
  folderChildChanges: [],
  created: new Map(),
  confirmed: new Map(),
  identities: new Map(),
  pinnedRows: new Map(),
  childDeltas: new Map(),
};

/** Offsets of a level, end exclusive. */
export interface IndexLevelSpan {
  readonly start: number;
  readonly end: number;
}

export interface DrawnLoadedRow {
  readonly offset: number;
  readonly at: IndexLevelRowAt;
}

/**
 * A held level as a reader draws it. Its offsets are drawn offsets: a row a
 * move takes away is not drawn, and one it brings is. `levelWindow` and
 * `drawnOffset` convert to and from the lane's own offsets.
 */
export interface DrawnIndexLevel {
  /** The level's total as drawn, `null` until the lane states one. */
  readonly total: number | null;
  readonly folders: number | null;
  readonly confirmed: boolean;
  /** The row drawn at a drawn offset, `null` where nothing loaded is drawn. */
  rowAt(offset: number): IndexLevelRowAt | null;
  /** The loaded rows drawn, ascending by drawn offset. */
  loadedRows(): readonly DrawnLoadedRow[];
  /** The lane offsets a window of drawn offsets needs read, `null` if none. */
  levelWindow(drawn: IndexLevelSpan): IndexLevelSpan | null;
  /** The lane's offset drawn at a drawn offset, `null` where a move brings the row. */
  levelOffset(drawnOffset: number): number | null;
  /** Where the lane's offset is drawn, `null` where that row is not drawn. */
  drawnOffset(levelOffset: number): number | null;
}

function asTicketStatus(value: unknown): TicketStatus | null {
  return value === 0 || value === 1 || value === 2 || value === 3
    ? value
    : null;
}

/** The writes `artifact` draws: those of its id made on it. */
function writesOn(
  artifact: EpicIndexArtifact,
  writes: IndexWrites,
  publication: number | null,
): PendingFieldWrites {
  const drawsOn = ([requestId, mutation]: [
    string,
    PendingMetadataMutation,
  ]): boolean => {
    if (mutationNodeId(mutation) !== artifact.id) return true;
    const sequence = writes.awaitingPublication.get(requestId);
    const identity = writes.identities.get(requestId);
    return (
      (sequence === undefined ||
        !artifactPublicationCovers(publication, sequence)) &&
      identity !== undefined &&
      identity.kind === artifact.kind &&
      identity.createdAt === artifact.createdAt
    );
  };
  // Run for every drawn row: a new overlay only where a write is left out.
  for (const entry of writes.overlay) {
    if (!drawsOn(entry)) {
      return {
        overlay: new Map([...writes.overlay].filter(drawsOn)),
        confirmed: writes.confirmed,
        awaitingPublication: writes.awaitingPublication,
      };
    }
  }
  return writes;
}

/** `artifact` with the title, status and parent the writes draw for it. */
export function drawnIndexArtifact(
  artifact: EpicIndexArtifact,
  writes: IndexWrites,
): EpicIndexArtifact {
  if (writes.overlay.size === 0) return artifact;
  return artifactAfterWrites(
    artifact,
    writesOn(artifact, writes, artifactCopyPublication(artifact)),
  );
}

function artifactAfterWrites(
  artifact: EpicIndexArtifact,
  drawsOn: PendingFieldWrites,
): EpicIndexArtifact {
  let drawn = artifact;
  const title = resolvePendingField(
    drawsOn,
    "rename",
    artifact.id,
    artifact.title,
  );
  if (title.changed && typeof title.value === "string") {
    drawn = { ...drawn, title: title.value };
  }
  const parent = resolvePendingField(
    drawsOn,
    "reparent",
    artifact.id,
    artifact.parentId,
  );
  if (
    parent.changed &&
    (parent.value === null || typeof parent.value === "string")
  ) {
    drawn = { ...drawn, parentId: parent.value };
  }
  if (drawn.kind === "ticket" || drawn.kind === "story") {
    const resolved = resolvePendingField(
      drawsOn,
      "status",
      artifact.id,
      drawn.status,
    );
    const status = resolved.changed ? asTicketStatus(resolved.value) : null;
    if (status !== null) drawn = { ...drawn, status };
  }
  return drawn;
}

/**
 * The position a row with this parent and `relativePath` is listed at: the
 * plain folder its path's directory names under the parent, or the parent.
 */
function listedPosition(
  parentId: string | null,
  relativePath: string | null,
): EpicIndexPosition {
  const parent =
    parentId === null
      ? ({ kind: "root" } as const)
      : ({ kind: "artifact", artifactId: parentId } as const);
  const folder = plainFolderPath(relativePath);
  return folder === "" ? parent : { kind: "folder", parent, path: folder };
}

/** The level the lane lists a pinned artifact in, as its pin answers it. */
export function pinnedPosition(pinned: EpicIndexPinnedRow): EpicIndexPosition {
  return listedPosition(pinned.artifact.parentId, pinned.artifact.relativePath);
}

function samePosition(a: EpicIndexPosition, b: EpicIndexPosition): boolean {
  switch (a.kind) {
    case "root":
      return b.kind === "root";
    case "artifact":
      return b.kind === "artifact" && b.artifactId === a.artifactId;
    case "folder":
      return (
        b.kind === "folder" &&
        b.path === a.path &&
        (a.parent.kind === "root"
          ? b.parent.kind === "root"
          : b.parent.kind === "artifact" &&
            b.parent.artifactId === a.parent.artifactId)
      );
  }
}

/** Whether a reparent of `artifactId` still unanswered targets `parentId`. */
function isUnansweredTarget(
  overlay: PendingMetadataOverlay,
  artifactId: string,
  parentId: string | null,
): boolean {
  for (const mutation of overlay.values()) {
    if (
      mutation.kind === "reparent" &&
      mutation.nodeId === artifactId &&
      !mutation.landed &&
      mutation.parentId === parentId
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Where a pending reparent places `artifactId`, judged against its pin: the
 * target, or `undefined` while it places nothing (no live pin, or a peer's
 * write superseded it). The host can apply a move before its answer
 * arrives, so a pin at an unanswered move's own target places it there.
 */
function movedParent(
  artifactId: string,
  pinned: EpicIndexPinnedRow,
  drawsOn: PendingFieldWrites,
): string | null | undefined {
  const shown = pinned.artifact.parentId;
  const resolved = resolvePendingField(drawsOn, "reparent", artifactId, shown);
  if (resolved.dead) {
    return resolved.deadReason === "echo" ||
      isUnansweredTarget(drawsOn.overlay, artifactId, shown)
      ? shown
      : undefined;
  }
  return resolved.value === null || typeof resolved.value === "string"
    ? resolved.value
    : undefined;
}

/** Artifacts a reparent in flight names, each once, in stamp order. */
function reparentedIds(overlay: PendingMetadataOverlay): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const mutation of overlay.values()) {
    if (mutation.kind === "reparent") ids.add(mutation.nodeId);
  }
  return ids;
}

/**
 * Whether every row belonging to the level's total is held at that revision.
 * This gives an optimistic insertion a coherent order, even in a held level.
 */
function wholeAndCurrent(level: IndexLevel): boolean {
  if (level.total === null || level.revision === null) return false;
  let next = 0;
  const basis = level.totalRevision ?? level.revision;
  for (const range of level.ranges) {
    if (range.revision !== basis || range.start > next) return false;
    next = Math.max(next, range.start + range.rows.length);
  }
  return next >= level.total;
}

function drawnRow(
  row: EpicIndexLevelRow,
  writes: IndexWrites,
  publication: number | null,
): EpicIndexLevelRow {
  if (row.row !== "artifact") return row;
  const artifact = artifactAfterWrites(
    row.artifact,
    writesOn(row.artifact, writes, publication),
  );
  const childCount = drawnIndexChildCount(
    row.artifact.id,
    row.childCount,
    publication,
    writes,
  );
  if (artifact === row.artifact && childCount === row.childCount) return row;
  return {
    ...row,
    artifact,
    childCount,
  };
}

export function publishedChildDelta(
  artifactId: string,
  publication: number | null,
  writes: IndexWrites,
  includePendingFolders: boolean,
): number {
  let delta = 0;
  for (const {
    parentId,
    relativePath,
    committedSeq,
  } of writes.deletedFrom.values())
    if (
      parentId === artifactId &&
      relativePath !== undefined &&
      plainFolderPath(relativePath) === "" &&
      !artifactPublicationCovers(publication, committedSeq)
    )
      delta -= 1;
  for (const [id, move] of writes.overlay) {
    const sequence = writes.awaitingPublication.get(id);
    const path = writes.movePaths.get(id);
    if (
      move.kind !== "reparent" ||
      path === undefined ||
      plainFolderPath(path) !== "" ||
      sequence === undefined ||
      artifactPublicationCovers(publication, sequence)
    )
      continue;
    if (move.baseline === artifactId) delta -= 1;
    if (move.parentId === artifactId) delta += 1;
  }

  return (
    delta +
    publishedFolderDelta(
      artifactId,
      publication,
      writes.folderChildChanges,
      includePendingFolders,
    )
  );
}

function publishedFolderDelta(
  artifactId: string,
  publication: number | null,
  changes: readonly FolderChildChange[],
  includePending: boolean,
): number {
  const folders = new Map<string, { before: number; delta: number }>();
  for (const [parentId, folder, before, basis, sequence, by] of changes) {
    if (
      parentId !== artifactId ||
      basis !== publication ||
      (sequence === null
        ? !includePending
        : artifactPublicationCovers(publication, sequence))
    )
      continue;
    const found = folders.get(folder);
    if (found === undefined) folders.set(folder, { before, delta: by });
    else found.delta += by;
  }
  let delta = 0;
  for (const folder of folders.values())
    delta +=
      Number(folder.before + folder.delta > 0) - Number(folder.before > 0);
  return delta;
}

function drawnIndexChildCount(
  artifactId: string,
  raw: number,
  publication: number | null,
  writes: IndexWrites,
): number {
  return Math.max(
    0,
    raw +
      (writes.childDeltas.get(artifactId) ?? 0) +
      publishedChildDelta(artifactId, publication, writes, true),
  );
}

function deletedInCopy(
  artifactId: string,
  publication: number | null,
  writes: IndexWrites,
): boolean {
  const sequence = writes.deletedIds.get(artifactId);
  return (
    sequence !== undefined && !artifactPublicationCovers(publication, sequence)
  );
}

interface InsertedRow {
  /** The lane offset of the row it is drawn before. */
  readonly before: number;
  readonly row: EpicIndexLevelRow;
}

/** Moves withdraw rows everywhere. Only cuts in the total's revision change ranks. */
function hiddenOffsets(
  level: IndexLevel,
  writes: IndexWrites,
): { readonly shifted: number[]; readonly hidden: ReadonlySet<number> } {
  const shifted: number[] = [];
  const hidden = new Set<number>();
  for (const range of level.ranges) {
    range.rows.forEach((row, index) => {
      if (row.row !== "artifact") return;
      const publication = artifactCopyPublication(row.artifact);
      if (!deletedInCopy(row.artifact.id, publication, writes)) {
        const parent = resolvePendingField(
          writesOn(row.artifact, writes, publication),
          "reparent",
          row.artifact.id,
          row.artifact.parentId,
        );
        if (
          !parent.changed ||
          !(parent.value === null || typeof parent.value === "string") ||
          samePosition(
            listedPosition(parent.value, row.artifact.relativePath),
            level.key.position,
          )
        )
          return;
      }
      const offset = range.start + index;
      hidden.add(offset);
      if (
        level.totalRevision === undefined ||
        range.revision === level.totalRevision
      )
        shifted.push(offset);
    });
  }
  return { shifted: shifted.sort((a, b) => a - b), hidden };
}

/**
 * Rows a move brings into `level`, where the level is held whole and does not
 * list them yet: placed by the level's sort after its folders.
 */
function insertedRows(
  level: IndexLevel,
  writes: IndexWrites,
  hidden: ReadonlySet<number>,
): readonly InsertedRow[] {
  if (level.total === null || !wholeAndCurrent(level)) return [];
  const listed = new Set<string>();
  const artifacts: {
    readonly offset: number;
    readonly row: EpicIndexArtifact;
  }[] = [];
  for (const range of level.ranges) {
    range.rows.forEach((row, index) => {
      if (row.row !== "artifact") return;
      listed.add(row.artifact.id);
      const offset = range.start + index;
      if (!hidden.has(offset)) artifacts.push({ offset, row: row.artifact });
    });
  }
  const inserted: (InsertedRow & { readonly artifact: EpicIndexArtifact })[] =
    [];
  const publication = level.published ?? null;
  for (const id of reparentedIds(writes.overlay)) {
    const pinned = writes.pinnedRows.get(id);
    if (
      pinned === undefined ||
      listed.has(id) ||
      deletedInCopy(id, publication, writes)
    )
      continue;
    const drawsOn = writesOn(pinned.artifact, writes, publication);
    if (!reparentedIds(drawsOn.overlay).has(id)) continue;
    // A cached level may still lag even after the pin has reached the move.
    const pinnedPublication = artifactCopyPublication(pinned.artifact);
    const placement = writesOn(pinned.artifact, writes, pinnedPublication);
    const parentId = reparentedIds(placement.overlay).has(id)
      ? movedParent(id, pinned, placement)
      : pinned.artifact.parentId;
    if (parentId === undefined) continue;
    const position = listedPosition(parentId, pinned.artifact.relativePath);
    if (!samePosition(position, level.key.position)) continue;
    const artifact = {
      ...artifactAfterWrites(pinned.artifact, drawsOn),
      parentId,
    };
    const after = artifacts.find(
      (other) =>
        compareEpicIndexArtifacts(artifact, other.row, level.key.sort) < 0,
    );
    inserted.push({
      before: after?.offset ?? level.total,
      artifact,
      row: {
        row: "artifact",
        artifact,
        childCount: drawnIndexChildCount(
          id,
          pinned.childCount,
          pinnedPublication,
          writes,
        ),
      },
    });
  }
  // Rows moved into the same gap are drawn in the level's own order.
  return inserted.sort(
    (a, b) =>
      a.before - b.before ||
      compareEpicIndexArtifacts(a.artifact, b.artifact, level.key.sort),
  );
}

/**
 * `level` as a reader draws it with `writes`. With no write that touches it,
 * the lane's own rows at the lane's own offsets.
 */
export function drawnIndexLevel(
  level: IndexLevel,
  writes: IndexWrites,
): DrawnIndexLevel {
  const moving = writes.overlay.size > 0;
  const cuts =
    moving || writes.deletedIds.size > 0 ? hiddenOffsets(level, writes) : null;
  const hiddenList = cuts?.shifted ?? [];
  const hidden = cuts?.hidden ?? new Set<number>();
  const hiddenBelow = (offset: number): number =>
    hiddenList.filter((cut) => cut < offset).length;
  // An inserted row is drawn just before the lane row it precedes, after
  // the inserted rows placed before that same row.
  const inserted = (moving ? insertedRows(level, writes, hidden) : []).map(
    (entry, index) => ({
      ...entry,
      offset: entry.before - hiddenBelow(entry.before) + index,
    }),
  );
  const drawnOffset = (levelOffset: number): number | null => {
    if (hidden.has(levelOffset)) return null;
    const insertedThrough = inserted.filter(
      (entry) => entry.before <= levelOffset,
    ).length;
    return levelOffset - hiddenBelow(levelOffset) + insertedThrough;
  };
  /** The lane offset drawn at `offset`, `null` where an inserted row is. */
  const levelOffset = (offset: number): number | null => {
    if (inserted.some((entry) => entry.offset === offset)) return null;
    let laneOffset =
      offset - inserted.filter((entry) => entry.offset < offset).length;
    for (const cut of hiddenList) {
      if (cut <= laneOffset) laneOffset += 1;
      else break;
    }
    return laneOffset;
  };
  let loaded: readonly DrawnLoadedRow[] | null = null;
  return {
    total:
      level.total === null
        ? null
        : level.total - hiddenBelow(level.total) + inserted.length,
    confirmed: level.revision !== null,
    folders: level.folders,
    rowAt: (offset) => {
      const entry = inserted.find((candidate) => candidate.offset === offset);
      if (entry !== undefined) return { row: entry.row, current: true };
      const laneOffset = levelOffset(offset);
      const at =
        laneOffset === null || hidden.has(laneOffset)
          ? null
          : indexLevelRowAt(level, laneOffset);
      if (at === null) return null;
      const row = drawnRow(
        at.row,
        writes,
        at.row.row === "artifact"
          ? artifactCopyPublication(at.row.artifact)
          : null,
      );
      return row === at.row ? at : { row, current: at.current };
    },
    loadedRows: () => {
      if (loaded !== null) return loaded;
      const rows: DrawnLoadedRow[] = inserted.map((entry) => ({
        offset: entry.offset,
        at: { row: entry.row, current: true },
      }));
      for (const range of level.ranges) {
        const current = isHeldRangeCurrent(level, range);
        range.rows.forEach((row, index) => {
          const offset = drawnOffset(range.start + index);
          if (offset === null) return;
          rows.push({
            offset,
            at: {
              row: drawnRow(
                row,
                writes,
                row.row === "artifact"
                  ? artifactCopyPublication(row.artifact)
                  : null,
              ),
              current,
            },
          });
        });
      }
      loaded = rows.sort((a, b) => a.offset - b.offset);
      return loaded;
    },
    levelWindow: (drawn) => {
      let start: number | null = null;
      let end: number | null = null;
      for (let offset = drawn.start; offset < drawn.end; offset += 1) {
        const laneOffset = levelOffset(offset);
        if (laneOffset === null) continue;
        start ??= laneOffset;
        end = laneOffset + 1;
      }
      return start === null || end === null ? null : { start, end };
    },
    levelOffset,
    drawnOffset,
  };
}
