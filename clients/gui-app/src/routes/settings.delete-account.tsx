import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Legacy redirect: deleting the account is the end of Profile and sign-in. A
 * remembered path or a deep link lands on that page.
 */
export const Route = createFileRoute("/settings/delete-account")({
  beforeLoad: () => {
    redirect({ throw: true, to: "/settings/profile", replace: true });
  },
});
