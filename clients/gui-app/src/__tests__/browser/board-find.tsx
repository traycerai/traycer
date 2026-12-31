import { useMemo } from "react";
import { CanvasArtifactSurface } from "@/components/canvas-artifact/canvas-artifact-surface";
import { openProofCanvas } from "@/components/canvas-artifact/canvas-proof-fixture";
import { CanvasArtifactFixtureProvider } from "@/components/canvas-artifact/canvas-surface-context";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { NO_OUTSIDE_REFERENCE } from "@/lib/sandbox/artifact-serving";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import {
  mountFindFixture,
  readSpan,
  type FixtureManifest,
} from "./page-find-harness";

/** A canvas of two boards, one far taller than the window, in its own tile. */
const canvas = {
  store: openProofCanvas("board-find", {
    v: 1,
    title: "Report",
    pages: [{ id: "page", name: "Page", pos: "0" }],
    boards: {
      "boards/tall.html": {
        x: 0,
        y: 0,
        w: 900,
        h: 2600,
        title: "Tall",
        page: "page",
        pos: "0",
      },
      "boards/short.html": {
        x: 1100,
        y: 0,
        w: 900,
        h: 600,
        title: "Short",
        page: "page",
        pos: "1",
      },
    },
    notes: {},
    order: ["boards/tall.html", "boards/short.html"],
    extra: {},
  }),
  treePath: "report",
  user: { name: "You", color: "#14b8a6" },
  resolveOutsideReference: NO_OUTSIDE_REFERENCE,
  readSpan,
};

// Exported for fast refresh, which wants a component file to export one.
export function BoardTile(props: { readonly manifest: FixtureManifest }) {
  const artifact = useMemo<ArtifactProjection>(
    () => ({
      id: "board-find",
      kind: "canvas",
      title: "Report",
      layout: "folder",
      folderName: "report",
      parentId: null,
      artifactRoomId: "room",
      createdAt: 0,
      updatedAt: 0,
      status: null,
      createdManually: false,
      head: { files: props.manifest.files, capturedAt: 0 },
    }),
    [props.manifest],
  );
  return (
    <TileFindScope
      node={{ id: "report", instanceId: "report-tile", type: "canvas" }}
      viewTabId="view"
      tileId="pane"
      epicId="epic"
      isActive
    >
      <CanvasArtifactFixtureProvider value={canvas}>
        <CanvasArtifactSurface
          epicId="epic"
          artifactId="board-find"
          artifact={artifact}
        />
      </CanvasArtifactFixtureProvider>
    </TileFindScope>
  );
}

mountFindFixture(BoardTile);
