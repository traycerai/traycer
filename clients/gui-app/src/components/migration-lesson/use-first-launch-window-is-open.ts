import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";

/**
 * Whether the What's new tour is open, or may still open by itself. No window
 * about a migration opens then. One that is open already stays.
 */
export function useFirstLaunchWindowIsOpen(): boolean {
  return useWhatsNewStore((state) => state.phase !== "closed");
}
