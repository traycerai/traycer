import {
  displayLease,
  relayIsRoute,
  useRelayBlocked,
} from "@/stores/host/relay-link";
import type { ReactNode } from "react";
import { Monitor, Share2, User, Users, type LucideIcon } from "lucide-react";
import { SectionHeaderTitle } from "@/components/layout/section-header-title";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { TASK_KIND_ICON } from "@/lib/epics/listed-task-kind";
import { HOST_HEALTH_WORD, hostHealthOf } from "./side-strip-host-health";
import type {
  TaskListHeading,
  TaskListHeadingKind,
} from "./task-list-grouping";

const SECTION_ICON: Readonly<Record<TaskListHeadingKind, LucideIcon>> = {
  personal: User,
  team: Users,
  local: Monitor,
  shared: Share2,
  mine: User,
  others: Users,
  factories: TASK_KIND_ICON.factory,
  tasks: TASK_KIND_ICON.task,
};

/**
 * A task list section's title, as the task sidebar titles its sections: the
 * icon of what it names, its name in capitals and how many open tabs it holds.
 * A computer's group says under them, muted, that its computer is connecting
 * or unavailable, in the account row's words, so its tasks read as not
 * answered rather than gone: they stay under it while it cannot answer.
 * Nothing while it is connected, and nothing for any other group (`hostId`
 * `null`).
 */
export function TaskListSectionHeading(props: {
  readonly heading: TaskListHeading;
  readonly count: number;
}): ReactNode {
  const { heading } = props;
  const word = useSectionHostWord(heading.hostId);
  // One text run for a screen reader ("Factories, 3", "Personal, 5").
  const spoken = [heading.title, String(props.count), word]
    .filter((part) => part !== null)
    .join(", ");
  return (
    <>
      <span aria-hidden className="contents">
        <SectionHeaderTitle
          icon={SECTION_ICON[heading.kind]}
          title={heading.title}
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
 * Share the account row's words while a computer cannot answer.
 */
function useSectionHostWord(hostId: string | null): string | null {
  const rawLease = useHostLease(hostId);
  const entry = useHostDirectoryEntry(hostId);
  const lease = displayLease(
    rawLease,
    useRelayBlocked() && relayIsRoute(entry),
  );
  const health = hostHealthOf(lease, entry, false);
  if (health === "ready" || health === "degraded" || health === "unknown")
    return null;
  return HOST_HEALTH_WORD[health];
}
