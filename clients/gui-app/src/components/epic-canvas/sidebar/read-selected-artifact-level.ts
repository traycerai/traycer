import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import {
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  type EpicIndexArtifact,
  type EpicIndexLevelKey,
} from "@traycer/protocol/host/epic/index-subscribe";
import { unavailableArtifactDelete } from "@/hooks/epic/use-epic-index-artifact-delete";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  indexLevelOf,
  type ArtifactIndexState,
  type IndexLevel,
} from "@/stores/epics/artifact-index/artifact-index-store";

async function nextIndexState(
  session: ArtifactIndexSession,
  previous: ArtifactIndexState,
  signal: AbortSignal,
): Promise<ArtifactIndexState> {
  const next = Promise.withResolvers<ArtifactIndexState>();
  const stop = session.store.subscribe(next.resolve);
  try {
    const current = session.store.getState();
    if (current !== previous) next.resolve(current);
    return await untilAborted(next.promise, signal);
  } finally {
    stop();
  }
}

function appendSelectedRange(
  level: IndexLevel,
  confirmation: number,
  window: { readonly start: number; readonly end: number },
  artifacts: EpicIndexArtifact[],
): number {
  let offset = window.start;
  const { end } = window;
  for (const range of level.ranges) {
    if (
      range.revision !== level.revision ||
      range.answeredUnder !== confirmation ||
      range.start > offset ||
      range.start + range.rows.length <= offset
    )
      continue;
    for (const row of range.rows.slice(
      offset - range.start,
      end - range.start,
    )) {
      if (row.row === "artifact") artifacts.push(row.artifact);
      offset++;
    }
    if (offset === end) break;
  }
  return offset;
}

function canReadSelectedLevel(level: IndexLevel | null): level is IndexLevel & {
  readonly revision: NonNullable<IndexLevel["revision"]>;
  readonly total: number;
  readonly folders: number;
} {
  return (
    level?.coverage.state === "covered" &&
    level.totalsCurrent !== false &&
    level.revision !== null &&
    level.total !== null &&
    level.folders !== null
  );
}

/** Ask the computer for the rows of a selected level, one range at a time. */
export async function readSelectedArtifactLevel(
  session: ArtifactIndexSession,
  key: EpicIndexLevelKey,
  signal: AbortSignal,
  current: () => boolean,
): Promise<readonly EpicIndexArtifact[]> {
  const hold = session.holdLevelForRead?.(key) ?? session.holdLevel(key);
  try {
    let state = session.store.getState();
    let revision: string | null = null;
    let confirmation = state.indexConfirmations;
    let offset = 0;
    let artifacts: EpicIndexArtifact[] = [];
    while (!signal.aborted) {
      if (!current()) throw unavailableArtifactDelete();
      const level = indexLevelOf(state, hold.canonicalKey);
      if (state.indexConfirmed && canReadSelectedLevel(level)) {
        if (
          confirmation !== state.indexConfirmations ||
          revision !== level.revision
        ) {
          revision = level.revision;
          confirmation = state.indexConfirmations;
          artifacts = [];
          offset = level.folders;
        }
        if (offset === level.total) return artifacts;
        const end = Math.min(
          offset + EPIC_INDEX_MAX_ROWS_PER_RANGE,
          level.total,
        );
        offset = appendSelectedRange(
          level,
          confirmation,
          { start: offset, end },
          artifacts,
        );
        if (offset === level.total) return artifacts;
        hold.setWindow({
          start: offset,
          end: Math.min(offset + EPIC_INDEX_MAX_ROWS_PER_RANGE, level.total),
        });
      }
      if (
        state.pageReadUnavailable === true ||
        session.pages?.store.getState().status === "retrying"
      )
        throw unavailableArtifactDelete();
      state = await nextIndexState(session, state, signal);
    }
    signal.throwIfAborted();
    return artifacts;
  } finally {
    hold.release();
  }
}
