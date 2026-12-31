import {
  htmlArtifactVersionIdentity,
  type HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import type { HtmlArtifactVersionState } from "@/hooks/epic/use-epic-html-artifact-version";
import {
  ArtifactVersionMenuItem,
  ArtifactVersionPicker,
  type ArtifactVersionKind,
} from "@/components/artifacts/artifact-version-picker";

// A pin made from a chat card's capture carries no id, so an html version is
// matched by its bytes and capture instant.
const HTML_VERSIONS: ArtifactVersionKind<HtmlArtifactVersionSelection> = {
  historyName: "HTML version history",
  identity: htmlArtifactVersionIdentity,
  capturedAt: (version) => version.manifest.capturedAt,
};

export function HtmlArtifactVersionPicker({
  version,
}: {
  readonly version: HtmlArtifactVersionState;
}) {
  return <ArtifactVersionPicker version={version} kind={HTML_VERSIONS} />;
}

/** The same version list, as a row of the phone's "More actions" menu. */
export function HtmlArtifactVersionMenuItem({
  version,
}: {
  readonly version: HtmlArtifactVersionState;
}) {
  return <ArtifactVersionMenuItem version={version} kind={HTML_VERSIONS} />;
}
