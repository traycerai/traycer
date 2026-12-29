import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useState,
  type ReactNode,
} from "react";
import { Bot } from "lucide-react";
import { focusList } from "@/components/chat-role-change/focus-list";
import type {
  PhoneRow,
  PhoneTap,
} from "@/components/migration-lesson/before-now-view";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { OfferedPlace } from "@/lib/chat-role-change/supported-changes";
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** A button and its list of what the chat can become. */
export function ChangeTo(props: {
  readonly chat: ChatProjection;
  readonly offered: readonly OfferedPlace[];
  readonly onChoose: (to: OfferedPlace) => void;
  /** Takes the press instead of the list, `null` when the list opens. */
  readonly onPressInstead: (() => void) | null;
  /** The button. */
  readonly children: ReactNode;
}): ReactNode {
  const { offered, onPressInstead } = props;
  const [open, setOpen] = useState(false);
  // The button stays, because a question gives the focus back to it.
  if (open && onPressInstead !== null) setOpen(false);
  const name = displayTitle(props.chat.title, props.chat.chatKind ?? "chat");
  const choose = (to: OfferedPlace): void => {
    setOpen(false);
    props.onChoose(to);
  };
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
        <Places offered={offered} onChoose={choose} />
      </PopoverContent>
    </Popover>
  );
}

/** The same list on a phone: a tap on the chat's row brings it up from below. */
export function ChangeToSheet(props: {
  readonly chat: ChatProjection;
  readonly offered: readonly OfferedPlace[];
  readonly tap: PhoneRow["opens"];
  /** `false` while the chat is being changed. */
  readonly canOpen: boolean;
  /** `opener` is what was tapped. */
  readonly onChoose: (to: OfferedPlace, opener: HTMLElement) => void;
  /** Takes the tap instead of the list, `null` when the list opens. */
  readonly onPressInstead: (() => void) | null;
}): ReactNode {
  const { canOpen, onPressInstead } = props;
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  useImperativeHandle<PhoneTap | null, PhoneTap | null>(
    props.tap,
    () => (canOpen ? (onPressInstead ?? setOpener) : null),
    [canOpen, onPressInstead],
  );
  const name = displayTitle(props.chat.title, props.chat.chatKind ?? "chat");
  return (
    <ListSheet
      open={opener !== null}
      onClose={() => {
        setOpener(null);
      }}
      title={
        <>
          <span className="sr-only">Change to… </span>
          <TruncatedTextWithTooltip text={name} className="truncate" />
        </>
      }
    >
      <Places
        offered={props.offered}
        onChoose={(to) => {
          setOpener(null);
          if (opener !== null) props.onChoose(to, opener);
        }}
      />
    </ListSheet>
  );
}

/** What a phone has in place of a popover with a list in it. */
export function ListSheet(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const { open } = props;
  // It is drawn at the end of the page, which can have another theme.
  const { resolvedTheme, themePreset } = useResolvedTheme();
  // Turning the phone closes it. A keyboard changes only the height.
  const close = useEffectEvent(props.onClose);
  useEffect(() => {
    if (!open) return;
    const width = window.innerWidth;
    const closeIfTurned = (): void => {
      if (window.innerWidth !== width) close();
    };
    window.addEventListener("resize", closeIfTurned);
    return () => {
      window.removeEventListener("resize", closeIfTurned);
    };
  }, [open]);
  return (
    <Drawer direction="bottom" open={open} onOpenChange={props.onClose}>
      <DrawerContent
        data-mobile-shell-touch-scope=""
        data-theme={themePreset}
        className={cn(
          resolvedTheme === "dark" && "dark",
          "max-h-[85dvh] pb-safe-bottom",
        )}
        aria-describedby={undefined}
        onOpenAutoFocus={focusList}
      >
        <DrawerHeader>
          <DrawerTitle className="flex min-w-0">{props.title}</DrawerTitle>
        </DrawerHeader>
        <div className="min-h-0 overflow-y-auto px-1 pb-3">
          {props.children}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

function Places(props: {
  readonly offered: readonly OfferedPlace[];
  readonly onChoose: (to: OfferedPlace) => void;
}): ReactNode {
  const { offered, onChoose } = props;
  return (
    <Command variant="embedded" selection="flat">
      <CommandList label="Change to">
        <CommandGroup>
          {offered.includes("thread") ? (
            <CommandItem value="thread" onSelect={() => onChoose("thread")}>
              <ThreadMark className="size-4" />
              Make thread…
            </CommandItem>
          ) : null}
          {offered.includes("bot") ? (
            <CommandItem value="bot" onSelect={() => onChoose("bot")}>
              <Bot aria-hidden className="text-muted-foreground" />
              Make bot…
            </CommandItem>
          ) : null}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}
