import { useRouterState } from "@tanstack/react-router";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { draftPathname } from "@/lib/routes";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { RootLandingPage } from "@/components/layout/root-landing-page";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";

export function DraftRoute() {
  const status = useAuthStore((state) => state.status);
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const pendingId = useLandingDraftStore(
    (state) => state.pendingLandingDraftId,
  );
  if (!admitsLocalPlane(status)) return <RootLandingPage />;
  if (pendingId === null || pathname !== draftPathname(pendingId)) return null;
  return (
    <div className="bg-background absolute inset-0 z-10 grid place-items-center">
      <div
        role="status"
        className="text-muted-foreground flex items-center gap-2 text-sm"
      >
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
        Opening draft…
      </div>
    </div>
  );
}
