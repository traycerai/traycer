import { useEffect, useMemo, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { tickedEnvironmentIds } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useTaskListEnvironmentsRead } from "@/components/layout/tabs/side-strip/use-task-list-environments";
import { useRereadEnvironmentListOnFocus } from "@/hooks/environment/use-reread-environment-list-on-focus";
import { useComposerSurfaceHostPin } from "@/hooks/host/use-composer-surface-host-pin";
import { useHostOwner } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useAuthStore } from "@/stores/auth/auth-store";
import { isMobileApp } from "@/lib/mobile-app";
import {
  hostNewTaskSpec,
  newTaskSpec,
  type NewConversationTargets,
} from "./intro-draft-list";
import {
  registerNewTaskHostSpec,
  registerNewTaskTarget,
  registerTaskListActions,
} from "./new-conversation-actions";

/**
 * Carries out what only the task list can: opens tasks for gestures that
 * need one open, and says the colour a task takes as a factory.
 */
export function NewConversationActionsHost(props: {
  readonly targets: NewConversationTargets;
}): ReactNode {
  const { targets } = props;
  const navigate = useNavigate();
  useEffect(
    () =>
      registerTaskListActions({
        openTask: (taskId) => {
          navigateToTabIntent(
            navigate,
            openOrFocusEpicIntent({ epicId: taskId, focus: undefined }),
            undefined,
          );
        },
        factoryBadgeColor: targets.factoryBadgeColor,
        taskEnvironmentId: targets.taskEnvironmentId,
      }),
    [navigate, targets],
  );
  return null;
}

/**
 * Publishes where this window starts a new task: the environment of the
 * computer the composer is on (a team's computer, that team; the person's
 * own, Personal), else the task list's first ticked environment, so a new
 * task opens the same way from every control, list on screen or not.
 * Mounted once, by the app shell. The installed mobile app, with its one
 * draft, keeps the first ticked environment.
 *
 * A new task never waits for the environment directory: before it answers
 * the target says so (`answered`), and a task opened meanwhile on the first
 * ticked environment takes the answered first ticked one once it does. The
 * directory is read again whenever the window comes back to the front, so a
 * team made elsewhere is there with or without the switcher on screen.
 */
export function NewTaskActionHost(): ReactNode {
  const navigate = useNavigate();
  const { environments, answered } = useTaskListEnvironmentsRead();
  useRereadEnvironmentListOnFocus(true);
  const excludedEnvironmentIds = useSideTabStripStore(
    (state) => state.excludedEnvironmentIds,
  );
  const { resolvedHostId } = useComposerSurfaceHostPin();
  const hostOwner = useHostOwner(resolvedHostId);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const tickedIds = useMemo(
    () => tickedEnvironmentIds(environments, excludedEnvironmentIds),
    [environments, excludedEnvironmentIds],
  );
  const spec = useMemo(
    () => newTaskSpec(environments, tickedIds),
    [environments, tickedIds],
  );
  const hostSpec = useMemo(
    () =>
      isMobileApp()
        ? null
        : hostNewTaskSpec(environments, tickedIds, hostOwner, userId),
    [environments, tickedIds, hostOwner, userId],
  );
  useEffect(() => registerNewTaskHostSpec(hostSpec), [hostSpec]);
  useEffect(
    () => registerNewTaskTarget({ spec, environments, navigate, answered }),
    [spec, environments, navigate, answered],
  );
  return null;
}
