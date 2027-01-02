import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { ExternalLink } from "lucide-react";
import { isSameEmail } from "@traycer-clients/shared/auth/same-email";
import type { UserEmailChange } from "@traycer-clients/shared/auth/update-user-email";
import { StepUpChallengeDialog } from "@/components/auth/step-up-challenge-dialog";
import { PROFILE } from "@/components/settings/panels/profile-settings.definitions";
import { SettingsRow } from "@/components/settings/settings-row";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useStepUpPrompt } from "@/hooks/auth/use-step-up-prompt";
import { useAuthRereadUser } from "@/hooks/auth/use-auth-user-query";
import {
  useAuthSendEmailCode,
  useAuthUpdateUserEmail,
} from "@/hooks/auth/use-update-user-email-mutation";
import { useOnceOnReturn } from "@/hooks/use-once-on-return";
import { useAuthService } from "@/lib/host";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import {
  actionErrorFromStepUpError,
  normalizeStepUpCodeInput,
  STEP_UP_CODE_LENGTH,
} from "@/lib/auth/step-up-prompt";
import { isUntoldSaveFailure } from "@/lib/environment/settings-save-follow";
import type { LinkClickEvent } from "@/lib/links/open-link";

const CODE_MISSING = "Enter the 6-digit code.";

/**
 * The account's email, and the form that changes it. Mount it per person: the
 * form holds what one of them typed.
 */
export function ProfileEmail(props: {
  readonly email: string | null;
  readonly onOpenWebsite: (event: LinkClickEvent | null) => void;
}): ReactNode {
  const { email, onOpenWebsite } = props;
  const [editing, setEditing] = useState(false);
  const changeRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  // Another window or the website can have changed it, and nothing tells this
  // one. The confirm names this address, so the form starts on a fresh one.
  const rereadUser = useAuthRereadUser();
  useOnceOnReturn(true, () => void rereadUser());
  // The control that closed the form went with it.
  useEffect(() => {
    if (wasEditing.current && !editing) changeRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const auth = useAuthService();
  // The app confirms who it is with a code to the saved address, so a first
  // address is added on the website. An older shell changes none.
  if (email === null || !auth.canUpdateUserEmail()) {
    return (
      <SettingsRow
        row={PROFILE.definitions.email}
        dataTestId="profile-email"
        control={
          <ProfileEmailValue email={email ?? "No email"}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenWebsite}
            >
              {email === null ? "Add on website" : "Change on website"}
              <ExternalLink aria-hidden />
            </Button>
          </ProfileEmailValue>
        }
      />
    );
  }
  return (
    <SettingsRow
      row={PROFILE.definitions.email}
      dataTestId="profile-email"
      control={
        <ProfileEmailValue email={email}>
          {editing ? null : (
            <Button
              ref={changeRef}
              type="button"
              variant="outline"
              size="sm"
              aria-label="Change email"
              onClick={() => {
                setEditing(true);
                void rereadUser();
              }}
            >
              Change
            </Button>
          )}
        </ProfileEmailValue>
      }
      details={
        editing ? (
          <ProfileEmailForm
            email={email}
            onClose={() => setEditing(false)}
            onOpenWebsite={() => onOpenWebsite(null)}
          />
        ) : null
      }
    />
  );
}

function ProfileEmailValue(props: {
  readonly email: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
      <span className="text-ui-sm wrap-anywhere text-foreground">
        {props.email}
      </span>
      {props.children}
    </div>
  );
}

function ProfileEmailForm(props: {
  readonly email: string;
  readonly onClose: () => void;
  readonly onOpenWebsite: () => void;
}): ReactNode {
  const { email, onClose, onOpenWebsite } = props;
  const addressId = useId();
  const codeId = useId();
  const messageId = useId();
  const addressRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState("");
  // The address the code belongs to. Typing another one asks for a new code.
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const prompt = useStepUpPrompt();
  const submitted = useSubmittedSecretInput<UserEmailChange>(CODE_MISSING);
  const sendCode = useAuthSendEmailCode();
  const update = useAuthUpdateUserEmail(submitted.read, (confirmed) =>
    prompt.ask({ kind: "email-change", email: confirmed }),
  );
  const codeSent = sentTo !== null && isSameEmail(address, sentTo);
  const busy = sendCode.isPending || update.isPending;
  // `busy` follows a press one render later, and a second press can come
  // before. A made change leaves it set: its code is used up.
  const workingRef = useRef(false);

  useEffect(() => {
    (codeSent ? codeRef : addressRef).current?.focus();
  }, [codeSent]);

  const say = (caught: unknown): void => {
    workingRef.current = false;
    // The button that was pressed lost the focus when it was disabled.
    (codeSent ? codeRef : addressRef).current?.focus();
    // A press whose sign-in ended says so only to the account that made it.
    if (!isUntoldSaveFailure(caught)) {
      setError(actionErrorFromStepUpError(caught));
    }
  };

  const send = (): void => {
    if (!address.includes("@")) {
      setError("Enter an email address.");
      return;
    }
    if (isSameEmail(address, email)) {
      setError("That's already your email.");
      return;
    }
    workingRef.current = true;
    setError(null);
    sendCode.mutateAsync(address).then(() => {
      workingRef.current = false;
      setSentTo(address);
      if (!codeSent) {
        setCode("");
        return;
      }
      // The server sends a code that still works again, so what was typed for
      // this address stays. Selected, a new code replaces it.
      codeRef.current?.focus();
      codeRef.current?.select();
    }, say);
  };

  const change = (confirmedAddress: string): void => {
    if (code.length !== STEP_UP_CODE_LENGTH) {
      setError(CODE_MISSING);
      return;
    }
    workingRef.current = true;
    setError(null);
    submitted.set({ email: confirmedAddress, code });
    update.mutateAsync().then(onClose, say);
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (workingRef.current) return;
    if (codeSent) change(sentTo);
    else send();
  };

  return (
    <>
      <form
        noValidate
        aria-label="Change email"
        className="flex max-w-md flex-col gap-4 pt-2"
        onSubmit={handleSubmit}
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor={addressId}>New email</Label>
          <Input
            id={addressId}
            ref={addressRef}
            type="email"
            autoComplete="email"
            value={address}
            readOnly={busy}
            aria-invalid={error !== null && !codeSent}
            aria-describedby={messageId}
            onChange={(event) => {
              setAddress(event.target.value);
              setError(null);
            }}
          />
        </div>
        {codeSent ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor={codeId}>Code</Label>
            <Input
              id={codeId}
              value={code}
              inputMode="numeric"
              ref={codeRef}
              autoComplete="one-time-code"
              maxLength={STEP_UP_CODE_LENGTH}
              readOnly={busy}
              aria-invalid={error !== null}
              aria-describedby={messageId}
              onChange={(event) => {
                setCode(normalizeStepUpCodeInput(event.target.value));
                setError(null);
              }}
            />
          </div>
        ) : null}
        <div id={messageId} className="text-ui-sm empty:hidden">
          {error === null ? null : (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {error === null && codeSent ? (
            <p role="status" className="wrap-anywhere text-muted-foreground">
              We sent a 6-digit code to {sentTo}.
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={busy}>
            {codeSent ? "Change email" : "Send code"}
            {update.isPending || (sendCode.isPending && !codeSent) ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant="orbit"
              />
            ) : null}
          </Button>
          {codeSent ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={send}
            >
              Resend code
              {sendCode.isPending ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant="orbit"
                />
              ) : null}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
        </div>
      </form>
      <StepUpChallengeDialog
        request={prompt.request}
        savedEmail={email}
        mayStopSandboxes={false}
        onVerified={prompt.verified}
        onCancel={prompt.cancel}
        onSignInAgain={() => {
          prompt.leaveForWebsite();
          onOpenWebsite();
        }}
      />
    </>
  );
}
