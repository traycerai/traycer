import { useEffect, useMemo, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { tickedEnvironmentIds } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useTaskListEnvironmentsRead } from "@/components/layout/tabs/side-strip/use-task-list-environments";
import { newTaskSpec, type NewConversationTargets } from "./intro-draft-list";
import { openIntroDraft } from "./intro-drafts";
import {
  registerNewTaskTarget,
  registerTaskListActions,
} from "./new-conversation-actions";

const FACTORY_NEEDS_SHARED_ENVIRONMENT =
  "A factory can't be kept only on this computer. Tick Personal or a team to start one.";

/**
 * Carries out the task list's new factory, under the environment it was
 * asked for or the list's ticked ones, and opens tasks for gestures that
 * need one open.
 */
export function NewConversationActionsHost(props: {
  readonly targets: NewConversationTargets;
}): ReactNode {
  const { targets } = props;
  const navigate = useNavigate();
  useEffect(
    () =>
      registerTaskListActions({
        startNewFactory: (environmentId) => {
          const spec = targets.factory(environmentId);
          if (spec === null) {
            toast.info(FACTORY_NEEDS_SHARED_ENVIRONMENT);
            return;
          }
          openIntroDraft(navigate, spec, undefined, false);
          // A folded section draws only its selected task, so the draft's row needs it open.
          useSideTabStripStore
            .getState()
            .setSectionFolded(spec.environment.id, false);
        },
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
 * Publishes where this window starts a new task: the task list's first
 * ticked environment, read from the environments and the ticks themselves, so
 * a new task opens the same way from every control, list on screen or not.
 * Mounted once, by the app shell.
 *
 * A new task never waits for the environment directory: before it answers
 * the target says so (`answered`), and a task opened meanwhile takes the
 * answered environment once it does.
 */
export function NewTaskActionHost(): ReactNode {
  const navigate = useNavigate();
  const { environments, answered } = useTaskListEnvironmentsRead();
  const excludedEnvironmentIds = useSideTabStripStore(
    (state) => state.excludedEnvironmentIds,
  );
  const spec = useMemo(
    () =>
      newTaskSpec(
        environments,
        tickedEnvironmentIds(environments, excludedEnvironmentIds),
      ),
    [environments, excludedEnvironmentIds],
  );
  useEffect(
    () => registerNewTaskTarget({ spec, environments, navigate, answered }),
    [spec, environments, navigate, answered],
  );
  return null;
}
