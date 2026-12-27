import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";

/**
 * Whether this window can show what a link opens. A link can start the app, so
 * it waits for the sign-in, whoever's it is, for the first-run tour and for
 * the window's tabs.
 */
export function useAppLinkReady(): boolean {
  const { admitted } = useShellLocalPlaneAdmission();
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  const tourDone = useOnboardingStore((state) => state.completedAt !== null);
  const tabsReady = useWindowsBridgeHydrated();
  return admitted && (tourDone || !signedIn) && tabsReady;
}
