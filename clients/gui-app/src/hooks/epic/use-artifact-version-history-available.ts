import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  artifactVersionsAvailability,
  type ArtifactVersionsAvailability,
} from "@/hooks/epic/artifact-version-state";
import { useComputerNeededFor } from "@/hooks/host/use-computer-needed";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

/**
 * Whether the artifact version history control works on the tile's host,
 * which `ArtifactVersionHistoryEntryPointContent` reads to draw, disable or
 * omit its trigger. `"hidden"` while no Epic session is open.
 */
export function useArtifactVersionHistoryAvailability(): ArtifactVersionsAvailability {
  const openEpicHandle = useMaybeOpenEpicHandle();
  const hostId = useTabHostId();
  const supportsList = useHostSupportsMethod(
    hostId,
    "epic.artifactVersions.list",
  );
  const supportsBlob = useHostSupportsMethod(
    hostId,
    "epic.artifactVersions.getBlob",
  );
  const availability = artifactVersionsAvailability({
    supported: supportsList && supportsBlob,
    computerNeeded: useComputerNeededFor(hostId, "epic.artifactVersions.list"),
  });
  return openEpicHandle === null ? "hidden" : availability;
}
