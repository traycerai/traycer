import { DocumentSignInRequired } from "@/components/host/host-sign-in-again";
import { useHostNeedsSignIn } from "@/hooks/host/use-host-credential-status";
import type { CanvasPageError } from "@/lib/sandbox/canvas-bridge";
import { useCallback, useContext, useEffect, useMemo } from "react";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { deriveCollabUser } from "@/editor-core/awareness/derive-collab-user";
import { Button } from "@/components/ui/button";
import { readDoorReason } from "@traycer/protocol/framework/door-reason";
import type { StreamCloseReason } from "@traycer/protocol/host-transport/stream-session";
import {
  allowsHostUpdateGuidance,
  describeVersionSkew,
} from "@/lib/host/version-skew-copy";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  isPhoneOrTabletBrowser,
  useCoarsePointer,
} from "@/hooks/ui/use-coarse-pointer";
import { isWebApp } from "@/lib/mobile-app";
import { useEpicStore } from "@/hooks/use-epic-store";
import { artifactTreePath } from "@/lib/artifacts/artifact-object-paths";
import { useStableOutsideReferenceResolver } from "@/lib/artifacts/use-stable-outside-reference-resolver";
import { createArtifactByteCache } from "@/lib/sandbox/artifact-serving/artifact-byte-cache";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import type {
  ArtifactManifest,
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
import { useRecordsCanvasLayout } from "./use-canvas-layout";

export interface CanvasErrorAttachment extends CanvasPageError {
  readonly artifact: ArtifactProjection;
  readonly boardPath: string;
}
interface CanvasArtifactSurfaceProps {
  readonly viewOnly?: boolean;
  readonly onAddError?: (error: CanvasErrorAttachment) => void;
  readonly epicId: string;
  readonly artifactId: string;
  readonly artifact: ArtifactProjection;
}
/** Where a canvas's boards are read from. */
export interface CanvasBoards {
  /** The head's files; `null` for a canvas with no head, whose boards are drawn unread. */
  readonly manifest: ArtifactManifest | null;
  /** The folder the head is mounted at; `null` where it cannot be mounted. */
  readonly treePath: string | null;
  /** Reads the head's objects; the surface keeps what it reads. */
  readonly readSpan: ArtifactReadSpan;
  readonly resolveOutsideReference: ArtifactOutsideReferenceResolver;
}
type BoardErrorHandler = (path: string, error: CanvasPageError) => void;
interface LiveCanvasProps {
  readonly epicId: string;
  readonly artifactId: string;
  readonly viewOnly: boolean | undefined;
  readonly onAddError: BoardErrorHandler;
  readonly boards: CanvasBoards;
}
function useBoardSource(artifactId: string, boards: CanvasBoards) {
  const { manifest, treePath, readSpan, resolveOutsideReference } = boards;
  return useCallback(
    (path: string): SandboxSource | null =>
      manifest === null || treePath === null
        ? null
        : {
            kind: "artifact",
            canvas: true,
            artifactId,
            treePath,
            entryPath: path,
            manifest,
            readSpan,
            resolveOutsideReference,
          },
    [manifest, artifactId, treePath, readSpan, resolveOutsideReference],
  );
}
function useBoardFiles(manifest: ArtifactManifest | null) {
  return useMemo(
    () => ({
      boardFiles:
        manifest === null ? null : new Set(Object.keys(manifest.files)),
      boardByteLengths:
        manifest === null
          ? null
          : Object.fromEntries(
              Object.entries(manifest.files).map(([path, entry]) => [
                path,
                entry.byteLength,
              ]),
            ),
    }),
    [manifest],
  );
}
function useLiveBoardSlotBudget(artifactId: string): number {
  const coarsePointer = useCoarsePointer();
  return liveBoardSlotBudget(
    useRunnerHostOrNull()?.sandboxArtifacts ?? null,
    artifactId,
    canvasDevice(
      isWebApp() ? isPhoneOrTabletBrowser() : coarsePointer,
      window.screen,
    ),
  );
}
/**
 * `readSpan` behind a byte cache that ends with it; the cache is fenced as
 * `readSpan` is.
 */
function useCachedBoardReader(readSpan: ArtifactReadSpan): ArtifactReadSpan {
  const cache = useMemo(() => createArtifactByteCache(readSpan), [readSpan]);
  useEffect(() => () => cache.clear(), [cache]);
  return cache.readSpan;
}
function LiveCanvasEditorBody({
  artifactId,
  viewOnly,
  onAddError,
  boards,
  store,
}: LiveCanvasProps & {
  readonly store: CanvasLayoutStorePort | null;
}) {
  const profile = useAuthStore((state) => state.profile);
  const user = useMemo(
    () => deriveCollabUser(profile ?? { userName: null, email: null }),
    [profile],
  );
  const frameEvents = useContext(CanvasFrameEventsContext);
  const readSpan = useCachedBoardReader(boards.readSpan);
  const sourceForBoard = useBoardSource(artifactId, { ...boards, readSpan });
  const { boardFiles, boardByteLengths } = useBoardFiles(boards.manifest);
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
      onAddError={onAddError}
      store={store}
      user={user}
      sourceForBoard={sourceForBoard}
      boardFiles={boardFiles}
      boardByteLengths={boardByteLengths}
      frameEvents={frameEvents}
      liveSlotBudget={liveSlotBudget}
    />
  );
}
function canvasOpenError(
  reason: StreamCloseReason | null,
  hostId: string | null,
) {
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
    const isRefused = code === "FORBIDDEN" || code === "EPIC_ACCESS_DENIED";
    if (isRefused || code === "UNAUTHORIZED") {
      const door = readDoorReason(reason.details.doorReason);
      if (
        reason.signInVerdict ||
        door === "token_expired" ||
        door === "session_revoked"
      )
        return { message: "Sign in again to open this canvas.", retry: false };
      if (isRefused || door === "membership_removed")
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

function LiveCanvasSurface(props: LiveCanvasProps) {
  const hostId = useEpicSessionHostId();
  const canvas = useRecordsCanvasLayout(props.epicId, props.artifactId);
  const signIn = useHostNeedsSignIn(hostId);
  if (canvas === null && signIn) return <DocumentSignInRequired />;
  if (canvas !== null && canvas.failure !== null) {
    const failure = canvasOpenError(canvas.failure.reason, hostId);
    return (
      <div className="flex h-full min-h-0 w-full flex-col items-center justify-center gap-3 px-4 text-center">
        <p role="alert" className="text-sm text-muted-foreground">
          {failure.message}
        </p>
        {failure.retry ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => canvas.store.reopenIfClosed()}
          >
            Retry
          </Button>
        ) : null}
      </div>
    );
  }
  return <LiveCanvasEditorBody {...props} store={canvas?.store ?? null} />;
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
  const readSpan = useCachedBoardReader(fixture.readSpan);
  const frameEvents = useContext(CanvasFrameEventsContext);
  const manifest = artifact.head ?? null;
  const sourceForBoard = useBoardSource(artifactId, {
    manifest,
    treePath: fixture.treePath,
    readSpan,
    resolveOutsideReference: fixture.resolveOutsideReference,
  });
  const { boardFiles, boardByteLengths } = useBoardFiles(manifest);
  const liveSlotBudget = useLiveBoardSlotBudget(artifactId);
  return (
    <CanvasArtifactEditor
      key={artifactId}
      artifactId={artifactId}
      viewOnly={viewOnly}
      onAddError={(path, error) =>
        onAddError?.({ artifact, boardPath: path, ...error })
      }
      store={fixture.store}
      user={fixture.user}
      sourceForBoard={sourceForBoard}
      boardFiles={boardFiles}
      boardByteLengths={boardByteLengths}
      frameEvents={frameEvents}
      liveSlotBudget={liveSlotBudget}
    />
  );
}
/**
 * A canvas whose boards are its projected head, mounted at its projected
 * folder and read through the task's host.
 */
function ProjectedCanvasSurface({
  epicId,
  artifactId,
  artifact,
  viewOnly,
  onAddError,
}: CanvasArtifactSurfaceProps) {
  const artifacts = useEpicStore((state) => state.artifacts);
  const client = useEpicSessionHostClient();
  const readSpan = useMemo(
    () =>
      createHostObjectReader({
        epicId,
        request: (method, params, signal) =>
          client === null
            ? // No computer to ask yet, which says nothing about the file.
              Promise.resolve({ kind: "unavailable", reason: "not-downloaded" })
            : client.requestWithSignal(method, params, signal),
      }),
    [epicId, client],
  );
  const resolveOutsideReference = useStableOutsideReferenceResolver(
    artifacts,
    epicId,
    "live",
  );
  return (
    <LiveCanvasSurface
      epicId={epicId}
      artifactId={artifactId}
      viewOnly={viewOnly}
      onAddError={(path, error) =>
        onAddError?.({ artifact, boardPath: path, ...error })
      }
      boards={{
        manifest: artifact.head ?? null,
        treePath: artifactTreePath(artifacts, artifactId),
        readSpan,
        resolveOutsideReference,
      }}
    />
  );
}
/**
 * A canvas whose boards are read from `boards`: on a task read through the
 * index lane, its content pin's head. Its layout is read from the task's
 * host, as on any task.
 */
export function IndexedCanvasArtifactSurface(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly viewOnly: boolean;
  readonly boards: CanvasBoards;
}) {
  return (
    <LiveCanvasSurface
      key={props.artifactId}
      epicId={props.epicId}
      artifactId={props.artifactId}
      viewOnly={props.viewOnly}
      onAddError={noBoardErrorHandler}
      boards={props.boards}
    />
  );
}
const noBoardErrorHandler: BoardErrorHandler = () => undefined;
export function CanvasArtifactSurface(props: CanvasArtifactSurfaceProps) {
  const fixture = useContext(FixtureContext);
  return fixture === null ? (
    <ProjectedCanvasSurface key={props.artifactId} {...props} />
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
