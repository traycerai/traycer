import { neverOffered } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

// Retired into each host's Worktrees tab on Hosts (`HOST_OVERVIEW`). Every
// section keeps its one collection; no shell offers this one, and its route
// opens Hosts on the Worktrees tab.
export const WORKTREES = defineSettingsSection("worktrees", {
  page: {
    availableWhen: neverOffered,
    label: "Worktrees",
    description: "Traycer-created worktrees on this host.",
    keywords: [
      "git",
      "branch",
      "checkout",
      "clone",
      "repo",
      "repository",
      "prune",
      "delete",
      "setup script",
      "teardown",
      "disk space",
    ],
  },
});
