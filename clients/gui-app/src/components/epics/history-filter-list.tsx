import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Check, ChevronRight, LayoutGrid, Search } from "lucide-react";
import type { HistoryMatchMode } from "@/components/home/data/home-page.data";
import { HistoryBrowseMenu } from "@/components/epics/history-browse-menu";
import type {
  HistoryFilterGroup,
  HistoryFilterOption,
  HistoryFilterSection,
} from "@/components/epics/history-filter-sections";
import { OverflowButtonTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Button } from "@/components/ui/button";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

/** How many options a section lists before the rest need "Browse all". */
const SHORT_SET: Readonly<Record<HistoryFilterGroup, number>> = {
  label: 5,
  owner: Number.POSITIVE_INFINITY,
  environment: Number.POSITIVE_INFINITY,
  host: 3,
  repo: 3,
  folder: 3,
};

const MATCH_MODES: ReadonlyArray<{
  readonly value: HistoryMatchMode;
  readonly label: string;
  readonly hint: string;
}> = [
  { value: "any", label: "Any", hint: "Tasks with any of these" },
  { value: "all", label: "All", hint: "Tasks with all of these" },
];

const FILTER_ROW =
  "flex min-h-7.5 w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1 text-left text-ui-sm outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50";

/** Where a section's whole list opens: beside the sidebar, or over the drawer. */
export type HistoryBrowsePlace =
  | { readonly kind: "beside"; readonly frame: HTMLElement | null }
  | {
      readonly kind: "over";
      readonly onBrowse: (
        group: HistoryFilterGroup,
        trigger: RefObject<HTMLButtonElement | null>,
      ) => void;
    };

/** Every filter section, one under the other: the sidebar's and the drawer's. */
export function HistoryFilterList(props: {
  readonly sections: ReadonlyArray<HistoryFilterSection>;
  readonly place: HistoryBrowsePlace;
}): ReactNode {
  return (
    <div className="flex flex-col gap-4">
      {props.sections.map((section) => (
        <FilterListSection
          key={section.group}
          section={section}
          place={props.place}
        />
      ))}
    </div>
  );
}

function FilterListSection(props: {
  readonly section: HistoryFilterSection;
  readonly place: HistoryBrowsePlace;
}): ReactNode {
  const { section } = props;
  const { mode, onModeChange, options, selected } = section;
  const headingId = useId();
  const root = useRef<HTMLElement>(null);
  const short = shortSet(options, SHORT_SET[section.group]);
  return (
    <section
      ref={root}
      aria-labelledby={headingId}
      className="flex flex-col gap-px"
    >
      <div className="flex min-h-7 items-center justify-between gap-2 px-2">
        <h3
          id={headingId}
          className="text-ui-xs font-medium text-muted-foreground"
        >
          {section.heading}
        </h3>
        {selected.size > 1 && mode !== null && onModeChange !== null ? (
          <div
            role="group"
            aria-label={`Match ${section.heading}`}
            className="flex rounded-md bg-foreground/5"
          >
            {MATCH_MODES.map(({ value, label, hint }) => (
              <TooltipWrapper
                key={value}
                label={hint}
                side="top"
                sideOffset={undefined}
                align={undefined}
              >
                <Button
                  type="button"
                  variant="muted"
                  size="segment"
                  className="h-6.5"
                  aria-pressed={mode === value}
                  onClick={() => onModeChange(value)}
                >
                  {label}
                </Button>
              </TooltipWrapper>
            ))}
          </div>
        ) : null}
      </div>
      {section.note === null ? null : (
        <p
          role="status"
          className="px-2 py-0.5 text-ui-xs text-muted-foreground"
        >
          {section.note}
        </p>
      )}
      {options.map((option) => {
        const on = selected.has(option.value);
        if (!on && !short.has(option.value)) return null;
        return (
          <HistoryFilterRow
            key={option.value}
            label={option.label}
            detail={option.detail}
            truncateFromStart={section.group === "folder"}
            icon={option.icon}
            on={on}
            ticked={on}
            disabled={!section.canAdd && !on}
            onClick={() => section.onToggle(option.value)}
          />
        );
      })}
      {/* Counted without what is on: a pick that lists the last option must not
          take away the button its menu hangs from. */}
      {short.size < options.length ? (
        <BrowseAll section={section} place={props.place} anchor={root} />
      ) : null}
    </section>
  );
}

/** Opens the section's whole list, and stays put while options turn on. */
function BrowseAll(props: {
  readonly section: HistoryFilterSection;
  readonly place: HistoryBrowsePlace;
  readonly anchor: RefObject<HTMLElement | null>;
}): ReactNode {
  const { section, place } = props;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const folder = section.group === "folder";
  const Icon = folder ? Search : LayoutGrid;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          folder ? undefined : `Browse all ${section.heading.toLowerCase()}`
        }
        className={cn(FILTER_ROW, "text-muted-foreground")}
        onClick={() => {
          if (place.kind === "over") place.onBrowse(section.group, trigger);
          else setOpen(!open);
        }}
      >
        <Icon aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          {folder ? "Find a folder" : "Browse all"}
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0" />
      </button>
      {place.kind === "over" ? null : (
        <HistoryBrowseMenu
          section={section}
          open={open}
          onOpenChange={setOpen}
          trigger={trigger}
          anchor={props.anchor}
          frame={place.frame}
        />
      )}
    </>
  );
}

/** What a section lists before anything is on: a removed computer is not in it. */
function shortSet(
  options: ReadonlyArray<HistoryFilterOption>,
  limit: number,
): ReadonlySet<string> {
  return new Set(
    options
      .filter(({ host }) => host === null || !host.removed)
      .slice(0, limit)
      .map(({ value }) => value),
  );
}

/** One value: a click turns it on, the next turns it off. */
export function HistoryFilterRow(props: {
  readonly label: string;
  /** Shown on hover; without one, a name too long for the row shows in full. */
  readonly detail: string | null;
  /** Paths differ at their end. */
  readonly truncateFromStart: boolean;
  readonly icon: ReactNode;
  readonly on: boolean;
  readonly ticked: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactNode {
  const row = (
    <button
      type="button"
      aria-pressed={props.on}
      disabled={props.disabled}
      onClick={props.onClick}
      className={cn(
        FILTER_ROW,
        "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent",
        props.on && "bg-foreground/12 font-medium hover:bg-foreground/12",
      )}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        {props.icon}
      </span>
      {props.truncateFromStart ? (
        <StartTruncatedText className="min-w-0 flex-1">
          {props.label}
        </StartTruncatedText>
      ) : (
        <span className="min-w-0 flex-1 truncate">{props.label}</span>
      )}
      {props.ticked ? <Check className="size-4 shrink-0" aria-hidden /> : null}
    </button>
  );
  if (props.detail === null) {
    return (
      <OverflowButtonTooltip label={props.label}>{row}</OverflowButtonTooltip>
    );
  }
  return (
    <TooltipWrapper
      label={
        props.truncateFromStart
          ? `${props.label} · ${props.detail}`
          : props.detail
      }
      side="right"
      sideOffset={undefined}
      align={undefined}
    >
      {row}
    </TooltipWrapper>
  );
}
