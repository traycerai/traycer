import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ListChecks, MoreHorizontal, RefreshCw, Tag } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useOrganization } from "@/hooks/organization/organization-context";
import {
  historyRightActionsKey,
  useMobileHeaderStore,
  type HistoryHeaderPlace,
} from "@/stores/layout/mobile-header-store";

/**
 * The "⋯" in the header over History. The header offers a place, and the menu
 * is drawn there from inside History, so it acts on this list.
 */
export function MobileHistoryHeaderMenu(props: {
  readonly place: HistoryHeaderPlace;
  /** Null while tasks are already being picked. */
  readonly onSelect: (() => void) | null;
  readonly canSelect: boolean;
  readonly onRefresh: () => void;
  readonly canRefresh: boolean;
}): ReactNode {
  const { place, onSelect } = props;
  const organization = useOrganization();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const register = useMobileHeaderStore((state) => state.registerRightActions);
  const unregister = useMobileHeaderStore(
    (state) => state.unregisterRightActions,
  );
  useEffect(() => {
    const key = historyRightActionsKey(place);
    register(key, <span ref={setSlot} className="contents" />);
    return () => unregister(key);
  }, [place, register, unregister]);
  if (slot === null) return null;
  return createPortal(
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-touch"
          className="min-w-[44px]"
          aria-label="History actions"
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max min-w-50 [&_[role^=menuitem]]:min-h-[44px]"
      >
        {onSelect === null ? null : (
          <DropdownMenuItem disabled={!props.canSelect} onSelect={onSelect}>
            <ListChecks />
            Select tasks
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={!props.canRefresh}
          onSelect={props.onRefresh}
        >
          <RefreshCw />
          Refresh
        </DropdownMenuItem>
        {organization?.supported === true ? (
          <DropdownMenuItem
            onSelect={() => organization.openDialog({ kind: "manage-labels" })}
          >
            <Tag />
            Manage labels
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>,
    slot,
  );
}
