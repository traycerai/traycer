import { use, useEffect } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { recheckTaskContextAnswers } from "@/lib/cloud-epic-tasks-query/cache";
import { useHostBinding } from "@/lib/host";
import { subscribeWakeSignals } from "@/lib/host/stream-wake-reconnect";
import { isMobileApp } from "@/lib/mobile-app";
import { readActiveEpicIdFromPath, readDraftIdFromPath } from "@/lib/routes";
import { draftTabIntent, navigateToTabIntent } from "@/lib/tab-navigation";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import type { AppRouter } from "@/router";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import {
  landingDraftOpen,
  watchLandingDraftOpen,
} from "@/stores/home/landing-draft-owner-watch";
import {
  invalidatePhoneEnvironment,
  phoneEnvironmentReady,
  refreshPhoneEnvironment,
} from "@/stores/home/phone-environment-return";
import { usePhoneNotificationDraft } from "@/stores/home/phone-notification-draft";

export function returnToNotificationDraft(router: AppRouter): boolean {
  const { target } = usePhoneNotificationDraft.getState();
  if (!target || !isMobileApp()) return false;
  const { history } = router;
  if (
    readActiveEpicIdFromPath(history.location.pathname) !== target.taskId ||
    target.viewer !== currentViewerGeneration() ||
    target.userId !== signedInUserId(useAuthStore.getState()) ||
    !landingDraftOpen(target.draftId)
  )
    return false;
  if (target.historyIndex !== undefined) {
    const offset = target.historyIndex - history.location.state.__TSR_index;
    if (offset < 0) {
      history.go(offset);
      return true;
    }
  }
  // A cold restore displays a draft at / with no corresponding history entry.
  navigateToTabIntent(router.navigate, draftTabIntent(target.draftId), {
    replace: true,
  });
  return true;
}

export function usePhoneEnvironmentReturn(): void {
  const router = useRouter();
  const runner = useRunnerHostOrNull();
  const auth = useHostBinding()?.auth;
  const client = use(QueryClientContext);
  const account = useAuthStore(signedInUserId);
  const draftId = usePhoneNotificationDraft((state) => state.target?.draftId);
  useEffect(() => {
    if (!draftId) return;
    return watchLandingDraftOpen(draftId)(() => {
      if (usePhoneNotificationDraft.getState().target?.draftId === draftId)
        usePhoneNotificationDraft.setState({ target: null });
    });
  }, [draftId]);
  useEffect(() => {
    if (!isMobileApp() || !runner || !auth || !client || !account) return;
    let suspended = false;
    const refresh = () => {
      if (suspended) return;
      const taskId = readActiveEpicIdFromPath(router.history.location.pathname);
      if (taskId)
        recheckTaskContextAnswers(client, { hostId: null, userId: account }, [
          taskId,
        ]);
      void refreshPhoneEnvironment(auth, client);
    };
    const clear = () => usePhoneNotificationDraft.setState({ target: null });
    const unsubscribe = subscribeViewerGeneration(clear);
    const background = runner.onSystemSuspended((cause) => {
      if (cause === "interrupted") return;
      suspended = true;
      invalidatePhoneEnvironment();
    });
    const offWake = subscribeWakeSignals(runner, (_reason, resume) => {
      if (resume) suspended = resume.screenLocked;
      if (suspended) invalidatePhoneEnvironment();
      else refresh();
    });
    // A prior account may have left in the middle of a suspended read.
    if (!phoneEnvironmentReady()) refresh();
    window.addEventListener("focus", refresh);
    let previous = router.history.location;
    const unlisten = router.history.subscribe(({ action, location }) => {
      const { target } = usePhoneNotificationDraft.getState();
      const returning =
        target && readDraftIdFromPath(location.pathname) === target.draftId;
      if (action.type === "BACK" || action.type === "GO" || returning)
        refresh();
      if (target) {
        if (readActiveEpicIdFromPath(location.pathname) !== target.taskId) {
          clear();
        } else if (
          action.type === "PUSH" &&
          readDraftIdFromPath(previous.pathname) === target.draftId
        ) {
          usePhoneNotificationDraft.setState({
            target: { ...target, historyIndex: previous.state.__TSR_index },
          });
        }
      }
      previous = location;
    });
    return () => {
      unlisten();
      unsubscribe();
      background.dispose();
      offWake();
      window.removeEventListener("focus", refresh);
    };
  }, [account, auth, client, router, runner]);
}
