import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

/** At most this many slots, a gap being one, so the row keeps its width. */
const SLOTS = 7;

/** The page numbers to offer; `null` is a gap. */
function pageSlots(
  page: number,
  pageCount: number,
): readonly (number | null)[] {
  const all = Array.from({ length: pageCount }, (_, index) => index + 1);
  if (pageCount <= SLOTS) return all;
  if (page < SLOTS - 2) return [...all.slice(0, SLOTS - 2), null, pageCount];
  if (page > pageCount - (SLOTS - 3)) {
    return [1, null, ...all.slice(-(SLOTS - 2))];
  }
  return [1, null, page - 1, page, page + 1, null, pageCount];
}

/**
 * The foot of a paged list: which items are shown, and the way to the others.
 * In a narrow column the numbers give way to "Page 1 of 5". Draws nothing for
 * a list that fits on one page.
 */
export function Pagination(props: {
  /** From 1. */
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  /** What is counted, in the plural. */
  readonly noun: string;
  readonly onPageChange: (page: number) => void;
}): ReactNode {
  const { page, pageSize, total, onPageChange } = props;
  if (total <= pageSize) return null;
  const pageCount = Math.ceil(total / pageSize);
  const first = <Figure value={(page - 1) * pageSize + 1} />;
  const last = <Figure value={Math.min(total, page * pageSize)} />;
  const all = <Figure value={total} />;
  return (
    <div className="@container/pagination">
      <div className="flex items-center justify-between gap-3 text-ui-xs text-muted-foreground tabular-nums">
        <span className="hidden @min-[40rem]/pagination:inline">
          Showing {first} to {last} of {all} {props.noun}
        </span>
        <span className="@min-[40rem]/pagination:hidden">
          {first}–{last} of {all}
        </span>
        <nav aria-label="Pages" className="flex items-center gap-1">
          <StepButton
            label="Go to previous page"
            atEnd={page <= 1}
            onPress={() => onPageChange(page - 1)}
          >
            <ChevronLeft className="size-3.5" aria-hidden />
          </StepButton>
          <span className="px-1.5 text-ui-sm @min-[40rem]/pagination:hidden">
            Page <Figure value={page} /> of <Figure value={pageCount} />
          </span>
          <span className="hidden items-center gap-1 @min-[40rem]/pagination:flex">
            {pageSlots(page, pageCount).map((slot, index) =>
              slot === null ? (
                <span
                  key={index === 1 ? "gap-before" : "gap-after"}
                  aria-hidden
                  className="w-7 text-center"
                >
                  …
                </span>
              ) : (
                <Button
                  key={slot}
                  type="button"
                  variant={slot === page ? "default" : "muted"}
                  size="icon-sm"
                  aria-label={`Page ${slot}`}
                  aria-current={slot === page ? "page" : undefined}
                  onClick={() => onPageChange(slot)}
                >
                  {slot}
                </Button>
              ),
            )}
          </span>
          <StepButton
            label="Go to next page"
            atEnd={page >= pageCount}
            onPress={() => onPageChange(page + 1)}
          >
            <ChevronRight className="size-3.5" aria-hidden />
          </StepButton>
        </nav>
      </div>
    </div>
  );
}

/**
 * `aria-disabled` at its end of the list, not `disabled`: that would drop the
 * focus of the person whose own press reached the end.
 */
function StepButton(props: {
  readonly label: string;
  readonly atEnd: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-sm"
      aria-label={props.label}
      aria-disabled={props.atEnd || undefined}
      className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
      onClick={() => {
        if (!props.atEnd) props.onPress();
      }}
    >
      {props.children}
    </Button>
  );
}

function Figure(props: { readonly value: number }): ReactNode {
  return <span className="font-medium text-foreground">{props.value}</span>;
}
