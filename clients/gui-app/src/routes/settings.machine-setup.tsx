import { createFileRoute, redirect } from "@tanstack/react-router";
import { retiredMachineSetupState } from "@/lib/settings-sections";

/**
 * Legacy redirect: a sandbox's setup is the Setup tab of the Sandboxes page. A
 * remembered path or a deep link opens Sandboxes on that tab.
 */
export const Route = createFileRoute("/settings/machine-setup")({
  beforeLoad: () => {
    redirect({
      throw: true,
      to: "/settings/sandboxes",
      replace: true,
      state: retiredMachineSetupState(),
    });
  },
});
