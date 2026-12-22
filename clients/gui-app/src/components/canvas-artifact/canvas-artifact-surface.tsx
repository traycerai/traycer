import type { CanvasPageError } from "@/lib/sandbox/canvas-bridge";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { deriveCollabUser } from "@/editor-core/awareness/derive-collab-user";
import { Button } from "@/components/ui/button";
import { readDoorReason } from "@traycer/protocol/framework/door-reason";
import type { StreamCloseReason } from "@traycer/protocol/host-transport/stream-session";
import {
  allowsHostUpdateGuidance,
  describeVersionSkew,
} from "@/lib/host/version-skew-copy";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import {
  readStreamClientIdentity,
  readStreamClientViewerGeneration,
} from "@/lib/host/stream-runtime-context";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useEpicStore } from "@/hooks/use-epic-store";
import { artifactTreePath } from "@/lib/artifacts/artifact-object-paths";
import { useStableOutsideReferenceResolver } from "@/lib/artifacts/use-stable-outside-reference-resolver";
import { createArtifactByteCache } from "@/lib/sandbox/artifact-serving/artifact-byte-cache";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import type {
  ArtifactOutsideReferenceResolver,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { CanvasArtifactEditor } from "./canvas-artifact-editor";
import type { CanvasLayoutStorePort } from "./canvas-layout-store";
import {
  FixtureContext,
  CanvasFrameEventsContext,
  type CanvasArtifactFixture,
} from "./canvas-surface-context";
import { canvasDevice, liveBoardSlotBudget } from "./canvas-model";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  useCanvasLayoutDocument,
  useRecordsCanvasLayout,
} from "./use-canvas-layout";

export interface CanvasErrorAttachment extends CanvasPageError {
  readonly artifact: ArtifactProjection;
  readonly boardPath: string;
}
interface CanvasArtifactSurfaceProps {
  readonly editorId?: string;
  readonly viewOnly?: boolean;
  readonly onAddError?: (error: CanvasErrorAttachment) => void;
  readonly epicId: string;
  readonly artifactId: string;
  readonly artifact: ArtifactProjection;
}
function useBoardSource(
  artifact: ArtifactProjection,
  treePath: string | null,
  readSpan: ArtifactReadSpan,
  resolveOutsideReference: ArtifactOutsideReferenceResolver,
) {
  return useCallback(
    (path: string): SandboxSource | null =>
      artifact.head === undefined || treePath === null
        ? null
        : {
            kind: "artifact",
            canvas: true,
            artifactId: artifact.id,
            treePath,
            entryPath: path,
            manifest: artifact.head,
            readSpan,
            resolveOutsideReference,
          },
    [artifact.head, artifact.id, treePath, readSpan, resolveOutsideReference],
  );
}
function useBoardFiles(artifact: ArtifactProjection) {
  const head = artifact.head;
  return useMemo(
    () => ({
      boardFiles: head === undefined ? null : new Set(Object.keys(head.files)),
      boardByteLengths:
        head === undefined
          ? null
          : Object.fromEntries(
              Object.entries(head.files).map(([path, entry]) => [
                path,
                entry.byteLength,
              ]),
            ),
    }),
    [head],
  );
}
function useLiveBoardSlotBudget(artifactId: string): number {
  return liveBoardSlotBudget(
    useRunnerHostOrNull()?.sandboxArtifacts ?? null,
    artifactId,
    canvasDevice(useCoarsePointer(), window.screen),
  );
}
function useCachedBoardReader(readSpan: ArtifactReadSpan): ArtifactReadSpan {
  const cache = useMemo(() => createArtifactByteCache(readSpan), [readSpan]);
  useEffect(() => () => cache.clear(), [cache]);
  return cache.readSpan;
}
function LiveCanvasEditorBody({
  epicId,
  artifactId,
  artifact,
  viewOnly,
  onAddError,
  store,
}: CanvasArtifactSurfaceProps & {
  readonly store: CanvasLayoutStorePort | null;
}) {
  const artifacts = useEpicStore((state) => state.artifacts);
  const client = useTabHostClient();
  const profile = useAuthStore((state) => state.profile);
  const user = useMemo(
    () => deriveCollabUser(profile ?? { userName: null, email: null }),
    [profile],
  );
  const frameEvents = useContext(CanvasFrameEventsContext);
  const readSpan = useMemo(
    () =>
      createHostObjectReader({
        epicId,
        request: (method, params, signal) =>
          client === null
            ? Promise.resolve({ kind: "unavailable", reason: "missing" })
            : client.requestWithSignal(method, params, signal),
      }),
    [epicId, client],
  );
  const cachedReadSpan = useCachedBoardReader(readSpan);
  const resolveOutsideReference = useStableOutsideReferenceResolver(artifacts);
  const sourceForBoard = useBoardSource(
    artifact,
    artifactTreePath(artifacts, artifactId),
    cachedReadSpan,
    resolveOutsideReference,
  );
  const { boardFiles, boardByteLengths } = useBoardFiles(artifact);
  const liveSlotBudget = useLiveBoardSlotBudget(artifactId);
  return store === null ? (
    <div role="status" className="p-4 text-ui-sm text-muted-foreground">
      Opening canvas…
    </div>
  ) : (
    <CanvasArtifactEditor
      key={artifactId}
      artifactId={artifactId}
      viewOnly={viewOnly}
      onAddError={(path, error) =>
        onAddError?.({ artifact, boardPath: path, ...error })
      }
      store={store}
      awareness={null}
      user={user}
      sourceForBoard={sourceForBoard}
      boardFiles={boardFiles}
      boardByteLengths={boardByteLengths}
      frameEvents={frameEvents}
      liveSlotBudget={liveSlotBudget}
    />
  );
}
function LiveCanvasSurface(props: CanvasArtifactSurfaceProps) {
  const hostId = useTabHostId();
  const [attempt, setAttempt] = useState(0);
  return (
    <RecordsCanvasSurface
      key={JSON.stringify([hostId, props.epicId, props.artifactId, attempt])}
      hostId={hostId}
      onRetry={() => setAttempt((current) => current + 1)}
      {...props}
    />
  );
}
function canvasOpenError(reason: StreamCloseReason | null, hostId: string) {
  if (reason?.kind === "fatalError") {
    const { code, upgradeGuidance } = reason.details;
    if (code === "INCOMPATIBLE") {
      const skew = describeVersionSkew({
        hostAppVersion: null,
        clientAppVersion: null,
        guidance: upgradeGuidance,
      });
      if (
        skew.direction === "host-outdated" &&
        !allowsHostUpdateGuidance(hostId)
      )
        return {
          message: "This canvas isn’t available in the cloud yet.",
          retry: false,
        };
      return { message: skew.title, retry: false };
    }
    if (code === "FORBIDDEN" || code === "UNAUTHORIZED") {
      const door = readDoorReason(reason.details.doorReason);
      if (
        reason.signInVerdict ||
        door === "token_expired" ||
        door === "session_revoked"
      )
        return { message: "Sign in again to open this canvas.", retry: false };
      if (code === "FORBIDDEN" || door === "membership_removed")
        return {
          message: "You don’t have access to this canvas.",
          retry: false,
        };
      return {
        message:
          "Couldn’t verify access to this canvas. Check your sign-in and try again.",
        retry: true,
      };
    }
  }
  return { message: "Couldn’t open this canvas.", retry: true };
}

function RecordsCanvasSurface({
  hostId,
  onRetry,
  ...props
}: CanvasArtifactSurfaceProps & {
  readonly hostId: string;
  readonly onRetry: () => void;
}) {
  const streamBinding = useSurfaceHostStreamBinding(hostId);
  const client = useTabHostClient();
  const stream = streamBinding?.wsStreamClient;
  const owner = () =>
    remoteAwareOwnerIdentityKey(
      client?.getActiveHost() ?? null,
      client?.getRequestContextUserId() ?? null,
    );
  const store = useRecordsCanvasLayout(
    streamBinding?.wsStreamClient ?? null,
    props.epicId,
    props.artifactId,
    {
      retain: streamBinding?.retain ?? null,
      editorId: props.editorId ?? null,
      viewOnly: props.viewOnly === true,
      hostId: streamBinding?.hostId ?? null,
      identity: stream ? (readStreamClientIdentity(stream) ?? owner()) : null,
      generation: stream ? readStreamClientViewerGeneration(stream) : null,
      owner,
    },
  );
  if (store?.hasOpenFailed()) {
    const failure = canvasOpenError(store.openFailureReason(), hostId);
    return (
      <div className="flex h-full min-h-0 w-full flex-col items-center justify-center gap-3 px-4 text-center">
        <p role="alert" className="text-sm text-muted-foreground">
          {failure.message}
        </p>
        {failure.retry ? (
          <Button variant="outline" size="sm" onClick={onRetry}>
            Retry
          </Button>
        ) : null}
      </div>
    );
  }
  return <LiveCanvasEditorBody {...props} store={store} />;
}
function FixtureCanvasSurface({
  artifactId,
  artifact,
  fixture,
  viewOnly,
  onAddError,
}: {
  readonly viewOnly: boolean | undefined;
  readonly onAddError: ((error: CanvasErrorAttachment) => void) | undefined;
  readonly artifactId: string;
  readonly artifact: ArtifactProjection;
  readonly fixture: CanvasArtifactFixture;
}) {
  const store = useCanvasLayoutDocument(fixture.doc, artifactId);
  const readSpan = useCachedBoardReader(fixture.readSpan);
  const frameEvents = useContext(CanvasFrameEventsContext);
  const sourceForBoard = useBoardSource(
    artifact,
    fixture.treePath,
    readSpan,
    fixture.resolveOutsideReference,
  );
  const { boardFiles, boardByteLengths } = useBoardFiles(artifact);
  const liveSlotBudget = useLiveBoardSlotBudget(artifactId);
  return store === null ? null : (
    <CanvasArtifactEditor
      key={artifactId}
      artifactId={artifactId}
      viewOnly={viewOnly}
      onAddError={(path, error) =>
        onAddError?.({ artifact, boardPath: path, ...error })
      }
      store={store}
      awareness={fixture.awareness}
      user={fixture.user}
      sourceForBoard={sourceForBoard}
      boardFiles={boardFiles}
      boardByteLengths={boardByteLengths}
      frameEvents={frameEvents}
      liveSlotBudget={liveSlotBudget}
    />
  );
}
export function CanvasArtifactSurface(props: CanvasArtifactSurfaceProps) {
  const fixture = useContext(FixtureContext);
  return fixture === null ? (
    <LiveCanvasSurface key={props.artifactId} {...props} />
  ) : (
    <FixtureCanvasSurface
      key={props.artifactId}
      artifactId={props.artifactId}
      artifact={props.artifact}
      fixture={fixture}
      viewOnly={props.viewOnly}
      onAddError={props.onAddError}
    />
  );
}
