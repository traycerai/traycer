import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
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
} from "@/lib/artifacts/artifact-export";
import {
  INDEX_EXPORT_METHOD,
  readIndexedArtifactExport,
  readSingleIndexedArtifactExport,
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
import {
  getEpicSessionHandleHostId,
  handleHostClients,
  handleStreamClients,
} from "@/lib/registries/epic-session-registry";
import { displayTitle } from "@/lib/display-title";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import {
  readArtifactPin,
  useArtifactPinOn,
  type ArtifactPinView,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  epicIndexConfirmationOf,
  useEpicIndexConfirmation,
} from "./use-epic-index-question";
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
}

interface SingleExportInput extends ExportOutput {
  readonly epicId: string;
  readonly artifactId: string;
  readonly title: string;
}

interface ExportAuthority {
  readonly stream: ExportClient;
  readonly authorityEpoch: string;
  readonly viewerIsCurrent: () => boolean;
  readonly isCurrent: () => boolean;
  readonly watch: (abort: AbortController) => () => void;
}

function captureAuthority(
  handle: OpenEpicStoreHandle,
  session: ArtifactIndexSession,
  requester: HostClient<HostRpcRegistry> | null,
): ExportAuthority | null {
  if (requester === null) return null;
  const host = getEpicSessionHandleHostId(handle);
  const stream = handleStreamClients.get(handle);
  const context = requester.getRequestContext();
  const confirmation = epicIndexConfirmationOf(session);
  const { authorityEpoch } = session.store.getState();
  if (
    host === null ||
    stream === undefined ||
    context === null ||
    confirmation === null ||
    authorityEpoch === null
  )
    return null;

  const viewer = currentViewerGeneration();
  const viewerIsCurrent = (): boolean =>
    currentViewerGeneration() === viewer &&
    !context.isAborted &&
    requester.getRequestContext() === context;
  const isCurrent = (): boolean =>
    viewerIsCurrent() &&
    (host !== POOL_HOST_ID || context.cloudAuthorized) &&
    requester.getActiveHostId() === host &&
    (!handleHostClients.has(handle) ||
      handleHostClients.get(handle) === requester) &&
    getEpicSessionHandleHostId(handle) === host &&
    handleStreamClients.get(handle) === stream &&
    !stream.isClosed() &&
    epicIndexConfirmationOf(session) === confirmation;
  const watch = (abort: AbortController): (() => void) => {
    const check = (): void => {
      if (!isCurrent()) abort.abort(new Error("The export was interrupted."));
    };
    const release = [
      requester.onChange(check),
      requester.onCloudVerdictChanged(check),
      session.store.subscribe(check),
      stream.onClosed(check),
      subscribeViewerGeneration(check),
    ];
    context.abortSignal.addEventListener("abort", check);
    check();
    return () => {
      context.abortSignal.removeEventListener("abort", check);
      for (const stop of release) stop();
    };
  };
  return { stream, authorityEpoch, viewerIsCurrent, isCurrent, watch };
}

function planSupported(stream: ExportClient): boolean {
  return (
    stream.getMethodSupport(INDEX_EXPORT_METHOD) === "supported" &&
    supportsCurrentExportBody(stream.getMethodSchemaVersion(BODY_METHOD))
  );
}

/** Read capabilities from the serving stream where an export action is mounted. */
export function useIndexArtifactExportAvailability(
  session: ArtifactIndexSession,
): {
  readonly body: boolean;
  readonly plan: boolean;
} {
  const stream = handleStreamClients.get(useOpenEpicHandle()) ?? null;
  const support = useStreamMethodSupportFor(stream, INDEX_EXPORT_METHOD);
  const version = useStreamMethodSchemaVersionFor(stream, BODY_METHOD);
  const confirmation = useEpicIndexConfirmation(session);
  const body = confirmation !== null && supportsCurrentExportBody(version);
  return { body, plan: body && support === "supported" };
}

/** A menu can keep its row across a loss of standing, but needs a new answer to export it. */
export function useIndexArtifactExportRow(
  session: ArtifactIndexSession,
  artifactId: string | null,
): {
  readonly pin: ArtifactPinView | null;
  readonly confirmed: boolean;
} {
  const pin = useArtifactPinOn(session, artifactId, "row");
  const confirmation = useEpicIndexConfirmation(session);
  useEffect(() => {
    if (
      artifactId === null ||
      confirmation === null ||
      epicIndexConfirmationOf(session) !== confirmation ||
      session.pinAnswerConfirmed(artifactId) ||
      readArtifactPin(session, artifactId, "row").state !== "live"
    ) {
      return;
    }
    session.reanswerPin(artifactId);
  }, [artifactId, confirmation, session]);

  return {
    pin,
    confirmed: artifactId !== null && session.pinAnswerConfirmed(artifactId),
  };
}

export function useIndexArtifactExportAvailable(
  session: ArtifactIndexSession,
): boolean {
  return useIndexArtifactExportAvailability(session).plan;
}

interface IndexExportMutation {
  readonly input: IndexExportInput | SingleExportInput;
  readonly authority: ExportAuthority;
  readonly confirm: (() => Promise<boolean>) | undefined;
}

async function exportWithAuthority(
  { input, authority, confirm }: IndexExportMutation,
  fileSave: IFileSaveHost | null,
) {
  const abort = new AbortController();
  const stop = authority.watch(abort);
  try {
    if (confirm !== undefined && !(await confirm())) return null;
    abort.signal.throwIfAborted();
    const options = {
      client: authority.stream,
      authorityEpoch: authority.authorityEpoch,
      signal: abort.signal,
    };
    if ("request" in input && !planSupported(authority.stream)) return null;
    const { artifacts, planned, read, skipped } =
      "request" in input
        ? await readIndexedArtifactExport({
            ...options,
            request: input.request,
          })
        : await readSingleIndexedArtifactExport({
            ...options,
            epicId: input.epicId,
            artifactId: input.artifactId,
            title: input.title,
          });
    abort.signal.throwIfAborted();
    if (!authority.isCurrent()) throw new Error("The export was interrupted.");
    if ("request" in input && input.minimumPlanned === 2 && planned < 2) {
      throw new Error("Select at least two Markdown artifacts to export.");
    }
    const first = artifacts.at(0);
    if (first === undefined || read === 0)
      throw new Error("No artifacts could be exported.");
    const output = await createArtifactExport({
      artifacts,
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
      exportWithAuthority(request, fileSave),
    onSuccess: (result, { input, authority }) => {
      if (
        result === null ||
        result.saved === null ||
        !authority.viewerIsCurrent()
      )
        return;
      const { saved, written, skipped } = result;
      Analytics.getInstance().track(AnalyticsEvent.ArtifactExported, {
        format: input.format,
        artifact_count: written,
        include_nested:
          "request" in input &&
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

  function start(
    input: IndexExportInput,
    confirm: (() => Promise<boolean>) | undefined,
  ): void {
    if (running.current) return;
    if (input.request.epicId !== session.epicId) return;
    const request = epicIndexExportSelectionOpenRequestSchemaV10.safeParse(
      input.request,
    );
    const authority = captureAuthority(handle, session, requester);
    if (!request.success || authority === null || !authority.isCurrent()) {
      toast.error("The export is unavailable.");
      return;
    }
    if (!planSupported(authority.stream)) return;
    run(
      { input: { ...input, request: request.data }, authority, confirm },
      null,
    );
  }

  function startSingle(artifactId: string, format: ArtifactExportFormat): void {
    if (running.current) return;
    const authority = captureAuthority(handle, session, requester);
    if (authority === null || !authority.isCurrent()) return;
    if (
      !supportsCurrentExportBody(
        authority.stream.getMethodSchemaVersion(BODY_METHOD),
      )
    )
      return;
    const pinned = captureSingleExport(authority, session, artifactId);
    if (pinned === null) return;
    run(
      {
        input: {
          epicId: session.epicId,
          artifactId,
          title: pinned.title,
          format,
          archive: false,
          archiveTitle: null,
        },
        authority: pinned.authority,
        confirm: undefined,
      },
      pinned.release,
    );
  }

  function run(
    request: IndexExportMutation,
    release: (() => void) | null,
  ): void {
    running.current = true;
    void mutation
      .mutateAsync(request)
      .catch(() => undefined)
      .finally(() => {
        release?.();
        running.current = false;
      });
  }

  return { start, startSingle, isPending: mutation.isPending };
}

function captureSingleExport(
  authority: ExportAuthority,
  session: ArtifactIndexSession,
  artifactId: string,
): {
  readonly title: string;
  readonly authority: ExportAuthority;
  readonly release: () => void;
} | null {
  const read = () => readArtifactPin(session, artifactId, "row");
  const pinned = read();
  if (pinned.state !== "live" || !session.pinAnswerConfirmed(artifactId))
    return null;
  const { artifact } = pinned.row;
  if (!isMarkdownArtifactKind(artifact.kind)) return null;
  const release = session.acquirePin(artifactId, "row");
  const isCurrent = (): boolean => {
    const current = read();
    return (
      authority.isCurrent() &&
      session.pinAnswerConfirmed(artifactId) &&
      current.state === "live" &&
      current.row.artifact.kind === artifact.kind &&
      current.row.artifact.createdAt === artifact.createdAt
    );
  };
  const watch = (abort: AbortController): (() => void) => {
    const stopAuthority = authority.watch(abort);
    const checkPin = () => {
      if (!isCurrent()) abort.abort(new Error("The export was interrupted."));
    };
    const stopPin = session.store.subscribe(checkPin);
    checkPin();
    return () => {
      stopPin();
      stopAuthority();
    };
  };
  return {
    title: displayTitle(artifact.title, artifact.kind),
    authority: { ...authority, isCurrent, watch },
    release,
  };
}
