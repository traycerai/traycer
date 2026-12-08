import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { useProvidersLoginOwnership } from "@/hooks/providers/use-providers-login-ownership";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle } from "lucide-react";
import {
  PROVIDERS_LISTED_SIGN_IN_START_MINOR,
  type AntigravityLoginMethod,
  type ProviderCliState,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { useProvidersStartLogin } from "@/hooks/providers/use-providers-start-login-mutation";
import { useHostScopedProvidersAwaitLogin } from "@/hooks/providers/use-providers-await-login-mutation";
import { useProvidersCancelLogin } from "@/hooks/providers/use-providers-cancel-login-mutation";
import { useProvidersEnsurePack } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import { useProvidersSubmitLoginCode } from "@/hooks/providers/use-providers-submit-login-code-mutation";
import { useProvidersTouchLogin } from "@/hooks/providers/use-providers-touch-login-mutation";
import { useOpenLink } from "@/lib/links/open-link";
import { redactEmail } from "@/lib/providers/redact-email";
import {
  ProviderLoginRefusalAction,
  ProviderLoginRefusalMessage,
} from "@/components/providers/provider-login-refusal";
import { providerHostBlock } from "@/components/providers/provider-signin-availability";
import { providerLoginRetryLabel } from "@/lib/providers/provider-login-retry-label";
import {
  AddProfileIdentityStep,
  AddProfileWaitingStep,
  DuplicateAccountNotice,
  SignInCard,
} from "./add-provider-profile-dialog";
import { AntigravitySignInMethodStepSection } from "./antigravity-sign-in-method-chooser";
import {
  antigravityMethodForStartRequest,
  initialAntigravitySignInMethodFromProfile,
  supportsAntigravitySignInMethodChooser,
} from "./antigravity-sign-in-method-model";
import { PROVIDER_STATE_UNREADABLE_COPY } from "@/lib/providers/provider-settings-unreadable-error";
import {
  useProviderProfileOutcomeLoginFlow,
  providerProfileLoginProgress,
  resultWithoutRow,
  type ProviderProfileLoginFlow,
} from "./use-provider-profile-login-flow";
import { CredentialRefusalNote } from "@/components/providers/credential-refusal-note";
import { profileSignInReconnects } from "@/components/providers/provider-profile-model";
import type { CachedProviderProfilesReader } from "@/hooks/providers/use-cached-providers-list";
import { useHostCredentialRefusal } from "@/hooks/host/use-host-credential-refusal";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import {
  ADD_AS_NEW_PROFILE_TEXT,
  differentAccountText,
  profileNotChangedText,
  SIGN_IN_UNPROVEN_TEXT,
} from "@/components/providers/profile-sync-copy";

function noop(): void {}

interface ProviderProfileReauthPanelProps {
  readonly state: ProviderCliState;
  readonly profile: ProviderProfile;
  readonly recordEnvironmentId?: string | null;
  readonly isLocalHost: boolean;
  /** Settles a reconnect of the SAME account without the acknowledgment card.
   *  The profile is already authenticated and persisted by the time the flow
   *  reaches `identity` - the card only asks the user to confirm something
   *  that already happened - so a caller whose surface exists purely for the
   *  sign-in (the edit dialog opened *to* sign this profile in) passes a
   *  handler here and closes itself, rather than handing back a form whose
   *  only exit is Cancel.
   *
   *  `null` keeps the card, and is right for a caller with unfinished
   *  business of its own - the "Switch account" entry, whose name/color edits
   *  stay uncommitted until "Save changes". A CHANGED account keeps the card
   *  either way: its amber notice is the only thing that tells the user the
   *  profile was rebound to a different account. */
  readonly onSameAccountReconnected:
    | ((profile: ProviderProfile) => void)
    | null;
  readonly onCancel: () => void;
  readonly onDone: () => void;
  readonly signInOutcomes: ReauthSignInOutcomes | null;
}

export interface ReauthSignInOutcomes {
  readonly reader: CachedProviderProfilesReader;
  readonly onAddAsNewProfile: (
    reason: "account-mismatch" | "account-unproven",
  ) => void;
  readonly onSettledChange: (settled: boolean) => void;
}

export function ProviderProfileReauthPanel({
  state,
  profile,
  recordEnvironmentId,
  isLocalHost,
  onSameAccountReconnected,
  onCancel,
  onDone,
  signInOutcomes,
}: ProviderProfileReauthPanelProps): ReactNode {
  const openLink = useOpenLink();
  // The floor under every way in (Sign in, Switch account, a deep link's
  // auto-reauth): on a sandbox no sign-in starts, not even the automatic one
  // this panel runs on mount.
  const credentialRefusal = useHostCredentialRefusal(null);
  const signInHostId = useAddressableHostId();
  const startLogin = useProvidersStartLogin();
  const awaitLogin = useHostScopedProvidersAwaitLogin();
  const cancelLogin = useProvidersCancelLogin();
  const submittedLoginCode = useSubmittedSecretInput<string>(
    "Provider login code input is unavailable.",
  );
  const submitLoginCode = useProvidersSubmitLoginCode(
    submittedLoginCode.read,
    submittedLoginCode.clear,
  );
  const touchLogin = useProvidersTouchLogin();
  const ensurePack = useProvidersEnsurePack();
  // The `profile` prop is LIVE, and it turns over mid-flow:
  // `providers.awaitLogin`'s hook-level `onSuccess` commits the fresh row into
  // the `providers.list` cache, and query-core awaits that before the flow's
  // own per-call `onSuccess` settles the step. So by the first render of the
  // settled step this prop already describes whoever just signed in - it can
  // be neither the "before" side of the changed-account comparison (which
  // would then compare the new account against itself and always call it
  // unchanged) nor the basis for "are we signing this profile in, or switching
  // its account" (which would flip its own copy the instant it succeeded).
  // Freeze the row as it was on entry; it is the only record of who this
  // profile was when the user started, and everything below wants exactly it.
  const [{ profile: entryProfile, environmentId }] = useState(() => ({
    profile,
    environmentId: recordEnvironmentId ?? null,
  }));
  const supportsLoginOwnership = useProvidersLoginOwnership();
  const loginVersion = readHostMethodSchemaVersion(
    signInHostId,
    "providers.startLogin",
  );
  const antigravityChooserSupported = supportsAntigravitySignInMethodChooser({
    providerId: state.providerId,
    antigravityCli: state.antigravityCli,
    credentialRefusal,
    loginVersion,
    isManagedProfile: entryProfile.kind === "managed",
    isEnvironmentTarget: environmentId !== null,
  });
  const [antigravityMethod, setAntigravityMethod] =
    useState<AntigravityLoginMethod>(() =>
      initialAntigravitySignInMethodFromProfile(entryProfile),
    );
  const hostBlock = providerHostBlock(state, "sign-in");
  const profileOutcomes =
    signInOutcomes === null ? null : signInOutcomes.reader;
  const flow = useProviderProfileOutcomeLoginFlow(
    {
      hostBlock,
      supportsLoginOwnership,
      startLoginHostId: signInHostId,
      mode: "reauth",
      providerId: state.providerId,
      existingProfileId: entryProfile.profileId,
      listedEnvironmentId:
        loginVersion?.major === 1 &&
        loginVersion.minor >= PROVIDERS_LISTED_SIGN_IN_START_MINOR
          ? environmentId
          : null,
      loginCapability: state.loginCapability,
      startLogin,
      awaitLogin,
      cancelLogin,
      submitLoginCode,
      setSubmittedLoginCode: submittedLoginCode.set,
      touchLogin,
      ensurePack,
      failureMessages: {
        notStarted: "Sign-in did not start. Try again when ready.",
        notFinished: "Sign-in did not finish. Try again.",
      },
      onFailed: noop,
    },
    profileOutcomes,
  );
  const [emailRevealed, setEmailRevealed] = useState(false);
  const startedRef = useRef(false);
  const handedOffRef = useRef(false);

  const {
    showChooserStart,
    showWaiting,
    showIdentityCard,
    identityChanged,
    handoffProfile,
  } = resolveReauthViewFlags({
    antigravityChooserSupported,
    flowState: flow.state,
    entryProfile,
    onSameAccountReconnected,
  });
  useSettledReport(signInOutcomes, flow.state);

  const start = useCallback((): void => {
    if (credentialRefusal !== null) return;
    flow.start({
      label: null,
      shareSkillsAndPlugins: false,
      antigravityMethod: antigravityMethodForStartRequest({
        chooserSupported: antigravityChooserSupported,
        selectedMethod: antigravityMethod,
      }),
    });
  }, [antigravityChooserSupported, antigravityMethod, credentialRefusal, flow]);

  const cancel = (): void => {
    flow.cancel();
    onCancel();
  };

  const signInAgain = (): void => {
    if (flow.busy) return;
    setEmailRevealed(false);
    start();
  };

  const completed = flow.state.kind === "completed";
  const completedHandledRef = useRef(false);
  useEffect(() => {
    if (!completed || completedHandledRef.current) return;
    completedHandledRef.current = true;
    onDone();
  }, [completed, onDone]);

  useEffect(() => {
    if (
      !shouldAutoStartReauth(
        antigravityChooserSupported,
        startedRef.current,
        credentialRefusal,
      )
    ) {
      return;
    }
    startedRef.current = true;
    start();
  }, [antigravityChooserSupported, credentialRefusal, start]);

  // One-shot on its own ref, not on the dep list: the caller's handler is an
  // inline closure, so deps alone would re-fire this on every render the
  // caller takes to unmount - one duplicate toast apiece. Nothing resets it,
  // because the only route back into `identity` is "Sign in again", which is
  // exactly the correction this should settle (wrong account -> retry -> the
  // original account back = nothing left to ask about).
  //
  // No re-test of the state kind or the handler: `handingOff` is a const alias
  // for `kind === "identity"` plus the null check, and narrows both below.
  useEffect(() => {
    if (handoffProfile === null || onSameAccountReconnected === null) return;
    if (handedOffRef.current) return;
    handedOffRef.current = true;
    onSameAccountReconnected(handoffProfile);
  }, [handoffProfile, onSameAccountReconnected]);

  if (credentialRefusal !== null) {
    return (
      <div className="flex flex-col gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
        <CredentialRefusalNote refusal={credentialRefusal} />
        <div>
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
      <div>
        <div className="text-ui-sm font-medium text-foreground">
          {profileSignInReconnects(entryProfile)
            ? "Signing in"
            : "Switching account"}
        </div>
        <p className="mt-0.5 text-ui-xs text-muted-foreground">
          {profileSignInReconnects(entryProfile)
            ? "Reconnect this profile. Its name and color will not change."
            : "The profile name and color will not change."}
        </p>
      </div>

      <AntigravitySignInMethodStepSection
        supported={antigravityChooserSupported}
        flowKind={flow.state.kind}
        value={antigravityMethod}
        disabled={flow.busy}
        onChange={setAntigravityMethod}
      />
      <AntigravityReauthStartActions
        visible={showChooserStart}
        disabled={flow.busy || hostBlock?.kind === "macos"}
        onSignIn={start}
        onCancel={cancel}
      />

      <ProviderProfileReauthState
        flow={flow}
        providerId={state.providerId}
        loginCapability={state.loginCapability}
        entryProfile={entryProfile}
        showWaiting={showWaiting}
        showIdentity={showIdentityCard}
        identityChanged={identityChanged}
        emailRevealed={emailRevealed}
        setEmailRevealed={setEmailRevealed}
        isLocalHost={isLocalHost}
        onOpenExternalLink={(url) => {
          void openLink(url, "auth", null);
        }}
        onCancel={cancel}
        retryBlocked={hostBlock?.kind === "macos"}
        onRetry={() => {
          if (signInHostId !== null) redialHostForRetry(signInHostId);
          start();
        }}
        onSignInAgain={signInAgain}
        onDone={onDone}
      />
      <ProviderProfileReauthResult
        flow={flow}
        onRetryListRead={() => {
          if (signInHostId !== null) redialHostForRetry(signInHostId);
          flow.retryListRead();
        }}
        onDone={onDone}
      />
      {signInOutcomes === null ? null : (
        <ProviderProfileReauthOutcome
          flowState={flow.state}
          entryProfile={entryProfile}
          onAddAsNewProfile={signInOutcomes.onAddAsNewProfile}
          onDone={onDone}
        />
      )}
    </div>
  );
}

function ProviderProfileReauthOutcome({
  flowState,
  entryProfile,
  onAddAsNewProfile,
  onDone,
}: {
  readonly flowState: ProviderProfileLoginFlow["state"];
  readonly entryProfile: ProviderProfile;
  readonly onAddAsNewProfile: (
    reason: "account-mismatch" | "account-unproven",
  ) => void;
  readonly onDone: () => void;
}): ReactNode {
  if (flowState.kind === "already-signed-in")
    return (
      <div className="flex flex-col gap-3">
        <DuplicateAccountNotice profile={flowState.profile} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onDone}>
            Done
          </Button>
        </div>
      </div>
    );
  if (flowState.kind !== "not-changed") return null;
  const mismatch = flowState.reason === "account-mismatch";
  return (
    <div className="flex flex-col gap-3">
      <div
        role="status"
        className="flex flex-col gap-1 text-ui-sm text-foreground"
      >
        {mismatch ? (
          <p>{differentAccountText(entryProfile.label)}</p>
        ) : (
          <>
            <p>{SIGN_IN_UNPROVEN_TEXT}</p>
            <p>{profileNotChangedText(entryProfile.label)}</p>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {mismatch ? (
          <Button type="button" size="sm" variant="outline" onClick={onDone}>
            Done
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          onClick={() => onAddAsNewProfile(flowState.reason)}
        >
          {mismatch ? "Switch account" : ADD_AS_NEW_PROFILE_TEXT}
        </Button>
      </div>
    </div>
  );
}

/**
 * The host has the sign-in, and the panel has no account row to show for it:
 * the list read failed, the account is not ready yet, or the list records it
 * removed. None of these is cancelled from here.
 */
function ProviderProfileReauthResult({
  flow,
  onRetryListRead,
  onDone,
}: {
  readonly flow: ProviderProfileLoginFlow;
  readonly onRetryListRead: () => void;
  readonly onDone: () => void;
}): ReactNode {
  const sentence =
    flow.state.kind === "list-unread"
      ? PROVIDER_STATE_UNREADABLE_COPY
      : resultWithoutRow(flow.state);
  if (sentence === null) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <p role="status" className="mr-auto min-w-0 text-ui-sm text-foreground">
        {sentence}
      </p>
      {flow.state.kind === "list-unread" ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={flow.listRereadPending}
          onClick={onRetryListRead}
        >
          {flow.listRereadPending ? <MutedAgentSpinner /> : null}
          Retry
        </Button>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={onDone}>
          Done
        </Button>
      )}
    </div>
  );
}

function useSettledReport(
  signInOutcomes: ReauthSignInOutcomes | null,
  flowState: ProviderProfileLoginFlow["state"],
): void {
  const onSettledChange =
    signInOutcomes === null ? null : signInOutcomes.onSettledChange;
  const settled =
    flowState.kind === "completed" ||
    flowState.kind === "already-signed-in" ||
    flowState.kind === "not-changed" ||
    flowState.kind === "list-unread" ||
    flowState.kind === "profile-pending" ||
    flowState.kind === "removed";
  useEffect(() => {
    if (onSettledChange === null) return;
    onSettledChange(settled);
    return () => onSettledChange(false);
  }, [onSettledChange, settled]);
}

function ProviderProfileReauthState({
  flow,
  providerId,
  loginCapability,
  entryProfile,
  showWaiting,
  showIdentity,
  identityChanged,
  emailRevealed,
  setEmailRevealed,
  isLocalHost,
  onOpenExternalLink,
  onCancel,
  onRetry,
  retryBlocked,
  onSignInAgain,
  onDone,
}: {
  readonly flow: ProviderProfileLoginFlow;
  readonly providerId: ProviderCliState["providerId"];
  readonly loginCapability: ProviderCliState["loginCapability"] | null;
  /** The row as it was when the panel mounted - see the freeze at the call
   *  site. The live prop describes the account that just signed in, so it
   *  cannot narrate what this profile "was". */
  readonly entryProfile: ProviderProfile;
  readonly showWaiting: boolean;
  readonly showIdentity: boolean;
  readonly identityChanged: boolean;
  readonly emailRevealed: boolean;
  readonly setEmailRevealed: (value: boolean) => void;
  readonly isLocalHost: boolean;
  readonly onOpenExternalLink: (url: string) => void;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly retryBlocked: boolean;
  readonly onSignInAgain: () => void;
  readonly onDone: () => void;
}): ReactNode {
  return (
    <>
      {showWaiting ? (
        <AddProfileWaitingStep
          {...providerProfileLoginProgress(flow.state)}
          loginCapability={loginCapability}
          isLocalHost={isLocalHost}
          queuePending={flow.startPending}
          startingCopy={flow.startingCopy}
          cancelPending={flow.cancelPending}
          cancelDisabled={flow.commitPending}
          codePaste={flow.codePaste}
          onOpenExternalLink={onOpenExternalLink}
          onCancel={onCancel}
        />
      ) : null}

      {showIdentity && flow.state.kind === "identity" ? (
        <div className="flex flex-col gap-3">
          <AddProfileIdentityStep
            profile={flow.state.profile}
            duplicateLabel={null}
            emailRevealed={emailRevealed}
            setEmailRevealed={setEmailRevealed}
          />
          {identityChanged ? (
            <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-ui-xs text-warning-foreground">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {entryProfile.label} is now signed in as{" "}
                {profileIdentityCopy(flow.state.profile)} (was{" "}
                {profileIdentityCopy(entryProfile)}). Sign in again if this is
                not the intended account.
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      {flow.state.kind === "failed" ? (
        <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-ui-sm text-destructive">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          {flow.state.refusal === null ? (
            <span>{flow.state.message}</span>
          ) : (
            <ProviderLoginRefusalMessage
              providerId={providerId}
              refusal={flow.state.refusal}
            />
          )}
          <ReportIssueAction
            context={createReportIssueContext({
              title: "Provider reauthentication failed",
              message: null,
              code: null,
              source: "Provider reauth",
            })}
            presentation="link"
            className={undefined}
          />
        </div>
      ) : null}

      <ProviderProfileReauthActions
        flow={flow}
        showWaiting={showWaiting}
        showIdentity={showIdentity}
        identityChanged={identityChanged}
        onCancel={onCancel}
        retryBlocked={retryBlocked}
        onRetry={onRetry}
        onSignInAgain={onSignInAgain}
        onDone={onDone}
      />
    </>
  );
}

function ProviderProfileReauthActions({
  flow,
  showWaiting,
  showIdentity,
  identityChanged,
  onCancel,
  onRetry,
  retryBlocked,
  onSignInAgain,
  onDone,
}: {
  readonly flow: ProviderProfileLoginFlow;
  readonly showWaiting: boolean;
  readonly showIdentity: boolean;
  readonly identityChanged: boolean;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly retryBlocked: boolean;
  readonly onSignInAgain: () => void;
  readonly onDone: () => void;
}): ReactNode {
  if (showWaiting) return null;
  // Nothing to act on - the settled-and-handing-off frame, whose card is
  // suppressed above. Without this the row still reserves its gap under an
  // empty footer while the caller unmounts.
  if (!showIdentity && flow.state.kind !== "failed") return null;

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {flow.state.kind === "failed" ? (
        <>
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel sign-in
          </Button>
          <ProviderLoginRefusalAction refusal={flow.state.refusal} />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={flow.busy || retryBlocked}
            onClick={onRetry}
          >
            {flow.busy ? <MutedAgentSpinner /> : null}
            {providerLoginRetryLabel(flow.state.refusal, "Retry")}
          </Button>
        </>
      ) : null}
      {showIdentity && identityChanged ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={flow.busy}
          onClick={onSignInAgain}
        >
          {flow.busy ? <MutedAgentSpinner /> : null}
          Sign in again
        </Button>
      ) : null}
      {showIdentity ? (
        <Button type="button" size="sm" variant="secondary" onClick={onDone}>
          {identityChanged ? "Keep new account" : "Done"}
        </Button>
      ) : null}
    </div>
  );
}

function shouldAutoStartReauth(
  antigravityChooserSupported: boolean,
  alreadyStarted: boolean,
  credentialRefusal: string | null,
): boolean {
  return (
    !antigravityChooserSupported &&
    !alreadyStarted &&
    credentialRefusal === null
  );
}

function resolveReauthViewFlags(input: {
  readonly antigravityChooserSupported: boolean;
  readonly flowState: ProviderProfileLoginFlow["state"];
  readonly entryProfile: ProviderProfile;
  readonly onSameAccountReconnected:
    | ((profile: ProviderProfile) => void)
    | null;
}): {
  readonly showChooserStart: boolean;
  readonly showWaiting: boolean;
  readonly showIdentityCard: boolean;
  readonly identityChanged: boolean;
  readonly handoffProfile: ProviderProfile | null;
} {
  const { flowState } = input;
  const showChooserStart =
    input.antigravityChooserSupported && flowState.kind === "start";
  const showWaiting =
    (!input.antigravityChooserSupported && flowState.kind === "start") ||
    flowState.kind === "starting" ||
    flowState.kind === "waiting";
  const identityProfile =
    flowState.kind === "identity" ? flowState.profile : null;
  const identityChanged =
    identityProfile !== null &&
    !sameProfileIdentity(input.entryProfile, identityProfile);
  const handoffProfile =
    input.onSameAccountReconnected !== null &&
    identityProfile !== null &&
    !identityChanged
      ? identityProfile
      : null;
  return {
    showChooserStart,
    showWaiting,
    showIdentityCard: identityProfile !== null && handoffProfile === null,
    identityChanged,
    handoffProfile,
  };
}

function AntigravityReauthStartActions(props: {
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly onSignIn: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  if (!props.visible) return null;
  return (
    <div className="flex flex-col gap-3">
      <SignInCard disabled={props.disabled} onSignIn={props.onSignIn} />
      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={props.onCancel}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

function sameProfileIdentity(
  previous: ProviderProfile,
  next: ProviderProfile,
): boolean {
  const previousUuid = previous.identity?.accountUuid ?? null;
  const nextUuid = next.identity?.accountUuid ?? null;
  if (previousUuid !== null || nextUuid !== null) {
    return previousUuid === nextUuid;
  }
  return (previous.identity?.email ?? null) === (next.identity?.email ?? null);
}

function profileIdentityCopy(profile: ProviderProfile): string {
  const email = profile.identity?.email ?? null;
  if (email !== null) return redactEmail(email);
  const uuid = profile.identity?.accountUuid ?? null;
  if (uuid !== null) return "another account";
  return "an unknown account";
}
