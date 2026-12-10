import { useRouterState } from "@tanstack/react-router";
import type { AppRouter } from "@/router";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useTabsStore, type TabsStoreState } from "@/stores/tabs/store";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";

const DRAFT_PATH_PREFIX = "/draft/";

/** The landing draft a `/draft/<id>` route shows, or `null` for any other. */
function draftIdOfPath(pathname: string): string | null {
  if (!pathname.startsWith(DRAFT_PATH_PREFIX)) return null;
  const segment = pathname.slice(DRAFT_PATH_PREFIX.length);
  if (segment.length === 0 || segment === "new" || segment.includes("/")) {
    return null;
  }
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** The draft the strip's active item shows on its own, or `null`. */
function activeDraftTabId(state: TabsStoreState): string | null {
  const active = state.items.find((item) => item.id === state.activeItemId);
  return active?.kind === "tab" && active.ref.kind === "draft"
    ? active.ref.id
    : null;
}

/**
 * Whether the window is showing its Start page: the window's own tabs have
 * hydrated, the route and the tab strip both name the same landing draft, and
 * the onboarding tour, which renders over every route until it is finished,
 * is done.
 *
 * All of them, because none is settled alone at launch. The route is the one
 * main restored, which the route bridge may still replace with the window's
 * saved task; the strip holds this renderer's cached layout until the
 * window's snapshot replaces it (`useWindowsBridgeHydrated`), and only then
 * is it the window's. A bare `/` names no surface yet: it becomes a draft or
 * a task only once the bridge resolves it.
 *
 * Takes the router rather than reading it from context: its reader, the
 * readiness controller, sits above `RouterProvider`.
 */
export function useStartPageShown(router: AppRouter): boolean {
  const hydrated = useWindowsBridgeHydrated();
  const routeDraftId = useRouterState({
    router,
    select: (state) => draftIdOfPath(state.location.pathname),
  });
  const stripDraftId = useTabsStore(activeDraftTabId);
  const onboardingDone = useOnboardingStore(
    (state) => state.completedAt !== null,
  );
  return (
    hydrated &&
    onboardingDone &&
    routeDraftId !== null &&
    routeDraftId === stripDraftId
  );
}
