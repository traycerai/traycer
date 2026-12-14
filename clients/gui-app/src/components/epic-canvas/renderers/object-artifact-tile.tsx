import {
  PresentationCommentContext,
  usePresentationCommentScope,
} from "../pptx-preview/pptx-comment-context";
import {
  FileArtifactViewer,
  type FileOpeningSeed,
} from "./file-artifact-viewer";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import type { CanvasLayoutStorePort } from "@/components/canvas-artifact/canvas-layout-store";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { CanvasArtifactSurface } from "@/components/canvas-artifact/canvas-artifact-surface";
import { HtmlArtifactDownloadMenuItem } from "@/components/html-artifact/html-artifact-download-button";
import { HtmlArtifactVersionPicker } from "@/components/html-artifact/html-artifact-version-picker";
import { FileArtifactVersionPicker } from "./file-artifact-version-picker";
import { useEpicHtmlArtifactVersion } from "@/hooks/epic/use-epic-html-artifact-version";
import { useEpicFileArtifactVersion } from "@/hooks/epic/use-epic-file-artifact-version";
import { HtmlArtifactFrame } from "@/components/html-artifact/html-artifact-frame";
import {
  HtmlArtifactCommentSurface,
  HtmlArtifactOlderVersionComments,
} from "@/components/html-artifact/html-artifact-comment-surface";
import { HtmlArtifactLinks } from "@/components/html-artifact/html-artifact-links";
import { isMobileApp } from "@/lib/mobile-app";
import { resolveDesktopPlatform } from "@/lib/windows/desktop-capabilities";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useMemo } from "react";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  useArtifactById,
  useEpicArtifactBodyLease,
} from "@/lib/epic-selectors";
import { EPIC_NODE_LABELS } from "@/lib/artifacts/node-display";
import {
  artifactFileName,
  artifactSourcePathsFor,
} from "@/lib/artifacts/artifact-object-paths";
import { useStableOutsideReferenceResolver } from "@/lib/artifacts/use-stable-outside-reference-resolver";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import { NO_OUTSIDE_REFERENCE } from "@/lib/sandbox/artifact-serving";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";

const noop = (): void => undefined;

export function ObjectArtifactTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
  readonly openingFile?: FileOpeningSeed | undefined;
  readonly openingLayout?: CanvasLayoutStorePort | undefined;
}) {
  const runnerHost = useRunnerHostOrNull();
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const desktop =
    runnerHost !== null && resolveDesktopPlatform(runnerHost) !== null;
  const artifact = useArtifactById(props.node.id);
  const version = useEpicHtmlArtifactVersion({
    epicId: props.epicId,
    node: props.node,
    artifact,
  });
  const fileVersion = useEpicFileArtifactVersion({
    epicId: props.epicId,
    node: props.node,
    artifact,
  });
  const commentScope = usePresentationCommentScope(
    props.epicId,
    props.node,
    viewTabId,
    fileVersion,
  );
  // An open html tile holds the same body lease a markdown tile holds, even
  // though it reads no body document: on the host that lease is the demand
  // that runs the epic's file work, so the folder on disk is captured and a
  // collaborator's head is materialised while the artifact is being looked
  // at. Without it a chat-only task never captures a hand-written folder. A
  // canvas tile leases through its surface; a presentation needs only its comment room.
  useEpicArtifactBodyLease(artifact?.kind === "html" ? artifact.id : null);
  const artifacts = useEpicStore((state) => state.artifacts);
  const client = useTabHostClient();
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
  const resolveOutsideReference = useStableOutsideReferenceResolver(artifacts);
  const latest = version.selectedVersion === null;
  const source = useMemo<SandboxSource | null>(() => {
    if (artifact?.kind !== "html" || version.manifest === null) return null;
    const paths = artifactSourcePathsFor(artifact, artifacts);
    if (paths === null) return null;
    return {
      kind: "artifact",
      artifactId: artifact.id,
      manifest: version.manifest,
      readSpan,
      resolveOutsideReference: latest
        ? resolveOutsideReference
        : NO_OUTSIDE_REFERENCE,
      ...paths,
      entryPath: version.entryPath ?? paths.entryPath,
    };
  }, [
    artifact,
    artifacts,
    readSpan,
    resolveOutsideReference,
    version.manifest,
    version.entryPath,
    latest,
  ]);
  if (artifact === null)
    return (
      <div className="p-4 text-muted-foreground">Artifact unavailable.</div>
    );
  if (artifact.kind === "file" && fileVersion.object !== null) {
    return (
      <PresentationCommentContext value={commentScope}>
        <FileArtifactViewer
          key={`${artifact.id}:${fileVersion.object.sha256}`}
          epicId={props.epicId}
          hostId={hostId}
          name={artifactFileName(artifact)}
          object={fileVersion.object}
          readSpan={readSpan}
          toolbarControls={<FileArtifactVersionPicker version={fileVersion} />}
          openingSeed={props.openingFile}
        />
      </PresentationCommentContext>
    );
  }
  if (artifact.kind === "canvas") {
    const mobile = isMobileApp();
    if (!mobile && !desktop)
      return (
        <div className="p-4 text-muted-foreground">
          Open this canvas in the desktop or mobile app.
        </div>
      );
    return (
      <CanvasTileSurface
        tileId={props.node.instanceId}
        epicId={props.epicId}
        artifact={artifact}
        viewOnly={mobile}
        openingLayout={props.openingLayout}
      />
    );
  }
  if (source?.kind === "artifact") {
    const toolbarControls = <HtmlArtifactVersionPicker version={version} />;
    const menuItems = (
      <HtmlArtifactDownloadMenuItem
        source={source}
        title={artifact.title}
        hostId={hostId}
      />
    );
    // Comments anchor to the live page: an older version is read-only here.
    // Its links still open what they name in the tree as it is now.
    if (viewTabId === null || !latest)
      return (
        <HtmlArtifactLinks epicId={props.epicId} viewTabId={viewTabId}>
          <HtmlArtifactFrame
            key={artifact.id}
            source={source}
            title={artifact.title}
            toolbarControls={
              <>
                {toolbarControls}
                <HtmlArtifactOlderVersionComments viewTabId={viewTabId} />
              </>
            }
            menuItems={menuItems}
          />
        </HtmlArtifactLinks>
      );
    return (
      <HtmlArtifactLinks epicId={props.epicId} viewTabId={viewTabId}>
        <HtmlArtifactCommentSurface
          draftOwner={props.node.instanceId}
          key={artifact.id}
          epicId={props.epicId}
          artifactId={artifact.id}
          artifactTitle={artifact.title}
          hostId={hostId}
          viewTabId={viewTabId}
          source={source}
          caption={null}
          height={null}
          className="h-full w-full"
          onSize={noop}
          onStatus={noop}
          toolbarControls={toolbarControls}
          menuItems={menuItems}
          raiseToComment={false}
          commentable
        />
      </HtmlArtifactLinks>
    );
  }
  return <ArtifactMetadata artifact={artifact} />;
}

function ArtifactMetadata({
  artifact,
}: {
  readonly artifact: ArtifactProjection;
}) {
  const byteLength =
    artifact.object?.byteLength ??
    (artifact.head === undefined
      ? null
      : Object.values(artifact.head.files).reduce(
          (total, file) => total + file.byteLength,
          0,
        ));
  return (
    <div className="flex min-w-0 flex-col gap-2 p-4">
      <div className="truncate">
        {artifact.title || EPIC_NODE_LABELS[artifact.kind]}
      </div>
      <div className="text-sm text-muted-foreground">
        {EPIC_NODE_LABELS[artifact.kind]}
        {byteLength === null ? "" : ` · ${byteLength.toLocaleString()} bytes`}
      </div>
    </div>
  );
}

function CanvasTileSurface({
  tileId,
  epicId,
  artifact,
  viewOnly,
  openingLayout,
}: {
  readonly epicId: string;
  readonly tileId: string;
  readonly artifact: ArtifactProjection;
  readonly viewOnly: boolean;
  readonly openingLayout: CanvasLayoutStorePort | undefined;
}) {
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const surface = (
    <CanvasArtifactSurface
      epicId={epicId}
      artifactId={artifact.id}
      artifact={artifact}
      viewOnly={viewOnly}
      openingLayout={openingLayout}
    />
  );
  if (viewTabId === null) return surface;
  return (
    <CanvasSelectionProvider
      draftOwner={tileId}
      epicId={epicId}
      artifactId={artifact.id}
      artifactTitle={artifact.title}
      artifactType="canvas"
      hostId={hostId}
      viewTabId={viewTabId}
      viewOnly={viewOnly}
    >
      {surface}
    </CanvasSelectionProvider>
  );
}
