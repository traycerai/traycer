import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { BrowserKeyUnavailableError } from "@traycer-clients/shared/auth/web-session/browser-key";
import { SlotTooNewError } from "@traycer-clients/shared/auth/web-session/record";
import {
  readWebSessionRecord,
  subscribeWebSession,
} from "@traycer-clients/shared/auth/web-session/slot";
import { HostBootSurface } from "@/components/host/host-boot-surface";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useAuthSignInMutation } from "@/hooks/auth/use-auth-sign-in-mutation";
import { goToSignIn } from "@/lib/auth/hosted-sign-in";
import { useAuthService } from "@/lib/host";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * What a person who is not signed in sees at any address of the website: the
 * way to the sign-in page, or, when nothing says the sign-in is gone, a wait on
 * the same address.
 */
export function HostedSignInGate(): ReactNode {
  const signedOut = useAuthStore(
    (state) =>
      state.signedOutCause === "no-credentials" ||
      state.signedOutCause === "retired",
  );
  return (
    <main className="flex min-h-full flex-col items-center justify-center bg-background pt-[max(1.5rem,var(--safe-area-inset-top))] pr-[max(1.5rem,var(--safe-area-inset-right))] pb-[max(1.5rem,var(--safe-area-inset-bottom))] pl-[max(1.5rem,var(--safe-area-inset-left))] text-foreground">
      {signedOut ? <GoingToSignIn /> : <WaitingForTraycer />}
    </main>
  );
}

/** The launch's own mark, so a signed-out launch shows one screen, not two. */
function GoingToSignIn(): ReactNode {
  const { tokenStore } = useRunnerHost();
  useEffect(() => {
    const go = (): void => {
      // An unreadable store keeps the person here. The auth service reads it
      // too, and its verdict changes what this screen shows.
      goToSignIn(tokenStore).catch(() => undefined);
    };
    go();
    // A sign-in from another tab can keep the page here and then be refused.
    const subscription = tokenStore.subscribe(go);
    return () => {
      subscription.dispose();
    };
  }, [tokenStore]);
  return <HostBootSurface testId="hosted-sign-in-leaving" />;
}

function WaitingForTraycer(): ReactNode {
  const auth = useAuthService();
  const loss = useAuthStore((state) => state.cloudVerdictLoss);
  const signIn = useAuthSignInMutation();
  const deadEnd = useSyncExternalStore(subscribeWebSession, deadEndMessage);
  if (deadEnd !== null) {
    return (
      <p role="status" className="text-center text-ui-sm text-balance">
        {deadEnd}
      </p>
    );
  }
  const signInAdvice =
    loss === "account-unavailable"
      ? "This account is unavailable. Sign in with another account."
      : "Sign in again to continue.";
  return (
    <div className="flex flex-col items-center gap-4 text-center">
      <p role="status" className="text-ui-sm text-balance">
        {loss === "unreachable"
          ? "Can't reach Traycer. Trying again."
          : signInAdvice}
      </p>
      {loss === "unreachable" ? (
        <Button
          type="button"
          disabled={signIn.isPending}
          onClick={() => auth.retrySessionRecovery("manual")}
        >
          Try again
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        disabled={signIn.isPending}
        onClick={() => {
          if (
            window.confirm(
              "Sign in again? This signs you out of Traycer in this browser and clears your open tabs and reading positions.",
            )
          )
            signIn.mutate();
        }}
      >
        Sign in again
        {signIn.isPending ? (
          <AgentSpinningDots
            variant="dots"
            className="ml-1.5"
            testId="hosted-sign-in-spinner"
          />
        ) : null}
      </Button>
    </div>
  );
}

/**
 * Why neither waiting nor signing in again can help, or `null`: the browser
 * blocks this site's storage, or a newer build wrote a sign-in that this one
 * can neither use nor remove.
 */
function deadEndMessage(): string | null {
  try {
    readWebSessionRecord();
    return null;
  } catch (error) {
    if (error instanceof SlotTooNewError) {
      return "Traycer was updated. Close this tab and open it again.";
    }
    if (error instanceof DOMException && error.name === "SecurityError") {
      return new BrowserKeyUnavailableError(error).message;
    }
    return null;
  }
}
