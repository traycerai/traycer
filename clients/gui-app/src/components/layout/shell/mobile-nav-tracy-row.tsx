import type { ReactNode } from "react";
import { TracyGlyph } from "@/components/bots/tracy-glyph";
import {
  tracyRowStatusOf,
  useTracyRowState,
} from "@/components/layout/tabs/tracy-row-state";
import {
  TRACY_ENTRY_LABEL,
  useOpenTracy,
  useTracyStrip,
  type TracyEntry,
} from "@/components/layout/tabs/use-tracy-entry";
import { UNREAD_NAME_CLASS } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { UnreadWord } from "@/components/layout/tabs/side-strip/unread-word";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The phone menu's fixed Tracy row, under Home, as the strips draw it. */
export function MobileNavTracyRow(props: {
  readonly className: string;
  readonly onSettled: () => void;
}): ReactNode {
  const { entry } = useTracyStrip();
  return entry === null ? null : <TracyRow {...props} entry={entry} />;
}

function TracyRow(props: {
  readonly className: string;
  readonly onSettled: () => void;
  readonly entry: TracyEntry;
}): ReactNode {
  const { epicId, isActive } = props.entry;
  const state = useTracyRowState(epicId);
  const { open, isPending } = useOpenTracy();
  const unread = state.indicator.unreadDone;
  return (
    <Button
      type="button"
      variant="nav-row"
      className={props.className}
      disabled={isPending}
      aria-current={isActive ? "page" : undefined}
      data-testid="mobile-nav-tracy"
      // The menu stays while the task is asked for, so the row shows it is.
      // It closes on any answer, since a notice does not show over it.
      onClick={() => open(props.onSettled)}
    >
      <TracyGlyph size="xs" className={undefined} />
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-left",
          unread && UNREAD_NAME_CLASS,
        )}
      >
        {TRACY_ENTRY_LABEL}
        {unread ? <UnreadWord /> : null}
      </span>
      {tracyRowStatusOf(epicId, state, isPending)?.node}
    </Button>
  );
}
