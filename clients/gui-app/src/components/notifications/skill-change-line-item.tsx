import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
import {
  NotificationRowControlButton,
  NotificationTimestamp,
} from "@/components/notifications/notification-row";
import {
  skillChangeFeedId,
  type SkillChangeLine,
} from "@/stores/notifications/skill-change-lines-store";
import { useHeadingFocusOnRemoval } from "./use-heading-focus-on-removal";

/**
 * One environment's changed-without-approval line, as one of Recent
 * activity's rows: drawn as an unread notification is, in the same words as
 * the line. Only changes after the person's seen moment make a line, so it is
 * always unread, and reading it removes it: pressing it opens the skill it
 * names, or that environment's History tab for several, and its tick only
 * reads the changes the line counts. Removed while it holds focus, it hands
 * focus to the center's heading.
 *
 * As on a notification's row, the row itself is where Up and Down land, so
 * they step on from its tick too, and Enter on it opens the line.
 */
export function SkillChangeLineItem(props: {
  readonly line: SkillChangeLine;
  readonly onOpen: (line: SkillChangeLine) => void;
  readonly onMarkRead: (line: SkillChangeLine) => void;
  /** The line's read is on its way; it goes once the store has it. */
  readonly isMarkingRead: boolean;
}): ReactNode {
  const { line } = props;
  const row = useRef<HTMLDivElement>(null);
  useHeadingFocusOnRemoval(row);
  // Only the row's own keys: Enter on the tick reads the line, and must not
  // also open it.
  const onRowKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.onOpen(line);
  };
  // The tick is disabled while its read is on its way, which would drop
  // keyboard focus out of the row. The row holds it instead, so Up and Down
  // still step on from here, and the row's removal hands it to the heading.
  const onMarkRead = (): void => {
    if (row.current?.contains(document.activeElement) === true)
      row.current.focus({ preventScroll: true });
    props.onMarkRead(line);
  };
  return (
    // The feed's arrow-key stop is the row, as on a notification's row, and
    // Enter there opens the line; the row itself is not a control.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={row}
      role="group"
      tabIndex={-1}
      onKeyDown={onRowKeyDown}
      data-testid="skill-change-line"
      data-notification-id={skillChangeFeedId(line)}
      className="relative flex items-start gap-2.5 py-2.5 pr-4 pl-6 outline-none hover:bg-foreground/6 focus-visible:bg-foreground/6 focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:ring-inset has-[:focus-visible]:bg-foreground/6 active:press-scrim pointer-coarse:touch-chrome"
    >
      <span
        aria-hidden
        className="absolute inset-y-0 left-0 w-0.5 bg-primary"
      />
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center"
      >
        <Sparkles className="size-4 text-muted-foreground" />
      </span>
      <button
        type="button"
        onClick={() => props.onOpen(line)}
        className="min-w-0 flex-1 rounded-sm text-left text-ui-sm leading-snug font-semibold wrap-anywhere text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {line.text}
      </button>
      <div className="flex shrink-0 flex-col items-end gap-1 pt-0.5">
        <NotificationTimestamp createdAt={line.at} />
        <NotificationRowControlButton
          label="Mark as read"
          testId="skill-change-line-mark-read"
          onClick={onMarkRead}
          isPending={props.isMarkingRead}
        />
      </div>
    </div>
  );
}
