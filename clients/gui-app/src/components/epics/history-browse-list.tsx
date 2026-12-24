import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { ArrowLeft, Check, Tag, X } from "lucide-react";
import {
  browseHistoryOptions,
  HISTORY_BROWSE_COPY,
  type HistoryBrowseType,
} from "@/components/epics/history-browse-model";
import type {
  HistoryFilterOption,
  HistoryFilterSection,
} from "@/components/epics/history-filter-sections";
import {
  HOST_PICKER_ACTION_ICON,
  HOST_PICKER_ACTION_ROW,
} from "@/components/settings/host-scope/host-picker-action-row";
import { HostTypeChips } from "@/components/settings/host-scope/host-type-chips";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandInput } from "@/components/ui/command";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useOrganization } from "@/hooks/organization/organization-context";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useOwnEscapeKey } from "@/hooks/ui/use-own-escape-key";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import { isPlainEnter } from "@/lib/keybindings/plain-enter";
import { cn } from "@/lib/utils";

const TYPES: ReadonlyArray<HistoryBrowseType> = [
  "all",
  "computers",
  "sandboxes",
  "removed",
];
const TYPE_LABELS: Readonly<Record<HistoryBrowseType, string>> = {
  all: "All",
  computers: "Computers",
  sandboxes: "Sandboxes",
  removed: "Removed",
};
const ROW_ESTIMATE_PX = 36;
const LIST_PADDING_PX = 4;
/** In pixels: the root font is under 16px, which leaves `min-h-11` short. */
const TOUCH_ROW = "max-md:min-h-[44px] pointer-coarse:min-h-[44px]";

export interface HistoryBrowseListProps {
  readonly section: HistoryFilterSection;
  /** A menu beside the sections closes; one that covers them goes back. */
  readonly leave: "close" | "back";
  readonly onLeave: () => void;
}

/**
 * Every option of one filter section, with a search over them: the content
 * only. The surface around it owns its frame, its size and where focus goes
 * once it closes.
 */
export function HistoryBrowseList(props: HistoryBrowseListProps): ReactNode {
  const { section, leave, onLeave } = props;
  const { options, selected, onToggle } = section;
  const [search, setSearch] = useState("");
  // All leaves removed computers out, so it would open on nothing.
  const firstType = options.every(({ host }) => host?.removed)
    ? "removed"
    : "all";
  const [type, setType] = useState<HistoryBrowseType>(firstType);
  const [activeValue, setActiveValue] = useState<string | null>(null);
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useOwnEscapeKey(root);

  const searching = search.trim() !== "";
  const rows = useMemo(
    () => browseHistoryOptions(options, search, type),
    [options, search, type],
  );
  const activeIndex = rows.findIndex((row) => row.value === activeValue);
  const optionId = (index: number): string => `${listId}-${index}`;

  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getItemKey: (index) => rows[index].value,
    getScrollElement: () => list.current,
    estimateSize: () => ROW_ESTIMATE_PX,
    paddingStart: LIST_PADDING_PX,
    paddingEnd: LIST_PADDING_PX,
    scrollPaddingStart: LIST_PADDING_PX,
    scrollPaddingEnd: LIST_PADDING_PX,
    overscan: 8,
    // The search names the highlighted row, so it stays mounted off screen.
    rangeExtractor: (range) =>
      [
        ...new Set([
          ...defaultRangeExtractor(range),
          ...(activeIndex < 0 ? [] : [activeIndex]),
        ]),
      ].sort((a, b) => a - b),
    initialRect: { width: 384, height: 400 },
  });

  useLayoutEffect(() => {
    // Touch opens on the rows: a focused search would cover them with a keyboard.
    (isCoarsePointer() ? list.current : input.current)?.focus({
      preventScroll: true,
    });
  }, []);

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [search, type]);

  function narrow(nextSearch: string, nextType: HistoryBrowseType): void {
    setSearch(nextSearch);
    setType(nextType);
    setActiveValue(null);
  }

  function reset(): void {
    narrow("", firstType);
    input.current?.focus({ preventScroll: true });
  }

  function toggle(option: HistoryFilterOption): void {
    if (section.canAdd || selected.has(option.value)) onToggle(option.value);
  }

  function highlight(index: number): void {
    setActiveValue(rows[index].value);
    virtualizer.scrollToIndex(index);
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>): void {
    // History's own keys must not act on what is typed here. Tab goes on to the
    // surface, which brings it round from the last control to the first.
    if (event.key !== "Tab") event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onLeave();
      return;
    }
    if (event.target === input.current || event.target === list.current)
      handleResultKey(event);
  }

  function handleResultKey(event: KeyboardEvent<HTMLDivElement>): void {
    if (rows.length === 0) return;
    const key = listNavigationKey(event);
    if (key === "ArrowDown") {
      event.preventDefault();
      highlight((activeIndex + 1) % rows.length);
    } else if (key === "ArrowUp") {
      event.preventDefault();
      highlight((activeIndex <= 0 ? rows.length : activeIndex) - 1);
    } else if (isPlainEnter(event)) {
      event.preventDefault();
      if (!event.repeat) pick();
    } else if (event.key === " " && activeIndex >= 0) {
      // Before a row is highlighted, Space is part of the search.
      event.preventDefault();
      if (!event.repeat) pick();
    }
  }

  /** The highlighted row, else a search's only match; else highlight the first. */
  function pick(): void {
    const sole = searching && rows.length === 1 ? 0 : -1;
    const index = activeIndex < 0 ? sole : activeIndex;
    if (index < 0) highlight(0);
    else toggle(rows[index]);
  }

  const copy = HISTORY_BROWSE_COPY[section.group];
  const activeId = activeIndex < 0 ? undefined : optionId(activeIndex);
  return (
    <Command
      label={copy.search}
      variant="embedded"
      selection="flat"
      shouldFilter={false}
      className="h-auto min-h-0 grow"
    >
      {/* Focusable, so a press on a heading or on blank space keeps the
          keyboard in here. `Command` would take it otherwise, and it must not
          see these keys: it cancels Enter, Home and End. */}
      <div
        ref={root}
        role="presentation"
        tabIndex={-1}
        className="flex min-h-0 grow flex-col outline-none"
        onKeyDown={handleKeys}
      >
        <BrowseHeading
          heading={section.heading}
          count={searching ? matchCount(rows.length) : String(rows.length)}
          leave={leave}
          onLeave={onLeave}
        />
        <CommandInput
          ref={input}
          asChild
          value={search}
          onValueChange={(value) => narrow(value, type)}
          placeholder={copy.search}
        >
          <input
            aria-label={copy.search}
            aria-controls={listId}
            aria-activedescendant={activeId}
          />
        </CommandInput>
        {section.group === "host" ? (
          <div className="shrink-0 px-2 py-1">
            <HostTypeChips
              types={TYPES}
              labels={TYPE_LABELS}
              value={type}
              onChange={(next) => narrow(search, next)}
            />
          </div>
        ) : null}
        {section.note === null ? null : (
          <p className="shrink-0 px-3 py-1 text-ui-xs text-muted-foreground">
            {section.note}
          </p>
        )}
        {/* As tall as the whole section asks for, so the menu neither moves
            nor resizes under the pointer while a search narrows it. Rows are
            measured in whole pixels, so their height is rounded here too. */}
        <div
          style={{ "--browse-rows": options.length } as CSSProperties}
          className="flex h-[calc(var(--browse-rows)*round(2.25rem,1px)+8px)] min-h-12 flex-col max-md:h-[calc(var(--browse-rows)*44px+8px)] pointer-coarse:h-[calc(var(--browse-rows)*44px+8px)]"
        >
          {rows.length === 0 ? (
            <div className="px-3 py-2 text-ui-sm text-muted-foreground">
              {copy.none}{" "}
              <Button type="button" size="xs" variant="link" onClick={reset}>
                {section.group === "host"
                  ? "Clear search and filters"
                  : "Clear search"}
              </Button>
            </div>
          ) : null}
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label={section.heading}
            aria-multiselectable
            aria-activedescendant={activeId}
            tabIndex={-1}
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-1 outline-none [overflow-anchor:none]"
          >
            <div
              role="presentation"
              className="relative w-full"
              style={{ height: `${virtualizer.getTotalSize()}px` }}
            >
              {virtualizer.getVirtualItems().map((item) => (
                <div
                  key={item.key}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  role="presentation"
                  className="absolute inset-x-0 top-0"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <BrowseRow
                    id={optionId(item.index)}
                    option={rows[item.index]}
                    folder={section.group === "folder"}
                    position={item.index + 1}
                    total={rows.length}
                    selected={selected.has(rows[item.index].value)}
                    highlighted={item.index === activeIndex}
                    disabled={
                      !section.canAdd && !selected.has(rows[item.index].value)
                    }
                    onToggle={toggle}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
        {section.group === "label" ? <ManageLabels onLeave={onLeave} /> : null}
      </div>
    </Command>
  );
}

function matchCount(count: number): string {
  return `${count} ${count === 1 ? "match" : "matches"}`;
}

function BrowseHeading(props: {
  readonly heading: string;
  readonly count: string;
  readonly leave: "close" | "back";
  readonly onLeave: () => void;
}): ReactNode {
  const back = props.leave === "back";
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1 py-1",
        back ? "ps-1 pe-3" : "ps-3 pe-1",
      )}
    >
      {back ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm-touch"
          aria-label="Back"
          onClick={props.onLeave}
        >
          <ArrowLeft aria-hidden />
        </Button>
      ) : null}
      <h3 className="min-w-0 truncate text-ui-sm font-semibold">
        {props.heading}
      </h3>
      <span
        role="status"
        className="ms-auto shrink-0 ps-2 text-ui-xs text-muted-foreground tabular-nums"
      >
        {props.count}
      </span>
      {back ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Close"
          onClick={props.onLeave}
        >
          <X aria-hidden />
        </Button>
      )}
    </div>
  );
}

function BrowseRow(props: {
  readonly id: string;
  readonly option: HistoryFilterOption;
  readonly folder: boolean;
  readonly position: number;
  readonly total: number;
  readonly selected: boolean;
  readonly highlighted: boolean;
  readonly disabled: boolean;
  readonly onToggle: (option: HistoryFilterOption) => void;
}): ReactNode {
  const { option, folder, selected, highlighted } = props;
  return (
    <TooltipWrapper
      label={folder ? option.label : (option.detail ?? "")}
      side="right"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        id={props.id}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={selected}
        aria-disabled={props.disabled}
        aria-setsize={props.total}
        aria-posinset={props.position}
        data-highlighted={highlighted || undefined}
        className={cn(
          HOST_PICKER_ACTION_ROW,
          TOUCH_ROW,
          "whitespace-nowrap",
          highlighted && "bg-foreground/8",
          selected && "bg-primary/10 hover:bg-primary/15",
          selected && highlighted && "bg-primary/20",
          props.disabled && "cursor-not-allowed opacity-60",
        )}
        // A pick leaves the keyboard in the search.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => props.onToggle(option)}
      >
        {option.icon}
        {folder ? <FolderText option={option} /> : <RowText option={option} />}
        <span className="ms-auto flex shrink-0 items-center gap-2 ps-1 text-ui-xs text-muted-foreground tabular-nums">
          {option.count}
          {selected ? (
            <Check aria-hidden className="size-4 text-primary" />
          ) : null}
        </span>
      </button>
    </TooltipWrapper>
  );
}

function RowText(props: { readonly option: HistoryFilterOption }): ReactNode {
  const { label, host } = props.option;
  return (
    <>
      <span className="min-w-0 truncate">{label}</span>
      {host?.local ? <RowBadge text="Local" /> : null}
      {host?.removed ? <RowBadge text="Removed" /> : null}
    </>
  );
}

function FolderText(props: {
  readonly option: HistoryFilterOption;
}): ReactNode {
  const { label, detail } = props.option;
  return (
    <>
      <StartTruncatedText className="min-w-0">{label}</StartTruncatedText>
      {/* A path that sits on two computers already names its own. */}
      {detail === null || label.endsWith(`(${detail})`) ? null : (
        <span className="max-w-[45%] shrink-0 truncate text-ui-xs text-muted-foreground">
          {detail}
        </span>
      )}
    </>
  );
}

function RowBadge(props: { readonly text: string }): ReactNode {
  return (
    <Badge variant="muted" size="sm">
      {props.text}
    </Badge>
  );
}

function ManageLabels(props: { readonly onLeave: () => void }): ReactNode {
  const organization = useOrganization();
  if (!organization?.supported) return null;
  return (
    <div className="shrink-0 border-t p-1">
      <button
        type="button"
        className={cn(HOST_PICKER_ACTION_ROW, TOUCH_ROW)}
        onClick={() => {
          props.onLeave();
          organization.openDialog({ kind: "manage-labels" });
        }}
      >
        <Tag aria-hidden className={HOST_PICKER_ACTION_ICON} />
        Manage labels
      </button>
    </div>
  );
}
