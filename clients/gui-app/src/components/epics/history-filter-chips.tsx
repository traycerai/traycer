import { useRef, type MouseEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import type { HistoryFilterSection } from "@/components/epics/history-filter-sections";
import { Button } from "@/components/ui/button";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";

/** One chip per filter that is on, then "Clear filters". */
export function HistoryFilterChips(props: {
  readonly sections: ReadonlyArray<HistoryFilterSection>;
  readonly onClear: () => void;
  /** Where the keyboard goes when the chips it was on are gone. */
  readonly onFocusSearch: () => void;
}): ReactNode {
  const { onClear, onFocusSearch, sections } = props;
  const listRef = useRef<HTMLUListElement>(null);
  const chips = sections.flatMap((section) =>
    section.options
      .filter((option) => section.selected.has(option.value))
      .map((option) => ({ section, option })),
  );
  // `detail` is 0 for a key press: a pointer has no place to lose.
  const keepFocus = (event: MouseEvent<HTMLElement>): void => {
    if (event.detail !== 0) return;
    const removes = Array.from(
      listRef.current?.querySelectorAll("button") ?? [],
    );
    const index = removes.findIndex((button) => button === event.currentTarget);
    const next =
      index < 0 ? undefined : (removes[index + 1] ?? removes[index - 1]);
    if (next === undefined) onFocusSearch();
    else next.focus();
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <ul ref={listRef} aria-label="Filters on" className="contents">
        {chips.map(({ section, option }) => (
          <li
            key={`${section.group}:${option.value}`}
            className="flex min-w-0 max-w-64 items-center gap-1.5 rounded-md bg-foreground/8 pl-2 text-ui-sm"
          >
            <span className="flex size-4 shrink-0 items-center justify-center">
              {option.icon}
            </span>
            {section.group === "folder" ? (
              <StartTruncatedText className="min-w-0">
                {option.label}
              </StartTruncatedText>
            ) : (
              <span className="min-w-0 truncate">{option.label}</span>
            )}
            <Button
              type="button"
              variant="muted"
              size="icon-xs"
              className="size-6.5"
              aria-label={`Remove ${option.label}`}
              onClick={(event) => {
                keepFocus(event);
                section.onToggle(option.value);
              }}
            >
              <X />
            </Button>
          </li>
        ))}
      </ul>
      <Button
        type="button"
        variant="muted"
        size="sm"
        onClick={(event) => {
          keepFocus(event);
          onClear();
        }}
      >
        Clear filters
      </Button>
    </div>
  );
}
