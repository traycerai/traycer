import { useRouterState } from "@tanstack/react-router";
import type { AppRouter } from "@/router";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";

/**
 * The routes that draw the Start page: `/`, which an admitted window without
 * restored tabs turns into a new draft, and a landing draft's own `/draft/...`.
 */
function isStartPagePath(pathname: string): boolean {
  return pathname === "/" || pathname.startsWith("/draft/");
}

/**
 * Whether the window is showing its Start page: a Start page route, and not
 * the onboarding tour, which renders over every route until it is finished.
 *
 * Takes the router rather than reading it from context: its reader, the
 * readiness controller, sits above `RouterProvider`.
 */
export function useStartPageShown(router: AppRouter): boolean {
  const onStartPageRoute = useRouterState({
    router,
    select: (state) => isStartPagePath(state.location.pathname),
  });
  const onboardingDone = useOnboardingStore(
    (state) => state.completedAt !== null,
  );
  return onStartPageRoute && onboardingDone;
}
