import { useNewTerminalPickerDisabled } from "@/components/epic-canvas/sidebar/use-new-terminal-picker-disabled";
import { useState } from "react";
import { Plus } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSwitcherCreateArtifact } from "@/components/epic-canvas/mobile/use-switcher-create-artifact";
import { MobileNewTerminalDialog } from "@/components/epic-canvas/mobile/mobile-new-terminal-dialog";
import { SwitcherNewItemRow } from "@/components/epic-canvas/mobile/switcher-list-row";
import {
  EPIC_NODE_LABELS,
  type CreatableArtifactKind,
} from "@/lib/artifacts/node-display";
import { StaticEpicNodeIcon } from "@/components/epic-canvas/epic-node-tab-icon";
import { ARIA_DISABLED_TRIGGER_CLASS } from "@/lib/disabled-presentation";

const ARTIFACT_KINDS: ReadonlyArray<CreatableArtifactKind> = [
  "spec",
  "ticket",
  "story",
  "review",
  "canvas",
];

interface SwitcherCreateProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly onClose: () => void;
}

/**
 * "New terminal" row for the Terminals category. The host + folder picker needs
 * a surface of its own, and a row inside a bottom sheet is no anchor for the
 * desktop popover, so the row opens the picker as a dialog. Launching closes
 * the sheet, landing the new terminal as the visible tile.
 */
export function SwitcherNewTerminalRow(props: SwitcherCreateProps) {
  const { epicId, tabId, onClose } = props;
  const [pickerOpen, setPickerOpen] = useState(false);
  const { disabled, readDisabled } = useNewTerminalPickerDisabled(tabId);
  return (
    <>
      <SwitcherNewItemRow
        label="New terminal"
        disabled={disabled}
        onSelect={() => {
          if (!readDisabled()) setPickerOpen(true);
        }}
        testId="switcher-new-terminal"
      />
      <MobileNewTerminalDialog
        epicId={epicId}
        tabId={tabId}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onLaunched={onClose}
      />
    </>
  );
}

/**
 * "New artifact" affordance for the Artifacts category: a curated kind menu
 * (spec / ticket / story / review / canvas) that fires the exact desktop create path
 * (`useEpicCreateArtifact` + open-when-projected). The artifact tile is not an
 * embed kind, so the sheet's watcher won't close on it; instead the create hook
 * closes the sheet (via `onClose`) the moment the tile opens, landing it as the
 * visible tile. `AddNodeDropdown` can't be filtered to artifact kinds, so the
 * menu is bespoke but the create function is shared. While the task's records
 * are `held` the button keeps its focus and a menu that is already open, and
 * neither opens nor creates anything.
 */
export function SwitcherNewArtifactMenu(props: {
  readonly held: boolean;
  readonly epicId: string;
  readonly tabId: string;
  readonly onClose: () => void;
}) {
  const { create, isPending } = useSwitcherCreateArtifact(
    props.epicId,
    props.tabId,
    props.onClose,
  );
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => setOpen(next && !props.held)}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          aria-label="New artifact"
          aria-disabled={props.held ? true : undefined}
          data-testid="switcher-new-artifact"
          className={ARIA_DISABLED_TRIGGER_CLASS}
          disabled={isPending}
        >
          {isPending ? (
            <AgentSpinningDots
              className="size-4"
              testId="switcher-new-artifact-pending"
              variant="dots2"
            />
          ) : (
            <Plus className="size-4" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {ARTIFACT_KINDS.map((kind) => {
          return (
            <DropdownMenuItem
              key={kind}
              data-testid={`switcher-new-artifact-${kind}`}
              disabled={props.held}
              onSelect={() => create(kind)}
            >
              <StaticEpicNodeIcon type={kind} className="size-3.5" />
              {EPIC_NODE_LABELS[kind]}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
