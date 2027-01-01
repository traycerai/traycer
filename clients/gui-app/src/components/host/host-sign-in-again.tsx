import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useAuthSignInMutation } from "@/hooks/auth/use-auth-sign-in-mutation";
import { retryComputerSignIn } from "@/stores/host/host-door-state-store";

export function HostSignInAgainButton({
  computerId,
}: {
  computerId?: string | null;
}) {
  const signIn = useAuthSignInMutation();
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      disabled={signIn.isPending}
      onClick={() => {
        if (computerId) retryComputerSignIn(computerId);
        signIn.mutate();
      }}
    >
      {signIn.isPending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      Sign in again
    </Button>
  );
}

export function DocumentSignInRequired() {
  return (
    <div
      role="status"
      className="flex flex-col items-start gap-2 p-4 text-muted-foreground"
    >
      <p>Sign in again to open this document.</p>
      <HostSignInAgainButton />
    </div>
  );
}
