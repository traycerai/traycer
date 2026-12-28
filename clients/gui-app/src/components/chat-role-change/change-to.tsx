import { useState, type ReactNode } from "react";
import { Bot } from "lucide-react";
import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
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
  // The button stays, because a question gives the focus back to it.
  if (open && onPressInstead !== null) setOpen(false);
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
        aria-label={`Change to… ${name}`}
        className="w-fit"
        onOpenAutoFocus={focusList}
      >
        <Command variant="embedded" selection="flat">
          <CommandList label="Change to">
            <CommandGroup>
              <CommandItem
                value="bot"
                onSelect={() => {
                  setOpen(false);
                  props.onChoose({ kind: "bot" });
                }}
              >
                <Bot aria-hidden className="text-muted-foreground" />
                Make bot…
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
