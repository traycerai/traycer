import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown } from "lucide-react";
import { useCommandState } from "cmdk";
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
import { fuzzyMatchNames } from "@/lib/fuzzy-folder-match";

interface HiddenTileTab {
  readonly tab: EpicCanvasTileRef;
  readonly title: string;
  readonly detail: string | null;
  readonly preview: boolean;
}

export function HiddenTileTabs(props: {
  readonly tabs: readonly EpicCanvasTileRef[];
  readonly hiddenIds: readonly string[];
  readonly activeTabId: string | null;
  readonly getTabElement: (id: string) => HTMLElement | undefined;
  readonly fallbackFocusRef: RefObject<HTMLElement | null>;
  readonly onSelect: (instanceId: string) => boolean;
}) {
  const { tabs, hiddenIds, getTabElement } = props;
  const [open, setOpen] = useState(false);
  const [holdTrigger, setHoldTrigger] = useState(false);
  const [items, setItems] = useState<readonly HiddenTileTab[]>([]);
  const activated = useRef<string | null>(null);
  const interactedOutside = useRef(false);
  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia("(min-width: 48rem)");
    const closeOnPhone = () => {
      if (!desktop.matches) setOpen(false);
    };
    desktop.addEventListener("change", closeOnPhone);
    closeOnPhone();
    return () => desktop.removeEventListener("change", closeOnPhone);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const update = () => {
      const hidden = new Set(hiddenIds);
      setItems(
        tabs.flatMap((tab) => {
          if (!hidden.has(tab.instanceId)) return [];
          const element = getTabElement(tab.instanceId);
          const title = element?.dataset.tabTitle ?? tab.name;
          return [
            {
              tab,
              title: title.trim() || "Untitled",
              detail: element?.dataset.tabDetail ?? null,
              preview: element?.dataset.preview === "true",
            },
          ];
        }),
      );
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    const observer = new MutationObserver(schedule);
    if (props.fallbackFocusRef.current !== null)
      observer.observe(props.fallbackFocusRef.current, {
        attributes: true,
        attributeFilter: ["data-tab-title", "data-tab-detail", "data-preview"],
        subtree: true,
      });
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [open, tabs, hiddenIds, getTabElement, props.fallbackFocusRef]);
  if (props.hiddenIds.length === 0 && !holdTrigger) return null;
  const openChange = (next: boolean): void => {
    if (next) {
      interactedOutside.current = false;
      setHoldTrigger(true);
      const hidden = new Set(props.hiddenIds);
      setItems(
        props.tabs.flatMap((tab) => {
          if (!hidden.has(tab.instanceId)) return [];
          const element = props.getTabElement(tab.instanceId);
          const title = element?.dataset.tabTitle ?? tab.name;
          return [
            {
              tab,
              title: title.trim() || "Untitled",
              detail: element?.dataset.tabDetail ?? null,
              preview: element?.dataset.preview === "true",
            },
          ];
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
                {props.hiddenIds.length > 99 ? "99+" : props.hiddenIds.length}
              </span>
            </Button>
          </TooltipWrapper>
        </PopoverTrigger>
        <PopoverContent
          data-hidden-tabs-picker=""
          align="end"
          aria-label="Hidden tabs"
          layout="panel"
          className="w-[min(90vw,20rem)]"
          onInteractOutside={() => {
            interactedOutside.current = true;
          }}
          onCloseAutoFocus={(event) => {
            setHoldTrigger(false);
            const id = activated.current;
            if (id === null) {
              if (props.hiddenIds.length === 0 && !interactedOutside.current) {
                event.preventDefault();
                props.fallbackFocusRef.current?.focus({ preventScroll: true });
              }
              return;
            }
            activated.current = null;
            event.preventDefault();
            requestAnimationFrame(() => {
              const tab = props.getTabElement(id);
              const scroller = props.fallbackFocusRef.current;
              if (tab === undefined || !tab.isConnected || scroller === null) {
                scroller?.focus({ preventScroll: true });
                return;
              }
              const tabBox = tab.getBoundingClientRect();
              const viewport = scroller.getBoundingClientRect();
              const fade =
                Number.parseFloat(
                  getComputedStyle(scroller).scrollPaddingRight,
                ) || 0;
              const maxScroll = scroller.scrollWidth - scroller.clientWidth;
              const leftInset = scroller.scrollLeft > 1 ? fade : 0;
              const rightInset = scroller.scrollLeft < maxScroll - 1 ? fade : 0;
              if (tabBox.left < viewport.left + leftInset) {
                scroller.scrollLeft += tabBox.left - viewport.left - leftInset;
              } else if (tabBox.right > viewport.right - rightInset) {
                scroller.scrollLeft +=
                  tabBox.right - viewport.right + rightInset;
              }
              tab.focus({ preventScroll: true });
            });
          }}
        >
          <Command
            variant="embedded"
            selection="flat"
            label="Search hidden tabs"
            filter={(_value, search, keywords) => {
              const match = fuzzyMatchNames(
                keywords ?? [],
                (title) => title,
                search,
              ).at(0);
              return match === undefined ? 0 : 3 - match.tier;
            }}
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
                {items.map(({ tab, title, detail, preview }) => (
                  <CommandItem
                    className="min-h-8"
                    key={JSON.stringify([tab.instanceId, title, detail])}
                    value={tab.instanceId}
                    keywords={detail === null ? [title] : [title, detail]}
                    data-checked={tab.instanceId === props.activeTabId}
                    title={detail === null ? title : `${title} · ${detail}`}
                    onSelect={() => {
                      activated.current = props.onSelect(tab.instanceId)
                        ? tab.instanceId
                        : null;
                      setOpen(false);
                    }}
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate group-data-[selected=true]/command-item:line-clamp-2 group-data-[selected=true]/command-item:whitespace-normal group-data-[selected=true]/command-item:break-words">
                        {title}
                      </span>
                      {detail === null && !preview ? null : (
                        <span className="truncate text-ui-xs text-muted-foreground">
                          {detail}
                          {detail !== null && preview ? " · " : null}
                          {preview ? "Preview" : null}
                        </span>
                      )}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
            <HiddenTabDetail items={items} />
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function HiddenTabDetail({
  items,
}: {
  readonly items: readonly HiddenTileTab[];
}) {
  const highlightedId = useCommandState((state) => state.value);
  const item = items.find((entry) => entry.tab.instanceId === highlightedId);
  if (item === undefined) return null;
  return (
    <details
      key={item.tab.instanceId}
      className="border-t border-border px-2 py-1 text-ui-xs"
    >
      <summary
        className="cursor-pointer"
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ")
            event.stopPropagation();
        }}
      >
        Full tab title
      </summary>
      <div className="max-h-32 overflow-y-auto break-all">
        {item.title}
        {item.detail === null ? null : ` · ${item.detail}`}
      </div>
    </details>
  );
}
