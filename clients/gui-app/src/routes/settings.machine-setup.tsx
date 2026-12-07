import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Legacy redirect: a sandbox's setup is on the Sandboxes page. A remembered
 * path or a deep link lands there.
 */
export const Route = createFileRoute("/settings/machine-setup")({
  beforeLoad: () => {
    redirect({ throw: true, to: "/settings/sandboxes", replace: true });
  },
});
