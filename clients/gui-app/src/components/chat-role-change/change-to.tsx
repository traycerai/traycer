import {
  useEffect,
  useImperativeHandle,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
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
import { displayTitle } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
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
          <ChangeNameTo name={name} />
        </p>
        <Places
          onChoose={(place) => {
            setOpen(false);
            props.onChoose(place);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** The same list on a phone: a tap on the chat's row brings it up from below. */
export function ChangeToSheet(props: {
  readonly chat: ChatProjection;
  /** What a tap on the row does. */
  readonly tap: RefObject<(() => void) | null>;
  /** `false` while the chat is being changed. */
  readonly canOpen: boolean;
  readonly onChoose: (place: ChatRolePlace) => void;
  /** Takes the tap instead of the list, `null` when the list opens. */
  readonly onPressInstead: (() => void) | null;
}): ReactNode {
  const { canOpen, onPressInstead } = props;
  const [open, setOpen] = useState(false);
  // It is drawn at the end of the page, which can have another theme.
  const { resolvedTheme, themePreset } = useResolvedTheme();
  useImperativeHandle<(() => void) | null, (() => void) | null>(
    props.tap,
    () => {
      if (!canOpen) return null;
      return onPressInstead ?? (() => setOpen(true));
    },
    [canOpen, onPressInstead],
  );
  // Turning the phone closes it. A keyboard changes only the height.
  useEffect(() => {
    if (!open) return;
    const width = window.innerWidth;
    const closeIfTurned = (): void => {
      if (window.innerWidth !== width) setOpen(false);
    };
    window.addEventListener("resize", closeIfTurned);
    return () => {
      window.removeEventListener("resize", closeIfTurned);
    };
  }, [open]);
  const name = displayTitle(props.chat.title, props.chat.chatKind ?? "chat");
  return (
    <Drawer direction="bottom" open={open} onOpenChange={setOpen}>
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
          <DrawerTitle className="flex min-w-0 whitespace-pre">
            <ChangeNameTo name={name} />
          </DrawerTitle>
        </DrawerHeader>
        <div className="min-h-0 overflow-y-auto px-1 pb-3">
          <Places
            onChoose={(place) => {
              setOpen(false);
              props.onChoose(place);
            }}
          />
        </div>
      </DrawerContent>
    </Drawer>
  );
}

/** Only the name is cut. */
function ChangeNameTo({ name }: { readonly name: string }): ReactNode {
  return (
    <>
      <span className="shrink-0">Change </span>
      <TruncatedTextWithTooltip text={name} className="truncate" />
      <span className="shrink-0"> to</span>
    </>
  );
}

function Places(props: {
  readonly onChoose: (place: ChatRolePlace) => void;
}): ReactNode {
  return (
    <Command variant="embedded" selection="flat">
      <CommandList label="Change to">
        <CommandGroup>
          <CommandItem
            value="own"
            onSelect={() => {
              props.onChoose({ kind: "bot" });
            }}
          >
            <Bot aria-hidden className="text-muted-foreground" />A bot of its
            own
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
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
