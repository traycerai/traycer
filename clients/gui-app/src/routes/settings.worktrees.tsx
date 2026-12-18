import { createFileRoute, redirect } from "@tanstack/react-router";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";

/**
 * Legacy redirect: a host's Worktrees page is now the Worktrees tab of Hosts.
 * A remembered path or a deep link opens Hosts on that tab.
 */
export const Route = createFileRoute("/settings/worktrees")({
  beforeLoad: ({ preload }) => {
    if (!preload) {
      armSettingsOpenIntent({
        section: "host",
        resetToGeneral: false,
        tab: "worktrees",
        draft: null,
        hostId: null,
      });
    }
    redirect({ throw: true, to: "/settings/host", replace: true });
  },
});
