import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { Plus } from "lucide-react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { advertisedChord } from "@/lib/keybindings/shortcut-hints";
import { useBindingForAction } from "@/stores/settings/keybinding-store";

const NEW_TAB_PLACEHOLDER = "New task";

interface TabStripNewButtonProps {
  readonly onNewTab: () => void;
}

export function TabStripNewButton(
  props: TabStripNewButtonProps,
): React.ReactNode {
  const placement = useColumnOverlayPlacement("top");
  const { onNewTab } = props;
  const chord = advertisedChord(useBindingForAction("epic.new"));
  const tooltip =
    chord === null ? "New task" : `New task (${formatChordForDisplay(chord)})`;

  return (
    <TooltipWrapper
      label={tooltip}
      side={placement?.side ?? "top"}
      sideOffset={undefined}
      align={placement?.align}
    >
      <button
        type="button"
        // Non-editable chrome, dimmed while a layout session is live (4.2).
        data-layout-passive
        data-testid="tab-new"
        aria-label={NEW_TAB_PLACEHOLDER}
        onClick={onNewTab}
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground [-webkit-app-region:no-drag]"
      >
        <Plus className="size-4" />
      </button>
    </TooltipWrapper>
  );
}
