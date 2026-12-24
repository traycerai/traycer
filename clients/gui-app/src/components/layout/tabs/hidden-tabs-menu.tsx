import { useRef, useState, type RefObject } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandInput,
  CommandList,
  CommandNoMatch,
  CommandGroup,
  CommandItem,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { HeaderTab } from "@/stores/tabs/types";
import { tabRefKey } from "@/stores/tabs/layout";
import { useHeaderTabTitle } from "./header-tab-presentation";

interface HiddenTabsMenuProps {
  readonly tabs: ReadonlyArray<HeaderTab>;
  readonly side: "left" | "right";
  readonly onActivate: (tab: HeaderTab) => void;
  readonly fallbackFocusRef: RefObject<HTMLElement | null>;
}

export function HiddenTabsMenu(props: HiddenTabsMenuProps) {
  return (
    <div
      data-hidden-tabs-control={props.side}
      className="flex w-9 shrink-0 items-center justify-center self-center"
    >
      {props.tabs.length > 0 ? <HiddenTabsPopover {...props} /> : null}
    </div>
  );
}

function HiddenTabsPopover(props: HiddenTabsMenuProps) {
  const [open, setOpen] = useState(false);
  const activatedTab = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const label = `Tabs hidden to the ${props.side}`;
  const align = props.side === "left" ? "start" : "end";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <TooltipWrapper
          label={`${label} · ${props.tabs.length} hidden ${props.tabs.length === 1 ? "tab" : "tabs"}`}
          side="bottom"
          sideOffset={4}
          align={align}
        >
          <Button
            ref={triggerRef}
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label={label}
            aria-description={`${props.tabs.length} hidden ${props.tabs.length === 1 ? "tab" : "tabs"}`}
            className="w-9 [-webkit-app-region:no-drag]"
          >
            <span className="flex items-center">
              <ChevronDown className="size-3.5" aria-hidden />
              <span aria-hidden className="text-ui-xs tabular-nums">
                {props.tabs.length > 99 ? "99+" : props.tabs.length}
              </span>
            </span>
          </Button>
        </TooltipWrapper>
      </PopoverTrigger>
      <PopoverContent
        data-hidden-tabs-picker=""
        align={align}
        layout="panel"
        className="w-[min(90vw,20rem)]"
        onCloseAutoFocus={(event) => {
          if (activatedTab.current) {
            event.preventDefault();
          } else if (triggerRef.current === null) {
            // Scrolling or resizing can remove this edge's trigger while its
            // search field has focus. Keep focus in the strip without undoing
            // the scroll or stealing focus from an outside interaction.
            event.preventDefault();
            if (document.activeElement === document.body) {
              props.fallbackFocusRef.current?.focus({ preventScroll: true });
            }
          }
          activatedTab.current = false;
        }}
      >
        <Command variant="embedded" selection="flat" label="Search hidden tabs">
          <CommandInput
            placeholder="Search hidden tabs…"
            aria-label="Search hidden tabs"
          />
          <CommandList className="max-h-80">
            <CommandNoMatch things="tabs" empty={null} />
            <CommandGroup
              heading={`${props.tabs.length} hidden ${props.tabs.length === 1 ? "tab" : "tabs"}`}
            >
              {props.tabs.map((tab) => (
                <HiddenTabMenuItem
                  key={tabRefKey(tab)}
                  tab={tab}
                  onActivate={() => {
                    activatedTab.current = true;
                    setOpen(false);
                    props.onActivate(tab);
                  }}
                />
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function HiddenTabMenuItem(props: {
  readonly tab: HeaderTab;
  readonly onActivate: () => void;
}) {
  const { displayName } = useHeaderTabTitle(props.tab);
  const Icon = props.tab.icon;
  return (
    <CommandItem
      className="h-8"
      value={tabRefKey(props.tab)}
      keywords={[displayName]}
      onSelect={props.onActivate}
    >
      {Icon === null ? null : (
        <span
          aria-hidden
          className="flex size-5 shrink-0 items-center justify-center rounded-md bg-foreground/8"
        >
          <Icon className="size-3.5" />
        </span>
      )}
      <TooltipWrapper
        label={displayName}
        side="right"
        sideOffset={4}
        align="start"
      >
        <span className="min-w-0 flex-1 truncate">{displayName}</span>
      </TooltipWrapper>
    </CommandItem>
  );
}
