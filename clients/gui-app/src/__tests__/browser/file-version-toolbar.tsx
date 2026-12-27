import type { ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EpicListFileArtifactVersionsResponse,
  FileArtifactVersion,
} from "@traycer/protocol/host/epic/file-artifact-versions";
import { DocumentPreviewToolbar } from "@/components/epic-canvas/document-preview/document-preview-toolbar";
import {
  DEFAULT_ANIMATION_MS,
  ImagePreview,
} from "@/components/epic-canvas/image-preview/image-preview";
import { FileArtifactVersionPicker } from "@/components/epic-canvas/renderers/file-artifact-version-picker";
import {
  FileArtifactActions,
  FileArtifactHeader,
} from "@/components/epic-canvas/renderers/file-artifact-viewer";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { FileArtifactVersionState } from "@/hooks/epic/use-epic-file-artifact-version";
import { createAppQueryClient } from "@/lib/query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A FILE ARTIFACT'S THREE BARS IN NARROW TILES.
 *
 * The real `ImagePreview` and `DocumentPreviewToolbar` at a phone's width, and
 * the file viewer's own header a little wider. Each holds the viewer's actions
 * row with the real file version picker on an older version, beside Share link
 * and the Download and Share buttons a phone's shell gets.
 */
const PINNED: FileArtifactVersion = {
  id: "c".repeat(64),
  versionNumber: 12,
  object: { sha256: "a".repeat(64), byteLength: 10, mediaType: "image/png" },
  capturedAt: Date.UTC(2026, 9, 12, 12, 30),
};

const history = queryOptions<
  EpicListFileArtifactVersionsResponse,
  HostRpcError
>({
  queryKey: ["file-version-toolbar-fixture"],
  queryFn: () =>
    Promise.resolve({
      versions: [PINNED],
      nextCursor: null,
      currentVersionNumber: 15,
    }),
  initialData: {
    versions: [PINNED],
    nextCursor: null,
    currentVersionNumber: 15,
  },
});

const noop = (): void => undefined;

function FileActions(): ReactElement {
  const version: FileArtifactVersionState = {
    object: { ...PINNED.object, status: "published" },
    selectedVersion: PINNED,
    selectedVersionNumber: PINNED.versionNumber,
    currentVersionNumber: 15,
    undecided: false,
    selectionAvailable: true,
    selectVersion: noop,
    availability: "available",
    history: useQuery(history),
    showOlder: noop,
    showNewest: noop,
    hasNewer: false,
  };
  return (
    <FileArtifactActions>
      <FileArtifactVersionPicker version={version} />
      <Button variant="outline" size="sm">
        Share link
      </Button>
      <Button variant="outline" size="sm">
        Download
      </Button>
      <Button variant="outline" size="sm">
        Share
      </Button>
    </FileArtifactActions>
  );
}

const IMAGE_URL = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#3b5b92"/></svg>',
)}`;

/** A narrow tile: its width is what the spec is about. */
function Tile(props: {
  readonly name: string;
  readonly width: number;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section
      aria-label={props.name}
      className="flex h-64 flex-col overflow-hidden border"
      style={{ width: props.width }}
    >
      {props.children}
    </section>
  );
}

const queryClient = createAppQueryClient();

export function Fixture(): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <div className="flex flex-col gap-4">
          <Tile name="Image tile" width={360}>
            <ImagePreview
              status="ready"
              url={IMAGE_URL}
              meta={null}
              servedFromCache={false}
              fileName="architecture-overview-final.svg"
              compact={false}
              gesturesEnabled
              transformRef={null}
              onTransformChange={null}
              doubleClickOverride={null}
              animationMs={DEFAULT_ANIMATION_MS}
              onDecodeError={noop}
              toolbarActions={<FileActions />}
              toolbarLabel="architecture-overview-final.svg"
            />
          </Tile>
          <Tile name="Document tile" width={360}>
            <DocumentPreviewToolbar
              ariaLabel="PDF preview controls"
              pageUnit="page"
              fileName="quarterly-planning-report-final.pdf"
              compact={false}
              toolbarActions={<FileActions />}
              documentReady
              pageNumber={100}
              pageCount={128}
              onGoToPage={noop}
              zoom={{
                ready: true,
                scalePercent: 100,
                canZoomIn: true,
                canZoomOut: true,
                onZoomIn: noop,
                onZoomOut: noop,
                onZoomTo: noop,
                fitKind: "width",
                fitActive: false,
                onFit: noop,
                actualSizeActive: true,
                onActualSize: noop,
              }}
              onRotate={noop}
              outline={{ open: false, onToggle: noop }}
              searchSupported
              searchOpen={false}
              onToggleSearch={noop}
            />
          </Tile>
          <Tile name="Header tile" width={480}>
            <FileArtifactHeader
              name="recording-of-the-quarterly-planning-review-final-cut.mp4"
              actions={<FileActions />}
            />
          </Tile>
        </div>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) {
  throw new Error("file version toolbar fixture root missing");
}
createRoot(root).render(<Fixture />);
