import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Check, ChevronRight } from "lucide-react";
import type {
  HistoryFilterGroup,
  HistoryFilterOption,
  HistoryFilterSection,
} from "@/components/epics/history-filter-sections";
import { historyFilterShortSet } from "@/components/epics/history-filter-short-set";
import { HistoryBrowseList } from "@/components/epics/history-browse-list";
import {
  HISTORY_SORT_LABELS,
  historySortChoices,
} from "@/components/epics/history-sort-choices";
import { MobileHistorySheet } from "@/components/epics/mobile/mobile-history-sheet";
import type { HistorySortOption } from "@/components/home/data/home-page.data";
import { Button } from "@/components/ui/button";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";

/** How many of a section's options the sheet shows before Browse all. */
const SHORT_COUNT: Readonly<Record<HistoryFilterGroup, number>> = {
  label: 5,
  owner: Infinity,
  environment: Infinity,
  host: 3,
  repo: 3,
  folder: 0,
};

/** The list's search box and type chips, at the size a finger needs. */
const BROWSE_CLASS =
  "flex min-h-0 flex-1 flex-col pb-safe-bottom-gutter [&_[data-slot=input-group]]:h-auto! [&_[data-slot=command-input]]:h-[44px] [&_[role=group]]:min-h-12 [&_[role=group]]:items-center [&_[role=group]>button]:min-w-[44px]";

const MODES = [
  { mode: "any", name: "Any" },
  { mode: "all", name: "All" },
] as const;

export interface MobileHistoryFilterSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly sections: ReadonlyArray<HistoryFilterSection>;
  readonly hasFilters: boolean;
  readonly onClearFilters: () => void;
  readonly sort: HistorySortOption;
  readonly onSortChange: (next: HistorySortOption) => void;
  readonly createdSortAvailable: boolean;
  readonly hasQuery: boolean;
  /** The list has settled, and is empty. */
  readonly noMatches: boolean;
}

type SubPanel = "sort" | HistoryFilterGroup;

/**
 * Sort and every filter, over a list that follows each tap. Sort and Browse
 * all slide over the sections and step back to them.
 */
export function MobileHistoryFilterSheet(
  props: MobileHistoryFilterSheetProps,
): ReactNode {
  const { onOpenChange } = props;
  const [subPanel, setSubPanel] = useState<SubPanel | null>(null);
  // What opened the sub-panel, which stepping back returns focus to.
  const openerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (subPanel !== null) return;
    openerRef.current?.focus({ preventScroll: true });
    openerRef.current = null;
  }, [subPanel]);
  const openSubPanel = (panel: SubPanel, opener: HTMLElement) => {
    openerRef.current = opener;
    setSubPanel(panel);
  };
  const close = (open: boolean) => {
    onOpenChange(open);
    if (!open) setSubPanel(null);
  };
  const browsed = props.sections.find((section) => section.group === subPanel);
  // A group can go while it is browsed, when its last option does.
  const browsedGone =
    subPanel !== null && subPanel !== "sort" && browsed === undefined;
  if (browsedGone) setSubPanel(null);
  const back = () => setSubPanel(null);

  return (
    <MobileHistorySheet
      open={props.open}
      onOpenChange={close}
      role="dialog"
      title="Filters"
      description={null}
      titleAction={
        props.hasFilters ? (
          <Button variant="muted" size="sm" onClick={props.onClearFilters}>
            Clear filters
          </Button>
        ) : null
      }
      fixedHeight
      cover={
        subPanel === null || browsedGone
          ? null
          : {
              onBack: back,
              node: (
                <div className="absolute inset-0 z-10 flex animate-in flex-col rounded-t-lg bg-popover duration-160 slide-in-from-right motion-reduce:animate-none">
                  {browsed === undefined ? (
                    <SortPanel {...props} onBack={back} />
                  ) : (
                    <div className={BROWSE_CLASS}>
                      <HistoryBrowseList
                        section={browsed}
                        leave="back"
                        onLeave={back}
                      />
                    </div>
                  )}
                </div>
              ),
            }
      }
      footer={
        <Button
          size="default-touch"
          className="w-full"
          onClick={() => close(false)}
        >
          {props.noMatches ? "No matching tasks" : "Show tasks"}
        </Button>
      }
    >
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        <Button
          variant="ghost"
          size="sheet-row"
          className="w-full"
          onClick={(event) => openSubPanel("sort", event.currentTarget)}
        >
          <span className="flex-1">Sort</span>
          <span className="text-muted-foreground">
            {HISTORY_SORT_LABELS[props.sort]}
          </span>
          <ChevronRight className="text-muted-foreground" />
        </Button>
        {props.sections.map((section) => (
          <FilterSection
            key={section.group}
            section={section}
            onBrowse={(opener) => openSubPanel(section.group, opener)}
          />
        ))}
      </div>
    </MobileHistorySheet>
  );
}

function SortPanel(
  props: Pick<
    MobileHistoryFilterSheetProps,
    "sort" | "onSortChange" | "hasQuery" | "createdSortAvailable"
  > & { readonly onBack: () => void },
): ReactNode {
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    backRef.current?.focus({ preventScroll: true });
  }, []);
  const sorts = historySortChoices({
    createdSortAvailable: props.createdSortAvailable,
    relevanceAvailable: props.hasQuery,
  });
  return (
    <>
      <div className="flex shrink-0 items-center gap-1 py-1 ps-1">
        <Button
          ref={backRef}
          variant="ghost"
          size="icon-sm-touch"
          aria-label="Back"
          onClick={props.onBack}
        >
          <ArrowLeft />
        </Button>
        <h3 className="text-ui-sm font-semibold">Sort</h3>
      </div>
      <div className="mb-safe-bottom-gutter min-h-0 flex-1 overflow-y-auto">
        {sorts.map((sort) => (
          <Button
            key={sort}
            variant="ghost"
            size="sheet-row"
            className="w-full"
            aria-pressed={sort === props.sort}
            onClick={() => props.onSortChange(sort)}
          >
            <span className="flex-1">{HISTORY_SORT_LABELS[sort]}</span>
            {sort === props.sort ? <Check /> : null}
          </Button>
        ))}
      </div>
    </>
  );
}

function FilterSection(props: {
  readonly section: HistoryFilterSection;
  readonly onBrowse: (opener: HTMLElement) => void;
}): ReactNode {
  const { section } = props;
  const { mode, onModeChange, options, selected } = section;
  const short = historyFilterShortSet(options, SHORT_COUNT[section.group]);
  return (
    <section aria-label={section.heading} className="pt-3">
      <div className="flex min-h-12 items-center justify-between gap-2 px-5">
        <h3 className="text-ui-xs font-medium text-muted-foreground">
          {section.heading}
        </h3>
        {mode === null || onModeChange === null || selected.size < 2 ? null : (
          <div
            role="group"
            aria-label={`${section.heading} to match`}
            className="flex rounded-md bg-foreground/5 p-0.5"
          >
            {MODES.map((choice) => (
              <Button
                key={choice.mode}
                variant="muted"
                size="xs"
                className="min-w-[44px]"
                aria-pressed={choice.mode === mode}
                onClick={() => onModeChange(choice.mode)}
              >
                {choice.name}
              </Button>
            ))}
          </div>
        )}
      </div>
      {options
        .filter(({ value }) => short.has(value) || selected.has(value))
        .map((option) => (
          <FilterRow key={option.value} section={section} option={option} />
        ))}
      {section.note === null ? null : (
        <p className="px-5 py-2 text-ui-xs text-muted-foreground">
          {section.note}
        </p>
      )}
      {/* Counted without what is on: a pick that lists the last option must not
          take away the button that Back returns to. */}
      {short.size === options.length ? null : (
        <Button
          variant="muted"
          size="sheet-row"
          className="w-full"
          onClick={(event) => props.onBrowse(event.currentTarget)}
        >
          <span className="flex-1">
            {section.group === "folder" ? "Find a folder" : "Browse all"}
          </span>
          <ChevronRight />
        </Button>
      )}
    </section>
  );
}

function FilterRow(props: {
  readonly section: HistoryFilterSection;
  readonly option: HistoryFilterOption;
}): ReactNode {
  const { section, option } = props;
  const isOn = section.selected.has(option.value);
  return (
    <Button
      variant="ghost"
      size="sheet-row"
      className="w-full"
      aria-pressed={isOn}
      disabled={!isOn && !section.canAdd}
      onClick={() => section.onToggle(option.value)}
    >
      {option.icon}
      {section.group === "folder" ? (
        <StartTruncatedText className="min-w-0 flex-1">
          {option.label}
        </StartTruncatedText>
      ) : (
        <span className="min-w-0 flex-1 truncate">{option.label}</span>
      )}
      {isOn ? <Check /> : null}
    </Button>
  );
}
