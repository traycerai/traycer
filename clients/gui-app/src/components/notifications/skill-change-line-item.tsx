import type { ReactNode } from "react";
import {
  skillChangeFeedId,
  type SkillChangeLine,
} from "@/stores/notifications/skill-change-lines-store";

/**
 * One environment's changed-without-approval line. The whole row is the one
 * button, so it is one stop for Tab, Up and Down and one touch target. Only
 * looking at that environment's Activity tab removes it: Mark read and Clear
 * act on notifications, and this is none.
 */
export function SkillChangeLineItem(props: {
  readonly line: SkillChangeLine;
  readonly onOpen: (line: SkillChangeLine) => void;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid="skill-change-line"
      data-notification-id={skillChangeFeedId(props.line)}
      onClick={() => props.onOpen(props.line)}
      className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:ring-inset active:press-scrim"
    >
      <span
        aria-hidden
        className="mt-1.5 size-1.5 shrink-0 rounded-full bg-info"
      />
      <span className="min-w-0 flex-1 text-ui-sm wrap-anywhere text-foreground">
        {props.line.text}
      </span>
    </button>
  );
}
