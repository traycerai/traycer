import {
  projectionDisplaysArtifactRecords,
  projectionHasCurrentArtifactMembership,
  projectionHasArtifactRecords,
} from "@/lib/registries/artifact-index-seam";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import { displayTitle } from "@/lib/display-title";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IFileSaveHost } from "@traycer-clients/shared/platform/runner-host";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  captureArtifactExportPeer,
  readArtifactExportWithRetry,
  waitForArtifactExportEdits,
  waitForArtifactExportStructure,
  hasPendingExportStructureWrites,
  readWhileArtifactExportReady,
} from "@/lib/artifacts/fresh-artifact-export";
import {
  ArtifactExportReadDeferred,
  readArtifactExportBodies,
  supportsCurrentExportBody,
} from "@/lib/artifacts/index-artifact-export";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  createArtifactExport,
  serializeArtifactMarkdown,
  type ArtifactExportFormat,
} from "@/lib/artifacts/artifact-export";
import {
  maxCheckedFiles,
  yieldExportTurn,
} from "@/lib/artifacts/export-markdown";
import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import { arrangeArtifactExport } from "@/lib/artifacts/artifact-export-selection";
import { exportIsTheRemedy } from "@/lib/epic-export-remedy";
import {
  ArtifactBodyUnavailableError,
  holdArtifactBody,
} from "@/lib/epic-replica-reads";
import {
  hasSeparateDownloadRoute,
  saveBlobToDiskWithAdmission,
  type SaveAdmission,
  type SavedFile,
} from "@/lib/files/save-blob-to-disk";
import { toastSavedFile } from "@/lib/files/saved-file-toast";
import { useOpenSavedFile } from "@/hooks/files/use-open-saved-file";
import { appLogger } from "@/lib/logger";
import { epicMutationKeys } from "@/lib/query-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useFileSaveHost } from "@/hooks/files/use-file-save-host";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { useEpicSessionHostClient } from "./use-epic-session-host-client";

interface ArtifactExportSelection {
  readonly id: string;
  readonly title: string;
}

export interface EpicExportArtifactsInput {
  readonly artifacts: readonly ArtifactExportSelection[];
  readonly format: ArtifactExportFormat;
  readonly archive: boolean;
  readonly archiveTitle: string | null;
  /**
   * Also export every Markdown artifact nested under the picked ones. Resolved
   * against the tree when the export runs, not when the menu rendered, so a
   * child added since is included. Either way the archive lays the exported
   * artifacts out as the tree.
   */
  readonly includeNested: boolean;
}

interface EpicExportArtifactsOutcome {
  readonly saved: SavedFile | null;
  /** Artifacts written, nested ones included. */
  readonly artifactCount: number;
  readonly skipped: number;
  /** Titles of the documents a paused task never received, so not written. */
  readonly leftOut: readonly string[];
}

const documentTitles = new Intl.ListFormat("en", { type: "conjunction" });

function leftOutSentence(titles: readonly string[]): string {
  const names = titles.slice(0, 3).map((title) => `“${title}”`);
  if (titles.length > 3) names.push(`${titles.length - 3} more`);
  const listed = documentTitles.format(names);
  return titles.length === 1
    ? `${listed} is not in the export because it was never downloaded to this computer.`
    : `${listed} are not in the export because they were never downloaded to this computer.`;
}

async function underWholeListAuthority(
  { store }: OpenEpicStoreHandle,
  includeNested: boolean,
  run: (admission: SaveAdmission) => Promise<EpicExportArtifactsOutcome>,
): Promise<EpicExportArtifactsOutcome> {
  const initial = store.getState();
  if (includeNested && !projectionHasArtifactRecords(initial))
    throw new Error("The export was interrupted.");
  const openedOn =
    initial.artifactRecordMode ?? initial.artifactRecordDisplayMode;
  const controller = new AbortController();
  const observe = (state: OpenEpicState): void => {
    if (controller.signal.aborted) return;
    const mode = state.artifactRecordMode ?? state.artifactRecordDisplayMode;
    const { poolTaskStatus } = state;
    // A replacement can show fresh rows before it publishes a matched mode.
    // Latch the reset so those rows cannot revive an archive of the old task.
    if (
      !state.snapshotLoaded ||
      state.writeSessionEnded ||
      state.accessLost ||
      state.epicDeleted !== null ||
      (poolTaskStatus !== null && poolTaskStatus !== "status-ready") ||
      !projectionDisplaysArtifactRecords(state) ||
      mode?.authorityEpoch !== openedOn?.authorityEpoch ||
      mode?.replicaGeneration !== openedOn?.replicaGeneration
    ) {
      controller.abort(new Error("The export was interrupted."));
    }
  };
  const stop = store.subscribe(observe);
  try {
    observe(initial);
    controller.signal.throwIfAborted();
    if (
      includeNested &&
      initial.artifactMembershipNeedsSnapshot &&
      !(await initial.refreshArtifactMembership())
    ) {
      throw new Error("The export was interrupted.");
    }
    return await run({
      signal: controller.signal,
      check: () => controller.signal.throwIfAborted(),
    });
  } finally {
    stop();
  }
}

interface HostExport {
  readonly handle: OpenEpicStoreHandle;
  readonly requester: HostClient<HostRpcRegistry> | null;
  readonly input: EpicExportArtifactsInput;
  readonly fileSave: IFileSaveHost | null;
}

async function exportLatestFromHost({
  handle,
  requester,
  input,
  fileSave,
}: HostExport): Promise<EpicExportArtifactsOutcome> {
  if (input.artifacts.length === 0)
    throw new Error("Select at least one artifact to export.");
  const peer = captureArtifactExportPeer(handle, requester);
  const initial = handle.store.getState();
  const mode = initial.artifactRecordMode ?? initial.artifactRecordDisplayMode;
  if (peer === null || mode?.pair !== "state1")
    throw new Error("The export was interrupted.");
  const abort = new AbortController();
  const check = () => {
    const state = handle.store.getState();
    const shown = state.artifactRecordMode ?? state.artifactRecordDisplayMode;
    if (
      !peer.isCurrent() ||
      !state.snapshotLoaded ||
      (shown !== null &&
        (shown.pair !== mode.pair ||
          shown.authorityEpoch !== mode.authorityEpoch ||
          shown.replicaGeneration !== mode.replicaGeneration))
    )
      abort.abort(new Error("The export was interrupted."));
  };
  const stop = peer.watch(check);
  try {
    check();
    const { artifacts, read, skipped } = await readArtifactExportWithRetry(
      abort.signal,
      async (signal, rememberProgress) => {
        await waitForArtifactExportStructure(handle, signal);
        const state = handle.store.getState();
        if (
          state.artifactRecordMode?.pair !== "state1" ||
          state.recordsTransportStatus !== "open"
        )
          throw new ArtifactExportReadDeferred();
        if (!(await state.refreshArtifactMembership()))
          throw new ArtifactExportReadDeferred();
        signal.throwIfAborted();
        const latest = handle.store.getState();
        if (hasPendingExportStructureWrites(latest))
          throw new ArtifactExportReadDeferred();
        const pickedIds = [...new Set(input.artifacts.map(({ id }) => id))];
        const picks = pickedIds.flatMap((id) => {
          const row = Object.hasOwn(latest.artifacts.byId, id)
            ? latest.artifacts.byId[id]
            : null;
          return row !== null && isMarkdownArtifactKind(row.kind)
            ? [{ id, title: displayTitle(row.title, row.kind) }]
            : [];
        });
        const version =
          peer.stream.getMethodSchemaVersion("artifact.subscribe");
        if (
          version === null &&
          peer.stream.getMethodSupport("artifact.subscribe") !== "unsupported"
        )
          throw new ArtifactExportReadDeferred();
        if (!supportsCurrentExportBody(version))
          throw new Error("The export is unavailable.");
        const plan = arrangeArtifactExport(latest, picks, input.includeNested);
        const ready = () =>
          handle.store.getState().recordsTransportStatus === "open";
        return readWhileArtifactExportReady(
          signal,
          handle.store.subscribe,
          ready,
          (signal) =>
            readArtifactExportBodies({
              client: peer.stream,
              format: input.format,
              epicId: handle.epicId,
              authorityEpoch: mode.authorityEpoch,
              sources: plan,
              planSkips: pickedIds.length - picks.length,
              beforeBody: (id, bodySignal) =>
                waitForArtifactExportEdits(handle, id, bodySignal),
              rememberProgress: input.archive
                ? (progress) =>
                    rememberProgress(() => (ready() ? progress() : null))
                : undefined,
              signal,
            }),
        );
      },
    );
    const first = artifacts.at(0);
    if (!first || read === 0)
      throw new Error("No artifacts could be exported.");
    const output = await createArtifactExport({
      artifacts,
      signal: abort.signal,
      readImage: peer.imageReader(abort.signal),
      format: input.format,
      archive: input.archive,
      skipUnreadable: true,
      archiveTitle: input.includeNested
        ? first.title
        : (input.archiveTitle ?? first.title),
    });
    check();
    return {
      saved: await saveBlobToDiskWithAdmission(
        output.blob,
        output.suggestedName,
        fileSave,
        {
          signal: abort.signal,
          check: () => {
            check();
            abort.signal.throwIfAborted();
          },
        },
      ),
      artifactCount: read,
      skipped,
      leftOut: [],
    };
  } finally {
    stop();
  }
}

export function useEpicExportArtifacts() {
  return useWholeListExport("host");
}

export function useEpicRecoveryExportArtifacts() {
  return useWholeListExport("recovery");
}

function useWholeListExport(source: "host" | "recovery") {
  const epicHandle = useOpenEpicHandle();
  const requester = useEpicSessionHostClient();
  const fileSave = useFileSaveHost();
  const openSaved = useOpenSavedFile();

  return useMutation<
    EpicExportArtifactsOutcome,
    Error,
    EpicExportArtifactsInput
  >({
    mutationKey: epicMutationKeys.exportArtifacts(),
    mutationFn: (input) =>
      source === "host"
        ? exportLatestFromHost({
            handle: epicHandle,
            requester,
            input,
            fileSave,
          })
        : underWholeListAuthority(
            epicHandle,
            input.includeNested,
            async (admission) => {
              const { check: checkAuthority } = admission;
              checkAuthority();
              const firstArtifact = input.artifacts.at(0);
              if (firstArtifact === undefined) {
                throw new Error("Select at least one artifact to export.");
              }
              // Artifact-room docs are only materialized while leased, and export is
              // the one fragment reader with no editor mounted behind it. Take a lease
              // per artifact for the duration of the read - without one, exporting a
              // body nobody has opened in this session reads as "still loading".
              //
              // ONE lease at a time, and the body is serialized before the next is
              // materialized. Holding them all was the byte spike the accountant
              // exists to prevent: a lease is what keeps a room resident, so retaining
              // every hold until the build made the whole selection hot at once, with
              // no bound on how much a user may select. Sequential MATERIALIZATION was
              // never the property that mattered - sequential RETENTION is.
              const current = epicHandle.store.getState();
              if (
                input.includeNested &&
                !projectionHasCurrentArtifactMembership(current)
              )
                throw new Error("The export was interrupted.");
              const picked = arrangeArtifactExport(
                current,
                input.artifacts,
                input.includeNested,
              );
              const pickedIds = new Set(
                input.artifacts.map((artifact) => artifact.id),
              );
              const titleById = new Map(
                picked.map((artifact) => [artifact.id, artifact.title]),
              );
              const serialized: Array<{
                readonly id: string;
                readonly title: string;
                readonly parentId: string | null;
                readonly markdown: string;
              }> = [];
              const leftOut: typeof picked = [];
              const stillLoading = (
                artifact: (typeof picked)[number],
              ): Error => {
                // The seam names the artifact by id; the user knows it by title. An
                // artifact the export added by nesting was never picked, so its
                // title alone would not say where it is.
                const nestedUnder =
                  pickedIds.has(artifact.id) || artifact.parentId === null
                    ? undefined
                    : titleById.get(artifact.parentId);
                return new Error(
                  nestedUnder === undefined
                    ? `“${artifact.title}” is still loading.`
                    : `“${artifact.title}”, nested under “${nestedUnder}”, is still loading.`,
                );
              };
              const serialize =
                input.format === "pdf" || picked.length > maxCheckedFiles
                  ? artifactDocumentBundle.markdown.serialize.bind(
                      artifactDocumentBundle.markdown,
                    )
                  : serializeArtifactMarkdown;
              for (const artifact of picked) {
                if (input.format === "markdown" && serialized.length)
                  await yieldExportTurn();
                checkAuthority();
                // A stale menu must not try to lease an object artifact as a Markdown body.
                const records = epicHandle.store.getState().artifacts.byId;
                if (
                  Object.hasOwn(records, artifact.id) &&
                  !isMarkdownArtifactKind(records[artifact.id].kind)
                ) {
                  throw new Error(
                    "Only Markdown artifacts can be exported as documents.",
                  );
                }
                const hold = await holdArtifactBody(
                  epicHandle,
                  artifact.id,
                  // NO LINGER. The release below was already ordered before the next
                  // materialize, but the lease bridge answers a last release by arming
                  // the 60s cooldown - a bet that the user is coming back to this
                  // body. An export reads each body once and moves on, so that bet is
                  // known wrong here, and taking it left every already-serialized body
                  // hot behind the one this loop thought was the only resident.
                  "immediate",
                  null,
                ).catch((cause: unknown) => {
                  checkAuthority();
                  if (cause instanceof ArtifactBodyUnavailableError) {
                    // Nothing more arrives for a task paused this way, so a document
                    // it never received must not hold back the ones that are here.
                    const { durabilityPauseReason } =
                      epicHandle.store.getState();
                    if (exportIsTheRemedy(durabilityPauseReason ?? null))
                      return null;
                    throw stillLoading(artifact);
                  }
                  throw cause;
                });
                if (hold === null) {
                  leftOut.push(artifact);
                  continue;
                }
                try {
                  checkAuthority();
                  serialized.push({
                    ...artifact,
                    markdown: serialize(hold.fragment),
                  });
                } finally {
                  // Before the next materialize, so at most one body is resident -
                  // including on the throw path, where the loop is abandoned. The
                  // `"immediate"` retention above is the other half of that claim:
                  // ordering the release early bounds nothing on its own if the
                  // release only arms a cooldown.
                  hold.release();
                }
              }
              checkAuthority();
              const firstLeftOut = leftOut.at(0);
              if (serialized.length === 0 && firstLeftOut !== undefined) {
                throw stillLoading(firstLeftOut);
              }
              const output = await createArtifactExport({
                artifacts: serialized,
                signal: admission.signal,
                format: input.format,
                archive: input.archive,
                archiveTitle: input.archiveTitle ?? firstArtifact.title,
              });
              checkAuthority();
              // No leases are held here any more - each was released as its body was
              // serialized - so `saveBlobToDisk` can block on native OS UI (a save
              // dialog, a share sheet) the user leaves open for minutes without
              // pinning a single room. That wait is why holding leases across the
              // build was worth removing rather than merely bounding.
              return {
                saved: await saveBlobToDiskWithAdmission(
                  output.blob,
                  output.suggestedName,
                  fileSave,
                  admission,
                ),
                artifactCount: serialized.length,
                skipped: 0,
                leftOut: leftOut.map((artifact) => artifact.title),
              };
            },
          ),
    onSuccess: ({ saved, artifactCount, skipped, leftOut }, input) => {
      if (saved !== null) {
        Analytics.getInstance().track(AnalyticsEvent.ArtifactExported, {
          format: input.format,
          artifact_count: artifactCount,
          include_nested: input.includeNested,
        });
        if (skipped > 0) {
          toast.warning(
            `Exported ${artifactCount} of ${artifactCount + skipped} artifacts.`,
          );
          return;
        }
        // No Share/Download split on this surface, deliberately: its controls
        // promise an "Export", which a share sheet honours as truthfully as a
        // save dialog does, so there is no mislabelled control to correct -
        // only a confirmation that must not claim a save the sheet never made.
        toastSavedFile(
          saved,
          openSaved.mutate,
          fileSave,
          hasSeparateDownloadRoute(fileSave) ? "share" : "save",
        );
        if (leftOut.length > 0) {
          toast.warning(leftOutSentence(leftOut), {
            duration: Infinity,
            closeButton: true,
          });
        }
      }
    },
    onError: (error, input) => {
      appLogger.errorSummary(
        "[artifact-export] export failed",
        { artifactCount: input.artifacts.length, format: input.format },
        error,
      );
      toastFromRunnerError(error, "Failed to export artifacts");
    },
  });
}
