import type { FileArtifactVersion } from "@traycer/protocol/host/epic/file-artifact-versions";
import type { FileArtifactVersionState } from "@/hooks/epic/use-epic-file-artifact-version";
import {
  ArtifactVersionPicker,
  type ArtifactVersionKind,
} from "@/components/artifacts/artifact-version-picker";

// Every file pin comes from the list, so the chain's revision id names it.
const FILE_VERSIONS: ArtifactVersionKind<FileArtifactVersion> = {
  historyName: "File version history",
  identity: (version) => version.id,
  capturedAt: (version) => version.capturedAt,
};

export function FileArtifactVersionPicker({
  version,
}: {
  readonly version: FileArtifactVersionState;
}) {
  return <ArtifactVersionPicker version={version} kind={FILE_VERSIONS} />;
}
