import { ExternalLink } from "lucide-react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { ManagedCommandHostTooltip } from "@/components/managed-commands/managed-command-host-pill";
import { ManagedCommandOpenInTabButton } from "@/components/managed-commands/managed-command-open-in-tab-button";

/**
 * Open-in-Tab as a transcript card offers it - the start card and every restart
 * card share this one door, so a deleted shell reads the same way from each.
 *
 * Disabled once the shell is gone rather than hidden: deleting a shell destroys
 * its log with it, so the tab would open onto nothing but a terminal notice -
 * the button says why instead of minting one, and the card keeps its shape.
 *
 * Its tooltip also names a host that is not the chat's own. A narrow card cuts
 * that name, and this is the card's one control a keyboard can always reach.
 */
export function ManagedCommandTranscriptDoor(props: {
  readonly commandId: string;
  /**
   * The host the shell RUNS on when that is not the tab's own - see
   * `ManagedCommandDoor`. A click already opens there through `onOpen`; this
   * is what a DRAG out of the door lands the tile on, so the two gestures
   * name the same host. `null` is the tab's host.
   */
  readonly hostId: string | null;
  /** The host the chat runs on; see `ManagedCommandHostTooltip`. */
  readonly chatHostId: string | null;
  /** The host no longer has this shell. */
  readonly gone: boolean;
  /** `null` outside a tile, where there is nowhere to open a tab. */
  readonly onOpen: ((commandId: string) => void) | null;
  readonly testId: string;
}) {
  const { commandId, gone, onOpen } = props;
  const tooltip = (
    <ManagedCommandHostTooltip
      shellHostId={props.hostId}
      chatHostId={props.chatHostId}
    >
      {gone ? "This shell was deleted" : "Open in tab"}
    </ManagedCommandHostTooltip>
  );
  if (gone) {
    return (
      <TooltipWrapper
        label={tooltip}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        {/* `aria-disabled` rather than `disabled`: a disabled button takes no
            pointer events and leaves the tab order, which would swallow the
            very tooltip that explains why it cannot be pressed - so it stays
            focusable and carries the reason in its own name, for anyone who
            cannot hover. */}
        <button
          type="button"
          aria-disabled
          aria-label="Open in tab - this shell was deleted"
          data-testid={props.testId}
          className="inline-flex size-6 shrink-0 cursor-default items-center justify-center rounded-md text-muted-foreground/40"
        >
          <ExternalLink aria-hidden className="size-3.5" />
        </button>
      </TooltipWrapper>
    );
  }
  if (onOpen === null) return null;
  return (
    <ManagedCommandOpenInTabButton
      commandId={commandId}
      hostId={props.hostId}
      tooltip={tooltip}
      testId={props.testId}
      onOpen={() => {
        onOpen(commandId);
      }}
    />
  );
}
