import { type ReactNode } from "react";
import { AppStatusBar } from "@/components/layout/status-bar/app-status-bar";
import { useSoftwareKeyboardOpen } from "@/hooks/ui/use-software-keyboard-open";
import { useMobileQuestionEditingActive } from "@/hooks/ui/use-mobile-question-editing";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";

/**
 * Keep frequent mobile updates out of AppShell and desktop windows. The
 * keyboard would cover the footer or push it above the typing area. The hook
 * combines browser measurements and plugin events for different shells.
 * Both drawer surfaces share the store and need the same bottom safe area.
 *
 * Unmount during question editing, keyboard use or drawer display. CSS would
 * leave hidden handlers in the single-slot action registry. The header follows
 * the footer setting, so readings stay out of the header during these brief
 * gaps and the shortcuts return with the footer.
 */
export function MobileAppStatusBar(): ReactNode {
  const keyboardOpen = useSoftwareKeyboardOpen();
  const questionEditing = useMobileQuestionEditingActive();
  const drawerOpen = useMobileNavStore((state) => state.open);
  if (keyboardOpen || questionEditing || drawerOpen) return null;
  return <AppStatusBar />;
}
