import { useState, type ReactNode } from "react";
import { Bot } from "lucide-react";
import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { displayTitle } from "@/lib/display-title";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** A button and its list of what the chat can become. */
export function ChangeTo(props: {
  readonly chat: ChatProjection;
  readonly onChoose: (place: ChatRolePlace) => void;
  /** Takes the press instead of the list, `null` when the list opens. */
  readonly onPressInstead: (() => void) | null;
  /** The button. */
  readonly children: ReactNode;
}): ReactNode {
  const { onPressInstead } = props;
  const [open, setOpen] = useState(false);
  const name = displayTitle(props.chat.title, props.chat.chatKind ?? "chat");
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && onPressInstead !== null) onPressInstead();
        else setOpen(next);
      }}
    >
      <PopoverTrigger asChild>{props.children}</PopoverTrigger>
      <PopoverContent
        align="end"
        layout="bare"
        aria-label={`Change ${name} to`}
        className="w-[min(90vw,20rem)]"
        onOpenAutoFocus={focusList}
      >
        <p className="flex min-w-0 px-3 pt-2.5 font-semibold whitespace-pre">
          <span className="shrink-0">Change </span>
          <TruncatedTextWithTooltip text={name} className="truncate" />
          <span className="shrink-0"> to</span>
        </p>
        <Command variant="embedded" selection="flat">
          <CommandList label="Change to">
            <CommandGroup>
              <CommandItem
                value="own"
                onSelect={() => {
                  setOpen(false);
                  props.onChoose({ kind: "bot" });
                }}
              >
                <Bot aria-hidden className="text-muted-foreground" />A bot of
                its own
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Nothing in the list takes the focus by itself. */
function focusList(event: Event): void {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const list = event.currentTarget.querySelector("[cmdk-list]");
  if (!(list instanceof HTMLElement)) return;
  event.preventDefault();
  list.focus();
}
