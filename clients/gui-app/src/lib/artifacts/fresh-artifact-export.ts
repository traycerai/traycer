import type { FileSaveViewer } from "@traycer-clients/shared/platform/runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import {
  composeRequestAbort,
  untilAborted,
} from "@traycer-clients/shared/auth/request-abort";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { backoffFor } from "@traycer/protocol/host-transport/backoff";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { UNARY_RESPONSE_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
import {
  getEpicSessionHandleHostId,
  handleHostClients,
  handleStreamClients,
} from "@/lib/registries/epic-session-registry";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import {
  ArtifactExportPlanUnavailable,
  ArtifactExportReadDeferred,
  type IndexedArtifactExport,
} from "./index-artifact-export";
import type { ArtifactImageReader } from "./artifact-export";

interface ExportPeer {
  readonly imageReader: (signal: AbortSignal) => ArtifactImageReader;
  readonly stream: IHostStreamClient<HostStreamRpcRegistry>;
  readonly viewer: FileSaveViewer;
  readonly viewerIsCurrent: () => boolean;
  readonly isCurrent: () => boolean;
  readonly watch: (check: () => void) => () => void;
}

export function captureArtifactExportViewer(): FileSaveViewer {
  const generation = currentViewerGeneration();
  return {
    userId: useAuthStore.getState().profile?.userId ?? null,
    isCurrent: () => generation === currentViewerGeneration(),
  };
}

/** The serving task and viewer for the whole export, including the save picker. */
export function captureArtifactExportPeer(
  handle: OpenEpicStoreHandle,
  requester: HostClient<HostRpcRegistry> | null,
): ExportPeer | null {
  if (requester === null) return null;
  const host = getEpicSessionHandleHostId(handle);
  const stream = handleStreamClients.get(handle);
  const context = requester.getRequestContext();
  if (host === null || stream === undefined || context === null) return null;
  const viewer = captureArtifactExportViewer();
  const viewerIsCurrent = () =>
    viewer.isCurrent() &&
    !context.isAborted &&
    requester.getRequestContext() === context;
  const isCurrent = () => {
    const state = handle.store.getState();
    return (
      viewerIsCurrent() &&
      (host !== POOL_HOST_ID || context.cloudAuthorized) &&
      requester.getActiveHostId() === host &&
      (!handleHostClients.has(handle) ||
        handleHostClients.get(handle) === requester) &&
      getEpicSessionHandleHostId(handle) === host &&
      handleStreamClients.get(handle) === stream &&
      !stream.isClosed() &&
      !state.writeSessionEnded &&
      !state.accessLost &&
      state.epicDeleted === null
    );
  };
  const watch = (check: () => void) => {
    const release = [
      requester.onChange(check),
      requester.onCloudVerdictChanged(check),
      handle.store.subscribe(check),
      stream.onClosed(check),
      subscribeViewerGeneration(check),
    ];
    context.abortSignal.addEventListener("abort", check);
    return () => {
      context.abortSignal.removeEventListener("abort", check);
      for (const stop of release) stop();
    };
  };
  const imageReader = (signal: AbortSignal): ArtifactImageReader => {
    let remaining = UNARY_RESPONSE_TIMEOUT_MS;
    // Only misses spend the shared host budget. Cached pictures can still
    // load after an earlier download has exhausted it.
    const limitHostRead =
      (read: ImageBytesFetcher): ImageBytesFetcher =>
      async (hash, caller) => {
        if (remaining <= 0) throw new Error("Attachment download timed out.");
        const started = performance.now();
        const budget = composeRequestAbort(caller, remaining);
        try {
          return await untilAborted(read(hash, budget.signal), budget.signal);
        } finally {
          budget.clear();
          remaining = budget.signal.aborted
            ? 0
            : Math.max(0, remaining - (performance.now() - started));
        }
      };
    return async (artifactId, hash) => {
      const { epicImageFetcher } =
        await import("@/lib/attachments/use-attachment-blob-src");
      signal.throwIfAborted();
      if (!isCurrent()) throw new Error("The export was interrupted.");
      const reader = epicImageFetcher(
        handle,
        {
          hostId: host,
          epicId: handle.epicId,
          artifactId,
          client: requester,
          hostVersion: null,
          imageWaitsFor: null,
        },
        context.identity.userId,
        { identitySignal: context.abortSignal, limitHostRead },
      );
      const deadline = composeRequestAbort(
        signal,
        remaining + UNARY_RESPONSE_TIMEOUT_MS,
      );
      try {
        return await reader.fetch(hash, deadline.signal);
      } finally {
        deadline.clear();
      }
    };
  };
  return { stream, viewer, viewerIsCurrent, isCurrent, watch, imageReader };
}

/**
 * Each attempt has its own plan and bodies. Renew the idle limit when
 * either the plan rows or the completed bodies reach a new best across
 * attempts. On expiry, keep only the current attempt's partial archive.
 */
export async function readArtifactExportWithRetry(
  lifetime: AbortSignal,
  read: (
    signal: AbortSignal,
    rememberProgress: (progress: () => IndexedArtifactExport | null) => void,
    notePlanProgress: (rows: number) => void,
  ) => Promise<IndexedArtifactExport>,
): Promise<IndexedArtifactExport> {
  lifetime.throwIfAborted();
  const budget = new AbortController();
  const cancel = () => budget.abort(lifetime.reason);
  const timeout = new DOMException("The request timed out.", "TimeoutError");
  const expire = () => budget.abort(timeout);
  let timer = setTimeout(expire, UNARY_RESPONSE_TIMEOUT_MS);
  let mostRead = 0;
  let mostPlanned = 0;
  let unavailablePlans = 0;
  const renewIdleLimit = (): void => {
    unavailablePlans = 0;
    clearTimeout(timer);
    timer = setTimeout(expire, UNARY_RESPONSE_TIMEOUT_MS);
  };
  const { initialDelayMs, maxDelayMs, sleep } = DEFAULT_TRANSPORT_RETRY_POLICY;
  lifetime.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      budget.signal.throwIfAborted();
      let attemptIsReading = true;
      let delay = initialDelayMs;
      const attempt: { progress: (() => IndexedArtifactExport | null) | null } =
        { progress: null };
      try {
        return await untilAborted(
          read(
            budget.signal,
            (progress) => {
              if (!attemptIsReading || budget.signal.aborted) return;
              attempt.progress = progress;
              const read = progress()?.read ?? 0;
              if (read <= mostRead) return;
              mostRead = read;
              renewIdleLimit();
            },
            (rows) => {
              if (
                !attemptIsReading ||
                budget.signal.aborted ||
                rows <= mostPlanned
              )
                return;
              mostPlanned = rows;
              renewIdleLimit();
            },
          ),
          budget.signal,
        );
      } catch (error) {
        lifetime.throwIfAborted();
        const partial =
          error === timeout ? (attempt.progress?.() ?? null) : null;
        if (partial !== null) return partial;
        if (!(error instanceof ArtifactExportReadDeferred)) throw error;
        if (error instanceof ArtifactExportPlanUnavailable) {
          delay = backoffFor(unavailablePlans, initialDelayMs, maxDelayMs);
          unavailablePlans += 1;
        } else {
          unavailablePlans = 0;
        }
      } finally {
        attemptIsReading = false;
      }
      await untilAborted(sleep(delay), budget.signal);
    }
  } catch (error) {
    lifetime.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    lifetime.removeEventListener("abort", cancel);
  }
}

export function hasPendingExportStructureWrites(state: OpenEpicState): boolean {
  return (
    Object.keys(state.occupiedWriteFields).some(
      (key) => key.startsWith("rename:") || key.startsWith("reparent:"),
    ) ||
    state.writeCommands.some(
      ({ state, intent }) =>
        state === "pending" &&
        (intent.kind === "rename-artifact" ||
          intent.kind === "reparent-artifact" ||
          intent.kind === "delete-artifact"),
    )
  );
}

export async function waitForArtifactExportStructure(
  { store }: OpenEpicStoreHandle,
  signal: AbortSignal,
): Promise<void> {
  if (!hasPendingExportStructureWrites(store.getState())) return;
  const ready = Promise.withResolvers<void>();
  const stop = store.subscribe((state) => {
    if (!hasPendingExportStructureWrites(state)) ready.resolve();
  });
  try {
    if (!hasPendingExportStructureWrites(store.getState())) return;
    await untilAborted(ready.promise, signal);
  } finally {
    stop();
  }
}

export function waitForArtifactExportEdits(
  handle: OpenEpicStoreHandle,
  artifactId: string,
  signal: AbortSignal,
): Promise<void> | undefined {
  const readDelivery = () => handle.readBodyDelivery?.(artifactId);
  const pending = () => {
    const delivery = readDelivery();
    return delivery?.owed === true || delivery?.inFlight === true;
  };
  if (!pending()) return;
  const ready = Promise.withResolvers<void>();
  const check = () => {
    if (!pending()) ready.resolve();
  };
  const stop = handle.observeBodyDelivery?.(check);
  check();
  return untilAborted(ready.promise, signal).finally(() => stop?.());
}

/** A read attempt owns one uninterrupted set of answers. The export can ask again. */
export async function readWhileArtifactExportReady<T>(
  signal: AbortSignal,
  watch: (check: () => void) => () => void,
  ready: () => boolean,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const attempt = new AbortController();
  const cancel = () => attempt.abort(signal.reason);
  const defer = () => {
    if (!ready()) attempt.abort(new ArtifactExportReadDeferred());
  };
  const stop = watch(defer);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    defer();
    attempt.signal.throwIfAborted();
    return await untilAborted(read(attempt.signal), attempt.signal);
  } finally {
    signal.removeEventListener("abort", cancel);
    attempt.abort();
    stop();
  }
}
