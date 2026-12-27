import type { UseNavigateResult } from "@tanstack/react-router";
import { openIntroDraft } from "@/components/task-bots/intro-drafts";
import { deferDraftUntilBound } from "@/lib/drafts/defer-draft-until-bound";
import { withStartupNavigationIntent } from "@/lib/host/startup-navigation-intent";
import {
  activateTabIntent,
  draftTabIntent,
  getTabNavigationDiagnostics,
  tabNavigationController,
} from "@/lib/tab-navigation";
import type { AppRouter } from "@/router";
import {
  admitsLocalPlaneOnShell,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  isOpenLandingDraft,
  resumableLandingDraftId,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useTabsStore } from "@/stores/tabs/store";

let cancelPendingHydrationReturn: (() => void) | null = null;

function isShellAdmitted(hasLocalHost: boolean): boolean {
  const { status, hostRefusedHeldBearer } = useAuthStore.getState();
  return admitsLocalPlaneOnShell({
    status,
    hasLocalHost,
    hostRefusedHeldBearer,
  });
}

function activeStripTabIsOpenDraft(): boolean {
  const { items, activeItemId } = useTabsStore.getState();
  const active = items.find((item) => item.id === activeItemId);
  if (active?.kind !== "tab" || active.ref.kind !== "draft") return false;
  const draftId = active.ref.id;
  return useLandingDraftStore
    .getState()
    .drafts.some((draft) => draft.id === draftId && isOpenLandingDraft(draft));
}

function openStartPageDraft(navigate: UseNavigateResult<string>): void {
  // The saved drafts are not here until the tabs are bound, so choose then.
  if (deferDraftUntilBound(() => openStartPageDraft(navigate))) return;
  const existing = resumableLandingDraftId();
  if (
    existing !== null &&
    activateTabIntent(navigate, draftTabIntent(existing), undefined)
  ) {
    return;
  }
  openIntroDraft(navigate, undefined);
}

/**
 * Returns an admitted window to its Start Page - focusing the resumable open
 * draft when one already exists, and otherwise opening a fresh Start Page
 * draft - instead of navigating bare `/` where an open non-draft tab keeps the
 * screen. Unadmitted shells still go to `/` for the sign-in surface.
 */
export function returnToStartPage(
  router: Pick<AppRouter, "navigate">,
  hasLocalHost: boolean,
): void {
  if (!isShellAdmitted(hasLocalHost)) {
    void router.navigate({ to: "/" });
    return;
  }
  if (!tabNavigationController.hasHydrated()) {
    cancelPendingHydrationReturn?.();
    const { sessionId } = getTabNavigationDiagnostics();
    let unsubscribe: () => void = () => undefined;
    const cancel = (): void => {
      unsubscribe();
      if (cancelPendingHydrationReturn === cancel) {
        cancelPendingHydrationReturn = null;
      }
    };
    cancelPendingHydrationReturn = cancel;
    unsubscribe = tabNavigationController.subscribeHydration(() => {
      cancel();
      if (getTabNavigationDiagnostics().sessionId !== sessionId) {
        return;
      }
      if (!isShellAdmitted(hasLocalHost) || activeStripTabIsOpenDraft()) {
        return;
      }
      openStartPageDraft(router.navigate);
    });
    void router.navigate({
      to: "/draft/new",
      state: (previous) => withStartupNavigationIntent(previous, "boot-card"),
    });
    return;
  }
  openStartPageDraft(router.navigate);
}
