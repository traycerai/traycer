import { useEffect } from "react";
import {
  returnToNotificationDraft,
  usePhoneEnvironmentReturn,
} from "./use-phone-environment-return";
import { useRouter } from "@tanstack/react-router";
import { blockingLayerClaimed } from "@/components/layout/shell/blocking-layer-claim";
import {
  goBack,
  resolveEligibleHistoryTarget,
  type HistoryNavRouter,
} from "@/lib/commands/actions";
import { getHistoryController } from "@/lib/persistent-history";
import { answerClaimedSystemBack } from "@/lib/system-back-claims";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";

/**
 * Binds the shell's OS back request (`IRunnerHost.systemBack`) to what "back"
 * means in this app, in the order the platform's users expect and one answer
 * per press:
 *
 * 1. A modal layer covering the app, an open popover, or the guide's coachmark
 *    is asked to dismiss - through the same Escape its own primitive already
 *    answers, so nothing has to be enumerated and a surface that refuses Escape
 *    (a required dialog) keeps refusing. A browser tile's link sheet is one.
 * 2. The navigation drawer closes before a task dialog it made inert.
 * 3. What the screen shows takes its own step (`system-back-claims.ts`): a
 *    browser tile's text selection is dismissed, on the page too, as the
 *    phone's own browser does, or an unsent comment asks before it goes.
 * 4. A composer pulled open collapses.
 * 5. A notification opened from a draft returns there. Otherwise use
 *    the same history step as the desktop arrows.
 * 6. With nothing behind, the shell is asked to step out of the way.
 *
 * Gated on the capability alone: shells with no OS back request pass `null`
 * and this attaches nothing. No platform is named here. A missing runner host
 * (route-level tests that mount the shell bare) reads the same way - no shell,
 * no request to answer - rather than as an error.
 */
export function useSystemBack(): void {
  usePhoneEnvironmentReturn();
  const router = useRouter();
  const runnerHost = useRunnerHostOrNull();
  useEffect(() => {
    const systemBack = runnerHost?.systemBack ?? null;
    if (systemBack === null) return;
    const subscription = systemBack.onBack(() => {
      const nav = useMobileNavStore.getState();
      // A task dialog keeps its blocking claim even while the drawer makes
      // it inert. Sending Escape then would let it swallow the drawer's Back.
      if (
        document.body.style.pointerEvents === "none" ||
        anchoredLayerOpen() ||
        coachmarkShown() ||
        (!nav.open && blockingLayerClaimed())
      ) {
        dismissCoveringLayer();
        return;
      }
      if (nav.open) {
        nav.setOpen(false);
        return;
      }
      if (answerClaimedSystemBack()) return;
      const composerSheetToggle = document.querySelector<HTMLButtonElement>(
        "[data-composer-expanded] > button[aria-expanded='true']",
      );
      if (composerSheetToggle !== null) {
        composerSheetToggle.click();
        return;
      }
      if (returnToNotificationDraft(router)) return;
      if (canStepBack(router)) {
        goBack(router);
        return;
      }
      void systemBack.minimize();
    });
    return () => {
      subscription.dispose();
    };
  }, [router, runnerHost]);
}

/**
 * A non-modal popover leaves the app under it live, so it claims no modal
 * layer, yet a back press with one open has to close it, not leave the screen.
 * Its dismissable layer answers the same Escape. A browser tile's selection
 * bar belongs to the selection, which Back clears below. The navigation
 * drawer makes portals behind it inert while it is open.
 */
function anchoredLayerOpen(): boolean {
  return (
    document.querySelector(
      "[data-radix-popper-content-wrapper] [data-state='open']:not([role='tooltip']):not([data-touch-selection-bar]):not([inert], [inert] *)",
    ) !== null
  );
}

/**
 * The guide's card dims the app but claims no layer, so the app under it stays
 * reachable. A back press with it up leaves the guide, as its Escape does; one
 * already animating out has answered and does not take the press.
 */
function coachmarkShown(): boolean {
  return (
    document.querySelector(
      ".first-task-coachmark-floater[data-state='entered']:not([inert], [inert] *)",
    ) !== null
  );
}

/**
 * Whether a back step would land somewhere. The branded history answers from
 * its entry list, skipping entries a step would refuse; a plain history only
 * knows whether it is on its first entry - the same split `goBack` itself has.
 */
function canStepBack(router: HistoryNavRouter): boolean {
  if (getHistoryController(router.history) === null) {
    return router.history.canGoBack();
  }
  return resolveEligibleHistoryTarget(router, -1) !== null;
}

/**
 * Dispatched at the focused element so it travels the path a real key press
 * would; the dismissable-layer primitive listens at the document in the
 * capture phase and sees it either way.
 */
function dismissCoveringLayer(): void {
  const active = document.activeElement;
  const target = active instanceof HTMLElement ? active : document.body;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
}
