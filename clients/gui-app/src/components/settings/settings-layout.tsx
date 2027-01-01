import { Navigate, useRouterState } from "@tanstack/react-router";
import { RootLandingPage } from "@/components/layout/root-landing-page";
import { isStartupMenuSettingsIntent } from "@/lib/host/startup-navigation-intent";
import { tabNavigationController } from "@/lib/tab-navigation";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";

export function SettingsLayout() {
  const status = useAuthStore((state) => state.status);
  return admitsLocalPlane(status) ? null : <SignedOutSettings />;
}

/**
 * The desktop Settings menu during boot opens /when-you-quit if signed
 * out because that's the only available setting. The menu
 * marker survives sign-out, so honor it only before the first admission.
 * Tab hydration records that admission. Otherwise show the sign-in page.
 */
function SignedOutSettings() {
  const menuIntent = useRouterState({
    select: (state) => isStartupMenuSettingsIntent(state.location.state),
  });
  if (menuIntent && !tabNavigationController.hasHydrated()) {
    return <Navigate to="/when-you-quit" replace />;
  }
  return <RootLandingPage />;
}
