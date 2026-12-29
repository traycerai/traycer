import { createFileRoute, Navigate, redirect } from "@tanstack/react-router";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";

export const Route = createFileRoute("/onboarding")({
  beforeLoad: ({ context }) => {
    if (
      context.getAuthSnapshot().status !== "signed-in" ||
      useOnboardingStore.getState().completedAt !== null
    ) {
      redirect({ to: "/", replace: true, throw: true });
    }
  },
  // The root draws the setup over every route. This is what is under it.
  component: () => <Navigate to="/" replace />,
});
