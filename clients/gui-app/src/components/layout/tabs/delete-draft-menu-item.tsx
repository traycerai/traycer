import type { ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { useHostReadinessController } from "@/components/layout/host-readiness-controller-context";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { useDraftInventory } from "@/hooks/drafts/use-draft-inventory";
import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";

const START_PAGE_DRAFTS = { surface: "landing", activeDraftId: null } as const;

/**
 * Deletes the draft a tab shows, as its row in Drafts does, Undo included.
 * Absent while the draft is empty: closing it leaves nothing behind.
 */
export function DeleteDraftMenuItem(props: {
  readonly draftId: string;
}): ReactNode {
  const row = useDraftInventory(START_PAGE_DRAFTS, "current").find(
    (draft) => draft.id === props.draftId,
  );
  const hostStarting = useHostReadinessController().startPageAwaitingHost;
  const effectiveHostId = useEffectiveHostId();
  const { deleteRow } = useDraftInventoryActions(
    hostStarting ? null : effectiveHostId,
    "start_page",
  );
  if (row === undefined) return null;
  return (
    <>
      <ContextMenuSeparator />
      <ContextMenuItem
        variant="destructive"
        data-testid={`tab-delete-draft-${props.draftId}`}
        onSelect={() => deleteRow(row, "pointer")}
      >
        <Trash2 />
        Delete draft
      </ContextMenuItem>
    </>
  );
}
