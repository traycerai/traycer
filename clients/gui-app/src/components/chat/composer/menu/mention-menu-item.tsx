import { useState } from "react";
import { ChevronRight, Moon } from "lucide-react";
import type { MentionMenuEntry } from "@/lib/composer/mentions";

import { MiddleTruncatedText } from "@/components/ui/middle-truncated-text";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { formatCompactRelativeTime } from "@/lib/relative-time";
export type { MentionMenuEntry } from "@/lib/composer/mentions";

/**
 * The row's trailing last-activity time, on the sidebar's compact ladder
 * (`now` / `10m` / `4h` / `1d` / `1w` / short date) but deliberately OFF the
 * shared tick clock: a menu row's timestamp reads once when the row mounts
 * and does not need to tick live while the picker is up, so the label is
 * sampled once (state initializers may be impure) instead of subscribing.
 */
function MentionRowTime(props: { readonly timestamp: number }) {
  const [label] = useState(() =>
    formatCompactRelativeTime(props.timestamp, Date.now()),
  );
  return (
    <span className="shrink-0 text-ui-xs tabular-nums text-muted-foreground">
      {label}
    </span>
  );
}

export interface MentionMenuItemProps {
  readonly entry: MentionMenuEntry;
}

export function MentionMenuItem(props: MentionMenuItemProps) {
  const { entry } = props;
  const trailing = entry.detail || entry.description;
  // A path is told apart by its ends: the name's extension, and the folders
  // nearest to it.
  const isPath = entry.preview?.kind === "path";
  // A computer's name too: a fleet's differ in their last characters.
  const keepsEnds = isPath || entry.id.startsWith("host:");
  return (
    <div className="flex min-w-0 items-center gap-2 px-1 py-0.5">
      <span className="shrink-0">{entry.icon}</span>
      {entry.labelPrefix === null ? null : (
        // Never shrinks: this is the row's identity (`#4917`), and a truncated
        // reference is worse than no reference. The title beside it gives way.
        <span className="shrink-0 text-ui-sm font-semibold text-muted-foreground">
          {entry.labelPrefix}
        </span>
      )}
      {keepsEnds ? (
        <span
          data-mention-label=""
          className="min-w-0 flex-1 text-ui-sm font-medium text-foreground"
        >
          <MiddleTruncatedText
            text={entry.label}
            className={undefined}
            data-testid={undefined}
          />
        </span>
      ) : (
        <span
          data-mention-label=""
          className="min-w-0 flex-1 truncate text-ui-sm font-medium text-foreground"
        >
          {entry.label}
        </span>
      )}
      {entry.archived ? (
        // Mirrors the sidebar's archived marker (semibold, muted). A separate
        // element rather than text inside `detail`, so it can never truncate
        // away with the detail string.
        <span className="shrink-0 text-ui-xs font-semibold text-muted-foreground">
          Archived
        </span>
      ) : null}
      {entry.dormant ? (
        // Mirrors the sidebar's dormant marker (`epic-browser-sidebar-row.tsx`'s
        // `BrowserTabStateSlot`): a small muted Moon, same slot as `Archived`.
        // The row stays fully mentionable while dormant (attach auto-wakes
        // it) - this only sets the expectation that the first message pays a
        // wake cost.
        <TooltipWrapper
          label="Browser asleep"
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span
            aria-label="Browser asleep"
            className="flex shrink-0 items-center"
          >
            <Moon className="size-3.5 text-muted-foreground" aria-hidden />
          </span>
        </TooltipWrapper>
      ) : null}
      {trailing ? (
        <TooltipWrapper
          label={entry.preview === null ? trailing : undefined}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          {isPath ? (
            <StartTruncatedText className="min-w-0 max-w-[45%] shrink text-ui-xs text-muted-foreground">
              {trailing}
            </StartTruncatedText>
          ) : (
            <span className="min-w-0 max-w-[45%] shrink truncate text-ui-xs text-muted-foreground">
              {trailing}
            </span>
          )}
        </TooltipWrapper>
      ) : null}
      {entry.updatedAt !== null ? (
        // Keyed by the entry, not the row position: the menu keys rows by
        // index, so a ranked reorder reuses this component instance for a
        // DIFFERENT Agent - without the key, the frozen label would keep the
        // previous occupant's time.
        <MentionRowTime key={entry.id} timestamp={entry.updatedAt} />
      ) : null}
      {entry.action.kind === "navigate" ? (
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
      ) : null}
    </div>
  );
}
