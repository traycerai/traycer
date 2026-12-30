import { Trash2 } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicOpenDeletedArtifacts } from "./use-epic-open-deleted-artifacts";

/**
 * The task ⋯ menu’s recovery item follows the task’s serving peer.
 * An older computer omits it. An older cloud peer shows it disabled.
 */
export function DeletedArtifactsOpenMenuItem(props: {
  readonly epicId: string;
}) {
  const hostId = useEpicSessionHostId();
  const available = useDeletedArtifactsAvailable(hostId);
  const computerNeeded = hostId === POOL_HOST_ID && !available;
  const openDeletedArtifacts = useEpicOpenDeletedArtifacts(
    props.epicId,
    hostId,
  );

  if (!available && !computerNeeded) return null;
  return (
    <DropdownMenuItem
      disabled={computerNeeded}
      onSelect={openDeletedArtifacts}
      data-testid="epic-sidebar-more-open-deleted-artifacts"
    >
      <Trash2 className="size-4" />
      Deleted artifacts
    </DropdownMenuItem>
  );
}
