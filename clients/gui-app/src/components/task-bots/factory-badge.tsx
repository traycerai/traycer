import type { ReactNode } from "react";
import type { TaskListBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { cn } from "@/lib/utils";

/**
 * Tile fills. A factory's colour is its identity in the list, the same in
 * every theme, so these are fixed values rather than theme roles.
 */
const BADGE_FILLS: Readonly<Record<TaskListBadgeColor, string>> = {
  blue: "#3f82e0",
  green: "#3fa66a",
  amber: "#e0873f",
  purple: "#8a6fe0",
  pink: "#d9589b",
  red: "#e0685a",
};

/** A factory that has no colour yet: a draft, or a row that names none. */
const UNSET_FILL = "#7d8582";

/** The square factory tile drawn before a factory's name. */
export function FactoryBadge(props: {
  readonly color: TaskListBadgeColor | null;
  readonly className: string | undefined;
}): ReactNode {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cn("size-4 shrink-0 text-white", props.className)}
    >
      <rect
        x="1"
        y="1"
        width="22"
        height="22"
        rx="6"
        fill={props.color === null ? UNSET_FILL : BADGE_FILLS[props.color]}
      />
      <path fill="currentColor" d="M6 18V7h3v4.5l4-3v3l4-3V18z" />
    </svg>
  );
}

/** Marks the bot a factory's people talk to, after that bot's name: a chip tinted in the accent. */
export function FactoryPocMarker(): ReactNode {
  return (
    <span className="shrink-0 rounded-sm bg-primary/15 px-1.5 text-ui-xs font-semibold tracking-wider text-primary">
      POC
    </span>
  );
}
