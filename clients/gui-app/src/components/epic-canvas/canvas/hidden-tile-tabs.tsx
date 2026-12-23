import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandNoMatch,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

interface HiddenTileTab {
  readonly tab: EpicCanvasTileRef;
  readonly title: string;
}

export function HiddenTileTabs(props: {
  readonly tabs: readonly EpicCanvasTileRef[];
  readonly hiddenIds: readonly string[];
  readonly getTabElement: (id: string) => HTMLElement | undefined;
  readonly fallbackFocusRef: RefObject<HTMLElement | null>;
  readonly onSelect: (tab: EpicCanvasTileRef) => void;
}) {
  const { tabs, hiddenIds, getTabElement } = props;
  const [open, setOpen] = useState(false);
  const [holdTrigger, setHoldTrigger] = useState(false);
  const [items, setItems] = useState<readonly HiddenTileTab[]>([]);
  const activated = useRef<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const hidden = new Set(hiddenIds);
      setItems(
        tabs.flatMap((tab) => {
          if (!hidden.has(tab.instanceId)) return [];
          const title =
            getTabElement(tab.instanceId)?.dataset.tabTitle ?? tab.name;
          return [{ tab, title: title.trim() || "Untitled" }];
        }),
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [open, tabs, hiddenIds, getTabElement]);
  if (props.hiddenIds.length === 0 && !holdTrigger) return null;
  const openChange = (next: boolean): void => {
    if (next) {
      setHoldTrigger(true);
      const hidden = new Set(props.hiddenIds);
      setItems(
        props.tabs.flatMap((tab) => {
          if (!hidden.has(tab.instanceId)) return [];
          const title =
            props.getTabElement(tab.instanceId)?.dataset.tabTitle ?? tab.name;
          return [{ tab, title: title.trim() || "Untitled" }];
        }),
      );
    }
    setOpen(next);
  };
  return (
    <div className="hidden shrink-0 items-center md:flex">
      <Popover open={open} onOpenChange={openChange}>
        <PopoverTrigger asChild>
          <TooltipWrapper
            label={`${props.hiddenIds.length} hidden ${props.hiddenIds.length === 1 ? "tab" : "tabs"}`}
            side="bottom"
            sideOffset={4}
            align="end"
          >
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Hidden tabs"
              aria-description={`${props.hiddenIds.length} hidden ${props.hiddenIds.length === 1 ? "tab" : "tabs"}`}
              data-testid="hidden-tile-tabs"
            >
              <ChevronDown aria-hidden className="size-3.5" />
              <span aria-hidden className="tabular-nums">
                {props.hiddenIds.length}
              </span>
            </Button>
          </TooltipWrapper>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          layout="panel"
          className="w-[min(90vw,20rem)]"
          onCloseAutoFocus={(event) => {
            setHoldTrigger(false);
            const id = activated.current;
            if (id === null) {
              if (props.hiddenIds.length === 0) {
                event.preventDefault();
                props.fallbackFocusRef.current?.focus({ preventScroll: true });
              }
              return;
            }
            activated.current = null;
            event.preventDefault();
            requestAnimationFrame(() =>
              props.getTabElement(id)?.focus({ preventScroll: true }),
            );
          }}
        >
          <Command
            variant="embedded"
            selection="flat"
            label="Search hidden tabs"
          >
            <CommandInput
              placeholder="Search hidden tabs…"
              aria-label="Search hidden tabs"
            />
            <CommandList className="max-h-80">
              <CommandNoMatch things="tabs" empty={null} />
              <CommandGroup
                heading={`${items.length} hidden ${items.length === 1 ? "tab" : "tabs"}`}
              >
                {items.map(({ tab, title }) => (
                  <CommandItem
                    className="h-8"
                    key={tab.instanceId}
                    value={tab.instanceId}
                    keywords={[title]}
                    onSelect={() => {
                      activated.current = tab.instanceId;
                      setOpen(false);
                      props.onSelect(tab);
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}
