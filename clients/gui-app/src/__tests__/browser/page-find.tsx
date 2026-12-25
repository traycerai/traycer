import { useMemo } from "react";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { HtmlArtifactFrame } from "@/components/html-artifact/html-artifact-frame";
import { NO_OUTSIDE_REFERENCE } from "@/lib/sandbox/artifact-serving";
import {
  mountFindFixture,
  readSpan,
  type FixtureManifest,
} from "./page-find-harness";

/**
 * An HTML artifact in a tile of its own, or with `?surface=chat` the same page
 * inside a chat's tile, where search belongs to the chat.
 */
const tileType =
  new URLSearchParams(window.location.search).get("surface") === "chat"
    ? "chat"
    : "html";

// Exported for fast refresh, which wants a component file to export one.
export function PageTile(props: { readonly manifest: FixtureManifest }) {
  const source = useMemo(
    () => ({
      kind: "artifact" as const,
      artifactId: "page-find",
      treePath: "",
      entryPath: "index.html",
      manifest: props.manifest,
      readSpan,
      resolveOutsideReference: NO_OUTSIDE_REFERENCE,
    }),
    [props.manifest],
  );
  return (
    <TileFindScope
      node={{ id: "report", instanceId: "report-tile", type: tileType }}
      viewTabId="view"
      tileId="pane"
      epicId="epic"
      isActive
    >
      <HtmlArtifactFrame source={source} title="Report" />
    </TileFindScope>
  );
}

mountFindFixture(PageTile);
