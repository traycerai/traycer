import { useEffect, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import {
  composeRequestAbort,
  untilAborted,
} from "@traycer-clients/shared/auth/request-abort";
import { UNARY_RESPONSE_TIMEOUT_MS } from "@traycer-clients/shared/host-transport/remote/config";
import type { EpicIndexSelection } from "@traycer/protocol/host/epic/index-questions";
import {
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  type EpicIndexArtifact,
  type EpicIndexLevelKey,
} from "@traycer/protocol/host/epic/index-subscribe";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useApplyArtifactDeletes } from "@/hooks/epic/use-apply-artifact-deletes";
import {
  unavailableArtifactDelete,
  useEpicIndexArtifactDelete,
} from "@/hooks/epic/use-epic-index-artifact-delete";
import { beginArtifactDeletionCards } from "@/lib/artifacts/own-artifact-deletion-cards";
import { toastIndeterminateHostWrite } from "@/lib/host/host-write-notice";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  deleteArtifactSelection,
  hasArtifactAncestor,
} from "@/lib/artifacts/delete-artifact-selection";
import {
  toastFromOwnerHostBatchWriteFailuresWithUnconfirmed,
  type OwnerHostBatchWriteOutcome,
} from "@/lib/owner-host-write-error-toast";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  confirmedLevelArtifacts,
  currentIndexPinAnswer,
  indexLevelOf,
  type ArtifactIndexState,
  type IndexLevel,
} from "@/stores/epics/artifact-index/artifact-index-store";
import {
  useArtifactIndexSelection,
  useSidebarArtifactIndexTree,
  type SidebarIndexTree,
} from "./artifact-index-selection-context";
import { IndexedBulkDeleteRequestContext } from "./indexed-bulk-delete-request";
import { sidebarBulkDeleteCopy } from "./sidebar-bulk-delete-copy";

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

/** Ask the computer for the rows of a selected level, one range at a time. */
async function readSelectedLevel(
  session: ArtifactIndexSession,
  key: EpicIndexLevelKey,
  signal: AbortSignal,
  current: () => boolean,
): Promise<readonly EpicIndexArtifact[]> {
  const hold = session.holdLevel(key);
  try {
    let state = session.store.getState();
    let revision: string | null = null;
    let confirmation = state.indexConfirmations;
    let offset = 0;
    let artifacts: EpicIndexArtifact[] = [];
    while (!signal.aborted) {
      if (!current()) throw unavailableArtifactDelete();
      const level = indexLevelOf(state, hold.canonicalKey);
      if (
        state.indexConfirmed &&
        level?.coverage.state === "covered" &&
        level.revision !== null &&
        level.total !== null &&
        level.folders !== null
      ) {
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
      state = await nextIndexState(session, state, signal);
    }
    signal.throwIfAborted();
    return artifacts;
  } finally {
    hold.release();
  }
}

function readKnownParents(
  state: ArtifactIndexState,
): Map<string, string | null> {
  const parents = new Map(
    Array.from(confirmedLevelArtifacts(state), (row) => [row.id, row.parentId]),
  );
  for (const pin of Object.values(state.pins)) {
    const answer = currentIndexPinAnswer(state, pin);
    if (answer?.state !== "live") continue;
    let parent: string | null = null;
    for (const step of answer.row.ancestors) {
      if (step.step !== "artifact") continue;
      parents.set(step.id, parent);
      parent = step.id;
    }
    parents.set(answer.row.artifact.id, answer.row.artifact.parentId);
  }
  return parents;
}

async function readSelectedArtifacts(
  index: SidebarIndexTree,
  selection: EpicIndexSelection,
  signal: AbortSignal,
  current: () => boolean,
) {
  const picked = new Set(selection.include);
  const excluded = new Set(selection.exclude);
  const parents = readKnownParents(index.session.store.getState());
  for (const position of selection.positions) {
    const rows = await readSelectedLevel(
      index.session,
      { position, sort: index.sort },
      signal,
      current,
    );
    for (const row of rows) {
      parents.set(row.id, row.parentId);
      if (!excluded.has(row.id)) picked.add(row.id);
    }
  }
  for (const [id, parent] of readKnownParents(index.session.store.getState()))
    parents.set(id, parent);
  return { ids: [...picked], parents };
}

function reportBulkDelete(
  definite: readonly OwnerHostBatchWriteOutcome[],
  unknown: number,
  originalConfirmation: boolean,
): void {
  if (unknown > 0 && definite.every(({ error }) => error === null)) {
    if (definite.length === 0 && originalConfirmation)
      toastIndeterminateHostWrite();
    else toast.error(sidebarBulkDeleteCopy.unconfirmed(unknown));
    return;
  }
  toastFromOwnerHostBatchWriteFailuresWithUnconfirmed(
    definite,
    { beforeDispatch: 0, afterDispatch: unknown },
    unknown > 0
      ? {
          ...sidebarBulkDeleteCopy,
          unconfirmed: () => sidebarBulkDeleteCopy.unconfirmed(unknown),
        }
      : sidebarBulkDeleteCopy,
  );
}

export function IndexedBulkDeleteScope(props: {
  readonly tabId: string;
  readonly children: ReactNode;
}) {
  const index = useSidebarArtifactIndexTree();
  const selection = useArtifactIndexSelection();
  const session = index?.session ?? null;
  const indexDelete = useEpicIndexArtifactDelete(session);
  const applyDeleted = useApplyArtifactDeletes(
    session?.epicId ?? "",
    props.tabId,
  );
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), [session, props.tabId]);

  const capture = (): (() => Promise<void>) | null => {
    if (
      index === null ||
      selection === null ||
      selection.selectedCount === 0 ||
      inFlight.current !== null
    )
      return null;
    const action = indexDelete.begin();
    if (action === null) {
      toastFromHostError(
        unavailableArtifactDelete(),
        "Couldn't delete artifact.",
      );
      return null;
    }
    const revision = selection.readSelectionRevision();
    const abort = new AbortController();
    inFlight.current = abort;
    return async () => {
      try {
        const budget = composeRequestAbort(
          abort.signal,
          UNARY_RESPONSE_TIMEOUT_MS,
        );
        const stopWatching = action.watchInvalidation(() => abort.abort());
        const { ids: targets, parents } = await readSelectedArtifacts(
          index,
          selection.selection,
          budget.signal,
          action.current,
        ).finally(() => {
          stopWatching();
          budget.clear();
        });
        if (!action.current()) throw unavailableArtifactDelete();
        if (abort.signal.aborted) return;
        const cards = beginArtifactDeletionCards(props.tabId, targets, null);
        try {
          let standing = index.session.store.getState();
          let latestParents = parents;
          const answers = await deleteArtifactSelection({
            ids: targets,
            parents,
            send: action.send,
            writeQueue: null,
            goesWith: (id, ancestor) => {
              const state = index.session.store.getState();
              if (standing !== state) {
                standing = state;
                latestParents = new Map([
                  ...parents,
                  ...readKnownParents(state),
                ]);
              }
              return hasArtifactAncestor(latestParents, id, ancestor);
            },
          });
          const deleted = new Set<string>();
          const definite: OwnerHostBatchWriteOutcome[] = [];
          let unknown = 0;
          answers.forEach((result, id) => {
            if (result.outcome === "unknown") {
              unknown++;
              return;
            }
            if (result.outcome === "deleted") deleted.add(id);
            definite.push({
              kind: "artifact",
              hostId: action.hostId,
              selectedRows: 1,
              error: result.outcome === "refused" ? result.error : null,
            });
          });
          if (action.mayReport())
            reportBulkDelete(definite, unknown, action.current());
          if (deleted.size > 0) action.invalidateDeletedArtifacts();
          if (!action.current()) return;
          applyDeleted(
            [...deleted].filter((id) => !action.restoredAfterPress(id)),
          );
          if (
            deleted.size === targets.length &&
            selection.readSelectionRevision() === revision
          )
            selection.cancelSelection();
          else if (deleted.size > 0)
            selection.dropDeletedRoots(deleted, revision);
        } finally {
          cards.release();
        }
      } catch {
        if (action.mayReport() && (!abort.signal.aborted || !action.current()))
          toastFromHostError(
            unavailableArtifactDelete(),
            "Couldn't delete artifact.",
          );
      } finally {
        inFlight.current = null;
      }
    };
  };

  const mutation = usePressCapturedMutation(capture, {
    retry: false,
    mutationFn: async (_variables: void, run) => run?.(),
  });
  const remove = () => {
    if (inFlight.current === null && !mutation.isPending) mutation.mutate();
  };
  const pending = mutation.isPending;

  return (
    <IndexedBulkDeleteRequestContext.Provider value={{ remove, pending }}>
      {props.children}
    </IndexedBulkDeleteRequestContext.Provider>
  );
}
