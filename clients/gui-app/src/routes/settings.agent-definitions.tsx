import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Legacy redirect: agent definitions are no longer carried. A remembered
 * path or a deep link lands on the Agents page.
 */
export const Route = createFileRoute("/settings/agent-definitions")({
  beforeLoad: () => {
    redirect({ throw: true, to: "/settings/agents", replace: true });
  },
});
