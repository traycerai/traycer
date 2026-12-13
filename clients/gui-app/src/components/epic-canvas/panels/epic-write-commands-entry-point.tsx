import type { ReactNode } from "react";
import { FileClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { StatusRowChromeBoundary } from "@/components/epic-canvas/panels/status-row-chrome-boundary";
import { useEpicWriteCommands } from "@/lib/epic-selectors";

/**
 * The task's pending changes as a row of its menu, present only while the
 * write-command queue holds something: an empty queue is the ordinary state
 * of every task. The list includes locally failed moves that survived a
 * session replacement, alongside the worker's outstanding commands. The
 * dialog it opens is `EpicWriteCommandsDialog`, mounted outside the
 * menu so it outlives the menu closing.
 */
export function EpicWriteCommandsMenuItem(props: {
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="write commands menu item">
      <EpicWriteCommandsMenuItemBody onSelect={props.onSelect} />
    </StatusRowChromeBoundary>
  );
}

function EpicWriteCommandsMenuItemBody(props: {
  readonly onSelect: () => void;
}): ReactNode {
  const commands = useEpicWriteCommands();
  if (commands.length === 0) return null;
  return (
    <DropdownMenuItem
      data-testid="epic-write-commands-menu-item"
      onSelect={props.onSelect}
    >
      <FileClock />
      {pendingChangesLabel(commands.length)}
    </DropdownMenuItem>
  );
}

/**
 * The task's pending changes as a labelled button, present on the same
 * terms as {@link EpicWriteCommandsMenuItem}. It opens `EpicWriteCommandsDialog`, which its caller mounts
 * where it outlives the surface the button is on.
 */
export function EpicWriteCommandsLabelledButton(props: {
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="write commands button">
      <EpicWriteCommandsLabelledButtonBody onSelect={props.onSelect} />
    </StatusRowChromeBoundary>
  );
}

function EpicWriteCommandsLabelledButtonBody(props: {
  readonly onSelect: () => void;
}): ReactNode {
  const commands = useEpicWriteCommands();
  if (commands.length === 0) return null;
  return (
    <Button
      type="button"
      variant="muted"
      size="xs"
      aria-haspopup="dialog"
      data-testid="epic-write-commands-labelled-button"
      onClick={props.onSelect}
    >
      <FileClock data-icon="inline-start" />
      {pendingChangesLabel(commands.length)}
    </Button>
  );
}

function pendingChangesLabel(count: number): string {
  return count === 1 ? "1 pending change" : `${count} pending changes`;
}
