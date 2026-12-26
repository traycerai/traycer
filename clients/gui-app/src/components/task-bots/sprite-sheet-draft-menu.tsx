import type { ReactNode } from "react";
import { ImagePlus, RefreshCw } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { SpriteSheetDraftMenu } from "./use-sprite-sheet-draft-menu";

/**
 * A drafted sheet's choices in a dropdown: the three ways to add it, or
 * Replace once the environment has a sheet of its name.
 */
export function SpriteSheetDraftMenuItems(props: {
  readonly menu: SpriteSheetDraftMenu;
  readonly taskId: string;
}): ReactNode {
  const { menu, taskId } = props;
  if (menu.exists) {
    return (
      <DropdownMenuItem disabled={menu.disabled} onSelect={menu.askReplace}>
        <RefreshCw />
        Replace the avatar sheet
      </DropdownMenuItem>
    );
  }
  return (
    <>
      <DropdownMenuItem
        disabled={menu.disabled}
        onSelect={() => menu.add(null)}
      >
        <ImagePlus />
        Add as an avatar sheet
      </DropdownMenuItem>
      {menu.canUse ? (
        <>
          <DropdownMenuItem
            disabled={menu.disabled}
            onSelect={() => menu.add({ taskId })}
          >
            <ImagePlus />
            Add and use for new bots in this task
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={menu.disabled}
            onSelect={() => menu.add({ taskId: null })}
          >
            <ImagePlus />
            Add and use for new bots in every task
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  );
}
