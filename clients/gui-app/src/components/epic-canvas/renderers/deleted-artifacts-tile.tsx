import { taskArtifactModeUsesIndex } from "@/stores/epics/open-epic/artifact-record";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { sendOnPress } from "@/hooks/use-write-press";
import type { HostRpcRegistry } from "@/lib/host";
import {
  HOST_UNSUPPORTED_MESSAGE,
  toastFromHostError,
  showHostUpdateNeededForGesture,
} from "@/lib/host-error-toast";
import {
  allowsHostUpdateGuidance,
  describeVersionSkew,
  hostAppVersionFromDirectoryEntry,
} from "@/lib/host/version-skew-copy";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { getClientAppVersion } from "@/lib/app-version";
import {
  isTaskCloudCutOff,
  useTaskCloudCutOff,
} from "@/hooks/epic/use-task-cloud-down";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import {
  hashKey,
  useQueryClient,
  type InfiniteData,
  type Mutation,
  type Query,
  type QueryKey,
  type QueryClient,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  use,
  useLayoutEffect,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ARTIFACT_RESTORE_PRECONDITION_PREFIX,
  ARTIFACT_RESTORE_PRECONDITION_REASONS,
  ARTIFACT_REVIVE_RETRYABLE_PREFIX,
  deletedArtifactsReviveRequestSchema,
  deletedArtifactsReviveRequestSchemaV20,
  type ArtifactRestorePreconditionReason,
  type DeletedArtifactEntry,
  type DeletedArtifactsReadResponse,
  type DeletedArtifactsReadResponseV20,
  type DeletedArtifactsListResponseV20,
} from "@traycer/protocol/host/epic/artifact-versions";
import type { EpicReadArtifactObjectWant } from "@traycer/protocol/host/epic/artifact-objects";
import {
  HostRequestAbortedError,
  HostRpcError,
  mayHaveReachedHost,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { FileArtifactViewer } from "@/components/epic-canvas/renderers/file-artifact-viewer";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { HtmlArtifactFrame } from "@/components/html-artifact/html-artifact-frame";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useDeletedArtifactKindSupport } from "@/hooks/epic/use-deleted-artifact-kind-support";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { useHostMutation, useHostQuery } from "@/hooks/host/use-host-query";
import { keepPreviousDataForSameHost } from "@/hooks/host/keep-previous-data-same-host";
import { useHostInfiniteQuery } from "@/hooks/host/use-host-infinite-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import {
  epicIndexConfirmationOf,
  subscribeToEpicIndexConfirmationLoss,
  useEpicIndexConfirmation,
} from "@/hooks/epic/use-epic-index-question";
import { projectionDisplaysArtifactRecords } from "@/lib/registries/artifact-index-seam";
import { epicMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import { NO_OUTSIDE_REFERENCE } from "@/lib/sandbox/artifact-serving";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving/artifact-server";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import { cn } from "@/lib/utils";
import { TraycerMarkdown } from "@/markdown/traycer-markdown";
import type { DeletedArtifactsTileRef } from "@/stores/epics/canvas/types";
import type { DeletedArtifactsSlice } from "@/stores/epics/open-epic/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { actingPermissionRole } from "@/stores/epics/open-epic/task-access";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  type IndexDeletionsGeneration,
  useDisplayedIndexDeletionsGeneration,
} from "@/stores/epics/artifact-index/use-index-deletions-generation";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useTileFindStore } from "@/stores/tile-find";

const DELETED_AT_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatDeletedAt(timestamp: number): string {
  return DELETED_AT_FORMATTER.format(new Date(timestamp));
}

const NO_ENTRIES: DeletedArtifactEntry[] = [];
const RESTORE_FAILED_COPY = "Couldn't restore this artifact";
const MISSING_SCALARS_COPY =
  "Cannot restore: the artifact's title, kind, or tree position is missing.";
const MISSING_BLOB_COPY = "Cannot restore: the saved artifact body is missing.";
const CANVAS_UNRESTORABLE_COPY = "Canvases can't be restored.";
const NO_SAVED_COPY_COPY = "No saved copy is available to preview.";
const CONNECT_TO_LIST_COPY = "Connect to view or restore deleted artifacts.";
const CONNECT_TO_PREVIEW_COPY = "Connect to preview this artifact.";
const CONNECT_TO_RESTORE_COPY = "Connect to restore this artifact.";

/**
 * What the person can do about a failed request, or `null` when nothing is
 * known to help. A computer also says that it can't reach the cloud when the
 * cloud answers with an error, so `connectCopy` needs its connection to be down.
 */
function useRemedyCopy(
  connectCopy: string,
): (error: HostRpcError | null) => string | null {
  const hostId = useTabHostId();
  const isCutOff = useTaskCloudCutOff();
  return (error) => remedyCopy(error, hostId, isCutOff ? connectCopy : null);
}

function remedyCopy(
  error: HostRpcError | null,
  hostId: string,
  connectCopy: string | null,
): string | null {
  switch (error?.code) {
    case "E_CLOUD_UNREACHABLE":
      return connectCopy;
    case "E_HOST_UNSUPPORTED":
      return allowsHostUpdateGuidance(hostId) ? HOST_UNSUPPORTED_MESSAGE : null;
    case "INCOMPATIBLE":
    case "DOWNGRADE_UNSUPPORTED": {
      const skew = describeVersionSkew({
        hostAppVersion: hostAppVersionFromDirectoryEntry(
          readHostDirectoryEntry(hostId),
        ),
        clientAppVersion: getClientAppVersion(),
        guidance: error.fatalDetails?.upgradeGuidance ?? null,
      });
      if (skew.direction === "client-outdated")
        return `${skew.title}. ${skew.action}.`;
      return allowsHostUpdateGuidance(hostId) ? HOST_UNSUPPORTED_MESSAGE : null;
    }
    default:
      return null;
  }
}

function deletedArtifactUnavailableCopy(
  reason: DeletedArtifactEntry["unrestorable"],
): string | null {
  if (reason === "missing_scalars") return MISSING_SCALARS_COPY;
  if (reason === "missing_blob") return MISSING_BLOB_COPY;
  return null;
}

type DeletedObjectKind = "html" | "file" | "canvas";

/**
 * The kinds whose body is the objects their tombstone names, which the host
 * lists without versions. `null` for a markdown entry, and for every entry of
 * a host that names no kinds: those keep the version-backed behaviour.
 */
function deletedObjectKind(
  entry: DeletedArtifactEntry,
  namesKinds: boolean,
): DeletedObjectKind | null {
  if (!namesKinds) return null;
  if (entry.kind === "html" || entry.kind === "file" || entry.kind === "canvas")
    return entry.kind;
  return null;
}

/**
 * A revive of an HTML or file artifact the host declined, worded for the
 * person. `final` when no later attempt on the same deletion can succeed, so
 * Restore is withdrawn for it.
 */
interface RestoreRefusal {
  readonly final: boolean;
  readonly copy: string;
}

function restoreRefusalOf(error: HostRpcError): RestoreRefusal | null {
  if (error.code !== "RPC_ERROR") return null;
  if (error.message.startsWith(ARTIFACT_REVIVE_RETRYABLE_PREFIX))
    return {
      final: false,
      copy: "Couldn't restore this artifact right now. Try again.",
    };
  if (!error.message.startsWith(ARTIFACT_RESTORE_PRECONDITION_PREFIX))
    return null;
  const reason = ARTIFACT_RESTORE_PRECONDITION_REASONS.find(
    (known) =>
      error.message === `${ARTIFACT_RESTORE_PRECONDITION_PREFIX}${known}`,
  );
  return reason === undefined
    ? { final: false, copy: RESTORE_FAILED_COPY }
    : preconditionRefusal(reason);
}

function preconditionRefusal(
  reason: ArtifactRestorePreconditionReason,
): RestoreRefusal {
  switch (reason) {
    // The host lists by pointer and the cloud decides at revive, so bytes
    // still uploading make a later attempt succeed.
    case "missing-blob":
      return { final: false, copy: MISSING_BLOB_COPY };
    case "missing-scalars":
      return { final: true, copy: MISSING_SCALARS_COPY };
    case "kind-mismatch":
      return { final: true, copy: "Cannot restore this artifact." };
    case "artifact-already-live":
    case "artifact-not-deleted":
      return {
        final: true,
        copy: "This artifact has already been restored.",
      };
    // Refusals of a version restore, which a revive does not give.
    case "target-not-found":
    case "artifact-not-live":
    case "body-unavailable":
    case "missing-images":
      return { final: false, copy: RESTORE_FAILED_COPY };
  }
}

/**
 * Tiles whose body is on screen (the front tab of the shown pane), counted by
 * the key their HTML and file restores run under. A refusal one of them
 * shows beside its entry needs no toast. With none on screen, a closed tile
 * or one kept mounted in a hidden tab alike, the refusal is toasted in the
 * words the row would show.
 */
const refusalSurfaces = new Map<string, number>();

function useRefusalSurface(
  surface: string,
  entries: readonly DeletedArtifactEntry[],
  namesKinds: boolean,
): void {
  const visible = useTileBodyVisible();
  useLayoutEffect(() => {
    if (!visible) return;
    const keys = entries.flatMap((entry) => {
      const kind = deletedObjectKind(entry, namesKinds);
      return kind === "html" || kind === "file"
        ? [hashKey([surface, entry.artifactId, entry.deletedAt])]
        : [];
    });
    for (const key of keys)
      refusalSurfaces.set(key, (refusalSurfaces.get(key) ?? 0) + 1);
    return () => {
      for (const key of keys) {
        const left = (refusalSurfaces.get(key) ?? 1) - 1;
        if (left === 0) refusalSurfaces.delete(key);
        else refusalSurfaces.set(key, left);
      }
    };
  }, [entries, namesKinds, surface, visible]);
}

interface ObjectRestoreAttempt {
  readonly artifactId: string;
  /** The `deletedAt` of the entry it was made on, captured as it was sent. */
  readonly deletedAt: number | null;
  readonly pending: boolean;
  readonly refusal: RestoreRefusal | null;
}

function selectObjectRestoreAttempt(
  mutation: Mutation,
): ObjectRestoreAttempt | null {
  const { variables, status, error, context } = mutation.state;
  const request = deletedArtifactsReviveRequestSchema.safeParse(variables);
  if (!request.success) return null;
  return {
    artifactId: request.data.artifactId,
    deletedAt: capturedDeletedAt(context),
    pending: status === "pending",
    refusal:
      status === "error" && error instanceof HostRpcError
        ? restoreRefusalOf(error)
        : null,
  };
}

/** The `captured` value of a host-scoped mutation's context. */
function capturedDeletedAt(context: unknown): number | null {
  if (typeof context !== "object" || context === null) return null;
  if (!("captured" in context)) return null;
  return typeof context.captured === "number" ? context.captured : null;
}

/**
 * Each entry's latest attempt decides it, in the order the attempts began. A
 * refusal answers only for the deletion it was made on: an artifact restored
 * and deleted again is a new entry under the same id.
 */
function objectRestoreStates(
  attempts: readonly (ObjectRestoreAttempt | null)[],
  entries: readonly DeletedArtifactEntry[],
): {
  readonly restoring: ReadonlySet<string>;
  readonly refusals: ReadonlyMap<string, RestoreRefusal>;
} {
  const deletedAt = new Map(
    entries.map((entry) => [entry.artifactId, entry.deletedAt]),
  );
  const latest = new Map<string, ObjectRestoreAttempt>();
  for (const attempt of attempts) {
    if (
      attempt !== null &&
      attempt.deletedAt === deletedAt.get(attempt.artifactId)
    )
      latest.set(attempt.artifactId, attempt);
  }
  const restoring = new Set<string>();
  const refusals = new Map<string, RestoreRefusal>();
  for (const [artifactId, attempt] of latest) {
    if (attempt.pending) restoring.add(artifactId);
    if (attempt.refusal !== null) refusals.set(artifactId, attempt.refusal);
  }
  return { restoring, refusals };
}

export function DeletedArtifactsTile(props: {
  readonly node: DeletedArtifactsTileRef;
}): ReactNode {
  const hostId = useTabHostId();
  const available = useDeletedArtifactsAvailable(hostId);
  const computerNeeded = hostId === POOL_HOST_ID && !available;

  if (computerNeeded) {
    return (
      <section
        aria-label="Deleted artifacts"
        data-testid="deleted-artifacts-tile"
        className="flex h-full min-h-0 flex-col bg-background"
      >
        <DeletedArtifactsHeader />
        <div className="p-3">
          <ComputerNeededState testId="deleted-artifacts-computer-needed" />
        </div>
      </section>
    );
  }

  if (!available) {
    return (
      <section
        aria-label="Deleted artifacts"
        data-testid="deleted-artifacts-tile"
        className="flex h-full min-h-0 flex-col bg-background"
      >
        <DeletedArtifactsHeader />
        <p className="p-5 text-muted-foreground">
          Deleted artifacts aren&apos;t available on this host.
        </p>
      </section>
    );
  }

  return <DeletedArtifactsTileSource node={props.node} />;
}

function deletedListSource(
  state: OpenEpicState,
): "whole-list" | "paged" | null {
  if (
    state.writeSessionEnded ||
    state.accessLost ||
    state.epicDeleted !== null ||
    state.poolTaskStatus === "replace"
  ) {
    return null;
  }
  if (projectionDisplaysArtifactRecords(state)) return "whole-list";
  const mode = state.artifactRecordMode ?? state.artifactRecordDisplayMode;
  return taskArtifactModeUsesIndex(mode) ? "paged" : null;
}

function DeletedArtifactsTileSource(props: {
  readonly node: DeletedArtifactsTileRef;
}): ReactNode {
  const handle = useOpenEpicHandle();
  const source = useEpicStore(deletedListSource);
  const authorityEpoch = useEpicStore(deletedListAuthority);
  const display = useArtifactIndexDisplaySession();
  const activeSession = useArtifactIndexSession();
  const displaySession = source === "paged" ? display : null;
  const drawnGeneration = useDisplayedIndexDeletionsGeneration(
    displaySession,
    activeSession,
  );
  const confirmation = useEpicIndexConfirmation(
    activeSession === displaySession ? displaySession : null,
  );
  // Whether what this render confirmed still stands.
  const standsNow = useCallback((): boolean => {
    const state = handle.store.getState();
    const current = deletedListSource(state);
    if (deletedListAuthority(state) !== authorityEpoch) return false;
    if (current === "whole-list") return source === current;
    if (current !== "paged" || displaySession === null || confirmation === null)
      return false;
    const index = displaySession.store.getState();
    return (
      taskArtifactModeUsesIndex(state.artifactRecordMode) &&
      state.artifactRecordMode.authorityEpoch === index.authorityEpoch &&
      epicIndexConfirmationOf(displaySession) === confirmation
    );
  }, [authorityEpoch, confirmation, displaySession, handle, source]);
  // A read also answers for one generation of deletions.
  const canReadNow = useCallback((): boolean => {
    if (!standsNow()) return false;
    if (source === "whole-list") return true;
    return (
      drawnGeneration?.cue === displaySession?.store.getState().deletionsCue
    );
  }, [displaySession, drawnGeneration, source, standsNow]);
  useReissueDeletedReads(props.node.epicId, displaySession, confirmation);
  // A missing paged session or generation never selects the whole-list key.
  if (source !== "whole-list" && drawnGeneration === null) {
    return (
      <section
        aria-label="Deleted artifacts"
        data-testid="deleted-artifacts-tile"
        className="flex h-full min-h-0 flex-col bg-background"
      >
        <DeletedArtifactsHeader />
        {source === "paged" ? (
          <PreviewNote copy="Loading deleted artifacts…" />
        ) : null}
      </section>
    );
  }
  return (
    <DeletedArtifactsTileContent
      key={drawnGeneration?.sessionKey}
      node={props.node}
      generation={drawnGeneration}
      authorityEpoch={authorityEpoch}
      canReadNow={canReadNow}
      standsNow={standsNow}
    />
  );
}

function deletedListAuthority(state: OpenEpicState): string | null {
  return (
    (state.artifactRecordMode ?? state.artifactRecordDisplayMode)
      ?.authorityEpoch ?? null
  );
}

function isDeletedRead(queryKey: readonly unknown[], epicId: string): boolean {
  return (
    hostQueryKeys.matchesTaskMethodOnAnyHost(
      queryKey,
      "epic.deletedArtifacts.list",
      epicId,
    ) ||
    hostQueryKeys.matchesTaskMethodOnAnyHost(
      queryKey,
      "epic.deletedArtifacts.read",
      epicId,
    )
  );
}

/** How many answers, of either kind, a read has had. */
const answersOf = (query: Query): number =>
  query.state.dataUpdateCount + query.state.errorUpdateCount;

/**
 * A read in flight as its confirmation ends may still be waiting to leave. It
 * is then refused when it tries, even once the index is confirmed again, and an
 * observer that joined it in the meantime is left with no answer. So a read
 * that was in flight then and ends with none is asked again, if still wanted.
 * One that had already left keeps its answer and is not asked twice.
 */
function useReissueDeletedReads(
  epicId: string,
  session: ArtifactIndexSession | null,
  confirmation: string | null,
): void {
  const queryClient = useQueryClient();
  const owed = useRef(
    new Map<
      string,
      {
        readonly answers: number;
        readonly fetchMeta: Query["state"]["fetchMeta"];
      }
    >(),
  );
  // A passive effect of the tile's root, so it runs after the reads below it
  // have taken this render's dispatch check.
  useEffect(() => {
    if (session === null || confirmation === null) return;
    const cache = queryClient.getQueryCache();
    const askAgain = (): void => {
      if (epicIndexConfirmationOf(session) !== confirmation) return;
      owed.current.forEach(({ answers, fetchMeta }, hash) => {
        const query = cache.get(hash);
        if (query === undefined || answersOf(query) !== answers) {
          owed.current.delete(hash);
          return;
        }
        if (query.state.fetchStatus !== "idle") return;
        owed.current.delete(hash);
        if (!query.isActive()) return;
        // A queued Load more must resume as a forward fetch on the same list.
        void query
          .fetch(undefined, {
            cancelRefetch: false,
            ...(fetchMeta === null ? {} : { meta: fetchMeta }),
          })
          .catch(() => undefined);
      });
    };
    askAgain();
    const stopWatching = cache.subscribe(askAgain);
    const stopAwaitingLoss = subscribeToEpicIndexConfirmationLoss(
      session,
      confirmation,
      () => {
        for (const query of cache.findAll({
          predicate: (candidate) =>
            candidate.state.fetchStatus !== "idle" &&
            isDeletedRead(candidate.queryKey, epicId),
        }))
          owed.current.set(query.queryHash, {
            answers: answersOf(query),
            fetchMeta: query.state.fetchMeta,
          });
      },
    );
    return () => {
      stopWatching();
      stopAwaitingLoss();
    };
  }, [session, confirmation, epicId, queryClient]);
}

function DeletedArtifactsTileContent(props: {
  readonly node: DeletedArtifactsTileRef;
  readonly generation: IndexDeletionsGeneration | null;
  readonly authorityEpoch: string | null;
  readonly canReadNow: () => boolean;
  readonly standsNow: () => boolean;
}): ReactNode {
  const client = useTabHostClient();
  const hostId = useTabHostId();
  const support = useDeletedArtifactKindSupport(hostId);
  const canRead = props.canReadNow();
  const canRestore = isEditableRole(useEpicPermissionRole()) && canRead;
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(
    null,
  );
  const listRemedy = useRemedyCopy(CONNECT_TO_LIST_COPY);
  const { deleted, records, scope, refreshError, current } = useDeletedPages({
    epicId: props.node.epicId,
    listMinor: support.listMinor,
    hostId,
    generation: props.generation,
    authorityEpoch: props.authorityEpoch,
    canRead,
    canReadNow: props.canReadNow,
  });
  const { canReadNow } = props;
  const { refetch: refetchDeleted } = deleted;
  const refreshDeleted = useCallback(() => {
    if (canReadNow()) void refetchDeleted();
  }, [canReadNow, refetchDeleted]);
  const revive = useHostScopedMutationForClient(client, {
    method: "epic.deletedArtifacts.revive",
    mutationKey: epicMutationKeys.reviveDeletedArtifact(),
    errorMessage: RESTORE_FAILED_COPY,
    invalidateMethods: ["epic.deletedArtifacts.list"],
  });
  const firstAnswer = deleted.data?.pages[0]?.answer;
  const entries =
    firstAnswer?.source === "legacy" ? firstAnswer.entries : NO_ENTRIES;
  // An HTML or file restore reports the host's refusals beside its entry
  // while a tile is open to show them; every other failure toasts.
  const objectReviveKey = epicMutationKeys.reviveDeletedObjectArtifact(
    hostId,
    props.node.epicId,
  );
  const surface = hashKey(objectReviveKey);
  useRefusalSurface(surface, entries, support.namesKinds);
  const objectRestoreDates = useRef(new WeakMap<object, number>());
  const reviveObject = useHostScopedMutationForClient<
    "epic.deletedArtifacts.revive",
    number | null
  >(client, {
    method: "epic.deletedArtifacts.revive",
    mutationKey: objectReviveKey,
    errorMessage: (error, variables, deletedAt) => {
      const refusal = restoreRefusalOf(error);
      if (refusal === null) return RESTORE_FAILED_COPY;
      const key = hashKey([surface, variables.artifactId, deletedAt]);
      return refusalSurfaces.has(key) ? null : refusal.copy;
    },
    invalidateMethods: ["epic.deletedArtifacts.list"],
    captureContext: (variables) =>
      objectRestoreDates.current.get(variables) ?? null,
  });
  // Every attempt, not only the latest one the hook reports: each entry keeps
  // its own pending state and refusal while another is restored.
  const objectAttempts = useMutationStateOf(
    { mutationKey: objectReviveKey },
    selectObjectRestoreAttempt,
  );
  const objectRestores = useMemo(
    () => objectRestoreStates(objectAttempts, entries),
    [objectAttempts, entries],
  );
  if (records !== null) {
    const canRestoreRecords = canRestore && records.current;
    return (
      <RecordsDeletedArtifactsTile
        epicId={props.node.epicId}
        pages={records.pages}
        current={records.current}
        read={deleted}
        refreshError={refreshError}
        canRead={canRead}
        canReadNow={props.canReadNow}
        canRestore={canRestoreRecords}
        standsNow={props.standsNow}
        onRefresh={refreshDeleted}
        paged={props.generation !== null}
        previewScope={scope}
      />
    );
  }
  const selected =
    entries.find((entry) => entry.artifactId === selectedArtifactId) ??
    entries.at(0) ??
    null;
  const canSelectLegacy = canRead && current;
  const canRestoreLegacy = canRestore && current;
  return (
    <section
      aria-label="Deleted artifacts"
      data-testid="deleted-artifacts-tile"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <DeletedArtifactsHeader />
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,2fr)_minmax(0,3fr)] lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:grid-rows-1">
        <DeletedArtifactList
          entries={entries}
          namesKinds={support.namesKinds}
          selectedArtifactId={selected?.artifactId ?? null}
          loading={deleted.isPending}
          fetching={deleted.isFetching}
          failed={deleted.isError}
          remedy={listRemedy(deleted.error)}
          canSelect={canSelectLegacy}
          canRestore={canRestoreLegacy}
          restoringObjectIds={objectRestores.restoring}
          restoringVersionId={
            revive.isPending ? revive.variables.artifactId : null
          }
          refusals={objectRestores.refusals}
          onRetry={() => {
            if (!props.canReadNow()) return;
            const hostId = client?.getActiveHostId() ?? null;
            if (showHostUpdateNeededForGesture(hostId)) return;
            if (hostId !== null) redialHostForRetry(hostId);
            void deleted.refetch();
          }}
          onSelect={(artifactId) => {
            if (
              !canSelectLegacy ||
              !props.canReadNow() ||
              showHostUpdateNeededForGesture(client?.getActiveHostId() ?? null)
            )
              return;
            setSelectedArtifactId(artifactId);
          }}
          onRestore={(entry) => {
            if (!canRestoreLegacy || !props.canReadNow()) return;
            const variables = {
              epicId: props.node.epicId,
              artifactId: entry.artifactId,
              deleteId: null,
            };
            if (deletedObjectKind(entry, support.namesKinds) === null) {
              revive.mutate(variables);
              return;
            }
            objectRestoreDates.current.set(variables, entry.deletedAt);
            reviveObject.mutate(variables);
          }}
        />
        <DeletedArtifactPreviewPane
          epicId={props.node.epicId}
          entry={selected}
          objectKind={
            selected === null
              ? null
              : deletedObjectKind(selected, support.namesKinds)
          }
          readsContent={support.readsContent}
        />
      </div>
    </section>
  );
}

type RecordsDeletedPage = Extract<
  DeletedArtifactsListResponseV20,
  { source: "records" }
>;

function isRecordsPage(page: unknown): page is RecordsDeletedPage {
  return (
    typeof page === "object" &&
    page !== null &&
    "source" in page &&
    page.source === "records"
  );
}

function restoreKey(artifactId: string, deleteId: string): string {
  return JSON.stringify([artifactId, deleteId]);
}

function selectPendingRecordsRestore(mutation: Mutation): string | null {
  if (mutation.state.status !== "pending") return null;
  const request = deletedArtifactsReviveRequestSchemaV20.safeParse(
    mutation.state.variables,
  );
  if (!request.success || request.data.deleteId === null) return null;
  return restoreKey(request.data.artifactId, request.data.deleteId);
}

function sameDeletions(
  a: DeletedArtifactsSlice,
  b: DeletedArtifactsSlice,
): boolean {
  return (
    a === b ||
    (a.allIds.length === b.allIds.length &&
      a.allIds.every(
        (id) =>
          Object.hasOwn(b.byId, id) &&
          a.byId[id]?.deletedAt === b.byId[id]?.deletedAt,
      ))
  );
}

interface DeletedPage {
  readonly answer: DeletedArtifactsListResponseV20;
  readonly projected: DeletedArtifactsSlice | null;
}

type DeletedListData = InfiniteData<DeletedPage, string | null>;
type DeletedListRead = UseInfiniteQueryResult<DeletedListData, HostRpcError>;

const deletedPageCursor = (
  page: DeletedArtifactsListResponseV20,
): string | null => (page.source === "records" ? page.nextCursor : null);

function useDeletedPages(props: {
  readonly epicId: string;
  readonly listMinor: number | null;
  readonly hostId: string;
  readonly generation: IndexDeletionsGeneration | null;
  readonly authorityEpoch: string | null;
  readonly canRead: boolean;
  readonly canReadNow: () => boolean;
}) {
  const client = useTabHostClient();
  const visible = useTileBodyVisible();
  const queryClient = useQueryClient();
  // Older peers omit restores from page notices. Refresh when the tab is shown again.
  const readsPages = useArtifactIndexSession()?.pages !== undefined;
  const { generation, hostId, canReadNow } = props;
  const projected = useEpicStore((state) =>
    generation === null && state.snapshotLoaded ? state.deletedArtifacts : null,
  );
  const scope = hashKey([generation?.sessionKey ?? null, props.authorityEpoch]);
  const identity = [props.listMinor, scope, generation?.key ?? null] as const;
  const keepForHost = keepPreviousDataForSameHost(hostId);
  const dispatchIsCurrent = () =>
    client?.getActiveHostId() === hostId && canReadNow();
  const params = { epicId: props.epicId, cursor: null, limit: 50 };
  const { query: deleted, entryHash } = useHostInfiniteQuery<
    HostRpcRegistry,
    "epic.deletedArtifacts.list",
    DeletedListData,
    DeletedPage
  >({
    client,
    method: "epic.deletedArtifacts.list",
    params,
    cacheKeyIdentity: identity,
    pageRequest: (cursor) => ({ ...params, cursor }),
    nextCursor: (page, _pages, _cursor, cursors) => {
      const next = deletedPageCursor(page.answer);
      return cursors.includes(next) ? null : next;
    },
    acceptPage: (answer, cursor, key) => {
      const page = { answer, projected };
      trimChangedDeletedTail(queryClient, key, cursor, page);
      return page;
    },
    select: (data) => data,
    preflight: () => undefined,
    dispatchIsCurrent,
    placeholderData: (previous, query) => {
      if (query?.queryKey.at(-2) !== scope) return undefined;
      const retained = keepForHost(previous, query);
      return retained === undefined
        ? undefined
        : { pages: retained.pages.slice(0, 1), pageParams: [null] };
    },
    responseTimeoutMs: null,
    enabled: props.canRead && visible && (generation?.stated ?? true),
    subscribed: visible,
    freshness: readsPages ? { staleTime: 0 } : {},
  });
  const outdated =
    projected !== null &&
    deleted.data?.pages.some(
      (page) =>
        page.projected === null || !sameDeletions(page.projected, projected),
    ) === true;
  const { isFetching } = deleted;
  const refreshError = useHeldDeletedRefreshFailure(
    deleted,
    hashKey([hostId, ...identity]),
  );
  const refreshFailed = refreshError !== null;
  useEffect(() => {
    if (!visible || !outdated || isFetching || refreshFailed) return;
    const entry = queryClient.getQueryCache().get(entryHash);
    if (entry === undefined) return;
    // A read that started before a projection change can finish with the
    // earlier data. React sees that it settled and asks again if it is stale.
    void queryClient.invalidateQueries(
      { queryKey: entry.queryKey, exact: true },
      { cancelRefetch: false },
    );
  }, [queryClient, entryHash, visible, outdated, isFetching, refreshFailed]);
  const current =
    !deleted.isPlaceholderData &&
    !outdated &&
    !deleted.isRefetching &&
    !refreshFailed;
  return {
    deleted,
    scope,
    refreshError,
    current,
    records: useShownRecordsList(deleted, {
      hostId,
      scope,
      refreshFailed,
      current,
    }),
  };
}

/** A new generation may retry before its first page has ever succeeded. */
function useHeldDeletedRefreshFailure(
  read: DeletedListRead,
  identity: string,
): HostRpcError | null {
  const [held, setHeld] = useState<{
    readonly identity: string;
    readonly error: HostRpcError;
  } | null>(null);
  const error =
    !read.isFetching && read.isError && !read.isFetchNextPageError
      ? read.error
      : null;
  const retrying = read.isFetching && held?.identity === identity;
  const shown = retrying ? held.error : error;
  if (shown === null) {
    if (held !== null) setHeld(null);
  } else if (held?.identity !== identity || held.error !== shown) {
    setHeld({ identity, error: shown });
  }
  return shown;
}

/** A replaced cursor immediately retires its old tail, even if the new next page fails. */
function trimChangedDeletedTail(
  client: QueryClient,
  key: QueryKey,
  cursor: string | null,
  replacement: DeletedPage,
): void {
  const current = client.getQueryData<DeletedListData>(key);
  if (current === undefined) return;
  const at = current.pageParams.indexOf(cursor);
  if (at < 0 || at >= current.pages.length - 1) return;
  const previous = current.pages[at];
  if (
    deletedPageCursor(previous.answer) === deletedPageCursor(replacement.answer)
  )
    return;
  client.setQueryData<DeletedListData>(
    key,
    {
      pages: [...current.pages.slice(0, at), replacement],
      pageParams: current.pageParams.slice(0, at + 1),
    },
    { updatedAt: client.getQueryState(key)?.dataUpdatedAt },
  );
}

/** Keep the last shown first page if a fresh generation fails for the same authority. */
function useShownRecordsList(
  read: DeletedListRead,
  options: {
    readonly hostId: string;
    readonly scope: string;
    readonly refreshFailed: boolean;
    readonly current: boolean;
  },
): {
  readonly pages: readonly RecordsDeletedPage[];
  readonly current: boolean;
} | null {
  const { hostId, scope, refreshFailed, current } = options;
  const { data } = read;
  const [last, setLast] = useState<{
    readonly hostId: string;
    readonly scope: string;
    readonly page: DeletedArtifactsListResponseV20;
  } | null>(null);
  const first = data?.pages[0]?.answer;
  const sameScope = last?.hostId === hostId && last.scope === scope;
  if (first !== undefined && (!sameScope || last.page !== first))
    setLast({ hostId, scope, page: first });
  if (isRecordsPage(first)) {
    return {
      pages: data?.pages.map((page) => page.answer).filter(isRecordsPage) ?? [],
      current,
    };
  }
  if (
    first === undefined &&
    refreshFailed &&
    sameScope &&
    isRecordsPage(last.page)
  )
    return { pages: [last.page], current: false };
  return null;
}

interface RestorePress {
  readonly epicId: string;
  readonly artifactId: string;
  readonly deleteId: string;
  readonly hostId: string;
  readonly index: {
    readonly stands: () => boolean;
    readonly targetIsCurrent: () => boolean;
    refusedStanding: boolean;
  } | null;
}

function DeletedListRetry(props: {
  readonly description: string;
  readonly canRead: boolean;
  readonly fetching: boolean;
  readonly retry: () => void;
}): ReactNode {
  return (
    <div>
      <p className="text-muted-foreground">{props.description}</p>
      <Button
        variant="outline"
        size="sm"
        disabled={!props.canRead || props.fetching}
        onClick={props.retry}
      >
        {props.fetching ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Retry
      </Button>
    </div>
  );
}

/** The records list is paged in the order the host supplies. */
function RecordsDeletedArtifactsTile(props: {
  readonly epicId: string;
  readonly pages: readonly RecordsDeletedPage[];
  readonly current: boolean;
  readonly read: DeletedListRead;
  readonly refreshError: HostRpcError | null;
  readonly canRead: boolean;
  readonly canReadNow: () => boolean;
  readonly canRestore: boolean;
  readonly standsNow: () => boolean;
  readonly onRefresh: () => void;
  readonly paged: boolean;
  readonly previewScope: string;
}): ReactNode {
  const handle = useOpenEpicHandle();
  const client = useTabHostClient();
  const { hostId: queryHostId } = useReactiveHostReadiness(client);
  const { epicId, paged } = props;
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [requested, setRequested] = useState<ReadonlySet<string>>(new Set());
  const visible = useTileBodyVisible();
  const restoreMutationKey = [
    ...epicMutationKeys.reviveDeletedArtifact(),
    queryHostId,
    epicId,
  ];
  const pendingRestores = useMutationStateOf(
    { mutationKey: restoreMutationKey },
    selectPendingRecordsRestore,
  );
  const entries = props.pages.flatMap((page) => page.entries);
  const active = useRef(new Map<string, RestorePress>());
  // A partial listing cannot disprove the deletion a paged press named.
  const listing = useRef<{
    readonly entries: RecordsDeletedPage["entries"];
    readonly complete: boolean;
    readonly isCurrent: () => boolean;
  } | null>(null);
  const queryClient = useQueryClient();
  useLayoutEffect(() => {
    const presses = active.current;
    return () => {
      presses.clear();
    };
  }, [client, queryHostId, epicId, props.previewScope]);
  useLayoutEffect(() => {
    const canKeepPress = paged
      ? isEditableRole(actingPermissionRole(handle.store.getState()))
      : props.canRestore;
    for (const key of active.current.keys()) {
      if (
        !visible ||
        !canKeepPress ||
        (!paged &&
          !entries.some(
            (entry) => restoreKey(entry.artifactId, entry.deleteId) === key,
          ))
      )
        active.current.delete(key);
    }
  });

  const isActivePress = (target: RestorePress): boolean =>
    active.current.get(restoreKey(target.artifactId, target.deleteId)) ===
      target && client?.getActiveHostId() === target.hostId;
  const allowDispatch = (target: RestorePress): boolean => {
    if (!isActivePress(target)) return false;
    const { index } = target;
    if (index === null) return true;
    if (!index.targetIsCurrent()) return false;
    if (index.stands()) return true;
    index.refusedStanding = true;
    return false;
  };
  const method = "epic.deletedArtifacts.revive";
  const revive = useHostMutation<
    HostRpcRegistry,
    typeof method,
    unknown,
    RestorePress
  >({
    client,
    method,
    mapVariables: ({ epicId, artifactId, deleteId }) => ({
      epicId,
      artifactId,
      deleteId,
    }),
    dispatchSignalFor: (target) =>
      target.index === null
        ? undefined
        : guardHostDispatch(new AbortController().signal, () =>
            allowDispatch(target),
          ),
    resolveResponse: async (first, target, _redispatch, press) => {
      const { epicId, artifactId, deleteId, index } = target;
      const current = (): boolean => allowDispatch(target);
      const stopped = (): boolean =>
        !isActivePress(target) ||
        (index !== null &&
          (index.refusedStanding ||
            !index.targetIsCurrent() ||
            !index.stands()));
      let result = first;
      // A waiting answer is the only outcome that guarantees no submission.
      while (
        result.source === "records" &&
        result.status === "waiting-for-text"
      ) {
        if (
          client === null ||
          result.artifactId !== artifactId ||
          result.deleteId !== deleteId ||
          !current()
        )
          break;
        // Hiding the tile stops the next FIFO dispatch. A write already
        // sent still owns its pending state and its eventual answer.
        try {
          result = await sendOnPress(press, method, null, () =>
            client.requestWithOptions(
              method,
              { epicId, artifactId, deleteId, continueWaiting: true },
              {
                signal: undefined,
                dispatchSignal: guardHostDispatch(
                  new AbortController().signal,
                  current,
                ),
                idempotencyKey: null,
                responseTimeoutMs: null,
                requiredHostMethodVersion: {
                  method,
                  version: { major: 2, minor: 1 },
                },
              },
            ),
          );
        } catch (error) {
          if (
            stopped() &&
            error instanceof HostRequestAbortedError &&
            !mayHaveReachedHost(error)
          )
            break;
          throw error;
        }
      }
      return result;
    },
    options: {
      mutationKey: restoreMutationKey,
      retry: false,
      onSuccess: (result) => {
        if (result.source === "records" && result.status === "queued") {
          setRequested((prior) =>
            new Set(prior).add(restoreKey(result.artifactId, result.deleteId)),
          );
        }
      },
      onError: (error, { hostId }) => {
        const connectCopy = isTaskCloudCutOff(handle.store.getState())
          ? CONNECT_TO_RESTORE_COPY
          : null;
        // The shared toast has its own words for a method the computer lacks.
        const remedy =
          error.code === "E_HOST_UNSUPPORTED"
            ? null
            : remedyCopy(error, hostId, connectCopy);
        if (remedy === null) toastFromHostError(error, RESTORE_FAILED_COPY);
        else toast.error(remedy);
      },
      onSettled: (result, _error, target) => {
        if (
          target.index?.refusedStanding &&
          isActivePress(target) &&
          deletedListSource(handle.store.getState()) === "paged"
        ) {
          toast.error(RESTORE_FAILED_COPY);
        }
        const key = restoreKey(target.artifactId, target.deleteId);
        if (active.current.get(key) === target) active.current.delete(key);
        if (
          result?.source === "records" &&
          result.status === "waiting-for-text"
        )
          return;
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            target.hostId,
            "epic.deletedArtifacts.list",
          ),
        });
      },
    },
  });
  const lastPage = props.pages.at(-1);
  const { canReadNow, current } = props;
  useLayoutEffect(() => {
    listing.current = {
      entries,
      complete:
        current &&
        lastPage?.nextCursor === null &&
        !props.read.isFetching &&
        !props.read.isError,
      isCurrent: canReadNow,
    };
    return () => {
      listing.current = null;
    };
  }, [
    entries,
    current,
    lastPage,
    canReadNow,
    props.read.isFetching,
    props.read.isError,
  ]);
  const restore = (entry: RecordsDeletedPage["entries"][number]): void => {
    const { artifactId, deleteId } = entry;
    const key = restoreKey(artifactId, deleteId);
    const hostId = client?.getActiveHostId() ?? null;
    if (
      hostId === null ||
      hostId !== queryHostId ||
      !visible ||
      !props.canRestore ||
      active.current.has(key)
    )
      return;
    const { standsNow } = props;
    // A newer generation of deletions is no reason to refuse: only a current,
    // complete listing without this deletion is. The computer checks the rest.
    const stillListed = (): boolean => {
      const shown = listing.current;
      if (shown === null) return false;
      return (
        shown.entries.some(
          (current) =>
            current.artifactId === artifactId && current.deleteId === deleteId,
        ) || !(shown.complete && shown.isCurrent())
      );
    };
    const targetIsCurrent = (): boolean => {
      const state = handle.store.getState();
      return (
        deletedListSource(state) === "paged" &&
        isEditableRole(actingPermissionRole(state)) &&
        stillListed()
      );
    };
    if (!(paged ? standsNow() && targetIsCurrent() : props.canReadNow()))
      return;
    const target: RestorePress = {
      epicId,
      artifactId,
      deleteId,
      hostId,
      index: paged
        ? { stands: standsNow, targetIsCurrent, refusedStanding: false }
        : null,
    };
    active.current.set(key, target);
    revive.mutate(target);
  };
  const selected =
    entries.find(
      (entry) => restoreKey(entry.artifactId, entry.deleteId) === selectedKey,
    ) ??
    entries.at(0) ??
    null;
  return (
    <section
      aria-label="Deleted artifacts"
      data-testid="deleted-artifacts-tile"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <DeletedArtifactsHeader />
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,2fr)_minmax(0,3fr)] lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:grid-rows-1">
        <div className="min-h-0 overflow-y-auto border-b p-5 lg:border-r lg:border-b-0">
          <div className="space-y-2">
            {entries.map((entry) => (
              <div
                key={restoreKey(entry.artifactId, entry.deleteId)}
                className="flex items-stretch rounded-lg border"
              >
                <button
                  type="button"
                  aria-label={`Preview deleted artifact ${entry.title ?? "Untitled artifact"}`}
                  aria-pressed={
                    selected !== null &&
                    restoreKey(selected.artifactId, selected.deleteId) ===
                      restoreKey(entry.artifactId, entry.deleteId)
                  }
                  disabled={!props.canRead || !props.current}
                  className="min-w-0 flex-1 p-4 text-left"
                  onClick={() => {
                    if (props.canReadNow())
                      setSelectedKey(
                        restoreKey(entry.artifactId, entry.deleteId),
                      );
                  }}
                >
                  <p className="truncate font-medium">
                    {entry.title ?? "Untitled artifact"}
                  </p>
                  <p className="text-ui-xs text-muted-foreground">
                    Deleted {formatDeletedAt(entry.deletedAt)}
                  </p>
                  {requested.has(
                    restoreKey(entry.artifactId, entry.deleteId),
                  ) ? (
                    <p role="status">Restoring…</p>
                  ) : null}
                </button>
                <div className="flex shrink-0 items-center p-4 pl-0">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      !props.canRestore ||
                      pendingRestores.includes(
                        restoreKey(entry.artifactId, entry.deleteId),
                      )
                    }
                    onClick={() => restore(entry)}
                  >
                    {pendingRestores.includes(
                      restoreKey(entry.artifactId, entry.deleteId),
                    ) ? (
                      <AgentSpinningDots
                        className={undefined}
                        testId={undefined}
                        variant={undefined}
                      />
                    ) : null}
                    Restore artifact
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <DeletedListPaging
            read={props.read}
            refreshError={props.refreshError}
            current={current}
            canRead={props.canRead}
            canReadNow={canReadNow}
            visible={visible}
            onRefresh={props.onRefresh}
            lastPage={lastPage}
            hasEntries={entries.length > 0}
          />
        </div>
        <RecordsDeletedPreview
          epicId={props.epicId}
          selected={selected}
          canRead={props.canRead}
          canReadNow={props.canReadNow}
          scope={props.previewScope}
        />
      </div>
    </section>
  );
}

type DeletedListPagingProps = {
  readonly read: DeletedListRead;
  readonly refreshError: HostRpcError | null;
  readonly current: boolean;
  readonly canRead: boolean;
  readonly canReadNow: () => boolean;
  readonly visible: boolean;
  readonly onRefresh: () => void;
  readonly lastPage: RecordsDeletedPage | undefined;
  readonly hasEntries: boolean;
};

function DeletedListPaging(props: DeletedListPagingProps): ReactNode {
  const { read, canReadNow, visible } = props;
  const remedy = useRemedyCopy(CONNECT_TO_LIST_COPY);
  const { fetchNextPage } = read;
  const nextCursor = props.lastPage?.nextCursor ?? null;
  const cursorRepeated =
    props.current &&
    nextCursor !== null &&
    read.data?.pageParams.includes(nextCursor) === true;
  const nextFailed = read.isFetchNextPageError || cursorRepeated;
  const ready =
    props.canRead && props.current && !read.isFetching && !read.isError;
  const autoAdvance =
    ready && read.hasNextPage && props.lastPage?.entries.length === 0;
  const loadMore = useCallback(() => {
    if (canReadNow()) void fetchNextPage({ cancelRefetch: false });
  }, [canReadNow, fetchNextPage]);
  useEffect(() => {
    if (visible && autoAdvance && nextCursor !== null) loadMore();
  }, [visible, autoAdvance, nextCursor, loadMore]);

  return (
    <DeletedListPagingControls
      hasEntries={props.hasEntries}
      hasCursor={nextCursor !== null}
      ready={ready}
      fetching={read.isFetching || autoAdvance}
      canRead={props.canRead}
      nextFailed={nextFailed}
      refreshFailed={props.refreshError !== null}
      remedy={remedy(props.refreshError ?? read.error)}
      onRefresh={props.onRefresh}
      onMore={loadMore}
      onRetryMore={cursorRepeated ? props.onRefresh : loadMore}
    />
  );
}

function DeletedListPagingControls(props: {
  readonly hasEntries: boolean;
  readonly hasCursor: boolean;
  readonly ready: boolean;
  readonly fetching: boolean;
  readonly canRead: boolean;
  readonly nextFailed: boolean;
  readonly refreshFailed: boolean;
  readonly remedy: string | null;
  readonly onRefresh: () => void;
  readonly onMore: () => void;
  readonly onRetryMore: () => void;
}): ReactNode {
  let emptyState: ReactNode = null;
  if (!props.hasEntries && !props.refreshFailed && !props.nextFailed) {
    emptyState =
      props.ready && !props.hasCursor ? (
        <p>No deleted artifacts</p>
      ) : (
        <PreviewNote copy="Loading deleted artifacts…" />
      );
  }
  return (
    <>
      {emptyState}
      {props.refreshFailed ? (
        <DeletedListRetry
          description={props.remedy ?? "Couldn't refresh deleted artifacts."}
          canRead={props.canRead}
          fetching={props.fetching}
          retry={props.onRefresh}
        />
      ) : null}
      {props.nextFailed ? (
        <DeletedListRetry
          description={props.remedy ?? "Couldn't load more deleted artifacts."}
          canRead={props.canRead}
          fetching={props.fetching}
          retry={props.onRetryMore}
        />
      ) : null}
      {props.hasEntries && !props.nextFailed && props.hasCursor ? (
        <Button
          variant="outline"
          size="sm"
          disabled={props.fetching || !props.ready}
          onClick={props.onMore}
        >
          {props.fetching ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Load more
        </Button>
      ) : null}
    </>
  );
}

function RecordsDeletedPreview(props: {
  readonly epicId: string;
  readonly selected: RecordsDeletedPage["entries"][number] | null;
  readonly canRead: boolean;
  readonly canReadNow: () => boolean;
  readonly scope: string;
}): ReactNode {
  const { selected } = props;
  if (selected === null)
    return <PreviewNote copy="Select an artifact to preview." />;
  if (!["spec", "ticket", "story", "review"].includes(selected.kind)) {
    return <PreviewNote copy="Preview isn't available." />;
  }
  return (
    <RecordsDeletedMarkdownPreview
      epicId={props.epicId}
      artifactId={selected.artifactId}
      deleteId={selected.deleteId}
      title={selected.title}
      canRead={props.canRead}
      canReadNow={props.canReadNow}
      scope={props.scope}
    />
  );
}

/** Why there is no preview, when another try can change that. */
function usePreviewFailure(
  answer: DeletedArtifactsReadResponseV20 | undefined,
  error: HostRpcError | null,
): string | null {
  const isCutOff = useTaskCloudCutOff();
  const remedy = useRemedyCopy(CONNECT_TO_PREVIEW_COPY);
  // The answer can be an earlier one that the failed request left in place.
  if (error !== null) return remedy(error) ?? "Couldn't load this preview.";
  return isCutOff &&
    answer?.source === "records" &&
    answer.kind === "unavailable" &&
    answer.reason === "notHeldOffline"
    ? CONNECT_TO_PREVIEW_COPY
    : null;
}

function RecordsDeletedMarkdownPreview(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly deleteId: string;
  readonly title: string | null;
  readonly canRead: boolean;
  readonly canReadNow: () => boolean;
  readonly scope: string;
}): ReactNode {
  const client = useTabHostClient();
  const preview = useHostQuery({
    client,
    method: "epic.deletedArtifacts.read",
    params: {
      epicId: props.epicId,
      artifactId: props.artifactId,
      deleteId: props.deleteId,
    },
    cacheKeyIdentity: [props.scope],
    options: { enabled: props.canRead },
    dispatchIsCurrent: props.canReadNow,
  });
  const failure = usePreviewFailure(preview.data, preview.error);
  return (
    <section
      aria-label="Deleted artifact preview"
      className="flex min-h-0 flex-col"
    >
      <DeletedArtifactPreviewHeader
        title={props.title ?? "Untitled artifact"}
        caption={null}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {preview.isLoading ? <PreviewNote copy="Loading preview…" /> : null}
        {failure !== null ? (
          <PreviewFailed
            copy={failure}
            fetching={preview.isFetching}
            disabled={!props.canRead}
            onRetry={() => {
              if (props.canReadNow()) void preview.refetch();
            }}
          />
        ) : null}
        {preview.data?.source === "records" &&
        preview.data.kind === "markdown" ? (
          <TraycerMarkdown
            className="mx-auto w-full max-w-[min(100%,72vw)] px-6 py-5 text-foreground"
            proseSize="normal"
            components={null}
            remarkPlugins={null}
            rehypePlugins={null}
            quotable={false}
            isStreaming={false}
          >
            {preview.data.markdown}
          </TraycerMarkdown>
        ) : null}
        {preview.data !== undefined &&
        failure === null &&
        !(
          preview.data.source === "records" && preview.data.kind === "markdown"
        ) ? (
          <PreviewNote copy="No saved body is available to preview." />
        ) : null}
      </div>
    </section>
  );
}

function DeletedArtifactsHeader(): ReactNode {
  return (
    <header className="flex shrink-0 items-center gap-3 border-b px-5 py-4">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <Trash2 className="size-4" />
      </div>
      <div className="min-w-0">
        <h1 className="font-semibold">Deleted artifacts</h1>
        <p className="text-ui-sm text-muted-foreground">
          Restore deleted artifacts.
        </p>
      </div>
    </header>
  );
}

function DeletedArtifactPreviewPane(props: {
  readonly epicId: string;
  readonly entry: DeletedArtifactEntry | null;
  readonly objectKind: DeletedObjectKind | null;
  readonly readsContent: boolean;
}): ReactNode {
  if (props.entry === null || props.objectKind === null)
    return (
      <DeletedArtifactVersionPreviewPane
        epicId={props.epicId}
        entry={props.entry}
      />
    );
  return (
    <DeletedObjectPreviewPane
      key={`${props.entry.artifactId}:${props.entry.deletedAt}`}
      epicId={props.epicId}
      entry={props.entry}
      kind={props.objectKind}
      readsContent={props.readsContent}
    />
  );
}

function canReadSavedBody(
  entry: DeletedArtifactEntry | null,
  canReadBlob: boolean,
): boolean {
  return (
    canReadBlob &&
    entry !== null &&
    entry.lastObservationId !== null &&
    entry.unrestorable !== "missing_blob"
  );
}

function DeletedArtifactVersionPreviewPane(props: {
  readonly epicId: string;
  readonly entry: DeletedArtifactEntry | null;
}): ReactNode {
  const client = useTabHostClient();
  const hostId = useTabHostId();
  const canReadBlob = useHostSupportsMethod(
    hostId,
    "epic.artifactVersions.getBlob",
  );
  const preview = useHostQuery({
    client,
    method: "epic.artifactVersions.getBlob",
    params: {
      epicId: props.epicId,
      artifactId: props.entry?.artifactId ?? "unselected",
      observationId: props.entry?.lastObservationId ?? "unselected",
    },
    cacheKeyIdentity:
      props.entry?.lastContentHash === null ||
      props.entry?.lastContentHash === undefined
        ? undefined
        : [props.entry.lastContentHash],
    options: {
      enabled: canReadSavedBody(props.entry, canReadBlob),
    },
  });

  return (
    <DeletedArtifactPreview
      entry={props.entry}
      markdown={canReadBlob ? (preview.data?.markdown ?? null) : null}
      loading={canReadBlob ? preview.isLoading : false}
      fetching={canReadBlob ? preview.isFetching : false}
      failed={canReadBlob ? preview.isError : false}
      unavailable={!canReadBlob}
      onRetry={() => {
        const hostId = client?.getActiveHostId() ?? null;
        if (showHostUpdateNeededForGesture(hostId)) return;
        if (hostId !== null) redialHostForRetry(hostId);
        void preview.refetch();
      }}
    />
  );
}

function DeletedArtifactList(props: {
  readonly entries: DeletedArtifactEntry[];
  readonly namesKinds: boolean;
  readonly selectedArtifactId: string | null;
  readonly loading: boolean;
  readonly fetching: boolean;
  readonly failed: boolean;
  readonly remedy: string | null;
  readonly canSelect: boolean;
  readonly canRestore: boolean;
  readonly restoringObjectIds: ReadonlySet<string>;
  readonly restoringVersionId: string | null;
  readonly refusals: ReadonlyMap<string, RestoreRefusal>;
  readonly onRetry: () => void;
  readonly onSelect: (artifactId: string) => void;
  readonly onRestore: (entry: DeletedArtifactEntry) => void;
}): ReactNode {
  const empty = !props.loading && !props.failed && props.entries.length === 0;

  return (
    <div className="min-h-0 overflow-y-auto border-b p-5 lg:border-r lg:border-b-0">
      {props.loading ? (
        <p className="text-muted-foreground">Loading deleted artifacts…</p>
      ) : null}
      {props.failed ? (
        <div>
          <p className="text-muted-foreground">
            {props.remedy ?? "Couldn't load deleted artifacts."}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            disabled={props.fetching}
            onClick={props.onRetry}
          >
            {props.fetching ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Retry
          </Button>
        </div>
      ) : null}
      {empty ? (
        <div className="rounded-xl border border-dashed p-8 text-center">
          <p className="font-medium">No deleted artifacts</p>
          <p className="mt-1 text-ui-sm text-muted-foreground">
            Artifacts retained after deletion will appear here.
          </p>
        </div>
      ) : null}
      <div className="space-y-2">
        {props.entries.map((entry) => {
          const objectKind = deletedObjectKind(entry, props.namesKinds);
          return (
            <DeletedArtifactListEntry
              key={entry.artifactId}
              entry={entry}
              objectKind={objectKind}
              selected={props.selectedArtifactId === entry.artifactId}
              restoring={
                objectKind === null
                  ? props.restoringVersionId === entry.artifactId
                  : props.restoringObjectIds.has(entry.artifactId)
              }
              refusal={
                objectKind === null
                  ? null
                  : (props.refusals.get(entry.artifactId) ?? null)
              }
              canSelect={props.canSelect}
              canRestore={props.canRestore}
              onSelect={props.onSelect}
              onRestore={props.onRestore}
            />
          );
        })}
      </div>
    </div>
  );
}

function DeletedArtifactListEntry(props: {
  readonly entry: DeletedArtifactEntry;
  readonly objectKind: DeletedObjectKind | null;
  readonly selected: boolean;
  readonly restoring: boolean;
  readonly refusal: RestoreRefusal | null;
  readonly canSelect: boolean;
  readonly canRestore: boolean;
  readonly onSelect: (artifactId: string) => void;
  readonly onRestore: (entry: DeletedArtifactEntry) => void;
}): ReactNode {
  const reason =
    props.objectKind === "canvas"
      ? CANVAS_UNRESTORABLE_COPY
      : deletedArtifactUnavailableCopy(props.entry.unrestorable);
  const title = props.entry.title ?? "Untitled artifact";
  const canStartRestore =
    props.canRestore && reason === null && props.refusal?.final !== true;

  return (
    <div
      className={cn(
        "flex items-stretch rounded-lg border transition-colors hover:bg-foreground/5",
        props.selected && "border-primary/50 bg-foreground/5",
      )}
    >
      <button
        type="button"
        aria-label={`Preview deleted artifact ${title}`}
        aria-pressed={props.selected}
        disabled={!props.canSelect}
        className="min-w-0 flex-1 p-4 text-left focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        onClick={() => props.onSelect(props.entry.artifactId)}
      >
        <p className="truncate font-medium">{title}</p>
        {props.objectKind === null ? (
          <p className="text-ui-xs text-muted-foreground">
            Deleted {formatDeletedAt(props.entry.deletedAt)} ·{" "}
            {props.entry.versionCount}{" "}
            {props.entry.versionCount === 1 ? "version" : "versions"}
          </p>
        ) : (
          <p className="text-ui-xs text-muted-foreground">
            Deleted {formatDeletedAt(props.entry.deletedAt)}
          </p>
        )}
        {reason === null ? null : (
          <p className="mt-1 text-ui-xs text-warning-foreground">{reason}</p>
        )}
        {props.refusal === null ? null : (
          <p role="status" className="mt-1 text-ui-xs text-warning-foreground">
            {props.refusal.copy}
          </p>
        )}
      </button>
      {props.objectKind === "canvas" ? null : (
        <div className="flex shrink-0 items-center p-4 pl-0">
          <Button
            size="sm"
            variant="outline"
            disabled={!canStartRestore || props.restoring}
            onClick={() => props.onRestore(props.entry)}
          >
            {props.restoring ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Restore artifact
          </Button>
        </div>
      )}
    </div>
  );
}

function DeletedArtifactPreviewHeader(props: {
  readonly title: string;
  readonly caption: string | null;
}): ReactNode {
  return (
    <header className="shrink-0 border-b px-5 py-3">
      <p className="truncate font-medium">{props.title}</p>
      {props.caption === null ? null : (
        <p className="text-ui-xs text-muted-foreground">{props.caption}</p>
      )}
    </header>
  );
}

function PreviewFailed(props: {
  readonly copy: string;
  readonly fetching: boolean;
  readonly onRetry: () => void;
  readonly disabled?: boolean;
}): ReactNode {
  return (
    <div className="p-5">
      <p className="text-muted-foreground">{props.copy}</p>
      <Button
        variant="outline"
        size="sm"
        className="mt-2"
        disabled={props.fetching || props.disabled === true}
        onClick={props.onRetry}
      >
        {props.fetching ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Retry
      </Button>
    </div>
  );
}

function DeletedArtifactPreview(props: {
  readonly entry: DeletedArtifactEntry | null;
  readonly markdown: string | null;
  readonly loading: boolean;
  readonly fetching: boolean;
  readonly failed: boolean;
  readonly unavailable: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const title = props.entry?.title ?? "Untitled artifact";
  const previewUnavailable =
    props.unavailable ||
    props.entry === null ||
    props.entry.lastObservationId === null ||
    props.entry.unrestorable === "missing_blob";

  return (
    <section
      aria-label="Deleted artifact preview"
      className="flex min-h-0 flex-col"
    >
      <DeletedArtifactPreviewHeader
        title={props.entry === null ? "Preview" : title}
        caption="Latest saved version"
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {props.loading ? (
          <p className="p-5 text-muted-foreground">Loading preview…</p>
        ) : null}
        {props.failed ? (
          <PreviewFailed
            copy="Couldn't load this artifact's saved body."
            fetching={props.fetching}
            onRetry={props.onRetry}
          />
        ) : null}
        {!props.loading && !props.failed && previewUnavailable ? (
          <p className="p-5 text-muted-foreground">
            No saved body is available to preview.
          </p>
        ) : null}
        {!props.loading && !props.failed && props.markdown !== null ? (
          <TraycerMarkdown
            className="mx-auto w-full max-w-[min(100%,72vw)] px-6 py-5 text-foreground"
            proseSize="normal"
            components={null}
            remarkPlugins={null}
            rehypePlugins={null}
            quotable={false}
            isStreaming={false}
          >
            {props.markdown}
          </TraycerMarkdown>
        ) : null}
      </div>
    </section>
  );
}

/** An HTML, file or canvas entry: what it held when deleted, from its tombstone. */
function DeletedObjectPreviewPane(props: {
  readonly epicId: string;
  readonly entry: Pick<
    DeletedArtifactEntry,
    "artifactId" | "title" | "deletedAt"
  >;
  readonly kind: DeletedObjectKind;
  readonly readsContent: boolean;
}): ReactNode {
  const title = props.entry.title ?? "Untitled artifact";
  const tileInstanceId = use(TileFindContext)?.tileInstanceId;
  const closeFind = useTileFindStore((state) => state.close);
  // The item that was searched goes, and the search with it.
  useEffect(() => {
    if (tileInstanceId === undefined) return undefined;
    return () => closeFind(tileInstanceId);
  }, [closeFind, tileInstanceId]);
  return (
    <section
      aria-label="Deleted artifact preview"
      className="flex min-h-0 flex-col"
    >
      <DeletedArtifactPreviewHeader
        title={title}
        caption={props.kind === "canvas" ? null : "Latest saved version"}
      />
      <div className="flex min-h-0 flex-1 flex-col">
        {props.kind === "canvas" ? (
          <PreviewNote copy="Canvases can't be previewed." />
        ) : null}
        {props.kind !== "canvas" && !props.readsContent ? (
          <PreviewNote copy={NO_SAVED_COPY_COPY} />
        ) : null}
        {props.kind !== "canvas" && props.readsContent ? (
          <DeletedObjectContent
            epicId={props.epicId}
            artifactId={props.entry.artifactId}
            deletedAt={props.entry.deletedAt}
            title={title}
          />
        ) : null}
      </div>
    </section>
  );
}

function PreviewNote(props: { readonly copy: string }): ReactNode {
  return <p className="p-5 text-muted-foreground">{props.copy}</p>;
}

function DeletedObjectContent(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly deletedAt: number;
  readonly title: string;
}): ReactNode {
  const client = useTabHostClient();
  const read = useHostQuery({
    client,
    method: "epic.deletedArtifacts.read",
    params: {
      epicId: props.epicId,
      artifactId: props.artifactId,
      deleteId: null,
    },
    // An artifact restored, changed and deleted again is a new deletion under
    // the same id, with content of its own.
    cacheKeyIdentity: [props.deletedAt],
    options: { enabled: true },
  });
  const readSpan = useMemo(
    () =>
      createHostObjectReader({
        epicId: props.epicId,
        request: (method, params, signal) =>
          client === null
            ? Promise.resolve({ kind: "unavailable", reason: "missing" })
            : client.requestWithSignal(method, params, signal),
      }),
    [client, props.epicId],
  );
  if (read.data?.source === "records")
    return <PreviewNote copy={NO_SAVED_COPY_COPY} />;
  if (read.data !== undefined)
    return (
      <DeletedObjectView
        epicId={props.epicId}
        artifactId={props.artifactId}
        title={props.title}
        content={read.data}
        readSpan={readSpan}
      />
    );
  if (read.isError)
    return (
      <PreviewFailed
        copy="Couldn't load this preview."
        fetching={read.isFetching}
        onRetry={() => {
          const hostId = client?.getActiveHostId() ?? null;
          if (showHostUpdateNeededForGesture(hostId)) return;
          if (hostId !== null) redialHostForRetry(hostId);
          void read.refetch();
        }}
      />
    );
  return <PreviewNote copy="Loading preview…" />;
}

function DeletedObjectView(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly title: string;
  readonly content: DeletedArtifactsReadResponse;
  readonly readSpan: ArtifactReadSpan;
}): ReactNode {
  const hostId = useTabHostId();
  const { content } = props;
  if (content.kind === "unavailable")
    return <PreviewNote copy={NO_SAVED_COPY_COPY} />;
  if (content.kind === "file")
    return (
      <ReachableDeletedObject
        key={content.object.sha256}
        epicId={props.epicId}
        sha256={content.object.sha256}
        want={{ kind: "url" }}
      >
        <FileArtifactViewer
          epicId={props.epicId}
          hostId={hostId}
          name={content.name}
          // The bytes a deleted file can be read from are the cloud's.
          object={{ ...content.object, status: "published" }}
          readSpan={props.readSpan}
          guard={null}
          // A deleted artifact has no version history to pick from.
          toolbarControls={null}
        />
      </ReachableDeletedObject>
    );
  const { manifest, entryPath } = content.version;
  if (!Object.hasOwn(manifest.files, entryPath))
    return <PreviewNote copy={NO_SAVED_COPY_COPY} />;
  const source: Extract<SandboxSource, { kind: "artifact" }> = {
    kind: "artifact",
    artifactId: props.artifactId,
    treePath: "",
    entryPath,
    manifest,
    readSpan: props.readSpan,
    resolveOutsideReference: NO_OUTSIDE_REFERENCE,
  };
  return (
    <ReachableDeletedObject
      key={manifest.files[entryPath].sha256}
      epicId={props.epicId}
      sha256={manifest.files[entryPath].sha256}
      want={{ kind: "range", offset: 0, length: 1 }}
    >
      <HtmlArtifactFrame source={source} title={props.title} />
    </ReachableDeletedObject>
  );
}

/**
 * Shows `children` only once the host can read the object they open: a
 * deleted artifact's bytes come from the cloud, which a task kept on this
 * machine does not use, so its viewer would open onto nothing. A file asks
 * for a URL, which starts no download of its own; an HTML page asks for its
 * entry page's first byte.
 */
function ReachableDeletedObject(props: {
  readonly epicId: string;
  readonly sha256: string;
  readonly want: EpicReadArtifactObjectWant;
  readonly children: ReactNode;
}): ReactNode {
  const client = useTabHostClient();
  const reach = useHostQuery({
    client,
    method: "epic.readArtifactObject",
    params: { epicId: props.epicId, sha256: props.sha256, want: props.want },
    // Kept apart from the viewer's own reads of this object, which poll and
    // renew on their own terms. The first answer decides, so it never polls
    // beside the viewer it mounts.
    cacheKeyIdentity: ["deleted-artifact-preview"],
    options: { enabled: true, poll: false },
  });
  const retry = (): void => {
    const hostId = client?.getActiveHostId() ?? null;
    if (showHostUpdateNeededForGesture(hostId)) return;
    if (hostId !== null) redialHostForRetry(hostId);
    void reach.refetch();
  };
  if (reach.data !== undefined) {
    if (reach.data.kind !== "unavailable") return props.children;
    // A download that failed may succeed when asked again; the others say
    // the host has no copy it can read.
    return reach.data.reason === "failed" ? (
      <PreviewFailed
        copy="Couldn't load this preview."
        fetching={reach.isFetching}
        onRetry={retry}
      />
    ) : (
      <PreviewNote copy={NO_SAVED_COPY_COPY} />
    );
  }
  if (reach.isError)
    return (
      <PreviewFailed
        copy="Couldn't load this preview."
        fetching={reach.isFetching}
        onRetry={retry}
      />
    );
  return <PreviewNote copy="Loading preview…" />;
}
