import { useEffect, useState, type ReactNode } from "react";
import { useNavigate, type UseNavigateResult } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { FactoryOfferDialog } from "./factory-offer-dialog";
import type { NewConversationTargets } from "./intro-draft-list";
import { openIntroDraft } from "./intro-drafts";
import { openNewBotConversation } from "./new-bot-conversation";
import {
  registerNewConversationActions,
  setMakeFactoryOffered,
} from "./new-conversation-actions";

const FACTORY_NEEDS_SHARED_ENVIRONMENT =
  "A factory can't be kept only on this computer. Tick Personal or a team to start one.";

/** How long a task may take to get its tab before the gesture is dropped. */
const TASK_TAB_WAIT_MS = 5_000;

/**
 * Carries out the list's new task, new factory, new bot and "Make this task
 * a factory", and draws the factory offer over the list.
 */
export function NewConversationActionsHost(props: {
  readonly targets: NewConversationTargets;
}): ReactNode {
  const { targets } = props;
  const navigate = useNavigate();
  const [offerTaskId, setOfferTaskId] = useState<string | null>(null);
  useEffect(() => {
    setMakeFactoryOffered(targets.makeFactoryOffered);
    return () => {
      setMakeFactoryOffered(false);
    };
  }, [targets.makeFactoryOffered]);
  useEffect(
    () =>
      registerNewConversationActions({
        startNewTask: () => {
          openIntroDraft(navigate, targets.task);
        },
        startNewFactory: () => {
          if (targets.factory === null) {
            toast.info(FACTORY_NEEDS_SHARED_ENVIRONMENT);
            return;
          }
          openIntroDraft(navigate, targets.factory);
        },
        startNewBot: (taskId) => {
          withTaskTab(navigate, taskId, (tabId) => {
            openNewBotConversation(taskId, tabId);
          });
        },
        makeTaskAFactory: (taskId) => {
          if (!targets.makeFactoryOffered) return;
          // The offer lists the task's bots, which are known once it is open.
          withTaskTab(navigate, taskId, () => {
            setOfferTaskId(taskId);
          });
        },
      }),
    [navigate, targets],
  );
  if (offerTaskId === null) return null;
  return (
    <FactoryOfferDialog
      taskId={offerTaskId}
      badgeColor={targets.nextBadgeColor}
      onClose={() => {
        setOfferTaskId(null);
      }}
    />
  );
}

/**
 * Bring `taskId` forward, opening it if it is not open, then run `then` with
 * its tab. The tab is created when the navigation commits, which may be after
 * this returns.
 */
function withTaskTab(
  navigate: UseNavigateResult<string>,
  taskId: string,
  then: (tabId: string) => void,
): void {
  navigateToTabIntent(
    navigate,
    openOrFocusEpicIntent({ epicId: taskId, focus: undefined }),
    undefined,
  );
  const tabOf = (): string | null =>
    useEpicCanvasStore.getState().resolveTabIdForEpic(taskId);
  const ready = tabOf();
  if (ready !== null) {
    then(ready);
    return;
  }
  let unsubscribe: () => void = () => undefined;
  let timer: number | null = null;
  const stop = (): void => {
    unsubscribe();
    if (timer !== null) window.clearTimeout(timer);
  };
  unsubscribe = useEpicCanvasStore.subscribe(() => {
    const tabId = tabOf();
    if (tabId === null) return;
    stop();
    then(tabId);
  });
  timer = window.setTimeout(stop, TASK_TAB_WAIT_MS);
}
