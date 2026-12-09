import {
  useHostMethodSchemaVersion,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";

/** Whether a host negotiated the complete deleted-artifact recovery surface. */
export function useDeletedArtifactsAvailable(hostId: string | null): boolean {
  const supportsList = useHostSupportsMethod(
    hostId,
    "epic.deletedArtifacts.list",
  );
  const supportsRevive = useHostSupportsMethod(
    hostId,
    "epic.deletedArtifacts.revive",
  );
  const supportsGetBlob = useHostSupportsMethod(
    hostId,
    "epic.artifactVersions.getBlob",
  );
  const listVersion = useHostMethodSchemaVersion(
    hostId,
    "epic.deletedArtifacts.list",
  );
  const supportsRead = useHostSupportsMethod(
    hostId,
    "epic.deletedArtifacts.read",
  );
  const supportsPreview =
    listVersion?.major === 2 ? supportsRead : supportsGetBlob;
  return hostId !== null && supportsList && supportsRevive && supportsPreview;
}
