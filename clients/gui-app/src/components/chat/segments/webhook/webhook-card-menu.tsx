import { useRef, type ReactNode } from "react";
import {
  KeyRound,
  List,
  MoreHorizontal,
  Pause,
  Pencil,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** The ⋯ of a webhook's card. */
export function WebhookCardMenu(props: {
  readonly name: string;
  /** Null while it is paused: the card itself offers Resume. */
  readonly onPause: (() => void) | null;
  readonly onRequests: (opener: HTMLElement) => void;
  readonly onKey: (opener: HTMLElement) => void;
  readonly onEdit: (opener: HTMLElement) => void;
  readonly onRemove: (opener: HTMLElement) => void;
}): ReactNode {
  const { onPause } = props;
  const trigger = useRef<HTMLButtonElement | null>(null);
  // What a choice opens takes the focus itself, and gives it back.
  const opened = useRef(false);
  const open = (show: (opener: HTMLElement) => void): void => {
    if (trigger.current === null) return;
    opened.current = true;
    show(trigger.current);
  };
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
          aria-label={`More for ${props.name}`}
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
        <DropdownMenuItem onSelect={() => open(props.onRequests)}>
          <List aria-hidden />
          Recent requests
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => open(props.onKey)}>
          <KeyRound aria-hidden />
          Key
        </DropdownMenuItem>
        {onPause === null ? null : (
          <DropdownMenuItem onSelect={onPause}>
            <Pause aria-hidden />
            Pause
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => open(props.onEdit)}>
          <Pencil aria-hidden />
          Edit
        </DropdownMenuItem>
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
