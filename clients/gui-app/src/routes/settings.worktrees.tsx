import { createFileRoute, redirect } from "@tanstack/react-router";
import { retiredHostTabState } from "@/lib/settings-sections";

/**
 * Legacy redirect: a host's Worktrees page is now the Worktrees tab of Hosts.
 * A remembered path or a deep link opens Hosts on that tab.
 */
export const Route = createFileRoute("/settings/worktrees")({
  beforeLoad: () => {
    redirect({
      throw: true,
      to: "/settings/host",
      replace: true,
      state: retiredHostTabState("worktrees"),
    });
  },
});
