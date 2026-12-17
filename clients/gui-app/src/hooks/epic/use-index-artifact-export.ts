import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { IFileSaveHost } from "@traycer-clients/shared/platform/runner-host";
import { ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR } from "@traycer/protocol/host/epic/artifact-subscribe";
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

interface IndexExportInput {
  readonly request: EpicIndexExportSelectionOpenRequestV10;
  readonly format: ArtifactExportFormat;
  readonly archive: boolean;
  readonly archiveTitle: string | null;
  readonly minimumPlanned: 1 | 2;
}

interface ExportAuthority {
  readonly stream: ExportClient;
  readonly authorityEpoch: string;
  readonly viewerIsCurrent: () => boolean;
  readonly isCurrent: () => boolean;
  readonly watch: (abort: AbortController) => () => void;
}

function canReadGuardedBodies(
  version: { readonly major: number; readonly minor: number } | null,
): boolean {
  return (
    version?.major === 1 &&
    version.minor >= ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR
  );
}

function captureAuthority(
  handle: OpenEpicStoreHandle,
  session: ArtifactIndexSession | null,
  requester: HostClient<HostRpcRegistry> | null,
): ExportAuthority | null {
  if (session === null || requester === null) return null;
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

/** Read capabilities only where an export action is mounted. */
export function useIndexArtifactExportAvailable(
  session: ArtifactIndexSession,
): boolean {
  const stream = handleStreamClients.get(useOpenEpicHandle()) ?? null;
  const support = useStreamMethodSupportFor(stream, INDEX_EXPORT_METHOD);
  const version = useStreamMethodSchemaVersionFor(stream, BODY_METHOD);
  const confirmation = useEpicIndexConfirmation(session);
  return (
    support === "supported" &&
    stream?.subscribeAtVersion !== undefined &&
    canReadGuardedBodies(version) &&
    confirmation !== null
  );
}

interface IndexExportMutation {
  readonly input: IndexExportInput;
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
    const { artifacts, planned, read, skipped } =
      await readIndexedArtifactExport({
        client: authority.stream,
        authorityEpoch: authority.authorityEpoch,
        request: input.request,
        signal: abort.signal,
      });
    abort.signal.throwIfAborted();
    if (input.minimumPlanned === 2 && planned < 2) {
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

export function useIndexArtifactExport(session: ArtifactIndexSession | null) {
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
    if (input.request.epicId !== session?.epicId) return;
    const request = epicIndexExportSelectionOpenRequestSchemaV10.safeParse(
      input.request,
    );
    const authority = captureAuthority(handle, session, requester);
    if (!request.success || authority === null || !authority.isCurrent()) {
      toast.error("The export is unavailable.");
      return;
    }
    const stream = authority.stream;
    if (
      stream.getMethodSupport(INDEX_EXPORT_METHOD) !== "supported" ||
      stream.subscribeAtVersion === undefined ||
      !canReadGuardedBodies(stream.getMethodSchemaVersion(BODY_METHOD))
    )
      return;
    running.current = true;
    void mutation
      .mutateAsync({
        input: { ...input, request: request.data },
        authority,
        confirm,
      })
      .catch(() => undefined)
      .finally(() => {
        running.current = false;
      });
  }

  return { start, isPending: mutation.isPending };
}
