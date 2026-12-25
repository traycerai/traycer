import { useRef } from "react";
import {
  KeyRound,
  List,
  MoreHorizontal,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type { WebhookDialog } from "@/components/task-bots/bot-triggers/webhook/webhook-dialogs";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** The ⋯ of a webhook's row in Triggers. */
export function WebhookMenu(props: {
  readonly name: string;
  /** The bot's sandbox is gone: only Remove still works. */
  readonly removalsOnly: boolean;
  /** Another write of the webhook is under way. */
  readonly busy: boolean;
  readonly onRequests: (opener: HTMLElement) => void;
  readonly onDialog: (dialog: WebhookDialog, opener: HTMLElement) => void;
}) {
  const trigger = useRef<HTMLButtonElement | null>(null);
  // What a choice opens takes the focus itself, and gives it back.
  const chose = useRef(false);
  const choose = (then: (opener: HTMLElement) => void): void => {
    chose.current = true;
    if (trigger.current !== null) then(trigger.current);
  };
  const open = (dialog: WebhookDialog): void =>
    choose((opener) => props.onDialog(dialog, opener));
  return (
    <DropdownMenu
      onOpenChange={(opened) => {
        if (opened) chose.current = false;
      }}
    >
      {/* While busy the button takes no press, and the row beneath gets none. */}
      <span className="relative z-1 flex shrink-0">
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            size="icon"
            variant="muted"
            disabled={props.busy}
            aria-label={`More for ${props.name}`}
            className="pointer-coarse:size-11"
          >
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </span>
      <DropdownMenuContent
        align="end"
        className="w-max"
        onCloseAutoFocus={(event) => {
          if (chose.current) event.preventDefault();
        }}
      >
        {props.removalsOnly ? null : (
          <>
            <DropdownMenuItem onSelect={() => choose(props.onRequests)}>
              <List aria-hidden />
              Recent requests
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => open("key")}>
              <KeyRound aria-hidden />
              Key
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => open("replace-address")}>
              <RefreshCw aria-hidden />
              Replace address
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem variant="destructive" onSelect={() => open("remove")}>
          <Trash2 aria-hidden />
          Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
