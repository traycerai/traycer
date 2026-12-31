import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { BrowserKeyUnavailableError } from "@traycer-clients/shared/auth/web-session/browser-key";
import { signInAddress } from "@traycer-clients/shared/auth/web-session/sign-in-address";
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
import { composerClipboardPlainText } from "@/lib/composer/composer-clipboard";
import { useOpenLinkWithPending } from "@/lib/links/open-link";
import {
  discardLeavingDrafts,
  readLeavingDrafts,
} from "@/lib/persist/draft-owner";
import {
  holdUnsavedNotice,
  onUnsavedDraftsChange,
  retryUnsavedDrafts,
} from "@/lib/persist/phone-draft-commits";
import type { UnsavedBox } from "@/lib/persist/phone-draft-journal";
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

/** A save that takes no longer than this is not worth a word. */
const SAVE_IS_SLOW_MS = 1_000;
/** A sign-in made in another tab opens the app here well before this. */
const SIGN_IN_IS_SLOW_MS = 5_000;

/**
 * The launch's own mark, so a signed-out launch shows one screen, not two. The
 * page waits here for text that is not saved, and says so to the person who
 * typed it while nobody else is signed in.
 */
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
  useEffect(() => holdUnsavedNotice(), []);
  const drafts = useSyncExternalStore(onUnsavedDraftsChange, readLeavingDrafts);
  const nobodyIsIn = useSyncExternalStore(subscribeWebSession, slotIsEmpty);
  if (!nobodyIsIn) {
    return (
      <AfterAWait key="sign-in" ms={SIGN_IN_IS_SLOW_MS}>
        <WaitingForTraycer />
      </AfterAWait>
    );
  }
  if (drafts.state === "refused") {
    return <UnsavedText refused boxes={drafts.boxes} />;
  }
  if (drafts.state === "saving") {
    return (
      <AfterAWait key="save" ms={SAVE_IS_SLOW_MS}>
        <UnsavedText refused={false} boxes={drafts.boxes} />
      </AfterAWait>
    );
  }
  if (drafts.othersUnsaved) {
    return (
      <AfterAWait key="others" ms={SAVE_IS_SLOW_MS}>
        <OthersUnsavedText />
      </AfterAWait>
    );
  }
  return <HostBootSurface testId="hosted-sign-in-leaving" />;
}

/** The launch mark, and `children` once that has been up for `ms`. */
function AfterAWait(props: {
  readonly ms: number;
  readonly children: ReactNode;
}): ReactNode {
  const { ms, children } = props;
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setWaited(true);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [ms]);
  return waited ? (
    children
  ) : (
    <HostBootSurface testId="hosted-sign-in-leaving" />
  );
}

function slotIsEmpty(): boolean {
  try {
    return readWebSessionRecord().session === null;
  } catch {
    // What the slot holds cannot be told: the wait says why.
    return false;
  }
}

function UnsavedText(props: {
  readonly refused: boolean;
  readonly boxes: readonly UnsavedBox[];
}): ReactNode {
  const { refused, boxes } = props;
  return (
    <div className="flex w-full max-w-md flex-col gap-4">
      <div role="status" className="flex flex-col gap-1 text-center">
        <p className="text-ui-sm font-medium text-balance">
          {refused
            ? "Your unsent text isn't saved."
            : "Your unsent text is still being saved."}
        </p>
        <p className="text-ui-sm text-balance text-muted-foreground">
          If you leave without saving, it is gone.
        </p>
      </div>
      <ul className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto">
        {boxes.map(({ id, content, annotations }) => (
          <li
            key={id}
            className="rounded-md border border-border p-3 text-ui-sm wrap-anywhere whitespace-pre-wrap select-text"
          >
            {content === null ? null : composerClipboardPlainText(content)}
            {annotations > 0 ? (
              <p className="text-muted-foreground">
                {annotations === 1
                  ? "1 annotation"
                  : `${String(annotations)} annotations`}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap justify-center gap-2">
        {refused ? (
          <Button type="button" onClick={retryUnsavedDrafts}>
            Retry
          </Button>
        ) : null}
        <Button type="button" variant="outline" onClick={discardLeavingDrafts}>
          Leave without saving
        </Button>
      </div>
    </div>
  );
}

/** Says nothing of what it is, and cannot drop it: it is somebody else's. */
function OthersUnsavedText(): ReactNode {
  const { openLink, isPending } = useOpenLinkWithPending();
  return (
    <div className="flex w-full max-w-md flex-col items-center gap-4 text-center">
      <p role="status" className="text-ui-sm text-balance">
        A draft from another account isn&apos;t saved. It is lost if you close
        this tab.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" onClick={retryUnsavedDrafts}>
          Retry
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={() => {
            void openLink(
              new URL(signInAddress(window.location), window.location.href)
                .href,
              "auth",
              null,
            );
          }}
        >
          Sign in in a new tab
        </Button>
      </div>
    </div>
  );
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
