import { useEffect, useMemo, useState, type ReactNode } from "react";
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
 * Carries out the task list's new factory under the list's ticked
 * environments, and opens tasks for gestures that need one open.
 */
export function NewConversationActionsHost(props: {
  readonly targets: NewConversationTargets;
}): ReactNode {
  const { targets } = props;
  const navigate = useNavigate();
  useEffect(
    () =>
      registerTaskListActions({
        startNewFactory: () => {
          if (targets.factory === null) {
            toast.info(FACTORY_NEEDS_SHARED_ENVIRONMENT);
            return;
          }
          openIntroDraft(navigate, targets.factory, undefined, null);
          // A folded category draws only its selected task, so the draft's row needs it open.
          useSideTabStripStore.getState().setCategoryFolded("factories", false);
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
 * How long a new task waits for the environment directory before it opens
 * under what is known: Personal and this computer's group.
 */
export const NEW_TASK_ENVIRONMENTS_WAIT_MS = 3_000;

/**
 * Publishes where this window starts a new task: the task list's first
 * ticked environment, read from the environments and the ticks themselves, so
 * a new task opens the same way from every control, list on screen or not.
 * Mounted once, by the app shell.
 *
 * The target is ready once the environment directory has answered, failed or
 * is not read at all, or once {@link NEW_TASK_ENVIRONMENTS_WAIT_MS} has
 * passed, so a directory that never answers cannot hold a new task forever.
 * Until then a new task waits, and opens when it is ready.
 */
export function NewTaskActionHost(): ReactNode {
  const navigate = useNavigate();
  const { environments, answered, settled } = useTaskListEnvironmentsRead();
  const waitedLongEnough = useWaitedLongEnough();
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
  const ready = settled || waitedLongEnough;
  useEffect(
    () => registerNewTaskTarget({ spec, navigate, ready, answered }),
    [spec, navigate, ready, answered],
  );
  return null;
}

/** True once {@link NEW_TASK_ENVIRONMENTS_WAIT_MS} has passed since mount. */
function useWaitedLongEnough(): boolean {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setWaited(true);
    }, NEW_TASK_ENVIRONMENTS_WAIT_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, []);
  return waited;
}
