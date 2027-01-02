import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { isUntoldSaveFailure } from "@/lib/environment/settings-save-follow";
import type { SyntheticEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Mail, RefreshCcw, ShieldCheck } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  useAuthRequestStepUpChallenge,
  useAuthVerifyStepUpChallenge,
} from "@/hooks/auth/use-step-up-challenge-mutations";
import {
  createStepUpCredential,
  type StepUpCredential,
} from "@/lib/auth/step-up-flow";
import {
  confirmedPurpose,
  messageFromError,
  normalizeStepUpCodeInput,
  STEP_UP_CODE_LENGTH,
  type StepUpPromptRequest,
} from "@/lib/auth/step-up-prompt";

function dialogTitle(request: StepUpPromptRequest): string {
  switch (request.purpose.kind) {
    case "global-revoke":
      return "Verify sign out everywhere";
    case "session-revoke":
      return "Verify session sign-out";
    case "email-change":
      return "Confirm it's you";
  }
}

function stopsSandboxesLine(
  request: StepUpPromptRequest,
  mayStopSandboxes: boolean,
): string | null {
  return request.purpose.kind === "global-revoke" && mayStopSandboxes
    ? "This also stops your sandboxes and ends the work running on them."
    : null;
}

function sentCodeDescription(
  request: StepUpPromptRequest,
  savedEmail: string,
): string {
  switch (request.purpose.kind) {
    case "global-revoke":
      return "Enter the code sent to your email before signing out every session.";
    case "session-revoke":
      return "Enter the code sent to your email to continue signing out sessions.";
    case "email-change":
      // Two addresses are in play, so it says which one has this code.
      return `Enter the code we sent to ${savedEmail} to change it.`;
  }
}

/** A code is described as sent only once the request for it has succeeded. */
function codeDescription(
  request: StepUpPromptRequest,
  challenge: ChallengeStatus,
  savedEmail: string,
): string {
  switch (challenge) {
    case "sent":
      return sentCodeDescription(request, savedEmail);
    case "sending":
      return "Sending code";
    case "unsent":
      return "Couldn't send a code.";
  }
}

export function StepUpChallengeDialog(props: {
  readonly request: StepUpPromptRequest | null;
  /** Where the code goes. Without one the account signs in again. */
  readonly savedEmail: string | null;
  /** Whether signing out everywhere has a sandbox to stop. */
  readonly mayStopSandboxes: boolean;
  readonly onVerified: (credential: StepUpCredential) => void;
  readonly onCancel: () => void;
  readonly onSignInAgain: () => void;
}) {
  if (props.request === null) {
    return null;
  }
  const alsoStops = stopsSandboxesLine(props.request, props.mayStopSandboxes);
  if (props.savedEmail === null) {
    return (
      <StepUpSignInAgainDialog
        request={props.request}
        alsoStops={alsoStops}
        onCancel={props.onCancel}
        onSignInAgain={props.onSignInAgain}
      />
    );
  }
  return (
    <StepUpChallengeDialogActive
      key={props.request.id}
      request={props.request}
      savedEmail={props.savedEmail}
      alsoStops={alsoStops}
      onVerified={props.onVerified}
      onCancel={props.onCancel}
      onSignInAgain={props.onSignInAgain}
    />
  );
}

function StepUpSignInAgainDialog(props: {
  readonly request: StepUpPromptRequest;
  readonly alsoStops: string | null;
  readonly onCancel: () => void;
  readonly onSignInAgain: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          props.onCancel();
        }
      }}
    >
      <DialogContent
        className="w-[min(92vw,26rem)] sm:max-w-md"
        {...(props.alsoStops === null ? { "aria-describedby": undefined } : {})}
      >
        <DialogHeader>
          <DialogTitle>{dialogTitle(props.request)}</DialogTitle>
          {props.alsoStops === null ? null : (
            <DialogDescription>{props.alsoStops}</DialogDescription>
          )}
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onCancel}
          >
            Cancel
          </Button>
          <Button type="button" size="sm" onClick={props.onSignInAgain}>
            Sign in again
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Where the emailed code stands. `sending` is the dialog's own record of the
 * challenge request in flight, not `requestChallenge.isPending`: the first
 * send fires from a mount effect, and under StrictMode (every dev build) that
 * effect's setup -> cleanup -> setup unsubscribes the mutation's observer in
 * between. TanStack then detaches the observer from the request already in
 * flight and never re-attaches it, so its `isPending` stays true for good -
 * which held `busy` on, disabled every button and never left "Sending code".
 */
type ChallengeStatus = "sending" | "sent" | "unsent";

function StepUpChallengeDialogActive(props: {
  readonly request: StepUpPromptRequest;
  readonly savedEmail: string;
  readonly alsoStops: string | null;
  readonly onVerified: (credential: StepUpCredential) => void;
  readonly onCancel: () => void;
  readonly onSignInAgain: () => void;
}) {
  const { purpose } = props.request;
  const requestChallenge = useAuthRequestStepUpChallenge();
  const [code, setCode] = useState("");
  const submittedCode = useSubmittedSecretInput<string>(
    "Verification code input is unavailable.",
  );
  const verifyChallenge = useAuthVerifyStepUpChallenge(
    submittedCode.read,
    submittedCode.clear,
  );
  const [challenge, setChallenge] = useState<ChallengeStatus>("sending");
  const [error, setError] = useState<string | null>(null);
  const challengeSent = challenge === "sent";
  // Verify only ever starts from a submit, long after the mount pass, so its
  // observer stays attached and its `isPending` is sound.
  const busy = challenge === "sending" || verifyChallenge.isPending;
  const requestChallengeMutateAsync = requestChallenge.mutateAsync;
  const mountedRef = useRef(true);
  const autoSentRef = useRef(false);
  const sendAttemptRef = useRef(0);
  // `busy` follows a press one render later, and a second press can come
  // before. Opens again only after a failure: an accepted code is used up.
  const verifyingRef = useRef(false);
  const description = codeDescription(
    props.request,
    challenge,
    props.savedEmail,
  );

  // Set on every effect RUN, not only at declaration: StrictMode's cleanup
  // between its two setups would otherwise leave this false for the life of
  // the dialog - no sent code would ever be applied, and a verified one would
  // never reach `onVerified`.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // One send's answer, applied only while it is still the latest send and the
  // dialog is still open. The outcome travels on `mutateAsync`'s promise,
  // which settles whatever the observer is doing, and every rejection is
  // consumed here - the dialog says it inline, nothing toasts.
  const sendChallenge = useCallback((): void => {
    sendAttemptRef.current += 1;
    const attempt = sendAttemptRef.current;
    const current = (): boolean =>
      attempt === sendAttemptRef.current && mountedRef.current;
    void requestChallengeMutateAsync(confirmedPurpose(purpose)).then(
      () => {
        if (current()) setChallenge("sent");
      },
      (caught: unknown) => {
        if (!current()) return;
        setChallenge("unsent");
        // A press whose sign-in ended says so only to the account that made it.
        if (!isUntoldSaveFailure(caught)) setError(messageFromError(caught));
      },
    );
  }, [purpose, requestChallengeMutateAsync]);

  useEffect(() => {
    // Guard the REQUEST: StrictMode runs this effect setup -> cleanup ->
    // setup on mount, and without the latch the second setup would send a
    // second verification email for one prompt. A ref rather than state
    // because the second setup must read it synchronously, before any
    // re-render. No per-setup `active` flag: the cleanup between the two
    // setups would clear it for the one request that is actually in flight.
    // The parent keys this component on `request.id`, so a genuinely new
    // prompt gets a fresh instance and a fresh ref; explicit re-sends go
    // through `handleResend`.
    if (autoSentRef.current) return;
    autoSentRef.current = true;
    sendChallenge();
  }, [sendChallenge]);

  const handleResend = (): void => {
    setError(null);
    setChallenge("sending");
    sendChallenge();
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (verifyingRef.current) return;
    const normalized = normalizeStepUpCodeInput(code);
    if (!challengeSent || normalized.length !== STEP_UP_CODE_LENGTH) {
      setError("Enter the 6-digit verification code.");
      return;
    }
    verifyingRef.current = true;
    setError(null);
    submittedCode.set(normalized);
    void verifyChallenge
      .mutateAsync()
      .then((response) => {
        if (mountedRef.current) {
          props.onVerified(createStepUpCredential(response, Date.now()));
        }
      })
      .catch((caught: unknown) => {
        verifyingRef.current = false;
        if (!isUntoldSaveFailure(caught)) setError(messageFromError(caught));
      });
  };

  return (
    <Dialog
      open
      onOpenChange={
        busy
          ? undefined
          : (nextOpen) => {
              if (!nextOpen) {
                props.onCancel();
              }
            }
      }
    >
      <DialogContent
        showCloseButton={!busy}
        className="w-[min(92vw,26rem)] sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{dialogTitle(props.request)}</DialogTitle>
          <DialogDescription>
            {description}
            {props.alsoStops === null ? null : (
              <span className="block">{props.alsoStops}</span>
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-2">
            <label
              htmlFor="step-up-code"
              className="text-ui-xs font-medium text-muted-foreground"
            >
              Email code
            </label>
            <div className="flex items-center gap-2">
              <Mail className="size-4 shrink-0 text-muted-foreground" />
              <Input
                id="step-up-code"
                value={code}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={STEP_UP_CODE_LENGTH}
                disabled={!challengeSent || busy}
                aria-invalid={error !== null}
                onChange={(event) => {
                  setCode(normalizeStepUpCodeInput(event.currentTarget.value));
                }}
              />
            </div>
            {/* One status element from sending to sent, so the change is
                announced. Empty only beside an error, which speaks for itself. */}
            <div
              role="status"
              className="flex items-center gap-2 text-ui-xs text-muted-foreground empty:hidden"
            >
              {challenge === "sending" ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant="orbit"
                />
              ) : null}
              {challengeSent && error === null
                ? "Check your email for the verification code."
                : null}
            </div>
            {error === null ? null : (
              <p className="text-ui-xs text-destructive" role="alert">
                {error}
              </p>
            )}
            {/* People change their email mostly because they lost the old one,
                and that is where this code goes. */}
            {props.request.purpose.kind === "email-change" ? (
              <p className="text-ui-xs text-muted-foreground">
                Can&apos;t open that inbox?{" "}
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  disabled={busy}
                  onClick={props.onSignInAgain}
                >
                  Change it on the website
                </Button>
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={props.onCancel}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={handleResend}
            >
              <RefreshCcw className="size-3.5" />
              Resend code
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={
                !challengeSent || code.length !== STEP_UP_CODE_LENGTH || busy
              }
            >
              <ShieldCheck className="size-3.5" />
              Verify
              {verifyChallenge.isPending ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant="orbit"
                />
              ) : null}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
