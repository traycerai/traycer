import type { CanvasPageError } from "@/lib/sandbox/canvas-bridge";
import { useCallback, useContext, useEffect, useMemo } from "react";
import type { Awareness } from "y-protocols/awareness";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { deriveCollabUser } from "@/editor-core/awareness/derive-collab-user";
import { Button } from "@/components/ui/button";
import { useHostRecordsHubQuery } from "@/hooks/host/use-host-records-hub";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useEpicStore } from "@/hooks/use-epic-store";
import { artifactTreePath } from "@/lib/artifacts/artifact-object-paths";
import { useStableOutsideReferenceResolver } from "@/lib/artifacts/use-stable-outside-reference-resolver";
import { useEpicArtifactBodyAwareness } from "@/lib/epic-selectors";
import { isArtifactPath } from "@/lib/sandbox/artifact-serving/artifact-address";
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
import {
  useCanvasLayout,
  useCanvasLayoutDocument,
  useRecordsCanvasLayout,
} from "./use-canvas-layout";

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
/**
 * A board's source, `null` where the canvas has no head or the board's
 * address under its folder is longer than the sandbox serves: the board is
 * drawn as its placeholder rather than a frame that can never load.
 */
function useBoardSource(artifactId: string, boards: CanvasBoards) {
  const { manifest, treePath, readSpan, resolveOutsideReference } = boards;
  return useCallback(
    (path: string): SandboxSource | null =>
      manifest === null ||
      treePath === null ||
      !isArtifactPath(treePath === "" ? path : `${treePath}/${path}`)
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
  return liveBoardSlotBudget(
    useRunnerHostOrNull()?.sandboxArtifacts ?? null,
    artifactId,
    canvasDevice(useCoarsePointer(), window.screen),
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
  awareness,
}: LiveCanvasProps & {
  readonly store: CanvasLayoutStorePort | null;
  readonly awareness: Awareness | null;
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
      awareness={awareness}
      user={user}
      sourceForBoard={sourceForBoard}
      boardFiles={boardFiles}
      boardByteLengths={boardByteLengths}
      frameEvents={frameEvents}
      liveSlotBudget={liveSlotBudget}
    />
  );
}
function YjsCanvasSurface(props: LiveCanvasProps) {
  const store = useCanvasLayout(props.artifactId);
  const awareness = useEpicArtifactBodyAwareness(props.artifactId, undefined);
  return (
    <LiveCanvasEditorBody {...props} store={store} awareness={awareness} />
  );
}
function RecordsCanvasSurface({
  hostId,
  ...props
}: LiveCanvasProps & { readonly hostId: string }) {
  const streamBinding = useSurfaceHostStreamBinding(hostId);
  const store = useRecordsCanvasLayout(
    streamBinding?.wsStreamClient ?? null,
    props.epicId,
    props.artifactId,
  );
  return <LiveCanvasEditorBody {...props} store={store} awareness={null} />;
}
function LiveCanvasSurface(props: LiveCanvasProps) {
  const hostId = useTabHostId();
  const status = useHostRecordsHubQuery(hostId);
  const recordsHub = status.data?.recordsHub ?? null;
  if (recordsHub === null) {
    if (!status.isError) return null;
    return (
      <div className="flex h-full min-h-0 w-full flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="text-sm text-muted-foreground">
          Couldn’t reach the host to open this canvas.
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void status.refetch()}
        >
          Retry
        </Button>
      </div>
    );
  }
  return recordsHub ? (
    <RecordsCanvasSurface
      key={`records:${props.artifactId}:${hostId}`}
      hostId={hostId}
      {...props}
    />
  ) : (
    <YjsCanvasSurface key={`yjs:${props.artifactId}`} {...props} />
  );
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
  const manifest = artifact.head ?? null;
  const sourceForBoard = useBoardSource(artifactId, {
    manifest,
    treePath: fixture.treePath,
    readSpan,
    resolveOutsideReference: fixture.resolveOutsideReference,
  });
  const { boardFiles, boardByteLengths } = useBoardFiles(manifest);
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
/**
 * A canvas whose boards are its projected head, mounted at its projected
 * folder and read through the tab's host.
 */
function ProjectedCanvasSurface({
  epicId,
  artifactId,
  artifact,
  viewOnly,
  onAddError,
}: CanvasArtifactSurfaceProps) {
  const artifacts = useEpicStore((state) => state.artifacts);
  const client = useTabHostClient();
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
 * index lane, its content pin's head. Its layout is the tab host's, as on
 * any task.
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
