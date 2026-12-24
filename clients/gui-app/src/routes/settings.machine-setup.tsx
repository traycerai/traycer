import { createFileRoute, redirect } from "@tanstack/react-router";
import { revealSandboxesSetup } from "@/components/settings/panels/sandboxes-tab-state";

/**
 * Legacy redirect: a sandbox's setup is the Setup tab of the Sandboxes page. A
 * remembered path or a deep link lands on that tab.
 */
export const Route = createFileRoute("/settings/machine-setup")({
  beforeLoad: () => {
    revealSandboxesSetup();
    redirect({ throw: true, to: "/settings/sandboxes", replace: true });
  },
});
