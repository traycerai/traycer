import { createFileRoute, redirect } from "@tanstack/react-router";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";

/**
 * Legacy redirect: a host's Diagnostics page is now the Diagnostics tab of
 * Hosts. A remembered path or a deep link opens Hosts on that tab.
 */
export const Route = createFileRoute("/settings/diagnostics")({
  beforeLoad: ({ preload }) => {
    if (!preload) {
      armSettingsOpenIntent({
        section: "host",
        resetToGeneral: false,
        tab: "diagnostics",
        draft: null,
        hostId: null,
      });
    }
    redirect({ throw: true, to: "/settings/host", replace: true });
  },
});
