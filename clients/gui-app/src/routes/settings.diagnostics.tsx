import { createFileRoute, redirect } from "@tanstack/react-router";
import { retiredHostTabState } from "@/lib/settings-sections";

/**
 * Legacy redirect: a host's Diagnostics page is now the Diagnostics tab of
 * Hosts. A remembered path or a deep link opens Hosts on that tab.
 */
export const Route = createFileRoute("/settings/diagnostics")({
  beforeLoad: () => {
    redirect({
      throw: true,
      to: "/settings/host",
      replace: true,
      state: retiredHostTabState("diagnostics"),
    });
  },
});
