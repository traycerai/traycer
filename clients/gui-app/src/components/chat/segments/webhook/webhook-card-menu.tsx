import { useRef, type ReactNode } from "react";
import {
  KeyRound,
  List,
  MoreHorizontal,
  Pause,
  Pencil,
  Trash2,
} from "lucide-react";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import type { WebhookActions } from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import { WebhookCopyExampleItem } from "@/components/task-bots/bot-triggers/webhook/webhook-copy-example-item";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** The ⋯ of a webhook's card. */
export function WebhookCardMenu(props: {
  readonly webhook: ConnectorWebhook;
  readonly actions: WebhookActions;
  /** Null, as `onEdit`, where the task can't open the bot's settings. */
  readonly onRequests: ((opener: HTMLElement) => void) | null;
  readonly onKey: (opener: HTMLElement) => void;
  readonly onEdit: ((opener: HTMLElement) => void) | null;
  readonly onRemove: (opener: HTMLElement) => void;
}): ReactNode {
  const { webhook, actions, onRequests, onEdit } = props;
  const trigger = useRef<HTMLButtonElement | null>(null);
  // What a choice opens takes the focus itself, and gives it back.
  const opened = useRef(false);
  const open = (show: (opener: HTMLElement) => void): void => {
    if (trigger.current === null) return;
    opened.current = true;
    show(trigger.current);
  };
  // While it is paused the card itself offers Resume, and a press during
  // another write would be held and do nothing.
  const canPause = webhook.state !== "paused" && actions.writing === null;
  return (
    <DropdownMenu
      onOpenChange={(shown) => {
        if (shown) opened.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          size="icon"
          variant="muted"
          aria-label={`More for ${webhook.name}`}
          className="self-start pointer-coarse:size-11"
        >
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max"
        onCloseAutoFocus={(event) => {
          if (opened.current) event.preventDefault();
        }}
      >
        {onRequests === null ? null : (
          <DropdownMenuItem onSelect={() => open(onRequests)}>
            <List aria-hidden />
            Recent requests
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => open(props.onKey)}>
          <KeyRound aria-hidden />
          Key
        </DropdownMenuItem>
        <WebhookCopyExampleItem webhook={webhook} actions={actions} />
        {canPause ? (
          <DropdownMenuItem onSelect={() => actions.setReceiving(false)}>
            <Pause aria-hidden />
            Pause
          </DropdownMenuItem>
        ) : null}
        {onEdit === null ? null : (
          <DropdownMenuItem onSelect={() => open(onEdit)}>
            <Pencil aria-hidden />
            Edit
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          variant="destructive"
          onSelect={() => open(props.onRemove)}
        >
          <Trash2 aria-hidden />
          Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
