import type { FileSaveViewer } from "@traycer-clients/shared/platform/runner-host";
import { readArtifactIdentity } from "@/lib/registries/artifact-record-port";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { useStore } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { IFileSaveHost } from "@traycer-clients/shared/platform/runner-host";
import {
  epicIndexExportSelectionOpenRequestSchemaV10,
  type EpicIndexExportSelectionOpenRequestV10,
} from "@traycer/protocol/host/epic/index-export";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { toast } from "sonner";
import { useFileSaveHost } from "@/hooks/files/use-file-save-host";
import { useOpenSavedFile } from "@/hooks/files/use-open-saved-file";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  createArtifactExport,
  type ArtifactExportFormat,
  type ArtifactImageReader,
} from "@/lib/artifacts/artifact-export";
import {
  INDEX_EXPORT_METHOD,
  ArtifactExportReadDeferred,
  readIndexedArtifactExport,
  supportsCurrentExportBody,
} from "@/lib/artifacts/index-artifact-export";
import {
  hasSeparateDownloadRoute,
  saveBlobToDiskWithAdmission,
} from "@/lib/files/save-blob-to-disk";
import { toastSavedFile } from "@/lib/files/saved-file-toast";
import {
  useStreamMethodSchemaVersionFor,
  useStreamMethodSupportFor,
} from "@/lib/host/stream-runtime-context";
import { epicMutationKeys } from "@/lib/query-keys";
import { handleStreamClients } from "@/lib/registries/epic-session-registry";
import {
  captureArtifactExportPeer,
  readArtifactExportWithRetry,
  waitForArtifactExportEdits,
  waitForArtifactExportStructure,
  readWhileArtifactExportReady,
} from "@/lib/artifacts/fresh-artifact-export";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

import { useEpicSessionHostClient } from "./use-epic-session-host-client";

const BODY_METHOD = "artifact.subscribe";
type ExportClient = IHostStreamClient<HostStreamRpcRegistry>;

interface ExportOutput {
  readonly format: ArtifactExportFormat;
  readonly archive: boolean;
  readonly archiveTitle: string | null;
}

interface IndexExportInput extends ExportOutput {
  readonly request: EpicIndexExportSelectionOpenRequestV10;
  readonly minimumPlanned: 1 | 2;
  readonly rowId: string | null;
}

interface ExportAuthority {
  readonly imageReader: (signal: AbortSignal) => ArtifactImageReader;
  readonly stream: ExportClient;
  readonly authorityEpoch: string;
  readonly ready: () => boolean;
  readonly watchReadiness: (check: () => void) => () => void;
  readonly viewer: FileSaveViewer;
  readonly viewerIsCurrent: () => boolean;
  readonly isCurrent: () => boolean;
  readonly watch: (abort: AbortController) => () => void;
}

function captureAuthority(
  handle: OpenEpicStoreHandle,
  session: ArtifactIndexSession,
  requester: HostClient<HostRpcRegistry> | null,
  rowId: string | null,
): ExportAuthority | null {
  const peer = captureArtifactExportPeer(handle, requester);
  const { authorityEpoch } = session.store.getState();
  if (peer === null || authorityEpoch === null) return null;
  const pin = rowId === null ? null : readArtifactPin(session, rowId, "row");
  const drawn = pin?.state === "pending" ? pin.previous : pin;
  const pressed =
    rowId === null ? null : readArtifactIdentity(session, rowId, null);
  const row =
    pressed === "refuted"
      ? null
      : (pressed ?? (drawn?.state === "live" ? drawn.row.artifact : null));
  const identity =
    row === null ? null : { kind: row.kind, createdAt: row.createdAt };
  const isCurrent = () => {
    const state = session.store.getState();
    return (
      peer.isCurrent() &&
      (rowId === null ||
        readArtifactIdentity(session, rowId, identity) !== "refuted") &&
      (state.authorityEpoch === null || state.authorityEpoch === authorityEpoch)
    );
  };
  const ready = () => {
    const state = session.store.getState();
    return state.indexConfirmed && state.authorityEpoch === authorityEpoch;
  };
  const watch = (abort: AbortController): (() => void) => {
    const check = () => {
      if (!isCurrent()) abort.abort(new Error("The export was interrupted."));
    };
    const release = [peer.watch(check), session.store.subscribe(check)];
    if (rowId !== null) release.push(session.acquirePin(rowId, "row"));
    check();
    return () => {
      for (const stop of release) stop();
    };
  };
  return {
    stream: peer.stream,
    imageReader: peer.imageReader,
    authorityEpoch,
    ready,
    watchReadiness: session.store.subscribe,
    viewer: peer.viewer,
    viewerIsCurrent: peer.viewerIsCurrent,
    isCurrent,
    watch,
  };
}

function planSupported(stream: ExportClient): boolean {
  return (
    stream.getMethodSupport(INDEX_EXPORT_METHOD) === "supported" &&
    supportsCurrentExportBody(stream.getMethodSchemaVersion(BODY_METHOD))
  );
}

/** Read capabilities from the serving stream where an export action is mounted. */
export function useIndexArtifactExportAvailable(
  session: ArtifactIndexSession,
): boolean {
  const stream = handleStreamClients.get(useOpenEpicHandle()) ?? null;
  const support = useStreamMethodSupportFor(stream, INDEX_EXPORT_METHOD);
  const bodySupport = useStreamMethodSupportFor(stream, BODY_METHOD);
  const version = useStreamMethodSchemaVersionFor(stream, BODY_METHOD);
  const hasEpoch = useStore(
    session.store,
    (state) => state.authorityEpoch !== null,
  );
  const body =
    hasEpoch &&
    stream !== null &&
    bodySupport !== "unsupported" &&
    (version === null || supportsCurrentExportBody(version));
  return body && support !== "unsupported";
}

interface IndexExportMutation {
  readonly input: IndexExportInput;
  readonly authority: ExportAuthority;
}

async function readPlanWithLocalEdits(
  handle: OpenEpicStoreHandle,
  options: Parameters<typeof readIndexedArtifactExport>[0],
) {
  const edits = new Set<string>();
  const noteLocalEdits = (): void => {
    for (const id of handle.undeliveredBodyIds?.() ?? []) edits.add(id);
  };
  const stop = handle.observeBodyDelivery?.(noteLocalEdits);
  try {
    // Include edits that finish while the plan is still being answered.
    noteLocalEdits();
    return await readIndexedArtifactExport({
      ...options,
      sawLocalEdit: (id) => edits.has(id),
      beforeBody: (id, bodySignal) => {
        const delivery = waitForArtifactExportEdits(handle, id, bodySignal);
        if (delivery !== undefined) edits.add(id);
        return delivery;
      },
    });
  } finally {
    stop?.();
  }
}

async function exportWithAuthority(
  { input, authority }: IndexExportMutation,
  fileSave: IFileSaveHost | null,
  handle: OpenEpicStoreHandle,
) {
  const abort = new AbortController();
  const stop = authority.watch(abort);
  try {
    const { artifacts, planned, read, skipped } =
      await readArtifactExportWithRetry(
        abort.signal,
        (signal, rememberProgress, notePlanProgress) =>
          readWhileArtifactExportReady(
            signal,
            authority.watchReadiness,
            authority.ready,
            async (signal) => {
              await waitForArtifactExportStructure(handle, signal);
              const { stream, authorityEpoch } = authority;
              if (stream.getMethodSupport(BODY_METHOD) === "unsupported")
                throw new Error("The export is unavailable.");
              if (stream.getMethodSchemaVersion(BODY_METHOD) === null)
                throw new ArtifactExportReadDeferred();
              if (stream.getMethodSupport(INDEX_EXPORT_METHOD) === "unknown")
                throw new ArtifactExportReadDeferred();
              if (!planSupported(stream))
                throw new Error("The export is unavailable.");
              return readPlanWithLocalEdits(handle, {
                client: stream,
                format: input.format,
                request: input.request,
                authorityEpoch,
                signal,
                notePlanProgress,
                ...(input.archive
                  ? {
                      rememberProgress: (progress) =>
                        rememberProgress(() =>
                          authority.ready() ? progress() : null,
                        ),
                    }
                  : {}),
              });
            },
          ),
      );
    abort.signal.throwIfAborted();
    if (!authority.isCurrent()) throw new Error("The export was interrupted.");
    if (input.minimumPlanned === 2 && planned < 2) {
      throw new Error("Select at least two Markdown artifacts to export.");
    }
    const first = artifacts.at(0);
    if (first === undefined || read === 0)
      throw new Error("No artifacts could be exported.");
    const output = await createArtifactExport({
      artifacts,
      signal: abort.signal,
      readImage: authority.imageReader(abort.signal),
      format: input.format,
      archive: input.archive,
      archiveTitle: input.archiveTitle ?? first.title,
      skipUnreadable: true,
    });
    return {
      saved: await saveBlobToDiskWithAdmission(
        output.blob,
        output.suggestedName,
        fileSave,
        {
          signal: abort.signal,
          viewer: authority.viewer,
          check: () => {
            abort.signal.throwIfAborted();
            if (!authority.isCurrent())
              throw new Error("The export was interrupted.");
          },
        },
      ),
      written: read,
      skipped,
    };
  } finally {
    stop();
  }
}

export function useIndexArtifactExport(session: ArtifactIndexSession) {
  const handle = useOpenEpicHandle();
  const requester = useEpicSessionHostClient();
  const fileSave = useFileSaveHost();
  const openSaved = useOpenSavedFile();
  const running = useRef(false);

  const mutation = useMutation({
    mutationKey: epicMutationKeys.exportArtifacts(),
    mutationFn: (request: IndexExportMutation) =>
      exportWithAuthority(request, fileSave, handle),
    onSuccess: (result, { input, authority }) => {
      if (result.saved === null || !authority.viewerIsCurrent()) return;
      const { saved, written, skipped } = result;
      Analytics.getInstance().track(AnalyticsEvent.ArtifactExported, {
        format: input.format,
        artifact_count: written,
        include_nested:
          input.request.selection.kind === "selection" &&
          input.request.selection.includeNested,
      });
      if (skipped > 0) {
        toast.warning(`Exported ${written} of ${written + skipped} artifacts.`);
        return;
      }
      toastSavedFile(
        saved,
        openSaved.mutate,
        fileSave,
        hasSeparateDownloadRoute(fileSave) ? "share" : "save",
      );
    },
    onError: (error, { authority }) => {
      if (authority.viewerIsCurrent())
        toastFromRunnerError(error, "Failed to export artifacts");
    },
  });

  function start(input: IndexExportInput): void {
    if (running.current || input.request.epicId !== session.epicId) return;
    const request = epicIndexExportSelectionOpenRequestSchemaV10.safeParse(
      input.request,
    );
    const authority = captureAuthority(handle, session, requester, input.rowId);
    if (!request.success || authority === null || !authority.isCurrent()) {
      toast.error("Failed to export artifacts");
      return;
    }
    run({ input: { ...input, request: request.data }, authority });
  }

  function startRow(
    artifactId: string,
    format: ArtifactExportFormat,
    includeNested: boolean,
  ): void {
    start({
      request: {
        epicId: session.epicId,
        selection: {
          kind: "selection",
          selection: { positions: [], include: [artifactId], exclude: [] },
          includeNested,
        },
      },
      format,
      archive: includeNested,
      archiveTitle: null,
      minimumPlanned: 1,
      rowId: artifactId,
    });
  }

  function run(request: IndexExportMutation): void {
    running.current = true;
    void mutation
      .mutateAsync(request)
      .catch(() => undefined)
      .finally(() => {
        running.current = false;
      });
  }

  return { start, startRow, isPending: mutation.isPending };
}
