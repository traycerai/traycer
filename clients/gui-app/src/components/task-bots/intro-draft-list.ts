import { useMemo } from "react";
import {
  TASK_LIST_BADGE_COLORS,
  TASK_LIST_SHARED_KEY,
  type TaskListBadgeColor,
  type TaskListSection,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import { useSurfaceHostPin } from "@/hooks/host/use-surface-host-pin";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useStagedSandbox } from "@/stores/composer/staged-sandbox-store";

/** What the task list says about the tasks it lists. */
export interface NewConversationTargets {
  /** The colour a task made a factory in an environment takes, from the list as drawn. */
  readonly factoryBadgeColor: (environmentId: string) => TaskListBadgeColor;
  /** The environment whose section lists a task, or `null`. */
  readonly taskEnvironmentId: (taskId: string) => string | null;
}

/**
 * What the list says about its tasks, from `environmentSections`: each listed
 * row under its environment, whatever grouping is drawn.
 */
export function useNewConversationTargets(
  environmentSections: readonly TaskListSection[],
): NewConversationTargets {
  return useMemo(
    () => ({
      factoryBadgeColor: (environmentId) =>
        nextFactoryBadgeColor(
          (
            environmentSections.find((section) => section.key === environmentId)
              ?.factories ?? []
          ).map((row) => row.badgeColor),
        ),
      taskEnvironmentId: (taskId) =>
        listedTaskEnvironmentId(environmentSections, taskId),
    }),
    [environmentSections],
  );
}

/**
 * The team whose task a new task opened in this window would be, `null` for
 * Personal: a staged sandbox's (the task runs there), else the team that
 * owns the composer's computer. The person's own computer, one whose owner
 * is not known yet and someone else's are Personal here; Send refuses the
 * last two. The list draws the open new task under this, so it moves with
 * the computer picked in the composer.
 */
export function useNewTaskTeamId(): string | null {
  const surfaceKey = useComposerSurfaceHostKey();
  const staged = useStagedSandbox(surfaceKey);
  const { resolvedHostId } = useSurfaceHostPin(surfaceKey);
  const hostTeamId = useHostOwnerTeamId(resolvedHostId);
  if (staged !== null && staged.phase !== "handoff") {
    const configuration = staged.target.configuration;
    return configuration.kind === "team" ? configuration.teamId : null;
  }
  return hostTeamId;
}

function listedTaskEnvironmentId(
  environmentSections: readonly TaskListSection[],
  taskId: string,
): string | null {
  const section = environmentSections.find(
    (candidate) =>
      candidate.factories.some((row) => row.id === taskId) ||
      candidate.tasks.some((row) => row.id === taskId),
  );
  return section === undefined || section.key === TASK_LIST_SHARED_KEY
    ? null
    : section.key;
}

/**
 * The first colour no listed factory uses, so a new factory reads apart from
 * the others. With all six taken it cycles by count.
 */
export function nextFactoryBadgeColor(
  taken: ReadonlyArray<TaskListBadgeColor | null>,
): TaskListBadgeColor {
  const used = new Set(taken);
  const free = TASK_LIST_BADGE_COLORS.find((color) => !used.has(color));
  if (free !== undefined) return free;
  return TASK_LIST_BADGE_COLORS[taken.length % TASK_LIST_BADGE_COLORS.length];
}
