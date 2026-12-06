import { useEffect, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import type { NewConversationTargets } from "./intro-draft-list";
import { openIntroDraft, type IntroDraftKind } from "./intro-drafts";
import { registerTaskListActions } from "./new-conversation-actions";

const FACTORY_NEEDS_SHARED_ENVIRONMENT =
  "A factory can't be kept only on this computer. Tick Personal or a team to start one.";

/**
 * Carries out the task list's new task and new factory under the list's
 * ticked environments, and opens tasks for gestures that need one open.
 */
export function NewConversationActionsHost(props: {
  readonly targets: NewConversationTargets;
}): ReactNode {
  const { targets } = props;
  const navigate = useNavigate();
  useEffect(
    () =>
      registerTaskListActions({
        startNewTask: () => {
          openIntroDraft(navigate, targets.task);
          unfoldCategory("task");
        },
        startNewFactory: () => {
          if (targets.factory === null) {
            toast.info(FACTORY_NEEDS_SHARED_ENVIRONMENT);
            return;
          }
          openIntroDraft(navigate, targets.factory);
          unfoldCategory("factory");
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

/** A folded category draws only its selected task, so the draft's row needs it open. */
function unfoldCategory(kind: IntroDraftKind): void {
  useSideTabStripStore
    .getState()
    .setCategoryFolded(kind === "factory" ? "factories" : "tasks", false);
}
