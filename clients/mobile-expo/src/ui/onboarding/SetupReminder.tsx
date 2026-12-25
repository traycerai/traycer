import { useEffect } from "react";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useNavigator } from "../shell/navigator";
import { toast } from "../shell/toast";
import { useFirstRunGuide } from "./FirstRunTip";

/**
 * Says once per phone, on the new-task page after the first-run guide, where
 * the rest of the setup is.
 */
export function SetupReminder() {
  const navigator = useNavigator();
  const guiding = useFirstRunGuide();
  const due = useOnboardingStore(
    (state) => state.completedAt !== null && !state.setupReminderDismissed,
  );
  useEffect(() => {
    if (guiding || !due) return;
    useOnboardingStore.getState().dismissSetupReminder();
    toast({
      message: "You’re all set. More setup is in Settings.",
      action: {
        label: "Open",
        onPress: () => navigator.openSettings("getting-started"),
      },
    });
  }, [guiding, due, navigator]);
  return null;
}
