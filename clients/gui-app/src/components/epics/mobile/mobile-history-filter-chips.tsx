import { useRef, type ReactNode } from "react";
import type { HistoryFilterSection } from "@/components/epics/history-filter-sections";
import { Button } from "@/components/ui/button";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";

/**
 * One row of filters to tap: every one that is on, whatever it filters by, and
 * after them the labels that are off. While selecting, only what is on.
 */
export function MobileHistoryFilterChips(props: {
  readonly sections: ReadonlyArray<HistoryFilterSection>;
  readonly onlyOn: boolean;
}): ReactNode {
  const rowRef = useRef<HTMLDivElement>(null);
  const chips = props.sections.flatMap((section) =>
    section.options.map((option) => ({
      section,
      option,
      isOn: section.selected.has(option.value),
    })),
  );
  const shown = [
    ...chips.filter((chip) => chip.isOn),
    ...chips.filter(
      ({ section, isOn }) =>
        !props.onlyOn && !isOn && section.group === "label" && section.canAdd,
    ),
  ];
  if (shown.length === 0) return null;
  return (
    // Tall enough for a chip's whole touch target: a scrolling row clips
    // whatever reaches past it.
    <div
      ref={rowRef}
      role="group"
      aria-label="Filters"
      data-testid="mobile-history-filter-chips"
      className="-mx-4 flex h-[44px] shrink-0 items-center gap-2 overflow-x-auto px-4 [scrollbar-width:none]"
    >
      {shown.map(({ section, option, isOn }) => (
        <Button
          key={`${section.group}:${option.value}`}
          variant="outline"
          size="chip"
          aria-pressed={isOn}
          onClick={() => {
            section.onToggle(option.value);
            // It moves to the front, so that is what the row shows.
            if (!isOn && rowRef.current !== null) rowRef.current.scrollLeft = 0;
          }}
        >
          {option.icon}
          {section.group === "folder" ? (
            <StartTruncatedText className="min-w-0">
              {option.label}
            </StartTruncatedText>
          ) : (
            <span className="truncate">{option.label}</span>
          )}
        </Button>
      ))}
    </div>
  );
}
