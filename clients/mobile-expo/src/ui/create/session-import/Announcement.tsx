import { useEffect } from "react";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import {
  isFeatureAnnouncementConsumed,
  useFeatureAnnouncementsStore,
} from "@/stores/settings/feature-announcements-store";
import type { ComputerClient } from "../../../client";
import { toast } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { useStreamSupport } from "../stream-support";
import { openSessionImport } from "./ImportScreen";

/**
 * Says once per phone that work from other coding agents can be brought in, to
 * a person who is past the first-run guide.
 */
export function ImportAnnouncement({ computer }: { computer: ComputerClient }) {
  const navigator = useNavigator();
  // A claim is for good, so it waits for the computer to say it can import.
  const supported =
    useStreamSupport(computer.remote, "sessionImport.scan") === "supported";
  // The reminder about setup shows first: one ask at a time.
  const settled = useOnboardingStore(
    (state) => state.completedAt !== null && state.setupReminderDismissed,
  );
  const guiding = useFirstTaskGuideStore((state) => state.status === "active");
  const told = useFeatureAnnouncementsStore((state) =>
    isFeatureAnnouncementConsumed(state.consumed, "session-import"),
  );
  useEffect(() => {
    if (!supported || !settled || guiding || told) return;
    // Long enough for a toast that is up now to be read.
    const timer = setTimeout(() => {
      void useFeatureAnnouncementsStore
        .getState()
        .claim("session-import")
        .then((won) => {
          if (won)
            toast({
              message: "Import work you started in other coding agents.",
              symbol: "square.and.arrow.down",
              action: {
                label: "Import",
                onPress: () => openSessionImport(navigator, computer),
              },
            });
        });
    }, 8000);
    return () => clearTimeout(timer);
  }, [supported, settled, guiding, told, navigator, computer]);
  return null;
}
