import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { providerLoginAcceptsCode } from "@/components/providers/provider-login-code-paste";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { useProvidersLoginOwnership } from "@/hooks/providers/use-providers-login-ownership";
import {
  type ProviderCliState,
  type ProviderId,
  type ProviderLoginRefusal,
  type ProvidersAwaitLoginResponse,
} from "@traycer/protocol/host/provider-schemas";
import { ExternalLink, Info } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { OnboardingProviderDiscovery } from "@/components/onboarding/onboarding-provider-discovery";
import { OnboardingProviderGrid } from "@/components/onboarding/onboarding-provider-grid";
import type { ProviderListRow } from "@/components/providers/provider-list";
import { Button } from "@/components/ui/button";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  providerLoginAnswerHeldForNobody,
  providerLoginAnswerStillStarting,
  providerLoginAnswerWantsPackRetry,
  providerLoginNotStartedMessage,
  providerLoginStartCopy,
  startProviderLoginUntilSettled,
  waitForProviderLoginStart,
  type ProviderLoginStartProgress,
  type ProviderStartLoginAnswer,
} from "@/components/providers/provider-login-start";
import {
  providerSignInUnavailableHint,
  providerSupportsTerminalLogin,
  type ProviderSignInGesture,
} from "@/components/providers/provider-signin-availability";
import {
  ProviderLoginRefusalAction,
  ProviderLoginRefusalMessage,
} from "@/components/providers/provider-login-refusal";
import { CodePasteField } from "@/components/settings/panels/code-paste-field";
import { SignInCopyIconButton } from "@/components/settings/panels/sign-in-copy-icon-button";
import type { ProviderProfileLoginFlowCodePaste } from "@/components/settings/panels/use-provider-profile-login-flow";
import {
  openBrowserLabel,
  useAutoOpenLoginUrl,
} from "@/components/settings/panels/use-auto-open-login-url";
import { waitingStepCopy } from "@/components/settings/panels/waiting-step-copy";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useProvidersCancelLogin } from "@/hooks/providers/use-providers-cancel-login-mutation";
import { useProvidersEnsurePack } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import { useProvidersSetEnabled } from "@/hooks/providers/use-providers-set-enabled-mutation";
import { useProvidersStartLogin } from "@/hooks/providers/use-providers-start-login-mutation";
import { useHostScopedProvidersAwaitLogin } from "@/hooks/providers/use-providers-await-login-mutation";
import { useProvidersSubmitLoginCode } from "@/hooks/providers/use-providers-submit-login-code-mutation";
import { useProvidersTouchLogin } from "@/hooks/providers/use-providers-touch-login-mutation";
import { useOpenLink } from "@/lib/links/open-link";
import {
  AMBIENT_AUTH_PENDING_REPOLL_CAP,
  AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS,
  isAmbientAuthVerdictPending,
  isProviderAmbientAuthenticated,
  isProviderAmbientSignedOut,
} from "@/lib/providers/provider-ambient-auth";
import {
  orderProvidersByEnablement,
  type OrderedProvider,
} from "@/lib/provider-ordering";
import { cn } from "@/lib/utils";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import "./onboarding-agents.css";
import { useOptionalHostClient } from "@/lib/host";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { ComputerNeededActions } from "@/components/host/computer-needed-actions";
type InstallState = "detected" | "missing" | "pending";

function installStateFor(state: ProviderCliState | undefined): InstallState {
  if (state === undefined) return "pending";
  if (state.candidates.some((candidate) => candidate.available)) {
    return "detected";
  }
  if (state.candidates.some((candidate) => candidate.versionPending)) {
    return "pending";
  }
  return "missing";
}

function notInstalled(
  providers: ReadonlyArray<ProviderCliState> | undefined,
  providerId: ProviderId,
): boolean {
  const state = providerStateFor(providers, providerId);
  // Traycer's own needs no program. Not known yet is not "not installed".
  return (
    providerId !== "traycer" &&
    state !== undefined &&
    installStateFor(state) === "missing"
  );
}

const INSTALL_LABELS: Record<InstallState, string> = {
  detected: "Installed",
  missing: "Not installed",
  pending: "Detecting…",
};

interface AccountLine {
  readonly text: string;
  readonly tone: "good" | "muted" | "warning";
  readonly title: string | null;
}

const TERMINAL_LOGIN_DISABLED_SUBTEXT =
  "Set up in a terminal the first time you pick it.";

/**
 * Every word a PHONE row's second line can carry, in one table.
 *
 * One table rather than a second `accountLineFor`, because a phone row's line
 * is a different kind of thing: 13pt, one line, no tooltip, no dot, and it
 * shares the line with the discovery counts. The card's own copy is unchanged -
 * it has two lines and a hover affordance to spend on a sentence, and the
 * sentence above is the one this list cannot take (measured: it truncated to
 * "Turn it on now. The first time y…" on a 393pt screen, which is a status the
 * user cannot read and cannot open).
 *
 * The keys are the STATES, not the providers, so the copy review has one place
 * to read and change. Add a state here before you add a branch below.
 */
const PHONE_STATUS = {
  unreachable: "Unavailable",
  missing: "Not installed",
  pending: "Checking…",
  traycerOn: "Ready to use",
  traycerOff: "Included in your plan",
  terminalLoginOff: "Turn on, set up later",
  authenticated: "Signed in",
  configured: "Set up, unverified",
  statusUnavailable: "Couldn’t check status",
  apiKey: "API key added",
  unauthenticated: "Sign in to use",
  unknown: "Status unknown",
} as const;

/**
 * Which of those words this row gets.
 *
 * The ladder is `accountLineFor`'s, in the same order and for the same reasons
 * - including the terminal-login branch sitting ABOVE the auth ladder, which is
 * what stops a disabled terminal-login provider landing on a status whose
 * remedy cannot be performed anywhere on this screen. What differs is only the
 * words, and the two install states the card spells in a separate slot.
 */
function phoneStatusFor(input: {
  readonly state: ProviderCliState | undefined;
  readonly installDetected: boolean;
  readonly installState: InstallState;
  readonly hostUnavailable: boolean;
}): string {
  const { state, installDetected, installState, hostUnavailable } = input;
  if (hostUnavailable) return PHONE_STATUS.unreachable;
  if (state === undefined || !installDetected)
    return installState === "pending"
      ? PHONE_STATUS.pending
      : PHONE_STATUS.missing;
  if (state.providerId === "traycer")
    return state.enabled ? PHONE_STATUS.traycerOn : PHONE_STATUS.traycerOff;
  if (state.authPending) return PHONE_STATUS.pending;
  if (
    !state.enabled &&
    providerSupportsTerminalLogin(state.loginCapability) &&
    !isProviderAmbientAuthenticated(state)
  )
    return PHONE_STATUS.terminalLoginOff;
  const { auth } = state;
  // The shared predicate, not `auth.status` alone: an ambient profile can be
  // authenticated while the top-level status still reads "configured", and
  // that row is signed in, not "Set up, unverified".
  if (isProviderAmbientAuthenticated(state)) return PHONE_STATUS.authenticated;
  if (auth.status === "configured") return PHONE_STATUS.configured;
  if (auth.status === "unavailable") return PHONE_STATUS.statusUnavailable;
  if (state.apiKey.configured) return PHONE_STATUS.apiKey;
  if (auth.status === "unauthenticated") return PHONE_STATUS.unauthenticated;
  return PHONE_STATUS.unknown;
}

const ACCOUNT_UNREAD_REASON =
  "Traycer couldn't read this account. You can check it later in Settings → Providers.";

const ACCOUNT_DOT_CLASS: Readonly<Record<AccountLine["tone"], string>> = {
  good: "bg-success",
  muted: "bg-foreground/30",
  warning: "bg-warning",
};

/** Mirrors `ProviderAuthLine`, restyled for the cinematic copy column. */
function accountLineFor(state: ProviderCliState): AccountLine {
  if (state.providerId === "traycer") {
    return {
      text: state.enabled
        ? "Ready with your Traycer subscription"
        : "Available with your Traycer subscription",
      tone: "good",
      title: null,
    };
  }
  const { auth } = state;
  if (state.authPending) {
    return { text: "Checking account…", tone: "muted", title: null };
  }
  // A terminal-login provider's row carries no sign-in affordance here (see
  // `providerSupportsOnboardingSignIn`), so without this the row's only word about
  // it would be a status whose remedy cannot be performed on this screen. Say
  // what the gesture is instead.
  //
  // REBASED onto the tours/Getting-started redesign (#1974), which removed this
  // function's `!state.enabled` early return - the account line is now purely
  // about the ACCOUNT and a disabled provider falls through to the ladder
  // below. That moved the defect rather than fixing it: a disabled,
  // terminal-login, signed-out row now lands on "Not signed in", which is the
  // same dead status one branch further down. Hence the enabled check survives
  // here, above the ladder, instead of gating the whole function.
  //
  // PROVIDER-AGNOSTIC and deliberately not the word "sign in": this class spans
  // providers whose terminal flow is not an account sign-in at all (Hermes asks
  // for an inference provider and its API key), so promising one would be false
  // for them. Nothing "asks", either - the picker offers a setup card with a
  // button.
  //
  // THREE conditions, and DO NOT unify them with the mount guard's. They answer
  // different questions that merely agree on most rows. The guard asks "can a
  // sign-in be performed on this screen" - no, for the whole class, whatever
  // the account says. This asks "what should THIS user do next", and the answer
  // genuinely differs: an authenticated account gets no setup walkthrough from
  // the picker, because there is nothing left to set up, so the sentence would
  // describe something that will not happen. Collapsing the two because they
  // coincide today is how `--device-auth` came to encode three properties as
  // one string match.
  //
  // Reading the auth verdict is safe HERE and nowhere near the guard: this is
  // display only. The prohibition on `providerSupportsOnboardingSignIn` is about
  // MOUNTING, where a verdict that flips mid-attempt deletes the row and
  // strands the enable.
  if (
    !state.enabled &&
    providerSupportsTerminalLogin(state.loginCapability) &&
    !isProviderAmbientAuthenticated(state)
  ) {
    return {
      text: TERMINAL_LOGIN_DISABLED_SUBTEXT,
      tone: "muted",
      title: null,
    };
  }
  if (auth.status === "authenticated") {
    return {
      text: "Signed in",
      tone: "good",
      title: [auth.label, auth.detail].filter(Boolean).join(" · ") || null,
    };
  }
  if (auth.status === "configured") {
    return {
      text: "Configured, not verified",
      tone: "muted",
      title:
        auth.detail ?? "An account is set up. Traycer can't confirm it works.",
    };
  }
  if (auth.status === "unavailable") {
    return {
      text: "Status check failed",
      tone: "warning",
      title: auth.detail ?? ACCOUNT_UNREAD_REASON,
    };
  }
  if (state.apiKey.configured) {
    return { text: "API key set", tone: "good", title: null };
  }
  if (auth.status === "unauthenticated") {
    return { text: "Not signed in", tone: "muted", title: null };
  }
  return {
    text: "Account status unavailable",
    tone: "muted",
    title: ACCOUNT_UNREAD_REASON,
  };
}

function installLabelFor(
  traycerProvider: boolean,
  hostUnavailable: boolean,
  installState: InstallState,
  enabled: boolean,
): string {
  if (traycerProvider) return "Built in";
  if (hostUnavailable) return "Unavailable";
  // The card is ticked, so "Not installed" alone would read as a mistake.
  if (installState === "missing" && enabled) return "Turned on, not installed";
  return INSTALL_LABELS[installState];
}

function providerStateFor(
  providers: readonly ProviderCliState[] | undefined,
  providerId: ProviderId,
): ProviderCliState | undefined {
  return providers?.find((provider) => provider.providerId === providerId);
}

function enabledForProvider(state: ProviderCliState | undefined): boolean {
  return state?.enabled ?? false;
}

function disablingLastEnabledFor(
  state: ProviderCliState | undefined,
  enabled: boolean,
  enabledProviderCount: number,
): boolean {
  if (state === undefined) return false;
  return enabled && enabledProviderCount <= 1;
}

/**
 * The card's one status line: a dot and a sentence.
 *
 * Install and account used to be two separate slots - a right-aligned install
 * badge plus an account caption - which made every card carry two pieces of
 * grey micro-copy that said the same thing twice for the two states that
 * matter. A card the machine does not have says only that; a card it does have
 * says what the ACCOUNT is, because that is the only thing left to decide.
 */
function providerStatusLine(
  state: ProviderCliState | undefined,
  installDetected: boolean,
  installLabel: string,
  /** Why this card offers no sign-in, or null when it needs no excuse. */
  signInHint: string | null,
): ReactNode {
  const account =
    state !== undefined && installDetected ? accountLineFor(state) : null;
  const text = account?.text ?? installLabel;
  const tone = account?.tone ?? "muted";
  // The sign-in refusal outranks the account detail: it is the reason the
  // card's expected affordance is missing, and the detail is a nicety.
  const detail = signInHint ?? account?.title ?? null;
  // A signed-in card needs no explanation, so its detail stays a tooltip only.
  const reason = tone === "good" ? signInHint : detail;
  return (
    <TooltipWrapper
      label={detail ?? undefined}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="flex min-w-0 items-start gap-2">
        <span
          aria-hidden="true"
          className={cn(
            "mt-[calc((1lh-0.375rem)/2)] size-1.5 shrink-0 rounded-full",
            ACCOUNT_DOT_CLASS[tone],
          )}
        />
        <span
          className={cn(
            "line-clamp-2 min-w-0 text-pretty",
            tone === "good" ? "text-foreground/85" : "text-muted-foreground",
          )}
        >
          {text}
        </span>
        {reason !== null ? (
          <>
            <Info
              aria-hidden="true"
              className="mt-[calc((1lh-0.875rem)/2)] size-3.5 shrink-0 text-muted-foreground"
            />
            {/* The sentence itself stays in the accessible name - a tooltip is
                a pointer affordance, and this is the card's whole explanation. */}
            <span className="sr-only">{reason}</span>
          </>
        ) : null}
      </span>
    </TooltipWrapper>
  );
}

/**
 * Whether this row should mount onboarding's browser Sign in affordance: the CLI
 * is detected on this machine and signs in via headless browser OAuth rather
 * than a terminal PTY or Traycer session.
 *
 * Kept independent of `state.enabled` so default-enabled providers that arrive
 * signed out (such as Antigravity) still offer an immediate Sign in action in
 * onboarding, while disabled rows keep the "Sign in & enable" flow.
 *
 * Read only inputs that are constant across an attempt (`traycer`, `apiKey`,
 * `terminalLogin`, `installDetected`). Attempt-dependent auth state belongs to
 * {@link resolveAttemptAuthPhase} inside `SignInToEnableButton` so a row never
 * unmounts mid-flight while an enable mutation or await still runs.
 */
function providerSupportsOnboardingSignIn(
  state: ProviderCliState,
  installDetected: boolean,
): boolean {
  // Traycer's account IS the host session - there is no sign-in to perform,
  // and it seeds disabled on purpose (its inference bills credits), so the
  // toggle is the whole enable gesture. Without this guard the row would
  // render the sign-in affordance's "Not signed in" fallback, which is
  // exactly backwards for the one provider that is always signed in.
  if (state.providerId === "traycer") return false;
  if (state.apiKey.configured) return false;
  // A terminal-login provider DOES have a sign-in to perform, but not here:
  // it happens in a PTY the host opens, and onboarding has no canvas and no
  // terminal panel to open one into - a deliberate choice, not a gap. So the
  // toggle is the whole enable gesture on this screen, exactly as it is for
  // Traycer above. Without this guard the row would render the sign-in
  // affordance's "Not signed in" fallback: a dead label, tooltip'd with a
  // sentence pointing at a model picker the user has not reached yet, sitting
  // beside a switch that already works.
  //
  // `providerSupportsTerminalLogin` reads `terminalLogin` ALONE, so this is a
  // permanent provider property and safe for a MOUNT decision (see above) -
  // and it is deliberately NOT narrowed to a signed-out account or to a local
  // host. Terminal login has no locality gate (the PTY opens on whichever
  // host the composer runs on), and `authenticatedAwaitingEnable` short-
  // circuits only on a definitive `authenticated`, so a present-but-
  // unvalidated credential resolves `configured`, seeds off, and lands here
  // too.
  if (providerSupportsTerminalLogin(state.loginCapability)) return false;
  return installDetected;
}

/**
 * The two auth phases the row renders from, derived together.
 *
 * ONE flag decides both, rather than each testing the auth state itself, so
 * they cannot stop being exact complements. As independent comparisons they
 * agreed only while both spelled the check the same way, and any change to one
 * would make "did not complete" and "awaiting enable" simultaneously true - a
 * failure message on a button that is in fact about to enable.
 *
 * The account is signed in EITHER because this attempt just signed it in, or
 * because it already was before the user pressed: a provider switched off by
 * hand keeps its account. Both mean the remaining gesture is the ENABLE alone,
 * so both take the same branch. Restarting a login there is not merely
 * wasteful - a CLI that refuses to start one while already signed in answers
 * `started: false`, so the press would render "sign-in did not start" and the
 * button could never complete the action it advertises, leaving no way out but
 * abandoning onboarding.
 *
 * Read HERE and not in `providerSupportsOnboardingSignIn`, deliberately - see that
 * function for why an attempt-dependent input must never reach the MOUNT
 * decision. At this level it changes what a press does; there it would delete
 * the row mid-attempt and strand the enable in a dropped callback.
 *
 * A pure function taking its inputs rather than a block inside the component:
 * it is the component's only non-trivial derivation, and keeping it out of the
 * render body is what holds that body inside the `complexity` budget. Not
 * exported - `react(only-export-components)` reserves this file's exports for
 * components, and the row's own tests already drive every branch through the
 * rendered button.
 */
function isLiveProviderAuthoritativelySignedOut(
  state: ProviderCliState,
): boolean {
  return !state.authPending && isProviderAmbientSignedOut(state);
}

function resolveAttemptAuthPhase(input: {
  readonly state: ProviderCliState;
  /** This attempt's completed `awaitLogin` echo, or null when none settled. */
  readonly awaitState: ProvidersAwaitLoginResponse["state"] | null;
  readonly awaitSuccess: boolean;
  readonly isPending: boolean;
}): {
  readonly authenticatedAwaitingEnable: boolean;
  readonly notAuthenticated: boolean;
  readonly hideAction: boolean;
} {
  const attemptAuthenticated =
    input.awaitSuccess &&
    input.awaitState !== null &&
    isProviderAmbientAuthenticated(input.awaitState);
  const liveAuthenticated = isProviderAmbientAuthenticated(input.state);
  const liveSignedOut = isLiveProviderAuthoritativelySignedOut(input.state);
  const authenticatedAwaitingEnable =
    liveAuthenticated || (attemptAuthenticated && !liveSignedOut);
  return {
    authenticatedAwaitingEnable,
    hideAction: authenticatedAwaitingEnable && !input.isPending,
    // Gated on `!isPending` so a fresh press hides the previous verdict while
    // the new attempt runs: `startLogin.mutate` does not touch `awaitLogin`,
    // so its `data` would otherwise linger across the retry it is no longer
    // about. Also exclude `attemptAuthenticated` so a later settled live
    // sign-out reveals the CTA without flashing a stale failure alert.
    notAuthenticated:
      !input.isPending &&
      input.awaitSuccess &&
      !attemptAuthenticated &&
      !liveAuthenticated,
  };
}

const ONBOARDING_CODE_PASTE_KEEPALIVE_MS = 60_000;
const NOT_STARTED_MESSAGE = "Sign-in did not start. Try again.";

function useOnboardingWaitingCodePaste(args: {
  readonly providerId: ProviderId;
  readonly acceptsCode: boolean;
  readonly loginUrl: string | null;
  readonly userCode: string | null;
}): ProviderProfileLoginFlowCodePaste {
  const { providerId, acceptsCode, loginUrl, userCode } = args;
  const submittedLoginCode = useSubmittedSecretInput<string>(
    "Provider login code input is unavailable.",
  );
  const submitLoginCode = useProvidersSubmitLoginCode(
    submittedLoginCode.read,
    submittedLoginCode.clear,
    undefined,
  );
  const touchLogin = useProvidersTouchLogin(undefined);
  const codePasteEnabled = acceptsCode;
  const touchLoginMutate = touchLogin.mutate;
  const attemptKey = `${loginUrl ?? ""}|${userCode ?? ""}`;
  const [acceptedAttempt, setAcceptedAttempt] = useState<string | null>(null);
  useEffect(() => {
    if (!codePasteEnabled || userCode !== null) return;
    const intervalId = window.setInterval(() => {
      touchLoginMutate({ providerId, profileId: null });
    }, ONBOARDING_CODE_PASTE_KEEPALIVE_MS);
    return () => window.clearInterval(intervalId);
  }, [codePasteEnabled, providerId, touchLoginMutate, userCode]);
  let phase: ProviderProfileLoginFlowCodePaste["phase"] = "idle";
  if (submitLoginCode.isPending) phase = "submitting";
  else if (acceptedAttempt === attemptKey) phase = "verifying";
  return {
    providerId,
    enabled: codePasteEnabled,
    attemptId: 0,
    restartNotice: null,
    phase,
    submitError: submitLoginCode.error,
    submit: (code) => {
      submittedLoginCode.set(code);
      submitLoginCode.mutate(
        { providerId, profileId: null },
        {
          onSuccess: (result) => {
            if (result.outcome === "accepted") {
              setAcceptedAttempt(attemptKey);
            }
          },
        },
      );
    },
    touch: () => {
      touchLoginMutate({ providerId, profileId: null });
    },
  };
}

/**
 * URL, device code, and Claude paste field for onboarding's ambient sign-in.
 * The Sign in & enable button stays mounted (its enable-on-success callback
 * is dropped if this row unmounts), so this is extra affordance, not a
 * replacement for that button.
 */
function OnboardingLoginWaiting(props: {
  readonly providerId: ProviderId;
  readonly loginCapability: ProviderCliState["loginCapability"];
  readonly loginUrl: string | null;
  readonly userCode: string | null;
  readonly isLocalHost: boolean;
  readonly acceptsCode: boolean;
}): ReactNode {
  const {
    providerId,
    loginCapability,
    loginUrl,
    userCode,
    isLocalHost,
    acceptsCode,
  } = props;
  const openLink = useOpenLink();
  const codePaste = useOnboardingWaitingCodePaste({
    providerId,
    acceptsCode,
    loginUrl,
    userCode,
  });
  const { autoOpen, antigravityCode } = useAutoOpenLoginUrl({
    isLocalHost,
    loginCapability,
    loginUrl,
    codePaste,
    onOpen: (url) => {
      void openLink(url, "auth", null);
    },
  });
  const processingCode = codePaste.phase !== "idle";
  const { title, guidance } = waitingStepCopy({
    phase: codePaste.phase,
    antigravityCode,
    queuePending: false,
    startingCopy: null,
    cancelRequested: false,
    deviceCode: userCode !== null,
  });
  return (
    <div className="flex min-w-0 flex-col gap-2" aria-live="polite">
      <div className="text-ui-xs leading-relaxed text-muted-foreground">
        <div className="font-medium text-foreground">{title}</div>
        {guidance !== null ? <p className="mt-0.5">{guidance}</p> : null}
      </div>
      {!processingCode && userCode !== null ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <code className="rounded-md border border-foreground/20 bg-foreground/5 px-2 py-0.5 font-mono text-ui tracking-[0.12em] text-foreground">
            {userCode}
          </code>
          <SignInCopyIconButton
            value={userCode}
            kind="code"
            variant="outline"
          />
        </div>
      ) : null}
      {!processingCode && loginUrl !== null ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              void openLink(loginUrl, "auth", null);
            }}
          >
            <ExternalLink className="size-3.5" />
            {openBrowserLabel(autoOpen)}
          </Button>
          <SignInCopyIconButton
            value={loginUrl}
            kind="link"
            variant="outline"
          />
        </div>
      ) : null}
      {codePaste.enabled && userCode === null ? (
        <CodePasteField
          codePaste={codePaste}
          disabled={false}
          visibleLabel={false}
        />
      ) : null}
    </div>
  );
}

/**
 * Split out so the LOGIN mutations below are instantiated ONLY on a row that
 * actually offers sign-in - the same shape as the sign-in terminal's restart
 * button. It is not a tidiness preference: `useProvidersStartLogin` and
 * `useHostScopedProvidersAwaitLogin` throw outside a `<HostRuntimeProvider>`,
 * and a row that will never start a login should not be the reason a host
 * with no auto-enablement to report needs one.
 *
 * `useHostOptions` used to be in that list and is now read once by
 * `OnboardingDetectedAgents`, which passes locality down. It costs the act
 * nothing: the list already calls `useProvidersList` (so it is inside a host
 * runtime regardless), and the page's own `useHostScopeFor` above it reads the
 * same host options unconditionally for the device pill. What it BUYS is that
 * the refusal sentence and the withheld button come from one call to one
 * helper, which is the drift `providerSignInUnavailableHint` exists to prevent.
 */
function pressSignInToEnable(
  authenticatedAwaitingEnable: boolean,
  providerId: ProviderId,
  onEnable: (providerId: ProviderId) => void,
  onSignIn: (providerId: ProviderId) => void,
): void {
  if (authenticatedAwaitingEnable) {
    onEnable(providerId);
    return;
  }
  onSignIn(providerId);
}

interface OnboardingWaitingLogin {
  readonly url: string | null;
  readonly userCode: string | null;
  readonly acceptsCode: boolean | null | undefined;
  readonly version: SchemaVersion | null;
}

function onboardingWaitingAcceptsCode(
  state: ProviderCliState,
  waitingLogin: OnboardingWaitingLogin | null,
): boolean {
  return providerLoginAcceptsCode(
    state.providerId,
    state.loginCapability,
    waitingLogin?.acceptsCode,
    waitingLogin?.version ?? null,
  );
}

function onboardingStartVersion(
  client: HostClient<HostRpcRegistry> | null,
): SchemaVersion | null {
  return readHostMethodSchemaVersion(
    client?.getActiveHostId() ?? null,
    "providers.startLogin",
  );
}

function showOnboardingWaitingAffordance(
  waitingLogin: {
    readonly url: string | null;
    readonly userCode: string | null;
  } | null,
  acceptsCode: boolean,
): boolean {
  if (waitingLogin === null) return false;
  return (
    waitingLogin.url !== null || waitingLogin.userCode !== null || acceptsCode
  );
}

/**
 * What the host is doing while a press is still being answered, once that
 * takes longer than a moment: the provider's pack is downloading, or its
 * login child is still coming up. The button's spinner alone would sit there
 * for a minute saying nothing.
 */
function SignInToEnableProgress(props: {
  readonly progress: ProviderLoginStartProgress | null;
  readonly providerId: ProviderId;
}): ReactNode {
  if (props.progress === null) return null;
  const copy = providerLoginStartCopy(props.progress, props.providerId);
  if (copy === null) return null;
  return (
    <div
      className="text-ui-xs leading-relaxed text-muted-foreground"
      aria-live="polite"
    >
      <div className="font-medium text-foreground">{copy.title}</div>
      <p className="mt-0.5">{copy.guidance}</p>
    </div>
  );
}

/**
 * Whether the last press ended with the host not starting the sign-in, and
 * what to say about it. `answer` is the latest `providers.startLogin` answer
 * of that press, which is only its LAST one once `progress` is null.
 */
function resolveStartRefusal(
  progress: ProviderLoginStartProgress | null,
  answer: ProviderStartLoginAnswer | null,
  providerId: ProviderId,
): { readonly declined: boolean; readonly declinedMessage: string } {
  if (progress !== null || answer === null || answer.started) {
    return { declined: false, declinedMessage: NOT_STARTED_MESSAGE };
  }
  return {
    declined: true,
    declinedMessage: providerLoginNotStartedMessage(
      answer,
      providerId,
      NOT_STARTED_MESSAGE,
    ),
  };
}

function SignInToEnableAlerts(props: {
  readonly providerId: ProviderId;
  readonly enabled: boolean;
  readonly declined: boolean;
  readonly declinedMessage: string;
  readonly notAuthenticated: boolean;
  /** Why the provider turned the completed sign-in away, when it said. */
  readonly refusal: ProviderLoginRefusal | null;
}): ReactNode {
  return (
    <>
      {props.declined ? (
        <span className="text-ui-xs text-destructive" role="alert">
          {props.declinedMessage}
        </span>
      ) : null}
      {props.notAuthenticated && props.refusal !== null ? (
        <span
          className="flex flex-col items-start gap-1.5 text-ui-xs text-destructive"
          role="alert"
        >
          <ProviderLoginRefusalMessage
            providerId={props.providerId}
            refusal={props.refusal}
          />
          <ProviderLoginRefusalAction refusal={props.refusal} />
        </span>
      ) : null}
      {props.notAuthenticated && props.refusal === null ? (
        <span className="text-ui-xs text-destructive" role="alert">
          {props.enabled
            ? "Sign-in did not complete."
            : "Sign-in did not complete. This provider is still off."}
        </span>
      ) : null}
    </>
  );
}

function onboardingSignInUnavailableHint(
  state: ProviderCliState | undefined,
  installDetected: boolean,
  isLocalHost: boolean,
): string | null {
  if (
    state === undefined ||
    !providerSupportsOnboardingSignIn(state, installDetected) ||
    isProviderAmbientAuthenticated(state)
  ) {
    return null;
  }
  return providerSignInUnavailableHint(
    state,
    isLocalHost,
    state.enabled ? "sign-in" : "sign-in-and-enable",
  );
}

function onboardingSignInButtonPresentation(input: {
  readonly state: ProviderCliState;
  readonly authenticatedAwaitingEnable: boolean;
  readonly isLocalHost: boolean;
  readonly isPending: boolean;
  readonly enablementBlocked: boolean;
}): {
  readonly unavailableHint: string | null;
  readonly disabled: boolean;
  readonly label: string;
} {
  const {
    state,
    authenticatedAwaitingEnable,
    isLocalHost,
    isPending,
    enablementBlocked,
  } = input;
  const gesture: ProviderSignInGesture = state.enabled
    ? "sign-in"
    : "sign-in-and-enable";
  return {
    unavailableHint: authenticatedAwaitingEnable
      ? null
      : providerSignInUnavailableHint(state, isLocalHost, gesture),
    disabled: [isPending, !state.enabled && enablementBlocked].includes(true),
    label: state.enabled ? "Sign in" : "Sign in & enable",
  };
}

function usePendingOnboardingAutoEnable(
  enabled: boolean,
  manualOffSeq: number,
): {
  readonly arm: () => void;
  readonly clear: () => void;
  readonly shouldEnable: () => boolean;
} {
  const latestEnabledRef = useRef(enabled);
  const lastManualOffSeqRef = useRef(manualOffSeq);
  const autoEnableRef = useRef(false);
  useEffect(() => {
    latestEnabledRef.current = enabled;
    // An explicit transition to enabled (from any source) or a deliberate
    // manual Off disarms pending login auto-enablement, while a failed manual
    // On keeps it armed so login completion still finishes Sign in & enable.
    if (enabled || manualOffSeq !== lastManualOffSeqRef.current) {
      autoEnableRef.current = false;
    }
    lastManualOffSeqRef.current = manualOffSeq;
  }, [enabled, manualOffSeq]);
  return {
    arm: () => {
      autoEnableRef.current = !latestEnabledRef.current;
    },
    clear: () => {
      autoEnableRef.current = false;
    },
    shouldEnable: () => autoEnableRef.current && !latestEnabledRef.current,
  };
}

function useRetireAuthenticatedAwaitEcho(input: {
  readonly state: ProviderCliState;
  readonly awaitSuccess: boolean;
  readonly awaitData: ProvidersAwaitLoginResponse | undefined;
  readonly isPending: boolean;
  readonly resetAwaitLogin: () => void;
}): void {
  const { state, awaitSuccess, awaitData, isPending, resetAwaitLogin } = input;
  const awaitState = awaitData?.state ?? null;
  const liveSettledVerdict =
    isProviderAmbientAuthenticated(state) ||
    isLiveProviderAuthoritativelySignedOut(state);
  const echoAuthenticated =
    awaitSuccess &&
    awaitState !== null &&
    isProviderAmbientAuthenticated(awaitState);
  useEffect(() => {
    // Once live provider state has settled on either definitive verdict
    // (authenticated or authoritatively signed out), retire the attempt echo so
    // a later or already-revoked signed-out row never stays hidden behind it,
    // while keeping transient `unknown`/`authPending` states bridged.
    if (!isPending && liveSettledVerdict && echoAuthenticated) {
      resetAwaitLogin();
    }
  }, [isPending, liveSettledVerdict, echoAuthenticated, resetAwaitLogin]);
}

function manualOffSeqFor(
  counts: Readonly<Partial<Record<ProviderId, number>>>,
  providerId: ProviderId,
): number {
  return counts[providerId] ?? 0;
}

function SignInToEnableButton(props: {
  readonly state: ProviderCliState;
  readonly manualOffSeq: number;
  /** True while the parent's `providers.setEnabled` is in flight - see
   *  `isPending` below for why this button has to know. */
  readonly enablementPending: boolean;
  readonly enablementBlocked: boolean;
  /** Locality still matters: auto-open of the returned URL is skipped on a
   *  local host when the child opens a browser itself (Claude, Antigravity).
   *  Passed in rather than read here so the ONE `useHostOptions` call also
   *  feeds the status line's refusal tooltip - see `OnboardingDetectedAgents`. */
  readonly isLocalHost: boolean;
  readonly onEnable: (providerId: ProviderId) => void;
}) {
  const { state, manualOffSeq, enablementPending, isLocalHost, onEnable } =
    props;
  const autoEnable = usePendingOnboardingAutoEnable(
    state.enabled,
    manualOffSeq,
  );
  const supportsLoginOwnership = useProvidersLoginOwnership();
  const loginClient = useOptionalHostClient();
  const startLogin = useProvidersStartLogin(undefined);
  const awaitLogin = useHostScopedProvidersAwaitLogin(undefined);
  const ensurePack = useProvidersEnsurePack(undefined);
  const cancelLogin = useProvidersCancelLogin();
  // One press can be several `providers.startLogin` calls: the host answers
  // `pending` while the provider's pack downloads or its login child is
  // still coming up, and the same question asked again attaches to that work
  // (`startProviderLoginUntilSettled`). Non-null from the press until the
  // answer that ends it, which is what keeps the button pending in the gaps
  // between calls and keeps an answer that is not final from being read as a
  // refusal.
  const [startProgress, setStartProgress] =
    useState<ProviderLoginStartProgress | null>(null);
  // The gap between two re-polls is still this button working, so it counts as
  // pending: neither mutation is in flight during the timeout, and without
  // this the button would re-arm mid-settle and invite a second login child
  // for a sign-in that is about to land.
  const [settling, setSettling] = useState(false);
  const [waitingLogin, setWaitingLogin] =
    useState<OnboardingWaitingLogin | null>(null);
  // Pending re-poll timer, plus the latch that stops one already in flight
  // from scheduling its successor after the act has moved on. Onboarding
  // unmounts this row the moment the user advances, and a `setSettling` or an
  // enable fired into a dead tree is a React warning at best and an
  // enablement the user never sees at worst.
  const repollTimerRef = useRef<number | null>(null);
  const unmountedRef = useRef(false);
  // Ends this row's wait for its login. The wait outlives a host that goes
  // away and comes back, so nothing but this ends it once the row is gone.
  const awaitAbortRef = useRef<AbortController | null>(null);
  // Cleared on every effect RUN, not just at declaration: StrictMode's dev
  // double-invoke is setup -> cleanup -> setup, so a latch only ever set would
  // stay on for the life of a mounted button and make every completion and
  // re-poll return early - the sign-in would complete and never enable, in
  // exactly the builds a developer tests onboarding in. Same reason, and the
  // same shape, as the Settings login flow's own latch.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      awaitAbortRef.current?.abort();
      if (repollTimerRef.current !== null) {
        window.clearTimeout(repollTimerRef.current);
        repollTimerRef.current = null;
      }
    };
  }, []);
  // Pending until the ADVERTISED action is done, which is the enable, not the
  // authentication: `providers.setEnabled` is the parent's mutation, so
  // without its flag this button re-arms in the window between a successful
  // login and the row flipping enabled - long enough for a second press to
  // spawn a redundant login child for a provider that is already being turned
  // on. Only this provider's enable request drives its loading state.
  const isPending =
    startProgress !== null ||
    startLogin.isPending ||
    awaitLogin.isPending ||
    settling ||
    enablementPending;
  useRetireAuthenticatedAwaitEcho({
    state,
    awaitSuccess: awaitLogin.isSuccess,
    awaitData: awaitLogin.data,
    isPending,
    resetAwaitLogin: awaitLogin.reset,
  });
  // The RPC succeeded but the host declined to start the login, so the
  // provider tooling is the limiting factor, not auth - the same outcome
  // Settings names `failureMessages.notStarted`, and the one edge that could
  // otherwise dead-end silently (the mutation's own failures already toast
  // through `toastFromHostError`).
  //
  // Surfaced as an INLINE row error rather than a component-level
  // `toast.error`, which the GUI rules forbid and which would have been the
  // only ad-hoc one in this act. DERIVED from the mutation result rather than
  // held in `useState`: the result already is this state, and `mutate` resets
  // it at the next attempt, so the message clears itself on retry instead of
  // needing an effect to.
  //
  // Only the answer that ENDED the press counts. While the host is still
  // getting there the latest answer is `started: false` as well, and it is
  // the opposite claim.
  const { declined, declinedMessage } = resolveStartRefusal(
    startProgress,
    startLogin.data ?? null,
    state.providerId,
  );
  // The counterpart to `declined`, for a login that STARTED and then did not
  // produce an authenticated account: a cancelled browser login, a settled
  // "not authenticated", or a re-poll budget spent without a verdict. All three
  // used to end the attempt by simply stopping the spinner - the row kept its
  // previous appearance and the button re-armed, so the one thing the user
  // needed to know (this provider is still off) was left to be inferred from a
  // switch that had not moved. On a screen whose button promises "sign in TO
  // ENABLE", the enable silently not happening is the outcome that most needs
  // saying.
  //
  // DERIVED, for the same reason `declined` is: `awaitLogin.data` already holds
  // the last completion, so there is no second copy of this state to keep in
  // step and nothing to reset on the next attempt. Gated on `!isPending` so a
  // fresh press hides the previous verdict while the new attempt runs -
  // `startLogin.mutate` does not touch `awaitLogin`, so its `data` would
  // otherwise linger across the retry it is no longer about.
  //
  // Mutually exclusive with `declined`, but only because `onSignIn` RESETS the
  // await mutation before each attempt. Without that reset the two are not
  // exclusive at all across attempts: `awaitLogin` keeps the previous
  // completion, so an attempt whose `startLogin` came back `started: false`
  // would end pending having never called `awaitLogin`, and the row would
  // render "did not start" and "did not complete" together - the second one
  // describing an attempt the user had already moved on from.
  const { authenticatedAwaitingEnable, notAuthenticated, hideAction } =
    resolveAttemptAuthPhase({
      state,
      awaitSuccess: awaitLogin.isSuccess,
      awaitState: awaitLogin.data?.state ?? null,
      isPending,
    });
  const onSignIn = (providerId: ProviderId): void => {
    // Scope the await result to THIS attempt. `startLogin.mutate` resets its
    // own result and so clears `declined` on its own; `awaitLogin` is a
    // separate mutation that nothing else touches, so its verdict has to be
    // dropped explicitly or it outlives the attempt it belongs to.
    awaitLogin.reset();
    setWaitingLogin(null);
    autoEnable.arm();
    // Start, then await the honest completion edge, then ENABLE.
    //
    // That third step is not a convenience, it is the whole contract: signing
    // in does not enable a provider anywhere in this app, because a sign-in
    // from the re-auth rail is a user fixing something they already chose, not
    // asking for a new row in their picker. Onboarding is the one screen where
    // the two gestures genuinely coincide - the button says "sign in TO
    // ENABLE" - so this screen states the enablement explicitly rather than
    // relying on the host to infer it from a credential appearing.
    // A press that follows a failed install asks for the pack again first;
    // read before the mutation below resets the answer it is read from.
    const retryPackFirst = providerLoginAnswerWantsPackRetry(
      startLogin.data ?? null,
    );
    setStartProgress({ kind: "opening" });
    const holderId = supportsLoginOwnership ? crypto.randomUUID() : null;
    void startProviderLoginUntilSettled({
      // Ambient login, not a managed profile: onboarding has no profile
      // management surface, and the account a first sign-in creates is the
      // provider's own CLI login.
      request: {
        providerId,
        profileId: null,
        createProfile: null,
        holderId,
        target: null,
      },
      startLogin: (request) => startLogin.mutateAsync(request),
      ensurePack: () => ensurePack.mutateAsync({ providerId }),
      retryPackFirst,
      onProgress: (progress) => {
        if (unmountedRef.current) return;
        setStartProgress(progress);
      },
      shouldStop: () => unmountedRef.current,
      wait: waitForProviderLoginStart,
    }).then(
      (result: ProviderStartLoginAnswer) => {
        // A login nothing here will open or wait for is released. Mounted,
        // that is one the host is still bringing up after it said "still
        // starting" too often. After the user moved on from this step
        // (Continue is always enabled) it is also one that started and whose
        // page only this row would have opened.
        const heldForNobody = unmountedRef.current
          ? providerLoginAnswerHeldForNobody(result, state.loginCapability)
          : providerLoginAnswerStillStarting(result);
        if (heldForNobody) {
          cancelLogin.mutate({ providerId, profileId: null, holderId });
        }
        if (unmountedRef.current) return;
        setStartProgress(null);
        if (!result.started) return;
        awaitAbortRef.current?.abort();
        const awaitAbort = new AbortController();
        awaitAbortRef.current = awaitAbort;
        setWaitingLogin({
          url: result.url ?? null,
          userCode: result.userCode ?? null,
          acceptsCode: result.acceptsCode,
          version: onboardingStartVersion(loginClient),
        });
        // Per-attempt budget, scoped to this closure so a later press starts
        // over with a full one - the same shape Settings' login flow gives
        // each attempt.
        let repolls = 0;
        const scheduleRepoll = (): boolean => {
          if (repolls >= AMBIENT_AUTH_PENDING_REPOLL_CAP) return false;
          repolls += 1;
          setSettling(true);
          repollTimerRef.current = window.setTimeout(() => {
            repollTimerRef.current = null;
            if (unmountedRef.current) return;
            awaitOnce();
          }, AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS);
          return true;
        };
        // Only a COMPLETED, authenticated login enables: `state` is null when
        // the host has no settled outcome to report, and a cancelled or
        // failed sign-in must not leave the user with a provider they never
        // got to use.
        //
        // An unsettled ambient verdict is not a failure, though - it is the
        // host's auth probe still running behind a login that may well have
        // succeeded (see `isAmbientAuthVerdictPending`). Deciding on it would
        // make the button's advertised action silently not happen, which is
        // the one outcome a screen called "Sign in & enable" cannot have. So
        // the same bounded re-poll Settings runs applies here, and only a
        // settled - or budget-exhausted - "not authenticated" stops the
        // chain.
        const handleCompletion = (
          completion: ProvidersAwaitLoginResponse,
        ): void => {
          if (unmountedRef.current) return;
          // The verdict is the SHARED ambient one, not the top-level status
          // alone. Those two signals reflect the same login and converge at
          // different times, so reading only the summary is wrong in both
          // directions: an ambient row that authenticates first would burn
          // the whole re-poll budget and leave the provider off, and a stale
          // top-level `authenticated` would enable a provider whose ambient
          // row definitively says `unauthenticated`.
          if (
            completion.state !== null &&
            isProviderAmbientAuthenticated(completion.state)
          ) {
            const shouldEnable = autoEnable.shouldEnable();
            autoEnable.clear();
            setWaitingLogin(null);
            setSettling(false);
            if (shouldEnable) onEnable(providerId);
            return;
          }
          if (
            completion.state !== null &&
            isAmbientAuthVerdictPending(completion.state) &&
            scheduleRepoll()
          ) {
            return;
          }
          setWaitingLogin(null);
          setSettling(false);
        };
        const awaitOnce = (): void => {
          awaitLogin.mutate(
            {
              request: { providerId, profileId: null },
              signal: awaitAbort.signal,
              readsProfileOutcome: false,
            },
            {
              onSuccess: handleCompletion,
              // A failed await ends the attempt, and the mutation's own
              // `onError` has already toasted. A host that went away is not
              // a failure here: the wait is asked again once it is back.
              onError: () => {
                if (unmountedRef.current) return;
                setWaitingLogin(null);
                setSettling(false);
              },
            },
          );
        };
        awaitOnce();
      },
      // The mutation's own `onError` has already toasted the failed call.
      () => {
        if (unmountedRef.current) return;
        setStartProgress(null);
      },
    );
  };
  // One helper answers both "can this start" and "why not", so the button and
  // its tooltip cannot disagree - the drift this helper was extracted to stop.
  //
  // Not asked at all once the account is signed in, because the question is
  // about starting a LOGIN and there is no longer one to start. Asking anyway
  // is not a harmless extra gate: the helper is non-null for a remote host and
  // for any provider with no `oauthArgs`, so its early return would render a
  // flatly false "Not signed in" over an authenticated account AND withhold
  // the enable - which is the only action left, and the one this component
  // exists to perform. It also made the direct-enable branch below
  // structurally unreachable for exactly those combinations.
  //
  // A terminal-login provider used to be the third member of that list and no
  // longer reaches this component at all: `providerSupportsOnboardingSignIn` now
  // refuses to mount it, so the whole class is answered one level up by the
  // row's description rather than by a fallback label here. Nothing is
  // withheld by that - the enable switch is this component's SIBLING and
  // renders unconditionally.
  const { unavailableHint, disabled, label } =
    onboardingSignInButtonPresentation({
      state,
      authenticatedAwaitingEnable,
      isLocalHost,
      isPending,
      enablementBlocked: props.enablementBlocked,
    });
  if (hideAction) return null;
  // Nothing in the footer. The refusal used to be a grey caption on every card
  // whose provider has no headless sign-in - most of them - which made a third
  // line of micro-copy the dominant texture of the board. The reason now rides
  // the status line's info glyph and its accessible name, computed from the
  // same helper in `OnboardingDetectedAgents`.
  if (unavailableHint !== null) return null;
  const acceptsCode = onboardingWaitingAcceptsCode(state, waitingLogin);
  const waitingLoginToShow = showOnboardingWaitingAffordance(
    waitingLogin,
    acceptsCode,
  )
    ? waitingLogin
    : null;
  return (
    <span className="flex min-w-0 flex-col items-stretch gap-2">
      {waitingLoginToShow !== null ? (
        <OnboardingLoginWaiting
          providerId={state.providerId}
          loginCapability={state.loginCapability}
          loginUrl={waitingLoginToShow.url}
          userCode={waitingLoginToShow.userCode}
          acceptsCode={acceptsCode}
          isLocalHost={isLocalHost}
        />
      ) : null}
      <span className="flex min-w-0 flex-col items-stretch gap-1.5">
        <SignInToEnableProgress
          progress={startProgress}
          providerId={state.providerId}
        />
        <SignInToEnableAlerts
          providerId={state.providerId}
          enabled={state.enabled}
          declined={declined}
          declinedMessage={declinedMessage}
          notAuthenticated={notAuthenticated}
          refusal={awaitLogin.data?.refusal ?? null}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          aria-busy={isPending}
          className="w-full disabled:opacity-100"
          onClick={() =>
            pressSignInToEnable(
              authenticatedAwaitingEnable,
              state.providerId,
              onEnable,
              onSignIn,
            )
          }
        >
          {label}
          {/* Unchanged label + inline spinner: starting a login spawns the
                provider CLI host-side, so a press with no feedback invites a
                second one. */}
          {isPending ? <MutedAgentSpinner /> : null}
        </Button>
      </span>
    </span>
  );
}

/**
 * The phone row's one line: the status word, then the discovery counts when
 * this provider reports any. Built for every row on every viewport and
 * rendered only in the phone shape, which costs nothing - an element that is
 * not rendered mounts no query.
 *
 * A component rather than an expression in the row mapper so the mapper keeps
 * one branch fewer; it owns the `state === undefined` case itself.
 */
function ProviderPhoneDescription(props: {
  readonly state: ProviderCliState | undefined;
  readonly installDetected: boolean;
  readonly installState: InstallState;
  readonly hostUnavailable: boolean;
}) {
  const { state, installDetected, installState, hostUnavailable } = props;
  return (
    <>
      {phoneStatusFor({
        state,
        installDetected,
        installState,
        hostUnavailable,
      })}
      {state === undefined ? null : (
        <OnboardingProviderDiscovery
          state={state}
          visible
          presentation="text"
        />
      )}
    </>
  );
}

/**
 * The act's status: what was found, or, while Traycer cloud serves and no
 * computer can read the providers, "Start a sandbox" and "Connect a computer".
 */
function ProviderDiscoveryStatus(props: {
  readonly computerNeeded: boolean;
  readonly anyEnabled: boolean;
  readonly line: string;
}) {
  if (props.computerNeeded) return <ComputerNeededActions placement={null} />;
  return (
    <p
      role="status"
      className="flex min-w-0 items-center gap-2 text-ui-xs tabular-nums text-muted-foreground"
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          props.anyEnabled ? "bg-success" : "bg-foreground/30",
        )}
      />
      <span className="min-w-0 truncate">{props.line}</span>
    </p>
  );
}

/**
 * The agents act's provider panel. Once past sign-in the host's
 * `providers.list` returns real state, so each row shows the CLI, its
 * one-liner, install + account status, and an enable/disable toggle. When no
 * host is reachable (cold desktop boot) the rows degrade to a quiet
 * "Unavailable" instead of erroring.
 */
export function OnboardingDetectedAgents() {
  // The agents act is on-screen and active while mounted, so keep the query
  // both enabled and subscribed to cache updates.
  const providersQuery = useProvidersList({ enabled: true, subscribed: true });
  // The list is read through this surface's host client, the computer its
  // Try again asks to redial.
  const providersHostClient = useOptionalHostClient();
  const servedByCloud = useServedByCloud();
  // Read from the shared host list every picker in the app reads, not
  // Settings' scoped `useHostScope`.
  const { hosts } = useHostOptions();
  const isLocalHost =
    hosts.find((host) => host.isActive)?.isLocalMachine ?? false;
  const providers = providersQuery.data?.providers;
  const setEnabled = useProvidersSetEnabled();
  const [pinnedOrder, setPinnedOrder] =
    useState<ReadonlyArray<OrderedProvider> | null>(null);
  const [manualOffSeqByProvider, setManualOffSeqByProvider] = useState<
    Partial<Record<ProviderId, number>>
  >({});
  // A disabled query (no host bound yet) never leaves `pending` with an idle
  // fetch, and a hard query error leaves no data; surface both honestly as
  // "Unavailable" instead of an eternal "Detecting…".
  const hostUnavailable =
    (providersQuery.isPending && providersQuery.fetchStatus === "idle") ||
    (providersQuery.isError && providers === undefined);
  const enabledProviderCount =
    providers?.filter((provider) => provider.enabled).length ?? 0;

  const orderedProviders =
    pinnedOrder ??
    // What this computer does not have goes last, turned on or not: there is
    // nothing to choose about it here.
    orderProvidersByEnablement((providerId) =>
      enabledForProvider(providerStateFor(providers, providerId)),
    ).toSorted(
      (left, right) =>
        Number(notInstalled(providers, left.providerId)) -
        Number(notInstalled(providers, right.providerId)),
    );
  const handleSetEnabled = (providerId: ProviderId, enabled: boolean): void => {
    if (setEnabled.isPending) return;
    // Keep cards under the pointer after the user starts choosing.
    setPinnedOrder(orderedProviders);
    // No profile management UI yet - this call never renames/removes a profile.
    setEnabled.mutate({
      providerId,
      enabled,
      profileAction: null,
    });
  };
  const handleManualToggle = (
    providerId: ProviderId,
    enabled: boolean,
  ): void => {
    if (setEnabled.isPending) return;
    if (!enabled) {
      setManualOffSeqByProvider((prev) => ({
        ...prev,
        [providerId]: manualOffSeqFor(prev, providerId) + 1,
      }));
    }
    handleSetEnabled(providerId, enabled);
  };
  // Enabled providers first. The host's one-time seeding enables only the
  // accounts the user actually has, so without this the two or three rows that
  // matter sit scattered among a dozen-plus they have never used.
  const rows = orderedProviders.map(({ providerId }): ProviderListRow => {
    const state = providerStateFor(providers, providerId);
    const enabled = enabledForProvider(state);
    const traycerProvider = providerId === "traycer";
    const installState = traycerProvider ? "detected" : installStateFor(state);
    const installLabel = installLabelFor(
      traycerProvider,
      hostUnavailable,
      installState,
      enabled,
    );
    const installDetected =
      traycerProvider || (!hostUnavailable && installState === "detected");
    const disablingLastEnabled = disablingLastEnabledFor(
      state,
      enabled,
      enabledProviderCount,
    );
    // The card's recessive channel. Enablement is already spoken by the ring
    // and the check, so this is the other axis: a CLI the machine does not
    // have is the one thing the user can do nothing about here.
    const dimmed = !installDetected;
    // Why this card offers no "Sign in & enable", asked only where it would
    // otherwise have offered one. Gated on the AMBIENT verdict rather than the
    // button's `authenticatedAwaitingEnable`, which folds in this attempt's
    // echo: that half is attempt-dependent and must not reach the row model
    // (see `providerSupportsOnboardingSignIn`). The two can differ for one render
    // after a login lands, and only in the direction that retires the hint.
    const signInHint = onboardingSignInUnavailableHint(
      state,
      installDetected,
      isLocalHost,
    );
    return {
      providerId,
      active: false,
      dimmed,
      enabled: state?.enabled ?? null,
      badge: null,
      description: providerStatusLine(
        state,
        installDetected,
        installLabel,
        signInHint,
      ),
      phoneDescription: (
        <ProviderPhoneDescription
          state={state}
          installDetected={installDetected}
          installState={installState}
          hostUnavailable={hostUnavailable}
        />
      ),
      // A FRAGMENT, not a wrapper: both children render nothing on a card with
      // no discoveries and no sign-in to offer, and the list's footer hides
      // itself only while it is genuinely empty.
      trailing:
        state === undefined ? null : (
          <>
            <OnboardingProviderDiscovery
              state={state}
              visible
              presentation="popover"
            />
            {providerSupportsOnboardingSignIn(state, installDetected) ? (
              <SignInToEnableButton
                state={state}
                manualOffSeq={manualOffSeqFor(
                  manualOffSeqByProvider,
                  providerId,
                )}
                isLocalHost={isLocalHost}
                enablementBlocked={setEnabled.isPending}
                enablementPending={
                  setEnabled.isPending
                    ? setEnabled.variables.providerId === providerId
                    : false
                }
                onEnable={(providerId) => handleSetEnabled(providerId, true)}
              />
            ) : null}
          </>
        ),
      disabledReason: disablingLastEnabled
        ? "At least one provider must stay enabled."
        : null,
      onSelect:
        state === undefined || setEnabled.isPending || disablingLastEnabled
          ? null
          : (providerId) => handleManualToggle(providerId, !enabled),
    };
  });

  const installedProviderCount =
    providers?.filter(
      (provider) =>
        provider.providerId === "traycer" ||
        installStateFor(provider) === "detected",
    ).length ?? 0;
  const computerNeeded = servedByCloud && hostUnavailable;
  let discoveryStatus = "Finding your providers…";
  if (hostUnavailable)
    discoveryStatus = "Connect a device to check your accounts";
  else if (providers !== undefined)
    discoveryStatus = `${enabledProviderCount} enabled · ${installedProviderCount} installed`;

  return (
    <div className="onboarding-provider-agents flex min-h-0 flex-1 flex-col">
      <div className="onboarding-provider-status flex shrink-0 items-center justify-end gap-3">
        <ProviderDiscoveryStatus
          computerNeeded={computerNeeded}
          anyEnabled={enabledProviderCount > 0}
          line={discoveryStatus}
        />
        {providersQuery.isError ? (
          <button
            type="button"
            onClick={() => {
              const hostId = providersHostClient?.getActiveHostId() ?? null;
              if (hostId !== null) redialHostForRetry(hostId);
              void providersQuery.refetch();
            }}
            className="shrink-0 rounded text-ui-xs text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            Try again
          </button>
        ) : null}
      </div>
      <OnboardingProviderGrid rows={rows} />
    </div>
  );
}
