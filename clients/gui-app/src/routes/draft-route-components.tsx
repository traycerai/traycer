import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { usePendingLandingDraftRoute } from "@/lib/drafts/use-pending-landing-draft-route";
import { RootLandingPage } from "@/components/layout/root-landing-page";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";

export function DraftRoute() {
  const status = useAuthStore((state) => state.status);
  const pendingRoute = usePendingLandingDraftRoute();
  if (!admitsLocalPlane(status)) return <RootLandingPage />;
  if (pendingRoute === null) return null;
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
