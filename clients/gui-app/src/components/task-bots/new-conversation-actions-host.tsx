import { TaskEnvironmentContext } from "@/components/environments/task-environment-context";
import { suggestDraftHome } from "@/components/environments/use-live-draft-target";
import { use, useEffect, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { useRereadEnvironmentListOnFocus } from "@/hooks/environment/use-reread-environment-list-on-focus";
import type { NewConversationTargets } from "./intro-draft-list";
import {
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
 * Publishes this window's navigation, which every control that starts a new
 * task opens it with, list on screen or not. Mounted once, by the app shell.
 * The environment directory is read again whenever the window comes back to
 * the front, so a team made elsewhere has its place in the list for the next
 * new task.
 */
export function NewTaskActionHost(): ReactNode {
  const navigate = useNavigate();
  useRereadEnvironmentListOnFocus(true);
  const directory = use(TaskEnvironmentContext);
  useEffect(
    () =>
      registerNewTaskTarget({
        navigate,
        suggest: (draftId, taskId) => {
          const home = directory?.byTask.get(taskId);
          if (home) suggestDraftHome(draftId, home);
        },
      }),
    [navigate, directory],
  );
  return null;
}
