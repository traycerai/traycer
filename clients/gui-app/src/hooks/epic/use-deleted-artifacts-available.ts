import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";

/** Whether the task’s serving peer negotiated the complete deleted-artifact recovery surface. */
export function useDeletedArtifactsAvailable(hostId: string | null): boolean {
  const list = useHostMethodSchemaVersion(hostId, "epic.deletedArtifacts.list");
  const revive = useHostMethodSchemaVersion(
    hostId,
    "epic.deletedArtifacts.revive",
  );
  const read = useHostMethodSchemaVersion(hostId, "epic.deletedArtifacts.read");
  return (
    hostId !== null &&
    list?.major === 2 &&
    read?.major === 2 &&
    revive?.major === 2
  );
}
