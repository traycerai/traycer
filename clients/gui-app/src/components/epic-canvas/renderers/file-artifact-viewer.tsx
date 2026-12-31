import { DocumentSignInRequired } from "@/components/host/host-sign-in-again";
import { useHostNeedsSignIn } from "@/hooks/host/use-host-credential-status";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { MediaArtifactContent } from "./media-artifact-content";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import { MAX_ASSET_BYTES } from "@traycer/protocol/host/asset-stream-schemas";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { EpicIndexLocalObjectRef } from "@traycer/protocol/host/epic/index-subscribe";
import type { IFileSaveHost } from "@traycer-clients/shared/platform/runner-host";
import { Button } from "@/components/ui/button";
import {
  ImagePreview,
  DEFAULT_ANIMATION_MS,
} from "@/components/epic-canvas/image-preview/image-preview";
import { PdfPreviewLazy } from "@/components/epic-canvas/pdf-preview/pdf-preview-lazy";
import { DocxPreviewLazy } from "@/components/epic-canvas/docx-preview/docx-preview-lazy";
import { PptxPreviewLazy } from "@/components/epic-canvas/pptx-preview/pptx-preview-lazy";
import { useBlobObjectUrl } from "@/hooks/files/use-blob-object-url";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useFileSaveHost } from "@/hooks/files/use-file-save-host";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import {
  canDownloadToDevice,
  downloadBlobToDeviceWithAdmission,
  hasSeparateDownloadRoute,
  saveBlobToDiskWithAdmission,
  type SaveAdmission,
} from "@/lib/files/save-blob-to-disk";
import {
  artifactFileViewer,
  type ArtifactFileViewer,
} from "@/lib/files/artifact-file-viewer";
import {
  ArtifactBytesUnavailableError,
  readArtifactBlob,
  readArtifactBlobPrefix,
} from "@/lib/files/read-artifact-blob";
import { canImageStillCome } from "@/lib/attachments/can-image-still-come";
import {
  useAwaitedRead,
  useReadRetries,
} from "@/components/html-artifact/use-awaited-read";
import { hostQueryKeys } from "@/lib/query-keys";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  objectAccess,
  type ArtifactObjectGuard,
} from "@/lib/sandbox/artifact-serving/artifact-object-guard";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving/artifact-server";

function isTooLargeForPreview(
  kind: ArtifactFileViewer | null,
  byteLength: number,
): boolean {
  // Full-blob viewers buffer the entire file in renderer memory; cap them at
  // the same byte limit as the asset stream so a large artifact (up to 1 GiB)
  // never OOMs the tab on open. Download stays available.
  return (
    kind !== null &&
    kind !== "audio" &&
    kind !== "video" &&
    kind !== "text" &&
    byteLength > MAX_ASSET_BYTES
  );
}

/**
 * The host lists a file whose contents have not arrived as an empty one of no
 * known type that is still to be sent.
 */
function contentsNotArrived(object: EpicIndexLocalObjectRef): boolean {
  return (
    object.byteLength === 0 &&
    object.status === "queued" &&
    object.mediaType === "application/octet-stream"
  );
}

/** The answer belongs to the upload state when the request began. */
class PreviewReadError extends Error {
  readonly final: boolean;

  constructor(cause: unknown, published: boolean) {
    super("Couldn't load this file.", { cause });
    this.final =
      cause instanceof ArtifactBytesUnavailableError
        ? cause.final || (cause.reason === "missing" && published)
        : cause instanceof HostRpcError && !canImageStillCome(cause);
  }
}

function previewFallbackMessage(
  tooLargeForPreview: boolean,
  notArrived: boolean,
  kind: ArtifactFileViewer | null,
): string {
  if (tooLargeForPreview) {
    return "This file is too large to preview. Save it to open it.";
  }
  if (kind === null && !notArrived) {
    return "No preview is available. Save the file to open it.";
  }
  return "Loading file…";
}

function FileArtifactStatusFallback(props: {
  readonly hostId: string;
  readonly name: string;
  readonly actions: ReactNode;
  /** The file won't come by itself. */
  readonly isError: boolean;
  /** Its contents have yet to be sent, so no read of them runs. */
  readonly notArrived: boolean;
  /** The last read failed, and the file can still come. */
  readonly failedForNow: boolean;
  readonly tooLargeForPreview: boolean;
  readonly kind: ArtifactFileViewer | null;
  readonly onReadAgain: () => void;
}) {
  const signIn = useHostNeedsSignIn(props.hostId);
  const { shown, retry } = useAwaitedRead({
    failed: props.failedForNow || props.notArrived,
    onRetry: props.onReadAgain,
  });
  const loading =
    !props.tooLargeForPreview && (props.kind !== null || props.notArrived);
  const failed = loading && (props.isError || shown === "failed");
  const offersRetry = failed || (loading && shown === "slow");
  const onRetry = (): void => {
    if (showHostUpdateNeededForGesture(props.hostId)) return;
    redialHostForRetry(props.hostId);
    retry();
  };
  const waiting = loading && !failed;
  const header = (
    <FileArtifactHeader name={props.name} actions={props.actions} />
  );
  if (waiting && signIn)
    return (
      <>
        {header}
        <DocumentSignInRequired />
      </>
    );
  return (
    <>
      {header}
      <div
        role="status"
        className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-muted-foreground"
      >
        {waiting && shown === "nothing" ? null : (
          <p>
            {failed
              ? "Couldn't load this file."
              : previewFallbackMessage(
                  props.tooLargeForPreview,
                  props.notArrived,
                  props.kind,
                )}
          </p>
        )}
        {offersRetry ? (
          <Button variant="outline" size="sm" onClick={onRetry}>
            Retry
          </Button>
        ) : null}
      </div>
    </>
  );
}

/**
 * Whether a file's preview is read now: one it has a viewer for, small
 * enough, and not refused by its guard for now. A refused preview is read
 * again once the object may be read, rather than staying failed.
 */
function readsPreview(
  kind: ArtifactFileViewer | null,
  mediaKind: "audio" | "video" | null,
  tooLargeForPreview: boolean,
  access: "send" | "wait" | "refused",
): boolean {
  return (
    kind !== null &&
    mediaKind === null &&
    !tooLargeForPreview &&
    access !== "refused"
  );
}

/** A preview is shared. Its two viewers can both see the same failure, but
 * only one of them should start the next read. */
function usePreviewRetries({
  query,
  previewKey,
  enabled,
  access,
  guard,
  sha256,
}: {
  readonly query: UseQueryResult<Blob>;
  readonly previewKey: QueryKey;
  readonly enabled: boolean;
  readonly access: "send" | "wait" | "refused";
  readonly guard: ArtifactObjectGuard | null;
  readonly sha256: string;
}) {
  const queryClient = useQueryClient();
  const final =
    access === "refused" ||
    (query.error instanceof PreviewReadError && query.error.final);
  const failures = query.errorUpdateCount;
  useReadRetries(
    enabled && !final && query.isError && !query.isFetching ? failures : null,
    query.errorUpdatedAt,
    () => {
      const current = queryClient.getQueryState(previewKey);
      if (
        current?.fetchStatus !== "idle" ||
        current.errorUpdateCount !== failures ||
        current.status !== "error" ||
        objectAccess(guard, sha256) === "refused"
      )
        return;
      void query.refetch();
    },
  );
  const retry = (): void => {
    if (enabled && objectAccess(guard, sha256) !== "refused")
      void queryClient.resetQueries({ queryKey: previewKey, exact: true });
  };
  return { final, retry };
}

export function FileArtifactViewer(props: {
  readonly scrollInstanceId?: string;
  readonly epicId: string;
  readonly hostId: string;
  readonly name: string;
  /** An `unknown` status reads like any unpublished object: from the host. */
  readonly object: EpicIndexLocalObjectRef;
  readonly readSpan: ArtifactReadSpan;
  /**
   * What the file's reads and its own address requests are held to, `null`
   * for the tile's own host. Bytes read under another scope are not served
   * from cache.
   */
  readonly guard: ArtifactObjectGuard | null;
  /** Shown first among the file's actions, in whichever toolbar it has. */
  readonly toolbarControls: ReactNode;
}) {
  const { object, name } = props;
  const viewerUserId = useCloudChatViewerId();
  const notArrived = contentsNotArrived(object);
  const kind = notArrived ? null : artifactFileViewer(name, object.mediaType);
  const mediaKind = kind === "audio" || kind === "video" ? kind : null;
  const tooLargeForPreview = isTooLargeForPreview(kind, object.byteLength);
  const fileSave = useFileSaveHost();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const content = {
    sha256: object.sha256,
    byteLength: object.byteLength,
    mediaType: object.mediaType,
  };
  const fullBlobQueryFn = ({
    signal,
  }: {
    signal: AbortSignal;
  }): Promise<Blob> => readArtifactBlob(content, props.readSpan, signal);
  const previewQueryFn = async ({
    signal,
  }: {
    signal: AbortSignal;
  }): Promise<Blob> => {
    const published = object.status === "published";
    try {
      return await (kind === "text"
        ? readArtifactBlobPrefix(
            content,
            props.readSpan,
            signal,
            TEXT_PREVIEW_BYTES,
          )
        : readArtifactBlob(content, props.readSpan, signal));
    } catch (error) {
      signal.throwIfAborted();
      throw new PreviewReadError(error, published);
    }
  };
  const fullBlobOptions = queryOptions({
    queryKey: [
      ...hostQueryKeys.methodScope(props.hostId, "epic.readArtifactObject"),
      {
        epicId: props.epicId,
        content,
        want: "blob",
        readScope: props.guard?.scope ?? null,
      },
      viewerUserId,
    ],
    queryFn: fullBlobQueryFn,
    meta: stampHostRpcMethod(undefined, "epic.readArtifactObject"),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  });
  const access = objectAccess(props.guard, object.sha256);
  const previewKey = [
    ...fullBlobOptions.queryKey,
    { preview: kind === "text" ? TEXT_PREVIEW_BYTES : "whole" },
  ] as const;
  const enabled = readsPreview(kind, mediaKind, tooLargeForPreview, access);
  const query = useQuery(
    queryOptions({
      queryKey: previewKey,
      queryFn: previewQueryFn,
      meta: fullBlobOptions.meta,
      enabled,
      staleTime: Infinity,
      gcTime: 60_000,
      retry: false,
      retryOnMount: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    }),
  );
  const { final, retry } = usePreviewRetries({
    query,
    previewKey,
    enabled,
    access,
    guard: props.guard,
    sha256: object.sha256,
  });
  const lifetime = useViewerLifetime();
  // Under a guard, a press reads the whole file through its own tile's
  // reader, never joining a read another press started: that press's tile
  // may have closed, ending its reader's reads with it. The read ends with
  // this viewer, letting go of what it holds while it waits, such as the
  // pin's answer. What is read is kept for the next press in the full file's
  // own entry, which lets it go a minute after its last use.
  const readWholeFile = async (): Promise<Blob> => {
    if (props.guard === null) return queryClient.fetchQuery(fullBlobOptions);
    const kept = queryClient.getQueryData(fullBlobOptions.queryKey);
    if (kept !== undefined) return kept;
    const blob = await readArtifactBlob(
      content,
      props.readSpan,
      lifetime.current ?? AbortSignal.abort(),
    );
    queryClient
      .getQueryCache()
      .build(queryClient, queryClient.defaultQueryOptions(fullBlobOptions));
    queryClient.setQueryData(fullBlobOptions.queryKey, blob);
    return blob;
  };
  const cloudDownload = useCloudDownload({
    hostId: props.hostId,
    epicId: props.epicId,
    object,
    name,
    fileSave,
    guard: props.guard,
  });
  // A guarded press ends with its viewer: what it gets is handed on, up to
  // the shell's own save, only while the viewer is open and the press's
  // answer still holds the object. An unguarded one saves as it always has.
  const startPress = (): {
    readonly signal: AbortSignal;
    readonly admission: SaveAdmission | null;
  } => {
    const { guard } = props;
    if (guard === null)
      return { signal: new AbortController().signal, admission: null };
    const signal = lifetime.current ?? AbortSignal.abort();
    const check = (): void => {
      signal.throwIfAborted();
      if (!guard.holds(object.sha256))
        throw new Error("The file's answer has ended");
    };
    return { signal, admission: { signal, check } };
  };
  const save = async (route: "download" | "share"): Promise<void> => {
    if (
      ((route === "download" && cloudDownload !== null) ||
        query.data?.size !== object.byteLength) &&
      showHostUpdateNeededForGesture(props.hostId)
    )
      return;
    setSaving(true);
    setSaveError(null);
    const press = startPress();
    try {
      if (route === "download" && cloudDownload !== null) {
        const routed = await cloudDownload(press.signal);
        if (routed !== "bytes") return;
      }
      const blob =
        query.data?.size === object.byteLength
          ? query.data
          : await readWholeFile();
      // Bytes, even ones already read, are not saved once what the press
      // was for has ended.
      await (
        route === "download"
          ? downloadBlobToDeviceWithAdmission
          : saveBlobToDiskWithAdmission
      )(blob, name, fileSave, press.admission);
    } catch {
      setSaveError("Couldn't save this file. Please retry.");
    } finally {
      setSaving(false);
    }
  };
  const actions = (
    <FileArtifactActions>
      {props.toolbarControls}
      {canDownloadToDevice(fileSave) && (
        <Button
          variant="outline"
          size="sm"
          disabled={saving}
          onClick={() => void save("download")}
        >
          Download
        </Button>
      )}
      {hasSeparateDownloadRoute(fileSave) && (
        <Button
          variant="outline"
          size="sm"
          disabled={saving}
          onClick={() => void save("share")}
        >
          Share
        </Button>
      )}
    </FileArtifactActions>
  );
  return (
    <div className="flex size-full min-h-0 flex-col">
      {saveError !== null && (
        <div role="alert" className="p-2 text-sm text-destructive">
          {saveError}
        </div>
      )}
      {mediaKind !== null && (
        <>
          <FileArtifactHeader name={name} actions={actions} />
          <MediaArtifactContent
            key={`${props.hostId}:${props.epicId}:${object.sha256}`}
            epicId={props.epicId}
            hostId={props.hostId}
            object={object}
            kind={mediaKind}
            readSpan={props.readSpan}
            guard={props.guard}
          />
        </>
      )}
      {mediaKind === null &&
        (query.data !== undefined && kind !== null && !tooLargeForPreview ? (
          <FileContent
            key={object.sha256}
            blob={query.data}
            scrollInstanceId={props.scrollInstanceId}
            totalBytes={object.byteLength}
            kind={kind}
            name={name}
            actions={actions}
          />
        ) : (
          <FileArtifactStatusFallback
            hostId={props.hostId}
            name={name}
            actions={actions}
            key={JSON.stringify(previewKey)}
            isError={final}
            failedForNow={query.errorUpdateCount > 0}
            notArrived={notArrived}
            tooLargeForPreview={tooLargeForPreview}
            kind={kind}
            onReadAgain={retry}
          />
        ))}
    </div>
  );
}

/** A signal that ends when the viewer unmounts; `null` before it mounts. */
function useViewerLifetime(): { readonly current: AbortSignal | null } {
  const lifetime = useRef<AbortSignal | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    return () => controller.abort();
  }, []);
  return lifetime;
}

/**
 * The bar over a file shown without a toolbar of its own: its name, then its
 * actions. One row wherever the actions fit beside a truncated name; they
 * wrap below it only when they do not.
 */
export function FileArtifactHeader(props: {
  readonly name: string;
  readonly actions: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b p-2">
      <span className="min-w-16 grow basis-0 truncate">{props.name}</span>
      {props.actions}
    </div>
  );
}

/**
 * A file's actions, at the end of whichever bar holds them. They wrap rather
 * than run past a narrow tile.
 */
export function FileArtifactActions(props: { readonly children: ReactNode }) {
  return (
    <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
      {props.children}
    </div>
  );
}

/**
 * How a press's Download from the cloud ended: `bytes` when the host minted
 * no URL under the press's own answer, or that answer no longer names the
 * object, and the caller reads the bytes through the host as before.
 */
type CloudDownloadOutcome = "downloaded" | "bytes" | "cancelled";

/**
 * Download of a published file on another machine's host: the shell pulls it
 * straight from the cloud, network to disk, instead of this process reading
 * every span over the relay into memory first, which a large recording does
 * not survive. `cancelled` once `signal` aborts.
 *
 * `null` where there is nothing to gain: a shell with no native URL
 * download, a file not in the cloud yet, or this machine's own host, which
 * has the file on disk or is mirroring it, so the read stays local.
 */
function useCloudDownload(input: {
  readonly hostId: string;
  readonly epicId: string;
  readonly object: EpicIndexLocalObjectRef;
  readonly name: string;
  readonly fileSave: IFileSaveHost | null;
  readonly guard: ArtifactObjectGuard | null;
}): ((signal: AbortSignal) => Promise<CloudDownloadOutcome>) | null {
  const { guard, epicId } = input;
  const { sha256 } = input.object;
  const hostClient = useHostClientForHostId(input.hostId);
  const localHostId = useReactiveLocalHostId();
  const client = guard?.client ?? hostClient;
  const downloadUrl = input.fileSave?.downloadUrl ?? null;
  if (
    client === null ||
    downloadUrl === null ||
    input.object.status !== "published" ||
    input.hostId === localHostId
  )
    return null;
  // Under a guard, an address is asked for only on the press's own answer
  // naming the object.
  const mayAsk = (): boolean => guard === null || guard.maySend(sha256);
  const object = { epicId, sha256 };
  // Each address is asked for afresh, for this press: a short-lived URL is
  // never taken from a cache or from another press's request.
  return async (signal) => {
    // The host may hold a request together with another viewer's identical
    // one, sent only if that viewer's answer allows it, and withdraw both. A
    // press its own answer still allows asks once more; only once, so a host
    // that keeps withdrawing it leaves the press to read the bytes.
    let rejoins = 1;
    // Read afresh after every await: the press ends with its viewer, which
    // may close at any of them.
    const ended = (): boolean => signal.aborted;
    for (;;) {
      // A press made, or withdrawn, while its answer is still to come takes
      // its route on that answer: never the bytes in its place, which would
      // read a whole recording into memory.
      const answered = await guard?.awaitAnswer(sha256, signal);
      if (ended()) return "cancelled";
      const access = objectAccess(guard, sha256);
      // Another wait may open before the press resumes on the answer that
      // ended this one: that answer is awaited too. Each turn rests on an
      // answer that came, so a wait that ended without one ends the loop.
      if (access === "wait" && answered === true) continue;
      if (access !== "send") return "bytes";
      const minted = await requestAddress(client, object, mayAsk);
      if (ended()) return "cancelled";
      // Withdrawn, or answered, while the answer moved to one still to come:
      // asked again, afresh, once it comes.
      if (guard?.waits(sha256) === true) continue;
      if (minted === UNSENT && rejoins > 0 && mayAsk()) {
        rejoins -= 1;
        continue;
      }
      // The host may answer this request together with another viewer's
      // identical one, sent under that viewer's answer: the address is
      // handed on only while this press's own answer still names the object.
      if (minted === UNSENT || minted === null || !mayAsk()) return "bytes";
      await downloadUrl({
        url: minted,
        name: input.name,
        type: input.object.mediaType,
      });
      return "downloaded";
    }
  };
}

/** An address request withdrawn before it was sent. */
const UNSENT: unique symbol = Symbol("unsent");

async function requestAddress(
  client: HostClient<HostRpcRegistry>,
  object: { readonly epicId: string; readonly sha256: string },
  mayAsk: () => boolean,
): Promise<string | null | typeof UNSENT> {
  try {
    const answer = await client.requestWithOptions(
      "epic.readArtifactObject",
      { epicId: object.epicId, sha256: object.sha256, want: { kind: "url" } },
      {
        signal: undefined,
        dispatchSignal: guardHostDispatch(new AbortController().signal, mayAsk),
        responseTimeoutMs: null,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
      },
    );
    return answer.kind === "url" ? answer.url : null;
  } catch (error) {
    return error instanceof HostRequestAbortedError && !error.mayHaveDispatched
      ? UNSENT
      : null;
  }
}

function FileContent(props: {
  readonly scrollInstanceId?: string;
  readonly blob: Blob;
  readonly totalBytes: number;
  readonly kind: ArtifactFileViewer;
  readonly name: string;
  readonly actions: ReactNode;
}) {
  const { blob, kind, name, actions } = props;
  const url = useBlobObjectUrl(blob);
  const [failed, setFailed] = useState(false);
  const fail = (): void => setFailed(true);
  if (url === null)
    return (
      <div role="status" className="p-4 text-muted-foreground">
        Loading file…
      </div>
    );
  if (!failed && (kind === "pdf" || kind === "docx" || kind === "pptx")) {
    const commonProps = {
      url,
      fileName: name,
      compact: false,
      toolbarActions: actions,
      onRenderFailure: fail,
      onUnavailable: fail,
    };
    if (kind === "pdf")
      return (
        <PdfPreviewLazy
          {...commonProps}
          scrollInstanceId={props.scrollInstanceId}
        />
      );
    if (kind === "docx") return <DocxPreviewLazy {...commonProps} />;
    return <PptxPreviewLazy {...commonProps} />;
  }
  if (!failed && kind === "image") {
    return (
      <ImagePreview
        status="ready"
        url={url}
        meta={null}
        servedFromCache={false}
        fileName={name}
        compact={false}
        gesturesEnabled
        transformRef={null}
        onTransformChange={null}
        doubleClickOverride={null}
        animationMs={DEFAULT_ANIMATION_MS}
        onDecodeError={fail}
        toolbarActions={actions}
        toolbarLabel={name}
      />
    );
  }
  return (
    <>
      <FileArtifactHeader name={name} actions={actions} />
      {failed ? (
        <p role="status" className="p-4 text-muted-foreground">
          This file can't be previewed here. Save it to open it.
        </p>
      ) : null}
      {!failed && kind === "text" && (
        <TextFileContent blob={blob} truncated={props.totalBytes > blob.size} />
      )}
    </>
  );
}

const TEXT_PREVIEW_BYTES = 100_000;
function TextFileContent({
  blob,
  truncated,
}: {
  readonly blob: Blob;
  readonly truncated: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void blob.text().then((value) => {
      if (active) setText(value);
    });
    return () => {
      active = false;
    };
  }, [blob]);
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      {truncated ? (
        <p className="mb-2 text-sm text-muted-foreground">
          Preview truncated. Save for the full file.
        </p>
      ) : null}
      <pre className="whitespace-pre-wrap break-words text-sm">
        {text ?? "Loading text…"}
      </pre>
    </div>
  );
}
