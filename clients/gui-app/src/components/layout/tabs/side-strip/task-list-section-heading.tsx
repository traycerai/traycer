import type { ReactNode } from "react";
import { Monitor, Share2, User, Users, type LucideIcon } from "lucide-react";
import { SectionHeaderTitle } from "@/components/layout/section-header-title";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { HOST_HEALTH_WORD, hostHealthOf } from "./side-strip-host-health";
import type { TaskListSection } from "./task-list-grouping";

const SECTION_ICON: Readonly<Record<TaskListSection["bucket"], LucideIcon>> = {
  personal: User,
  team: Users,
  local: Monitor,
  shared: Share2,
};

/**
 * A task list section's title, as the task sidebar titles its sections: the
 * environment's icon, its name in capitals and how many open tabs it holds.
 * A computer's group says under them, muted, that its computer is connecting
 * or unavailable, in the account row's words, so its tasks read as not
 * answered rather than gone: they stay under it while it cannot answer.
 * Nothing while it is connected, and nothing for any other group (`hostId`
 * `null`).
 */
export function TaskListSectionHeading(props: {
  readonly heading: string;
  readonly bucket: TaskListSection["bucket"];
  readonly hostId: string | null;
  readonly count: number;
}): ReactNode {
  const word = useSectionHostWord(props.hostId);
  // One text run for a screen reader ("Personal, 5 open"): the drawn parts
  // are separate boxes, which it would read with a gap before the comma.
  const spoken = [props.heading, `${String(props.count)} open`, word]
    .filter((part) => part !== null)
    .join(", ");
  return (
    <>
      <span aria-hidden className="contents">
        <SectionHeaderTitle
          icon={SECTION_ICON[props.bucket]}
          title={props.heading}
          count={
            <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
              {props.count}
            </span>
          }
          // Under the name rather than beside it, so a narrow list still has
          // room for the computer's name.
          subtitle={
            word === null ? null : (
              <p
                data-testid="task-list-section-host-word"
                className="truncate text-ui-xs leading-tight text-muted-foreground/70"
              >
                {word}
              </p>
            )
          }
          // The list is narrower than the sidebar, and the icon is how a
          // section reads at a glance there.
          iconGivesWay={false}
        />
      </span>
      <span className="sr-only">{spoken}</span>
    </>
  );
}

/**
 * What a computer's group says of its computer while it cannot answer:
 * "Connecting" or "Unavailable", in the account row's words; `null` while it
 * is connected, and for any other group (`hostId` `null`).
 */
function useSectionHostWord(hostId: string | null): string | null {
  const lease = useHostLease(hostId);
  const health =
    hostId === null ? null : hostHealthOf(lease?.status ?? null, null);
  return health === "pending" || health === "down"
    ? HOST_HEALTH_WORD[health]
    : null;
}

/**
 * The only section's word for its computer, which has no heading to carry
 * it: the same muted line, over the rows, so its tasks read as not answered
 * rather than gone. Nothing while the computer is connected.
 */
export function TaskListLoneSectionHostWord(props: {
  readonly hostId: string | null;
}): ReactNode {
  const word = useSectionHostWord(props.hostId);
  if (word === null) return null;
  return (
    <p
      data-testid="task-list-section-host-word"
      className="truncate px-2 pt-1 pb-0.5 text-ui-xs leading-tight text-muted-foreground/70"
    >
      {word}
    </p>
  );
}
