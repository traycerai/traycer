import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { useProvidersLoginOwnership } from "@/hooks/providers/use-providers-login-ownership";
import { AlertTriangle, ExternalLink } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import {
  canonicalEnvOverrideKey,
  chooseEnvOverrideRow,
} from "@traycer/protocol/host/environment/env-override-key";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
  type ProviderLoginCapability,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import type { ProviderReauthReason } from "./use-provider-reauth-gate";
import { isAllOs } from "@traycer-clients/shared/environment/configuration-item-os";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  CodePasteField,
  CodePasteRestartNotice,
} from "@/components/settings/panels/code-paste-field";
import {
  useProviderProfileLoginFlow,
  type ProviderProfileLoginFlow,
} from "@/components/settings/panels/use-provider-profile-login-flow";
import {
  openBrowserLabel,
  useAutoOpenLoginUrl,
} from "@/components/settings/panels/use-auto-open-login-url";
import { waitingStepCopy } from "@/components/settings/panels/waiting-step-copy";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useProvidersCancelLogin } from "@/hooks/providers/use-providers-cancel-login-mutation";
import { useProvidersEnsurePack } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import { useProvidersSetEnvOverride } from "@/hooks/providers/use-providers-set-env-override-mutation";
import { useProvidersSetApiKey } from "@/hooks/providers/use-providers-set-api-key-mutation";
import { takeProviderApiKeyInput } from "@/hooks/providers/provider-api-key-input";
import { useProvidersStartLogin } from "@/hooks/providers/use-providers-start-login-mutation";
import { useProvidersAwaitLogin } from "@/hooks/providers/use-providers-await-login-mutation";
import { useProvidersSubmitLoginCode } from "@/hooks/providers/use-providers-submit-login-code-mutation";
import { useProvidersTouchLogin } from "@/hooks/providers/use-providers-touch-login-mutation";
import { useTabRefreshProviders } from "@/hooks/providers/use-tab-refresh-providers";
import { useOpenLink } from "@/lib/links/open-link";
import { HostRuntimeContext, useHostBinding } from "@/lib/host/runtime";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { SignInCopyIconButton } from "@/components/settings/panels/sign-in-copy-icon-button";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import {
  providerHostBlockLabel,
  providerLoginIsRemoteSafe,
  providerSupportsTerminalLogin,
  providerTerminalLoginHostBlock,
  type ProviderHostBlock,
} from "@/components/providers/provider-signin-availability";
import { useProviderTerminalLogin } from "@/hooks/providers/use-provider-terminal-login";
import { providerTerminalGuidance } from "@/lib/providers/provider-setup-guidance";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import {
  ProviderLoginRefusalAction,
  ProviderLoginRefusalMessage,
} from "@/components/providers/provider-login-refusal";
import { providerLoginRetryLabel } from "@/lib/providers/provider-login-retry-label";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { chatNoun } from "@/lib/display-title";

import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import {
  useEnvironmentItemsQuery,
  type ItemsPage,
} from "@/hooks/environment/use-environment-items-query";
import { useSecretsOperationMutation } from "@/hooks/environment/use-environment-secrets-calls";
import {
  ITEM_READS,
  refreshReadsAfterItemWrite,
} from "@/hooks/environment/revision-rereads";
import type { EnvironmentCloudResponse } from "@/lib/environment/environment-cloud-calls";
import { noteItemSaved } from "@/lib/environment/revision-reads";
import { environmentMutationKeys } from "@/lib/query-keys/environment-mutation-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "@/components/settings/environment/configuration-write-issue";
import { ConfigurationWriteFeedback } from "@/components/settings/environment/configuration-write-feedback";
import {
  deviceKeyCustodyLine,
  hostRunsPersonal,
  PROVIDER_KEY_CUSTODY_SENTENCE,
  providerKeyIsPersonalSecret,
  providerKeyEnvironmentName,
  recordKeyCustodyLine,
  type ProviderKeyPrincipal,
} from "@/lib/providers/provider-key-custody";
import { HowTraycerHandlesThis } from "@/components/settings/members/how-traycer-handles-this";
import { dataHandlingNoticeText } from "@/components/settings/members/data-handling-notice-text";
import { envNamePlaceholder } from "@/components/settings/panels/provider-env-name-placeholder";
import { useOpenEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";

function noop(): void {}

/**
 * The ambient banner's one sentence, for a provider whose own login is out,
 * naming the configuration the host runs: Personal or the team's name. A
 * host whose status has not answered, or that runs none, names nothing.
 */
function providerSignInSentence(
  providerId: ProviderId,
  principal: ProviderKeyPrincipal,
): string {
  const providerLabel = PROVIDER_DISPLAY_NAMES[providerId];
  if (principal === null) return `Sign in to ${providerLabel} to run it.`;
  const configuration =
    principal.kind === "personal" ? "Personal" : principal.teamName;
  return `Sign in to ${providerLabel} to run it on ${configuration}.`;
}

// Static destructive icon shared by every banner state. Hoisted to module scope
// so it isn't rebuilt on each render.
const BANNER_HEADER_ICON = (
  <AlertTriangle
    className="mt-0.5 size-3.5 shrink-0 text-destructive"
    aria-hidden
  />
);

interface ProviderReauthBannerProps {
  readonly providerId: ProviderId;
  /**
   * Live provider state from the composer's tab-scoped re-auth gate
   * (`useProviderReauthGate`). The banner reads its reconnect capability from
   * here rather than owning a second subscription; the gate unmounts the banner
   * the instant the provider flips back to `authenticated`.
   */
  readonly state: ProviderCliState | null;
  readonly reason: ProviderReauthReason;
  /** The blocked managed profile id; null only for provider-wide auth. */
  readonly profileId: string | null;
  /** The blocked profile's own label - only set for `profile_unauthenticated`. */
  readonly profileLabel: string | null;
  /**
   * Confirm-first fallback to the ambient/host login for the two
   * profile-specific reasons - `null` for `provider_unauthenticated` (already
   * ambient, so there is no fallback to offer). Never called automatically.
   */
  readonly onContinueOnAmbient: (() => void) | null;
  /**
   * Epic + view this banner is rendered in, needed only by terminal sign-in:
   * the host creates the PTY under `epicId`, and the tile has to open in the
   * view that CONTAINS this banner. In a split view each pane renders its own
   * banner, so the app-wide active view would be wrong for at least one of
   * them. `null` outside an epic view (the home composer), where terminal
   * sign-in is simply not offered.
   */
  readonly epicId: string | null;
  readonly viewTabId: string | null;
}

// A profile-specific block (missing/removed, or that profile's own auth is
// signed out) has no provider-wide OAuth/token form to fall into - the
// managed profile's config dir is what would need reconnecting, and that
// flow already lives in Settings -> Providers, not duplicated
// here. This banner only offers the confirm-first ambient fallback plus a
// link to the existing per-profile reconnect UI.
function ProfileUnavailableBanner({
  providerId,
  reason,
  profileId,
  profileLabel,
  hostId,
  onContinueOnAmbient,
}: {
  readonly providerId: ProviderId;
  readonly reason: Extract<
    ProviderReauthReason,
    "profile_missing" | "profile_unauthenticated"
  >;
  readonly profileId: string | null;
  readonly profileLabel: string | null;
  readonly hostId: string;
  /** `null` offers no Terminal-account fallback (`continueOnTerminalOffered`). */
  readonly onContinueOnAmbient: (() => void) | null;
}) {
  const providerLabel = PROVIDER_DISPLAY_NAMES[providerId];
  const noun = chatNoun(useTileChatTitleKind());
  const message =
    reason === "profile_missing"
      ? `This ${noun}'s ${providerLabel} profile is no longer available.`
      : `"${profileLabel ?? providerLabel}" is signed out.`;
  const { openSettings } = useSystemTabModalActions();
  const openProviderSettings = (): void => {
    if (profileId !== null) {
      useProvidersFocusStore.getState().setProfileFocus({
        harnessId: providerIdToGuiHarnessId(providerId),
        hostId,
        profileId,
        startSignIn: reason === "profile_unauthenticated",
      });
    } else {
      useProvidersFocusStore
        .getState()
        .setFocusHarnessId(providerIdToGuiHarnessId(providerId));
    }
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  };
  return (
    <ReauthBannerShell
      icon={BANNER_HEADER_ICON}
      action={null}
      providerId={providerId}
      reason={reason}
    >
      <span className="text-foreground/90">{message}</span>
      <div className="flex flex-wrap items-center gap-3">
        {onContinueOnAmbient === null ? null : (
          <Button size="sm" variant="secondary" onClick={onContinueOnAmbient}>
            Continue with local sign-in
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={openProviderSettings}>
          {reason === "profile_unauthenticated"
            ? "Sign in"
            : "Manage in Settings"}
        </Button>
      </div>
    </ReauthBannerShell>
  );
}

// Destructive chrome shared by every banner state, mirroring the inline
// `ErrorSegment` frame so a signed-out provider keeps a familiar weight above
// the composer whether or not the tab's host is reachable. The status line
// rides above the box in every state, so it lives here rather than at each call.
// `action` is a top-right slot for the manual Refresh control; the unreachable
// state passes `null` (no tab client to re-probe with).
//
// `providerId` and `reason` ride in the report's `code` so a report sent from
// this banner says which provider was blocked and why; without them every
// banner report reads the same. Never the profile id: the code is shown to the
// person and travels in the report.
function ReauthBannerShell({
  icon,
  action,
  providerId,
  reason,
  children,
}: {
  readonly icon: ReactNode;
  readonly action: ReactNode;
  readonly providerId: ProviderId;
  readonly reason: ProviderReauthReason;
  readonly children: ReactNode;
}) {
  return (
    <div className="mb-3 flex w-full flex-col gap-1.5">
      <div className="flex w-full flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-ui-sm">
        <div className="flex items-start gap-2">
          {icon}
          <div className="flex min-w-0 flex-1 flex-col gap-2">{children}</div>
          <div className="flex shrink-0 items-center gap-1">
            {action}
            <ReportIssueAction
              context={createReportIssueContext({
                title: "Provider needs a sign-in",
                message: null,
                code: `${providerId}:${reason}`,
                source: "Provider sign-in",
              })}
              presentation="icon"
              variant="destructive-ghost"
              className="-my-1 -mr-1"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

// Manual re-check: the gate no longer auto-force-refreshes on activate (that
// re-ran the flaky standalone probe and flickered the banner). This hands the
// user an explicit "I reconnected - check again" affordance. Uses the
// tab-scoped refresh (same hook the token form uses) so it targets the host
// that ran (and will re-run) the turn explicitly, not via the context override.
function BannerRefreshButton() {
  const refreshProviders = useTabRefreshProviders();
  return (
    <RefreshIconButton
      onRefresh={refreshProviders}
      label="Check sign-in status"
      className="-my-1 -mr-1"
    />
  );
}

// The reconnect methods to offer a signed-out (web-login) provider. `canOauth`
// requires a local host (the sign-in loopback runs on the host's machine) plus
// a declared OAuth login argv - non-null, empty included, see the note at the
// check itself; `envVars` are the credential vars the
// paste form can write (an API key / OAuth token) via `providers.setEnvOverride`,
// which works on any host. Both are reconnect affordances - distinct from a
// *rejected* credential, which never reaches here (it surfaces as a generic error
// row; API-key-only providers like Cursor have no capability and no banner).
function deriveLoginOptions(
  state: ProviderCliState | null,
  isLocalHost: boolean,
): {
  readonly envVars: ReadonlyArray<string>;
  readonly canOauth: boolean;
  readonly canTerminalLogin: boolean;
  /**
   * What blocks a sign-in on the host right now, or null: the provider is
   * off, its CLI is missing, or its pack is still on its way. Both sign-ins
   * spawn the provider's CLI, so while this stands a button would be a
   * request whose only answer is the host's refusal; the banner shows the
   * reason where the button would be. Null when neither sign-in applies to
   * this provider here, since there is no button to stand in for.
   */
  readonly signInHostBlock: ProviderHostBlock | null;
} {
  const loginCapability: ProviderLoginCapability | null =
    state !== null ? state.loginCapability : null;
  const envVars: ReadonlyArray<string> =
    loginCapability !== null && loginCapability.token !== null
      ? loginCapability.token.vars
      : [];
  const oauthArgs = loginCapability !== null ? loginCapability.oauthArgs : null;
  // Terminal login is decided by `terminalLogin` alone, and it excludes the
  // headless button whatever `oauthArgs` says: Copilot carries real ones (the
  // host refuses them headlessly), Qwen / Droid / OMP / OpenCode carry `null`
  // (they have no headless command; the host launches the CLI itself). No
  // `isLocalHost` requirement: unlike browser OAuth there is no loopback here,
  // so a device flow works just as well against a remote host. ONE helper for
  // this surface and the two gate helpers, so they cannot answer differently
  // for the same provider.
  const canTerminalLogin = providerSupportsTerminalLogin(loginCapability);
  // A headless login needs a non-null argv - and ONLY non-null. `[]` used to
  // be rejected here too, on the reasoning that the host would spawn the bare
  // binary under piped stdio, which for an interactive-TUI CLI opens no
  // browser and hangs this banner on "Waiting for browser sign-in…". That
  // reasoning no longer covers the empty case: the ACP-authenticate providers
  // spawn a server and drive the ACP `authenticate` method, needing no
  // subcommand, so `[]` is their real sign-in (antigravity). The host gates
  // that on its own table and answers an actually-inert argv with an error -
  // guessing here instead stripped the OAuth option from the banner of the one
  // provider it was meant to serve. (The terminal row above has no such
  // constraint - a TUI is what it is for.)
  const oauthApplies =
    !canTerminalLogin &&
    oauthArgs !== null &&
    (isLocalHost || providerLoginIsRemoteSafe(loginCapability));
  const signInHostBlock =
    oauthApplies || canTerminalLogin
      ? providerTerminalLoginHostBlock(state)
      : null;
  return {
    envVars,
    canOauth: oauthApplies && signInHostBlock === null,
    canTerminalLogin,
    signInHostBlock,
  };
}

/**
 * What the terminal sign-in slot shows, decided in one place.
 *
 * Terminal sign-in needs a canvas view to open the terminal into. Outside one
 * (the home composer) the banner falls through to the paste form / CLI stub
 * rather than drawing a button that cannot deliver a terminal. A provider
 * the host cannot run yet keeps its ROW - the reason is the thing to show -
 * but not its button. The `button` arm carries the ids it narrowed, so the
 * row it feeds cannot be handed a null view.
 */
function deriveTerminalLoginRow(input: {
  readonly canTerminalLogin: boolean;
  readonly signInHostBlock: ProviderHostBlock | null;
  readonly epicId: string | null;
  readonly viewTabId: string | null;
}):
  | { readonly kind: "none" }
  | {
      readonly kind: "button";
      readonly epicId: string;
      readonly viewTabId: string;
    }
  | { readonly kind: "blocked" } {
  if (
    !input.canTerminalLogin ||
    input.epicId === null ||
    input.viewTabId === null
  ) {
    return { kind: "none" };
  }
  if (input.signInHostBlock !== null) return { kind: "blocked" };
  return { kind: "button", epicId: input.epicId, viewTabId: input.viewTabId };
}

/**
 * The block to show one line for, or null. It stands in for whichever sign-in
 * this banner would otherwise offer: the OAuth form, or the terminal row. A
 * terminal sign-in with no canvas to open into draws no row at all, so it has
 * no reason to give either.
 */
function deriveBlockedSignIn(
  signInHostBlock: ProviderHostBlock | null,
  canTerminalLogin: boolean,
  terminalRowKind: "none" | "button" | "blocked",
): ProviderHostBlock | null {
  if (signInHostBlock === null) return null;
  return terminalRowKind === "blocked" || !canTerminalLogin
    ? signInHostBlock
    : null;
}

/**
 * Composer-level re-authentication banner for a provider whose CLI is signed
 * out on the tab's host. Rendered (and unmounted) by `useProviderReauthGate`
 * purely from live auth state - there is no "reconnected" success state here,
 * because reconnecting simply clears the gate and removes the banner.
 *
 * The banner addresses the tab's host, not the app-wide active host: it
 * re-provides `HostRuntimeContext` bound to the tab client so the `providers.*`
 * login/refresh mutations target the host that ran (and will re-run) the turn.
 */
export function ProviderReauthBanner({
  providerId,
  state,
  reason,
  profileId,
  profileLabel,
  epicId,
  viewTabId,
  onContinueOnAmbient,
}: ProviderReauthBannerProps) {
  const tabHostId = useTabHostId();
  const tileChatKind = useTileChatTitleKind();
  const directory = useHostDirectoryList();
  const tabClient = useTabHostClient();
  const realBinding = useHostBinding();
  // The configuration the tab's host runs, which the sentence names and which
  // decides where a pasted key is stored.
  const principal =
    useEnvironmentStatusRead(tabClient, tabHostId, true).data?.principal ??
    null;

  const tabEntry = useMemo(
    () =>
      (directory.data ?? []).find((entry) => entry.hostId === tabHostId) ??
      null,
    [directory.data, tabHostId],
  );
  // OAuth runs a localhost loopback on the host's machine, so the reconnect
  // button is only offered when the tab's host is local; remote hosts fall
  // through to the "reconnect from the CLI" stub.
  const isLocalHost = tabEntry?.kind === "local";
  // TAB-bound, not scope-bound — which is why this cannot go through
  // `useScopedHostBinding` (it takes a `HostScope`; there is none here). Listed
  // as a governed exception on that hook.
  //
  // `hostId` is `tabHostId` because that is the host `tabClient` addresses, and
  // the pair has to move as one value: the mutations below re-authenticate a
  // provider ON the machine that ran the turn. The spread cannot be
  // type-checked into supplying it — `...realBinding` satisfies the field with
  // the app-wide `null` — so without it every `providers.*` login here would go
  // to the ambient host while the banner named the tab's.
  const scopedBinding = useMemo(
    () =>
      tabClient !== null && realBinding !== null
        ? { ...realBinding, hostClient: tabClient, hostId: tabHostId }
        : null,
    [tabClient, tabHostId, realBinding],
  );

  // The app cannot tell a terminal login that expired from one that never
  // existed, so the sentence asks for a sign-in rather than a reconnect.
  const message = providerSignInSentence(providerId, principal);

  // A profile-specific block has no host-scoped OAuth/token mutation to set
  // up (see `ProfileUnavailableBanner`'s comment) - render it standalone,
  // independent of the tab-host-reachability plumbing below that only the
  // ambient `provider_unauthenticated` path needs.
  if (reason !== "provider_unauthenticated") {
    return (
      <ProfileUnavailableBanner
        providerId={providerId}
        reason={reason}
        profileId={profileId}
        profileLabel={profileLabel}
        hostId={tabHostId}
        onContinueOnAmbient={onContinueOnAmbient}
      />
    );
  }

  // The tab's host is momentarily unreachable (directory/client still
  // resolving, or genuinely offline): re-auth can't be driven from here.
  if (scopedBinding === null) {
    return (
      <ReauthBannerShell
        icon={BANNER_HEADER_ICON}
        action={null}
        providerId={providerId}
        reason={reason}
      >
        <span className="text-foreground/90">{message}</span>
        <span className="text-ui-xs text-muted-foreground">
          This {chatNoun(tileChatKind)}&apos;s host is unavailable. Sign in once
          it&apos;s back online.
        </span>
      </ReauthBannerShell>
    );
  }

  return (
    <HostRuntimeContext.Provider value={scopedBinding}>
      <ReauthBannerInner
        providerId={providerId}
        state={state}
        isLocalHost={isLocalHost}
        message={message}
        epicId={epicId}
        viewTabId={viewTabId}
        keyCustody={{
          principal,
          hostName: tabEntry?.label ?? null,
          recordEnvironmentId: state?.apiKey.recordEnvironmentId ?? null,
        }}
      />
    </HostRuntimeContext.Provider>
  );
}

function ReauthBannerInner({
  providerId,
  state,
  isLocalHost,
  message,
  epicId,
  viewTabId,
  keyCustody,
}: {
  readonly providerId: ProviderId;
  readonly state: ProviderCliState | null;
  readonly isLocalHost: boolean;
  readonly message: string;
  readonly epicId: string | null;
  readonly viewTabId: string | null;
  readonly keyCustody: KeyCustody;
}) {
  const providerLabel = PROVIDER_DISPLAY_NAMES[providerId];
  const { envVars, canOauth, canTerminalLogin, signInHostBlock } =
    deriveLoginOptions(state, isLocalHost);
  const terminalRow = deriveTerminalLoginRow({
    canTerminalLogin,
    signInHostBlock,
    epicId,
    viewTabId,
  });
  const blockedSignIn = deriveBlockedSignIn(
    signInHostBlock,
    canTerminalLogin,
    terminalRow.kind,
  );
  const apiKeySupported = state?.apiKey.supported ?? false;

  // No reconnect method available from here: a provider with no web login, or an
  // OAuth-only provider on a remote host (loopback unreachable) with no paste
  // vars. Direct the user to the CLI.
  if (
    !canOauth &&
    blockedSignIn === null &&
    terminalRow.kind === "none" &&
    envVars.length === 0 &&
    !apiKeySupported
  ) {
    return (
      <ReauthBannerShell
        icon={BANNER_HEADER_ICON}
        action={<BannerRefreshButton />}
        providerId={providerId}
        reason="provider_unauthenticated"
      >
        <span className="text-foreground/90">{message}</span>
        <span className="text-ui-xs text-muted-foreground">
          Sign in from {providerLabel}&apos;s own CLI, then check again.
        </span>
      </ReauthBannerShell>
    );
  }

  return (
    <ReauthBannerShell
      icon={BANNER_HEADER_ICON}
      action={<BannerRefreshButton />}
      providerId={providerId}
      reason="provider_unauthenticated"
    >
      <span className="text-foreground/90">{message}</span>
      {canOauth ? (
        <OAuthReauthForm
          providerId={providerId}
          providerLabel={providerLabel}
          loginCapability={state?.loginCapability ?? null}
          hostBlock={signInHostBlock}
          isLocalHost={isLocalHost}
        />
      ) : null}
      {terminalRow.kind === "button" ? (
        <TerminalLoginRow
          providerId={providerId}
          epicId={terminalRow.epicId}
          viewTabId={terminalRow.viewTabId}
        />
      ) : null}
      {blockedSignIn !== null ? (
        <span role="status" className="text-ui-xs text-muted-foreground">
          {providerHostBlockLabel(blockedSignIn, providerLabel)}
        </span>
      ) : null}
      {envVars.length > 0 || apiKeySupported ? (
        <TokenReauthForm
          providerId={providerId}
          envVars={envVars}
          secondary={canOauth || terminalRow.kind === "button"}
          apiKeySupported={apiKeySupported}
          keyCustody={keyCustody}
        />
      ) : null}
    </ReauthBannerShell>
  );
}

/**
 * Terminal sign-in: ask the host to open a terminal running the provider's
 * login command, and put it in front of the user.
 *
 * There is no waiting state, no completion detection, and deliberately so. The
 * CLI prints a device code and a URL into that terminal, the user finishes in
 * their browser, and the interactive shell stays alive afterwards - there is no
 * honest completion edge to watch for, so this hands off to the terminal and
 * points at the Refresh control already in this banner's corner. Inventing a
 * "Waiting for sign-in…" state here would be guessing.
 *
 * The button is disabled while the RPC is in flight. That is the only guard
 * against a double click, and it only needs to be: a second click that DOES
 * land is handled host-side by joining the in-flight attempt, so both clicks
 * end up on the same terminal.
 */
function TerminalLoginRow({
  providerId,
  epicId,
  viewTabId,
}: {
  readonly providerId: ProviderId;
  readonly epicId: string;
  readonly viewTabId: string;
}) {
  const terminalLogin = useProviderTerminalLogin({
    providerId,
    epicId,
    viewTabId,
    // The banner is not a tile; there is nothing to retire but the session the
    // host itself reports as replaced.
    launchedFromTile: null,
  });
  // ONE resolver with the picker's setup CTA, never an inline fallback: the
  // generic sentences are only generic until a provider needs different ones.
  // A terminal flow that is a credential WIZARD rather than a device-code
  // sign-in (Reasonix's `setup` asks for an API key) and one that opens the
  // CLI's own UI (Qwen's `/auth`, Droid's first-run prompt, OMP's
  // `login <provider>`, OpenCode's picker) each need their own label and hint
  // - "prints a sign-in code" is false for both, and this is the copy the
  // user reads while deciding what to do next.
  const guidance = providerTerminalGuidance(providerId);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={terminalLogin.isPending}
          onClick={terminalLogin.start}
        >
          {guidance.terminalActionLabel}
          {terminalLogin.isPending ? <MutedAgentSpinner /> : null}
        </Button>
      </div>
      <span className="text-ui-xs text-muted-foreground">
        {guidance.terminalHint}
      </span>
    </div>
  );
}

/**
 * Drives the ambient (no-profile-picker) OAuth reconnect through the same
 * `useProviderProfileLoginFlow` state machine the add-profile dialog and
 * Settings reauth panel use (`mode: "reauth"`, `existingProfileId: null` -
 * see that hook's doc comment for how it resolves this without a profile).
 * This gets keepalive, code-paste validation, and bounded auto-restart for
 * free; on success there is still no distinct "reconnected" state here -
 * the flow returns to `start` and the reauth gate's own live subscription
 * unmounts this banner, exactly like before code paste existed.
 */
function OAuthReauthForm({
  providerId,
  providerLabel,
  loginCapability,
  hostBlock,
  isLocalHost,
}: {
  readonly providerId: ProviderId;
  readonly providerLabel: string;
  readonly loginCapability: ProviderLoginCapability | null;
  readonly hostBlock: ProviderHostBlock | null;
  readonly isLocalHost: boolean;
}) {
  const startLogin = useProvidersStartLogin(undefined);
  const awaitLogin = useProvidersAwaitLogin();
  const cancelLogin = useProvidersCancelLogin();
  const submittedLoginCode = useSubmittedSecretInput<string>(
    "Provider login code input is unavailable.",
  );
  const submitLoginCode = useProvidersSubmitLoginCode(
    submittedLoginCode.read,
    submittedLoginCode.clear,
    undefined,
  );
  const touchLogin = useProvidersTouchLogin(undefined);
  const ensurePack = useProvidersEnsurePack(undefined);

  const supportsLoginOwnership = useProvidersLoginOwnership();
  const tabHostId = useTabHostId();
  const flow = useProviderProfileLoginFlow({
    hostBlock,
    supportsLoginOwnership,
    startLoginHostId: tabHostId,
    mode: "reauth",
    providerId,
    // No profile picker yet - re-auth always targets the ambient login, not
    // a Traycer-managed profile.
    existingProfileId: null,
    retainAwaitOnUnmount: providerId === "antigravity",
    loginCapability,
    startLogin,
    awaitLogin,
    cancelLogin,
    submitLoginCode,
    setSubmittedLoginCode: submittedLoginCode.set,
    touchLogin,
    ensurePack,
    failureMessages: {
      notStarted: "Sign-in did not start. Try again.",
      notFinished: "Sign-in did not finish. Try again.",
    },
    // No section banner here (unlike the add-profile dialog) - a landed
    // `failed` state renders inline below instead.
    onFailed: noop,
  });
  // The sign-in, and a code typed for it, end with this form.
  useOpenEpicDraftGuard(
    flow.state.kind === "starting" || flow.state.kind === "waiting",
  );

  const onAuthenticate = (): void => {
    flow.start({ label: null, shareSkillsAndPlugins: false });
  };

  if (flow.state.kind === "waiting") {
    return (
      <OAuthWaitingRow
        loginUrl={flow.state.url}
        userCode={flow.state.userCode}
        loginCapability={loginCapability}
        isLocalHost={isLocalHost}
        codePaste={flow.codePaste}
        cancelPending={flow.cancelPending}
        cancelDisabled={flow.commitPending}
        onCancel={flow.cancel}
      />
    );
  }

  if (flow.state.kind === "failed") {
    return (
      <div className="flex flex-col gap-2">
        <span className="text-ui-xs text-destructive">
          {flow.state.refusal === null ? (
            flow.state.message
          ) : (
            <ProviderLoginRefusalMessage
              providerId={providerId}
              refusal={flow.state.refusal}
            />
          )}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <ProviderLoginRefusalAction refusal={flow.state.refusal} />
          <Button size="sm" variant="secondary" onClick={onAuthenticate}>
            {providerLoginRetryLabel(flow.state.refusal, "Try again")}
          </Button>
        </div>
      </div>
    );
  }

  // A start that is taking longer than a moment - the provider's pack is
  // downloading, or its login child is still coming up - says so, and can be
  // cancelled: a disabled button over a minute-long wait reads as a hang.
  if (flow.state.kind === "starting" && flow.startingCopy !== null) {
    return (
      <OAuthStartingRow
        title={flow.startingCopy.title}
        guidance={flow.startingCopy.guidance}
        cancelRequested={flow.state.cancelRequested}
        cancelPending={flow.cancelPending}
        onCancel={flow.cancel}
      />
    );
  }

  // "start" and "cancelled" both fall back to the Sign in button - a
  // cancelled ambient reconnect reverts straight to it, same as before code
  // paste existed. An ordinary "starting" keeps showing it too,
  // pending/disabled, the same way the original single-mutation form did (no
  // separate intermediate row).
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          size="sm"
          variant="secondary"
          onClick={onAuthenticate}
          disabled={flow.startPending}
        >
          {flow.startPending ? <MutedAgentSpinner /> : null}
          Sign in
        </Button>
      </div>
      <p className="text-ui-xs text-muted-foreground">
        Opens your browser to sign in to {providerLabel}.
      </p>
    </div>
  );
}

// The banner's row for a start that outlasts "a moment". Same shape as
// `OAuthWaitingRow`'s header and footer, with nothing between them: there is
// no link and no code until the start has settled.
function OAuthStartingRow(props: {
  readonly title: string;
  readonly guidance: string;
  readonly cancelRequested: boolean;
  readonly cancelPending: boolean;
  readonly onCancel: () => void;
}): ReactNode {
  return (
    <div className="flex flex-col gap-2.5" aria-live="polite">
      <div className="flex items-start gap-2 text-ui-sm text-foreground">
        <MutedAgentSpinner />
        <div className="min-w-0">
          <div className="font-medium">{props.title}</div>
          <p className="mt-0.5 text-ui-xs leading-relaxed text-muted-foreground">
            {props.guidance}
          </p>
        </div>
      </div>
      <div className="flex justify-end">
        <Button
          size="sm"
          variant="ghost"
          disabled={props.cancelRequested || props.cancelPending}
          onClick={props.onCancel}
        >
          {props.cancelPending ? <MutedAgentSpinner /> : null}
          Cancel
        </Button>
      </div>
    </div>
  );
}

// Compact counterpart of `AddProfileWaitingStep`: one browser-approval status
// with code paste available as a conditional fallback. The same field, copy,
// restart notice, and mutation-derived status are shared across all surfaces.
function OAuthWaitingDetails(props: {
  readonly processingCode: boolean;
  readonly userCode: string | null;
  readonly loginUrl: string | null;
  readonly autoOpen: boolean;
  readonly codePaste: ProviderProfileLoginFlow["codePaste"];
  readonly openLink: (url: string, kind: "auth", event: null) => Promise<void>;
}): ReactNode {
  const { processingCode, userCode, loginUrl, autoOpen, codePaste, openLink } =
    props;
  return (
    <>
      {processingCode || userCode === null ? null : (
        <div className="flex items-center gap-1.5 pl-5">
          <code className="rounded-md border border-border/60 bg-foreground/5 px-2 py-0.5 font-mono text-ui tracking-[0.12em] text-foreground">
            {userCode}
          </code>
          <SignInCopyIconButton value={userCode} kind="code" variant="ghost" />
        </div>
      )}
      {processingCode || loginUrl === null ? null : (
        <div className="flex items-center gap-1.5 pl-5">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void openLink(loginUrl, "auth", null);
            }}
          >
            <ExternalLink className="size-3.5" />
            {openBrowserLabel(autoOpen)}
          </Button>
          <SignInCopyIconButton value={loginUrl} kind="link" variant="ghost" />
        </div>
      )}
      {codePaste.enabled && userCode === null ? (
        <div className="border-t border-border/50 pt-2.5">
          {processingCode || codePaste.providerId === "antigravity" ? null : (
            <div className="mb-2">
              <p className="text-ui-xs font-medium text-foreground">
                Didn&apos;t return automatically?
              </p>
              <p className="mt-0.5 text-ui-xs text-muted-foreground">
                If the browser shows a code, paste it here.
              </p>
            </div>
          )}
          <CodePasteField
            key={codePaste.attemptId}
            codePaste={codePaste}
            disabled={false}
            visibleLabel={false}
          />
        </div>
      ) : null}
    </>
  );
}

function OAuthWaitingRow({
  loginUrl,
  userCode,
  loginCapability,
  isLocalHost,
  codePaste,
  cancelPending,
  cancelDisabled,
  onCancel,
}: {
  readonly loginUrl: string | null;
  readonly userCode: string | null;
  readonly loginCapability: ProviderLoginCapability | null;
  readonly isLocalHost: boolean;
  readonly codePaste: ProviderProfileLoginFlow["codePaste"];
  readonly cancelPending: boolean;
  readonly cancelDisabled: boolean;
  readonly onCancel: () => void;
}) {
  const openLink = useOpenLink();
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
    <div className="flex flex-col gap-2.5" aria-live="polite">
      {codePaste.restartNotice !== null ? (
        <CodePasteRestartNotice message={codePaste.restartNotice} />
      ) : null}
      <div className="flex items-start gap-2 text-ui-sm text-foreground">
        <MutedAgentSpinner />
        <div className="min-w-0">
          <div className="font-medium">{title}</div>
          {guidance !== null ? (
            <p className="mt-0.5 text-ui-xs leading-relaxed text-muted-foreground">
              {guidance}
            </p>
          ) : null}
        </div>
      </div>
      <OAuthWaitingDetails
        processingCode={processingCode}
        userCode={userCode}
        loginUrl={loginUrl}
        autoOpen={autoOpen}
        codePaste={codePaste}
        openLink={openLink}
      />
      <div className="flex justify-end">
        <Button
          size="sm"
          variant="ghost"
          disabled={cancelPending || cancelDisabled}
          onClick={onCancel}
        >
          {cancelPending ? <MutedAgentSpinner /> : null}
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Where a key pasted here is stored: read from the tab host's status. */
interface KeyCustody {
  readonly principal: ProviderKeyPrincipal;
  readonly hostName: string | null;
  readonly recordEnvironmentId: string | null;
}

/** An environment-variable override has no custody line. */
function PastedKeyCustody(props: {
  readonly providerId: ProviderId;
  readonly keyCustody: KeyCustody;
}): ReactNode {
  const { providerId, keyCustody } = props;
  if (keyCustody.recordEnvironmentId !== null) {
    const principal = keyCustody.principal;
    const environmentName = providerKeyEnvironmentName(principal);
    return (
      <>
        <p className="max-w-[72ch] text-ui-xs text-muted-foreground">
          {recordKeyCustodyLine(providerId, environmentName)}
        </p>
        {providerKeyIsPersonalSecret(providerId, principal) ? (
          <HowTraycerHandlesThis noticeText={dataHandlingNoticeText()} />
        ) : null}
      </>
    );
  }
  if (providerKeyIsPersonalSecret(providerId, keyCustody.principal)) {
    return (
      <>
        <p className="max-w-[72ch] text-ui-xs text-muted-foreground">
          {PROVIDER_KEY_CUSTODY_SENTENCE}
        </p>
        <HowTraycerHandlesThis noticeText={dataHandlingNoticeText()} />
      </>
    );
  }
  if (keyCustody.hostName === null) return null;
  return (
    <p className="max-w-[72ch] text-ui-xs text-muted-foreground">
      {deviceKeyCustodyLine(
        keyCustody.hostName,
        PROVIDER_DISPLAY_NAMES[providerId],
        envNamePlaceholder(providerId),
        hostRunsPersonal(keyCustody.principal),
      )}
    </p>
  );
}

const SAVE_FAILED = "Couldn't save these settings.";

const REAUTH_ITEMS: ItemsPage = {
  name: "provider-reauth",
  kinds: ["env_override"],
};

/** The pasted token's put: the token itself is read at dispatch, never kept. */
interface TokenPut {
  readonly environmentId: string;
  readonly key: string;
  readonly revision: number | null;
}

/**
 * A pasted token on a tab host in an environment: the variable is the
 * environment's, saved there the way the Providers page saves it, and the
 * computer reads it at once. `save` answers false only when not `enabled` or
 * on a computer known to be Local, where the caller saves through the host. Save waits while the
 * host's placement is read, and sends nothing when that read fails or names
 * no environment for a host placed in one.
 */
function useEnvironmentTokenSave(enabled: boolean): {
  readonly busy: boolean;
  readonly issue: ConfigurationWriteIssue;
  /** Whether this took the save; `afterWrite` runs once it is saved there. */
  readonly save: (
    key: string,
    value: string,
    afterWrite: () => void,
  ) => boolean;
} {
  const own = useHostOwnEnvironment(
    useTabHostClient(),
    useTabHostId(),
    enabled,
  );
  const environmentId = own.environmentId;
  const items = useEnvironmentItemsQuery({
    page: REAUTH_ITEMS,
    environmentId: environmentId ?? "",
    enabled: environmentId !== null,
    mapItems: (rows) => rows,
  });
  const submitted = useSubmittedSecretInput<string>(SAVE_FAILED);
  const queryClient = useQueryClient();
  const put = useSecretsOperationMutation<
    EnvironmentCloudResponse<"environment.configuration.items.put">,
    TokenPut
  >({
    mutationKey: environmentMutationKeys.configurationItemsPut(),
    failedText: SAVE_FAILED,
    mutationFn: (request, send) =>
      send("environment.configuration.items.put", {
        environmentId: request.environmentId,
        kind: "env_override",
        key: request.key,
        os: null,
        value: { value: submitted.read() },
        revision: request.revision,
        from: null,
      }),
    onSettled: (result, _error, request) => {
      submitted.clear();
      if (result !== undefined)
        noteItemSaved(
          queryClient,
          { environmentId: request.environmentId, kind: "env_override" },
          result.movedTo,
        );
      void refreshReadsAfterItemWrite(
        queryClient,
        request.environmentId,
        result?.outcome === "saved",
        ITEM_READS,
      );
    },
    onError: (error) => toastFromHostError(error, SAVE_FAILED),
  });
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  const save = (
    key: string,
    value: string,
    afterWrite: () => void,
  ): boolean => {
    setIssue(null);
    // A provider with its own key store saves through the host.
    if (!enabled) return false;
    if (environmentId === null && own.local) return false;
    // A failed read, or a host placed in an environment its reads do not
    // name: nothing is sent.
    if (environmentId === null) {
      if (own.failed) own.retry();
      setIssue({ kind: "refused", line: SAVE_FAILED });
      return true;
    }
    if (items.isError || items.data === undefined) {
      if (items.isError) void items.refetch();
      setIssue({ kind: "refused", line: SAVE_FAILED });
      return true;
    }
    const canonicalKey = canonicalEnvOverrideKey(key);
    const matchingRows = items.data.filter(
      (item) =>
        item.kind === "env_override" &&
        canonicalEnvOverrideKey(item.key) === canonicalKey &&
        isAllOs(item.os),
    );
    const row = chooseEnvOverrideRow(matchingRows, null);
    submitted.set(value);
    put.mutate(
      {
        environmentId,
        key: row?.key ?? canonicalKey,
        revision: row?.revision ?? null,
      },
      {
        onSuccess: (result) => {
          setIssue(configurationWriteIssue(result));
          if (result.outcome === "saved") afterWrite();
        },
      },
    );
    return true;
  };
  return {
    busy:
      put.isPending ||
      (enabled && !own.resolved && !own.failed) ||
      (environmentId !== null && items.isLoading),
    issue,
    save,
  };
}

function TokenReauthForm({
  providerId,
  envVars,
  secondary,
  apiKeySupported,
  keyCustody,
}: {
  readonly providerId: ProviderId;
  readonly envVars: ReadonlyArray<string>;
  // True when rendered beneath the OAuth button as the fallback option.
  readonly secondary: boolean;
  // True when the provider has an encrypted host-side API-key store (Cursor /
  // Droid), so the pasted key is saved as that secret instead of a plaintext env
  // override.
  readonly apiKeySupported: boolean;
  readonly keyCustody: KeyCustody;
}) {
  const inputId = useId();
  const [draft, setDraft] = useState("");
  useOpenEpicDraftGuard(draft !== "");
  const [pickedVar, setPickedVar] = useState("");
  const [probing, setProbing] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const submittedOverride = useSubmittedSecretInput<string | null>(
    "Provider variable input is unavailable.",
  );
  const setEnvOverride = useProvidersSetEnvOverride(
    submittedOverride.read,
    submittedOverride.clear,
    true,
  );
  const sentApiKey = useRef<string | null>(null);
  const setApiKey = useProvidersSetApiKey(
    null,
    () => takeProviderApiKeyInput(sentApiKey),
    () => {
      sentApiKey.current = null;
    },
  );
  const refreshProviders = useTabRefreshProviders();
  const queryClient = useQueryClient();
  const tabHostId = useTabHostId();
  const environmentSave = useEnvironmentTokenSave(!apiKeySupported);

  // Derive the active variable instead of syncing state via an effect: keep the
  // user's pick while it's still offered, else default to the first var.
  const activeVar =
    pickedVar !== "" && envVars.includes(pickedVar)
      ? pickedVar
      : (envVars[0] ?? "");
  const activeCredentialLabel = activeVar === "" ? "API key" : activeVar;

  const busy =
    setEnvOverride.isPending ||
    setApiKey.isPending ||
    probing ||
    environmentSave.busy;

  // Shared post-write step: force-probe auth after the credential is stored.
  // `useTabRefreshProviders` writes the fresh probe result into the query cache
  // synchronously in its `onSuccess` before `mutateAsync` resolves, so by the
  // time the `.then()` runs the cache already holds the updated auth status. Read
  // it directly rather than using `finally` (which fires on both success and
  // failure, causing a false "not accepted" flash when the token is valid and the
  // gate is about to unmount this component).
  const afterWrite = (): void => {
    setDraft("");
    setProbing(true);
    void refreshProviders()
      .then(() => {
        setProbing(false);
        const data = queryClient.getQueryData<
          ResponseOfMethod<HostRpcRegistry, "providers.list">
        >(
          hostQueryKeys.method<HostRpcRegistry, "providers.list">(
            tabHostId,
            "providers.list",
            { native: null },
          ),
        );
        const providerState = data?.providers.find(
          (p) => p.providerId === providerId,
        );
        if (providerState?.auth.status === "unauthenticated") {
          setTokenError("Token not accepted — double-check and try again.");
        }
        // If authenticated, the gate reads the updated cache and unmounts this
        // banner. No action needed here.
      })
      .catch(() => {
        setProbing(false);
        setTokenError("Couldn't verify token — please try again.");
      });
  };

  const onSave = (): void => {
    const trimmed = draft.trim();
    if (
      trimmed.length === 0 ||
      (!apiKeySupported && activeVar === "") ||
      busy
    ) {
      return;
    }
    setTokenError(null);
    if (
      environmentSave.save(
        `${harnessIdOfProvider(providerId)}:${activeVar}`,
        trimmed,
        afterWrite,
      )
    )
      return;
    if (apiKeySupported) {
      sentApiKey.current = trimmed;
      setApiKey.mutate(
        { providerId },
        {
          onSuccess: ({ keyChangeResult }) => {
            if (
              keyChangeResult !== null &&
              keyChangeResult !== "installed" &&
              keyChangeResult !== "unchanged"
            ) {
              setDraft("");
              return;
            }
            afterWrite();
          },
        },
      );
    } else {
      submittedOverride.set(trimmed);
      setEnvOverride.mutate(
        {
          providerId,
          key: activeVar,
          executableWriteGrant: null,
        },
        { onSuccess: afterWrite },
      );
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <label
        htmlFor={inputId}
        className="text-ui-xs font-medium text-foreground"
      >
        {secondary
          ? "Or paste an API key or token"
          : "Sign in with an API key or token"}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {envVars.length > 1 ? (
          <Select value={activeVar} onValueChange={setPickedVar}>
            <SelectTrigger
              size="xs"
              aria-label="Credential type"
              className="w-[min(60vw,16rem)] font-mono"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {envVars.map((envVar) => (
                <SelectItem
                  key={envVar}
                  value={envVar}
                  className="font-mono text-ui-xs"
                >
                  {envVar}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        <Input
          id={inputId}
          type="password"
          autoComplete="off"
          className="min-w-0 flex-1"
          placeholder={`Paste your ${activeCredentialLabel}`}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (tokenError !== null) setTokenError(null);
          }}
          disabled={busy}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSave();
          }}
          font="mono"
          size="sm"
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={onSave}
          disabled={busy || draft.trim().length === 0}
        >
          {busy ? <MutedAgentSpinner /> : null}
          {probing ? "Checking…" : "Save"}
        </Button>
      </div>
      {tokenError !== null ? (
        <p className="text-ui-xs text-destructive">{tokenError}</p>
      ) : null}
      <ConfigurationWriteFeedback issue={environmentSave.issue} />
      {apiKeySupported ? (
        <PastedKeyCustody providerId={providerId} keyCustody={keyCustody} />
      ) : null}
    </div>
  );
}
