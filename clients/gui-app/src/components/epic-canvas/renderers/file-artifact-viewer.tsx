import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { MediaArtifactContent } from "./media-artifact-content";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { MAX_ASSET_BYTES } from "@traycer/protocol/host/asset-stream-schemas";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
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
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import {
  canDownloadToDevice,
  downloadBlobToDevice,
  hasSeparateDownloadRoute,
  saveBlobToDisk,
} from "@/lib/files/save-blob-to-disk";
import {
  artifactFileViewer,
  type ArtifactFileViewer,
} from "@/lib/files/artifact-file-viewer";
import {
  readArtifactBlob,
  readArtifactBlobPrefix,
} from "@/lib/files/read-artifact-blob";
import { hostQueryKeys } from "@/lib/query-keys";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving/artifact-server";
import { FileTextPreview, TEXT_PREVIEW_BYTES } from "./file-text-preview";

export interface FileOpeningSeed {
  readonly sha256: string;
  readonly byteLength: number;
  readonly mediaType: string;
  readonly text: string;
  readonly scrollTop: number;
  readonly onScrollTop?: (top: number) => void;
}

interface FilePreviewSeed {
  readonly blob: Blob;
  readonly text: string | undefined;
  readonly imageUrl: string | undefined;
  readonly scrollTop: number;
  readonly onScrollTop: ((top: number) => void) | undefined;
}

function prepareFileSeed(
  seed: FileOpeningSeed | undefined,
  object: ArtifactObjectRef,
  kind: ArtifactFileViewer | null,
): FilePreviewSeed | null {
  if (
    !seed ||
    seed.sha256 !== object.sha256 ||
    seed.byteLength !== object.byteLength ||
    seed.mediaType !== object.mediaType
  )
    return null;
  const raster = /^image\/(png|jpeg|webp)$/u.test(seed.mediaType);
  const bytes = raster
    ? Uint8Array.from(atob(seed.text), (char) => char.charCodeAt(0))
    : new TextEncoder().encode(seed.text);
  const preview =
    kind === "text" ? bytes.subarray(0, TEXT_PREVIEW_BYTES) : bytes;
  return {
    blob: new Blob([preview], { type: object.mediaType }),
    text: kind === "text" ? new TextDecoder().decode(preview) : undefined,
    imageUrl: raster
      ? "data:" + seed.mediaType + ";base64," + seed.text
      : undefined,
    scrollTop: seed.scrollTop,
    onScrollTop: seed.onScrollTop,
  };
}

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

function previewFallbackMessage(
  tooLargeForPreview: boolean,
  kind: ArtifactFileViewer | null,
): string {
  if (tooLargeForPreview) {
    return "This file is too large to preview. Save it to open it.";
  }
  if (kind === null) {
    return "No preview is available. Save the file to open it.";
  }
  return "Loading file…";
}

function FileArtifactStatusFallback(props: {
  readonly name: string;
  readonly actions: ReactNode;
  readonly isError: boolean;
  readonly tooLargeForPreview: boolean;
  readonly kind: ArtifactFileViewer | null;
  readonly onRetry: () => void;
}) {
  return (
    <>
      <FileArtifactHeader name={props.name} actions={props.actions} />
      <div
        role="status"
        className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-muted-foreground"
      >
        {props.isError && !props.tooLargeForPreview ? (
          <>
            <p>Couldn't load this file.</p>
            <Button
              data-pane-navigation=""
              variant="outline"
              size="sm"
              onClick={props.onRetry}
            >
              Retry
            </Button>
          </>
        ) : (
          <p>{previewFallbackMessage(props.tooLargeForPreview, props.kind)}</p>
        )}
      </div>
    </>
  );
}

export function FileArtifactViewer(props: {
  readonly epicId: string;
  readonly hostId: string;
  readonly name: string;
  readonly object: ArtifactObjectRef;
  readonly readSpan: ArtifactReadSpan;
  /** Shown first among the file's actions, in whichever toolbar it has. */
  readonly toolbarControls: ReactNode;
  readonly openingSeed?: FileOpeningSeed | undefined;
}) {
  const { object, name } = props;
  const viewerUserId = useCloudChatViewerId();
  const kind = artifactFileViewer(name, object.mediaType);
  const seed = useMemo(
    () => prepareFileSeed(props.openingSeed, object, kind),
    [props.openingSeed, object, kind],
  );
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
  const previewQueryFn = ({
    signal,
  }: {
    signal: AbortSignal;
  }): Promise<Blob> =>
    kind === "text"
      ? readArtifactBlobPrefix(
          content,
          props.readSpan,
          signal,
          TEXT_PREVIEW_BYTES,
        )
      : readArtifactBlob(content, props.readSpan, signal);
  const fullBlobOptions = queryOptions({
    queryKey: [
      ...hostQueryKeys.methodScope(props.hostId, "epic.readArtifactObject"),
      { epicId: props.epicId, content, want: "blob" },
      viewerUserId,
    ],
    queryFn: fullBlobQueryFn,
    meta: stampHostRpcMethod(undefined, "epic.readArtifactObject"),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  });
  const query = useQuery(
    queryOptions({
      queryKey:
        kind === "text"
          ? [...fullBlobOptions.queryKey, { prefixBytes: TEXT_PREVIEW_BYTES }]
          : fullBlobOptions.queryKey,
      queryFn: previewQueryFn,
      initialData: seed?.blob,
      meta: stampHostRpcMethod(undefined, "epic.readArtifactObject"),
      enabled: kind !== null && mediaKind === null && !tooLargeForPreview,
      staleTime: Infinity,
      gcTime: 60_000,
      retry: false,
    }),
  );
  const cloudDownload = useCloudDownload({
    hostId: props.hostId,
    epicId: props.epicId,
    object,
    name,
    fileSave,
    viewerUserId,
  });
  const save = async (route: "download" | "share"): Promise<void> => {
    if (
      ((route === "download" && cloudDownload !== null) ||
        query.data?.size !== object.byteLength) &&
      showHostUpdateNeededForGesture(props.hostId)
    )
      return;
    setSaving(true);
    setSaveError(null);
    try {
      if (
        route === "download" &&
        cloudDownload !== null &&
        (await cloudDownload())
      )
        return;
      const blob =
        query.data?.size === object.byteLength
          ? query.data
          : await queryClient.fetchQuery(fullBlobOptions);
      await (route === "download" ? downloadBlobToDevice : saveBlobToDisk)(
        blob,
        name,
        fileSave,
      );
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
          />
        </>
      )}
      {mediaKind === null &&
        (query.data !== undefined && kind !== null && !tooLargeForPreview ? (
          <FileContent
            key={object.sha256}
            blob={query.data}
            totalBytes={object.byteLength}
            kind={kind}
            name={name}
            actions={actions}
            seed={seed}
          />
        ) : (
          <FileArtifactStatusFallback
            name={name}
            actions={actions}
            isError={query.isError}
            tooLargeForPreview={tooLargeForPreview}
            kind={kind}
            onRetry={() => {
              if (showHostUpdateNeededForGesture(props.hostId)) return;
              redialHostForRetry(props.hostId);
              void query.refetch();
            }}
          />
        ))}
    </div>
  );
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
    <div
      data-pane-navigation=""
      className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2"
    >
      {props.children}
    </div>
  );
}

/**
 * Download of a published file on another machine's host: the shell pulls it
 * straight from the cloud, network to disk, instead of this process reading
 * every span over the relay into memory first, which a large recording does
 * not survive. Resolves `false` when the host minted no URL, and the caller
 * reads the bytes through the host as before.
 *
 * `null` where there is nothing to gain: a shell with no native URL
 * download, a file not in the cloud yet, or this machine's own host, which
 * has the file on disk or is mirroring it, so the read stays local.
 */
function useCloudDownload(input: {
  readonly hostId: string;
  readonly epicId: string;
  readonly object: ArtifactObjectRef;
  readonly name: string;
  readonly fileSave: IFileSaveHost | null;
  readonly viewerUserId: string;
}): (() => Promise<boolean>) | null {
  const client = useHostClientForHostId(input.hostId);
  const localHostId = useReactiveLocalHostId();
  const url = useHostQuery({
    client,
    method: "epic.readArtifactObject",
    params: {
      epicId: input.epicId,
      sha256: input.object.sha256,
      want: { kind: "url" },
    },
    cacheKeyIdentity: [input.viewerUserId],
    // Read only when Download is pressed: a signed URL is short-lived.
    options: { enabled: false, staleTime: 0 },
  });
  const downloadUrl = input.fileSave?.downloadUrl ?? null;
  if (
    downloadUrl === null ||
    input.object.status !== "published" ||
    input.hostId === localHostId
  )
    return null;
  return async () => {
    const minted = await url.refetch();
    // A host that cannot mint a URL may still read the bytes, so the press
    // falls through to the byte read; a failed refetch keeps an earlier
    // press's URL in `data`, which must not be reused.
    if (minted.isError || minted.data?.kind !== "url") return false;
    await downloadUrl({
      url: minted.data.url,
      name: input.name,
      type: input.object.mediaType,
    });
    return true;
  };
}

function FileContent(props: {
  readonly blob: Blob;
  readonly totalBytes: number;
  readonly kind: ArtifactFileViewer;
  readonly name: string;
  readonly actions: ReactNode;
  readonly seed: FilePreviewSeed | null;
}) {
  const { blob, kind, name, actions } = props;
  const blobUrl = useBlobObjectUrl(blob);
  const url = props.seed?.imageUrl ?? blobUrl;
  const [failed, setFailed] = useState(false);
  const fail = (): void => setFailed(true);
  if (kind === "text")
    return (
      <>
        <FileArtifactHeader name={name} actions={actions} />
        <TextFileContent
          blob={blob}
          truncated={props.totalBytes > blob.size}
          seed={props.seed}
        />
      </>
    );
  if (url === null)
    return (
      <div role="status" className="p-4 text-muted-foreground">
        Loading file…
      </div>
    );
  if (!failed && (kind === "pdf" || kind === "docx" || kind === "pptx")) {
    return (
      <DocumentFileContent
        kind={kind}
        url={url}
        name={name}
        actions={actions}
        onFail={fail}
      />
    );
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
    </>
  );
}

function DocumentFileContent(props: {
  readonly kind: "pdf" | "docx" | "pptx";
  readonly url: string;
  readonly name: string;
  readonly actions: ReactNode;
  readonly onFail: () => void;
}) {
  const [painted, setPainted] = useState(false);
  const commonProps = {
    url: props.url,
    fileName: props.name,
    compact: false,
    toolbarActions: props.actions,
    onRenderFailure: props.onFail,
    onUnavailable: props.onFail,
    onPaint: () => setPainted(true),
  };
  return (
    <div
      data-artifact-file-painted={painted ? "" : undefined}
      className="flex min-h-0 flex-1 flex-col"
    >
      {props.kind === "pdf" && <PdfPreviewLazy {...commonProps} />}
      {props.kind === "docx" && <DocxPreviewLazy {...commonProps} />}
      {props.kind === "pptx" && <PptxPreviewLazy {...commonProps} />}
    </div>
  );
}

function TextFileContent({
  blob,
  truncated,
  seed,
}: {
  readonly blob: Blob;
  readonly truncated: boolean;
  readonly seed: FilePreviewSeed | null;
}) {
  const initialText = seed?.text;
  const [text, setText] = useState<string | null>(initialText ?? null);
  useEffect(() => {
    if (initialText !== undefined) return;
    let active = true;
    void blob.text().then((value) => {
      if (active) setText(value);
    });
    return () => {
      active = false;
    };
  }, [blob, initialText]);
  return (
    <FileTextPreview
      text={text}
      truncated={truncated}
      scrollTop={seed?.scrollTop}
      onScrollTop={seed?.onScrollTop}
    />
  );
}
