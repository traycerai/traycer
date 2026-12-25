import { useId, useState, type ReactNode } from "react";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { SelectTrigger } from "@/components/ui/select";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import {
  MentionPlaces,
  ScopeToken,
  type MentionServiceProps,
} from "./mention-panel";

function ChosenTeams(props: MentionServiceProps): ReactNode {
  const { bot, service } = props;
  const { choice, where } = service;
  if (where === null || choice === null) return null;
  if (choice.state === "everywhere") return where.allLabel;
  if (choice.scopes.length > 1)
    return `${choice.scopes.length.toLocaleString()} teams`;
  if (choice.scopes.length === 0) return "Choose where";
  return (
    <ScopeToken
      bot={bot}
      provider={service.provider}
      where={where}
      scope={choice.scopes[0]}
    />
  );
}

/**
 * The Linear teams a bot answers in: all of them, or the ones picked here.
 * The list opens for whoever may only look, with its teams locked.
 */
export function LinearTeams(props: MentionServiceProps): ReactNode {
  const { where } = props.service;
  const phone = useBotEditorSheet();
  const [open, setOpen] = useState(false);
  const label = useId();
  const chosen = useId();
  if (where === null) return null;
  return (
    <div className="flex min-w-0 items-center gap-2.5 py-2.5">
      <span id={label} className="min-w-0 flex-1 text-ui-sm text-foreground">
        Teams
      </span>
      <Popover open={open} onOpenChange={setOpen}>
        <SelectTrigger
          popup="dialog"
          size={phone ? "sm" : "xs"}
          aria-labelledby={`${label} ${chosen}`}
          className="max-w-3/4 pointer-coarse:min-h-11"
        >
          <span id={chosen} className="truncate">
            <ChosenTeams {...props} />
          </span>
        </SelectTrigger>
        <PopoverContent
          align="end"
          layout="bare"
          aria-label="Teams"
          className="max-h-[min(18rem,var(--radix-popover-content-available-height))] w-56"
        >
          <div className="flex min-w-0 flex-col p-1 pointer-coarse:[&_button]:min-h-11">
            <MentionPlaces {...props} where={where} />
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
