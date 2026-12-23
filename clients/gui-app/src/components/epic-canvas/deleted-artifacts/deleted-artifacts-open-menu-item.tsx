import { Trash2 } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useComputerNeededFor } from "@/hooks/host/use-computer-needed";
import { useEpicOpenDeletedArtifacts } from "./use-epic-open-deleted-artifacts";

/**
 * The task ⋯ menu's "Deleted artifacts". Deleted artifacts live on a
 * computer, so while Traycer cloud holds the task the item is shown but not
 * pressable; a computer that predates the recovery methods omits it.
 */
export function DeletedArtifactsOpenMenuItem(props: {
  readonly epicId: string;
  readonly separated?: boolean;
}) {
  const hostId = useEpicSessionHostId();
  const available = useDeletedArtifactsAvailable(hostId);
  const computerNeeded = useComputerNeededFor(
    hostId,
    "epic.deletedArtifacts.list",
  );
  const openDeletedArtifacts = useEpicOpenDeletedArtifacts(
    props.epicId,
    hostId,
  );

  if (!available && !computerNeeded) return null;
  return (
    <>
      {props.separated ? <DropdownMenuSeparator /> : null}
      <DropdownMenuItem
        disabledReason={computerNeeded ? "Needs a connected computer" : null}
        onSelect={openDeletedArtifacts}
        data-testid="epic-sidebar-more-open-deleted-artifacts"
      >
        <Trash2 className="size-4" />
        Deleted artifacts
      </DropdownMenuItem>
    </>
  );
}
