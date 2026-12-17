import {
  ComputerProviderSection,
  ProviderEnabledAction,
  ProviderTabPlaceholder,
} from "./computer-provider-section";
import { useAccountProfileSetEnabledForClient } from "@/hooks/providers/use-account-profile-set-enabled";
import { ConnectComputerAction } from "@/components/host/connect-computer-action";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import {
  PROVIDER_DISPLAY_NAMES,
  stripAntigravityNativeCapabilitiesForPreV1016,
  type ProviderCliState,
} from "@traycer/protocol/host/provider-schemas";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import {
  lostWithHost,
  useSignInWaitingOnHost,
} from "@/hooks/providers/use-providers-await-login-mutation";
import {
  HOST_UNSUPPORTED_MESSAGE,
  isHostTransportFailure,
} from "@/lib/host-error-toast";
import { Button } from "@/components/ui/button";
import {
  isProviderSettingsUnreadableError,
  PROVIDER_SETTINGS_UNREADABLE_COPY,
  PROVIDER_STATE_UNREADABLE_COPY,
} from "@/lib/providers/provider-settings-unreadable-error";
import {
  useProvidersList,
  useProvidersListForClient,
} from "@/hooks/providers/use-providers-list-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import {
  readHostReadiness,
  useReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import { useProvidersSettingsFileStatus } from "@/hooks/providers/use-providers-settings-file-status-query";
import {
  useHostMethodSchemaVersion,
  useHostMethodSupport,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";
import { catalogLineKnowsAutoMode } from "@/components/home/data/landing-options";
import { useProviderProfileEnablementPending } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import { useRefreshProviders } from "@/hooks/providers/use-refresh-providers";
import { useHostClient } from "@/lib/host";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import {
  HostScopeConnecting,
  HostScopeGate,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  hostScopeNeedsUpdate,
  isHostScopeUsable,
} from "@/components/settings/host-scope/host-scope-status";
import {
  PortalConcealmentProvider,
  usePortalConcealed,
} from "@/components/ui/portal-concealment-context";
import {
  usePersonalComputerScope,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import {
  readEnvironmentPickSnapshot,
  useEnvironmentPick,
} from "@/stores/settings/settings-environment-pick-store";
import { environmentPickValue } from "@/lib/settings-environment-pages";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { providerRailStateWord } from "./provider-rail-state-word";

import type { HostRpcRegistry } from "@/lib/host";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  ProvidersShell,
  ProvidersLayout,
  ProviderSections,
} from "./providers-layout";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import { useRelativeTimestamp } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  providerIdToGuiHarnessId,
  sortProviderStatesByProviderOrder,
} from "@/lib/provider-ordering";
import { ProviderAuthBadge, ProviderAuthLine } from "./provider-auth-display";
import { TraycerSubscriptionSection } from "./traycer-subscription-section";
import { ProviderRateLimitForProvider } from "./provider-rate-limit-section";
import { ProviderMcpTab } from "./provider-mcp-tab";
import type { AntigravityAccountTabContext } from "./antigravity-account-selection";
import { resolveRateLimitFetchEligibility } from "@/lib/rate-limit-providers";
import {
  AddProviderProfileDialog,
  type FailedProviderProfileAttempt,
} from "./add-provider-profile-dialog";
import { ProviderProfileScopedSection } from "./provider-profile-scoped-section";
import { profileControlsHold } from "./provider-profile-controls-hold";
import {
  ProvidersPageSignInHoldProvider,
  useProvidersPageSignInHolds,
} from "./providers-page-sign-in-hold";
import { FallbackCrossLinkRow } from "./fallback/fallback-cross-link-row";
import { ProviderUsageLimitsSection } from "./provider-usage-limits-section";
import {
  PROVIDER_SETTINGS_UNUSABLE_COPY,
  ProviderRowResetAction,
  ProviderSettingsResetAction,
} from "./provider-settings-reset-action";
import { providerRowUnreadableCopy } from "./provider-row-reset-copy";
import {
  defaultSelectedProfileId,
  profileCommitId,
  profileSignInWithheld,
  removedProfilesForProvider,
  resolvedProfileRow,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import { providerCanStartProfileOauth } from "@/components/providers/provider-signin-availability";
import { EnvironmentLocalSignIns } from "@/components/settings/environment/environment-local-sign-ins";
import {
  readLocalProviderSignInMode,
  useLocalProviderSignInMode,
  type LocalProviderSignInMode,
} from "./use-local-provider-sign-in-mode";
import { isProviderAmbientSignedOut } from "@/lib/providers/provider-ambient-auth";
import { usePersonalHostName } from "@/components/settings/personal/personal-page-context";
import { computerNameFromLabel } from "@/lib/host/host-name";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import { LocalProviderSignInDialog } from "./local-provider-sign-in-dialog";
import { ProviderApiKeySection } from "./provider-api-key-section";
import { ProviderEnvOverridesSection } from "./provider-env-overrides-section";
import {
  PROVIDERS_COPY,
  providerTabInputs,
  supportedTabsFor as resolveSupportedTabs,
  tabsForView,
  type ProviderTabKey,
  type ProvidersPanelView,
} from "./provider-settings-tabs";

type ProviderId = ProviderCliState["providerId"];
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { EnvironmentProviderMcpTab } from "@/components/settings/environment/environment-provider-mcp-tab";
import { ConfigurationSourceBoundary } from "@/components/settings/environment/configuration-source-boundary";
import { ProvidersDeepLink } from "./providers-deep-link";

type ProviderProfile = ProviderCliState["profiles"][number];
type ProvidersListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.list"
>;
type ProvidersListQuery = UseQueryResult<ProvidersListResponse, HostRpcError>;
type ProviderListState = ProvidersListResponse["providers"][number];

// The provider to select on mount: the deep-link focus target (mapped from its
// GUI harness id) when one was requested and is present,
// otherwise the first provider in the list.
function initialActiveProviderId(
  providers: readonly ProviderCliState[],
  focusHarnessId: GuiHarnessId | null,
): ProviderId {
  if (focusHarnessId !== null) {
    const match = providers.find(
      (p) => providerIdToGuiHarnessId(p.providerId) === focusHarnessId,
    );
    if (match !== undefined) return match.providerId;
  }
  return providers[0].providerId;
}

/**
 * The tabs `state` shows on the page `view` draws.
 *
 * The key has one place: Account, whenever this provider takes a key.
 * Profiles & Limits stays the profiles and usage tab and does not take the key.
 */
function viewTabs(
  state: ProviderCliState,
  permissionsTab: boolean,
  view: ProvidersPanelView,
): readonly ProviderTabKey[] {
  return tabsForView(
    resolveSupportedTabs(providerTabInputs(state, permissionsTab)),
    view,
  );
}

/** Which page this panel is drawn as; Providers unless a section says so. */
const ProvidersPanelViewContext =
  createContext<ProvidersPanelView>("providers");

const VIEW_COPY: Readonly<
  Record<
    ProvidersPanelView,
    {
      readonly title: string;
      readonly description: string;
      readonly empty: string;
    }
  >
> = {
  providers: {
    ...PROVIDERS_COPY,
    empty: "No providers on this host.",
  },
  "mcp-servers": {
    title: "MCP servers",
    description:
      "The MCP servers each coding agent can use. Yours follow you to every host; one added on this computer stays here until you add it to Personal.",
    empty: "No provider on this host supports MCP servers.",
  },
};

/**
 * Providers on a Local row: the old page whole, about that one computer, so
 * its subtitle names it.
 */
function localProvidersDescription(hostName: string): string {
  return `Sign-ins, keys and tools for each coding agent on ${hostName}.`;
}

/**
 * Settings > Personal > MCP servers: the Providers rail and tab bodies,
 * narrowed to that one tab.
 */
export function McpServersSettingsPanel(): ReactNode {
  return (
    <ProvidersPanelViewContext.Provider value="mcp-servers">
      <ProvidersSettingsPanel />
    </ProvidersPanelViewContext.Provider>
  );
}

// Initial tab for the deep-linked (or first) provider: honor `focusTab` when
// the target supports it, else the first supported tab in
// {@link PROVIDER_TAB_ORDER} (account → usage → general → …).
function initialActiveTab(
  state: ProviderCliState,
  permissionsTab: boolean,
  view: ProvidersPanelView,
  resumedTab: ProviderTabKey | undefined,
): ProviderTabKey {
  const tabs = viewTabs(state, permissionsTab, view);
  // `focusTab` is a plain `string` in the store, so a deep link CAN name the
  // client-only `account` tab even though it is absent from the wire enum.
  const focusTab = useProvidersFocusStore.getState().focusTab ?? resumedTab;
  if (focusTab !== undefined) {
    const match = tabs.find((tab) => tab === focusTab);
    if (match !== undefined) return match;
  }
  return tabs[0] ?? "general";
}

// When switching providers, keep the current tab if the new provider supports
// it; otherwise fall back to that provider's first tab.
function resolveTabForProvider(
  state: ProviderCliState,
  preferred: ProviderTabKey,
  permissionsTab: boolean,
  view: ProvidersPanelView,
): ProviderTabKey {
  const tabs = viewTabs(state, permissionsTab, view);
  if (tabs.includes(preferred)) return preferred;
  return tabs[0] ?? "general";
}

function initialSelectedProfileId(
  profiles: readonly ProviderProfile[],
  removedProfiles: readonly RemovedProviderProfile[],
  focusProfileId: string | null,
): string | null {
  if (focusProfileId !== null) {
    const focused = focusedSettingsProfile(
      profiles,
      removedProfiles,
      focusProfileId,
    );
    if (focused !== null) return profileCommitId(focused);
  }
  return defaultSelectedProfileId(profiles);
}

/** A removed or unknown id focuses nothing; the page opens on its first row. */
function focusedSettingsProfile(
  profiles: readonly ProviderProfile[],
  removedProfiles: readonly RemovedProviderProfile[],
  focusProfileId: string,
): ProviderProfile | null {
  return resolvedProfileRow(
    profiles,
    removedProfiles,
    focusProfileId === AMBIENT_PROFILE_ID_SENTINEL ? null : focusProfileId,
  );
}

// NOTE: the per-tab "has content" dot that used to render here is gone on
// purpose, not by oversight. It claimed "this tab holds something" but could
// not tell the truth about it: `general` lit up for every CLI-backed provider
// (candidates are never empty) INCLUDING cursor/amp, whose tab rendered
// nothing; `usage` lit up unconditionally for every rate-limit-capable
// provider whether or not anything was configured; and mcp/plugins/skills -
// the only three tabs that hold user-installed content - were hardcoded to
// never light up, so the tabs with real content were the ones that looked
// empty. It also drew in `bg-primary`, reading as "needs attention" for what
// was at best "is configured", using the same 1.5-unit dot the provider rail
// already spends on "provider disabled".
//
// If a per-tab signal comes back, split the two meanings and keep them split:
// a muted COUNT on mcp/plugins/skills once their list query is cached, and a
// warning-toned dot reserved for genuine attention (expired auth, config
// parse failure). Never one glyph for both.

function hasPendingProviderProbe(
  providers: readonly ProviderCliState[],
): boolean {
  return providers.some(
    (provider) =>
      // A disabled provider's probes are irrelevant (the host clears these
      // flags for disabled providers at the wire boundary); don't render a
      // stuck "checking…" for one, and stay correct against an older host that
      // still surfaces the flags.
      provider.enabled &&
      (provider.authPending ||
        provider.availabilityPending ||
        provider.candidates.some((candidate) => candidate.versionPending)),
  );
}

function latestProviderCheckedAt(
  providers: readonly ProviderCliState[],
): number | null {
  return providers.reduce<number | null>((latest, provider) => {
    if (provider.checkedAt === null) return latest;
    if (latest === null) return provider.checkedAt;
    return Math.max(latest, provider.checkedAt);
  }, null);
}

function ProviderLastChecked({
  checkedAt,
  checking,
}: {
  readonly checkedAt: number | null;
  readonly checking: boolean;
}) {
  if (checking) {
    return (
      <span className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
        <MutedAgentSpinner />
        Checking providers
      </span>
    );
  }
  if (checkedAt === null) return null;
  return <ProviderCheckedTimestamp checkedAt={checkedAt} />;
}

function ProviderCheckedTimestamp({
  checkedAt,
}: {
  readonly checkedAt: number;
}) {
  const relative = useRelativeTimestamp(checkedAt);
  return (
    <span className="text-ui-xs text-muted-foreground">
      Checked {relative.toLocaleLowerCase()}
    </span>
  );
}

export function ProvidersSettingsPanel() {
  const source = useConfigurationSource();
  const view = useContext(ProvidersPanelViewContext);
  if (source.kind === "pool") {
    if (view === "mcp-servers") return <EnvironmentMcpServersPage />;
    return (
      <ProvidersDeepLink shownHostId={null}>
        <EnvironmentProviderSource key={source.environmentId} />
      </ProvidersDeepLink>
    );
  }
  return <HostProvidersSettingsPanel />;
}

function HostProvidersSettingsPanel() {
  const scope = usePersonalComputerScope();
  // Scope the whole panel (list + refresh + every provider mutation) to the
  // host this page is showing by re-providing the runtime client for this
  // subtree; the provider hooks all read `useHostClient()`, so none need a
  // client prop.
  //
  // Through the shared hook, not a copy of it. This panel used to inline the
  // rule — the same two guards, byte for byte — and that copy is why the
  // post-P4.2 `following` fix had to be made in two places to be true, which
  // is exactly how a rule ends up wrong in one of them. The hook states which
  // statuses re-provide and why.
  const scopedBinding = useScopedHostBinding(scope);

  // A deep link that already knows which machine needs attention — the
  // composer's provider re-auth banner knows exactly whose profile expired —
  // moves Settings to that machine's configuration before anything below
  // mounts, so the rail that consumes the rest of the intent first mounts
  // already pointed at it. The hold is READ LIVE from the store, never
  // captured at mount:
  //
  //   - The rail's mount effect consumes and clears the provider/profile half
  //     of the intent, and child passive effects run BEFORE the parent's — so
  //     a rail mounted for host A would consume the intent there (in the worst
  //     case starting a re-auth sign-in against A) one commit before Settings
  //     could move to B. The hold removes that race rather than outrunning it.
  //   - The panel OUTLIVES its mount. The top-level keep-alive host retains
  //     this component while its tab is hidden, so a re-auth banner click
  //     arms a new intent with no fresh mount to capture it.
  //
  // The hold sits outside the re-provided binding: it reads Settings' own
  // scope, never the page's host.
  const inner = (
    <ProvidersSettingsPanelInner
      scope={scope}
      hostId={scope.hostId}
      isSelectedHostLocal={scope.host?.isLocalMachine ?? false}
    />
  );
  return (
    <ScopedLocalSignInOwner scope={scope}>
      <ProvidersDeepLink shownHostId={scope.hostId}>
        {scopedBinding === null ? (
          inner
        ) : (
          <HostRuntimeContext.Provider value={scopedBinding}>
            {inner}
          </HostRuntimeContext.Provider>
        )}
      </ProvidersDeepLink>
    </ScopedLocalSignInOwner>
  );
}

function ProvidersSettingsPanelInner({
  scope,
  hostId,
  isSelectedHostLocal,
}: {
  readonly scope: HostScope;
  readonly hostId: string | null;
  readonly isSelectedHostLocal: boolean;
}) {
  const view = useContext(ProvidersPanelViewContext);
  const copy = VIEW_COPY[view];
  // On Traycer cloud with no computer listed, this view has nothing to read:
  // one line, the way to a computer, and no sentence.
  const noComputer =
    useServedByCloud() &&
    scope.host === null &&
    scope.status !== "vanished" &&
    !scope.isLoading &&
    !scope.listsFailed;
  const pick = useEnvironmentPick();
  const description =
    view === "providers" && pick.kind === "local"
      ? localProvidersDescription(pick.hostName)
      : copy.description;
  return (
    <ProvidersShell
      title={copy.title}
      description={description}
      // No host readout here — the sidebar states the scoped host one row
      // above and repeating it was the same fact printed twice.
      //
      // The global status DOES belong here: it reports a max over every
      // provider and refreshes all of them, and inside the card it sat beside
      // the selected provider's Enabled toggle and read as that provider's own.
      //
      // It renders only on a USABLE scope, which is the whole safety argument.
      // `headerAction` is a sibling of the gate, so it is not gated - and the
      // old bug was mounting these hooks here unconditionally: on `connecting`,
      // `unreachable` or `vanished` there is no client, `useHostClient()` falls
      // back to the ambient one, and Refresh re-probed and rewrote THAT host's
      // provider list while the page named another.
      //
      // `isHostScopeUsable` is the repo's own name for this - "what may be
      // MOUNTED", as its own comment puts it - and it is the same rule the
      // body's controls already mount under, so the header cannot be safe by a
      // different standard than the thing below it.
      //
      // The two usable states are correct for DIFFERENT reasons: `ready`
      // re-provides its own client through `HostRuntimeContext`, which wraps
      // this entire shell INCLUDING the header, while `following` needs no
      // override precisely because the ambient client already IS the scoped
      // host's. Gating on `ready` alone would hide the control in the ordinary
      // no-explicit-pick case.
      //
      // The Secrets link does not read a host, so it stays up on every scope.
      // The status DOES belong here and only on a usable scope: it reports a
      // max over every provider and refreshes all of them. Settings live in
      // the body (the Model list timeout is in each provider's CLI & Args).
      headerAction={
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          <OpenSecretsLink />
          {isHostScopeUsable(scope.status) ? <ProvidersGlobalStatus /> : null}
        </div>
      }
    >
      {noComputer ? (
        <div className="px-5 py-6">
          <ConnectComputerAction beforeOpen={null} size="sm" />
        </div>
      ) : (
        <HostScopeGate
          scope={scope}
          skeleton={<HostScopeConnecting hostName={scope.hostLabel} />}
        >
          <ProvidersScopedContent
            hostId={hostId}
            isSelectedHostLocal={isSelectedHostLocal}
          />
        </HostScopeGate>
      )}
    </ProvidersShell>
  );
}

/**
 * "All providers · Checked …" plus Refresh, for the panel heading row.
 *
 * Named for its SCOPE because that is what was unclear: `checkedAt` is a max
 * over every provider and Refresh re-probes all of them, which read as
 * per-provider when it sat at the card's top-right.
 *
 * Mounted only on a USABLE scope - see `headerAction` above. Its hooks resolve
 * `useHostClient()`, so on `connecting` / `unreachable` / `vanished` they would
 * resolve the ambient host instead of the one the page names.
 */
function OpenSecretsLink(): ReactNode {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-auto min-w-0 max-w-full shrink whitespace-normal"
      onClick={() => {
        navigateToSettingsSection("secrets");
      }}
    >
      Open Secrets
    </Button>
  );
}

function ProvidersGlobalStatus(): ReactNode {
  // SUBSCRIBED, like the body's instance. `subscribed: false` was avoiding a
  // duplicate that does not exist - two observers of one key share a fetch -
  // while buying a real defect: an unsubscribed observer renders the cache at
  // mount and then ignores it, so a refresh would update the rows below and
  // leave this row's "Checked …" and its spinner frozen on the old answer.
  // That is precisely the state this control exists to report.
  const query = useProvidersList({ enabled: true, subscribed: true });
  const providers = query.data?.providers ?? [];
  const checking = query.isFetching || hasPendingProviderProbe(providers);
  const refreshProviders = useRefreshProviders();
  return (
    <div
      className="flex items-center gap-2"
      data-testid="providers-global-status"
    >
      <span className="text-ui-xs font-medium text-muted-foreground">
        All providers
      </span>
      <ProviderLastChecked
        checkedAt={latestProviderCheckedAt(providers)}
        checking={checking}
      />
      <RefreshIconButton
        onRefresh={refreshProviders}
        label="Refresh all providers"
        refreshing={checking}
      />
    </div>
  );
}

/**
 * Everything that talks to the scoped host, mounted only once the gate has
 * proven there is a client behind the name.
 */
function ProvidersScopedContent({
  hostId,
  isSelectedHostLocal,
}: {
  readonly hostId: string | null;
  readonly isSelectedHostLocal: boolean;
}): ReactNode {
  const query = useProvidersList({ enabled: true, subscribed: true });
  return (
    // `h-full` / `min-h-0` from `md` up only. They are the two halves of the
    // inner-scroll model: `h-full` hands the card's height down, and `min-h-0`
    // lets the levels below shrink past their content so the pane can scroll
    // instead of the page. Both only mean anything against a bounded card, and
    // together they make this subtree follow the height it is given rather than
    // its own contents. Below `md` there is no such card, so neither is claimed
    // and the content sizes itself.
    <div className="flex flex-col md:h-full md:min-h-0">
      <div className="flex-1 md:min-h-0">
        <ProvidersPanelBody
          query={query}
          hostId={hostId}
          isSelectedHostLocal={isSelectedHostLocal}
        />
      </div>
    </div>
  );
}

function ProvidersPanelBody({
  query,
  hostId,
  isSelectedHostLocal,
}: {
  readonly query: ProvidersListQuery;
  readonly hostId: string | null;
  readonly isSelectedHostLocal: boolean;
}): ReactNode {
  const view = useContext(ProvidersPanelViewContext);
  const { canReset, wholeFileUnreadable, unreadableProviderIds } =
    useProviderSettingsFileResets(hostId);
  const antigravityAccountTabsAllowed =
    useAntigravityAccountTabsAllowed(hostId);
  const signInWaiting = useSignInWaitingOnHost(hostId);
  const signInHolds = useProvidersPageSignInHolds();
  const localSignIn = useContext(ScopedLocalSignInContext);
  if (query.isPending) {
    return (
      <div className="flex items-center gap-2 px-6 py-8 text-ui-sm text-muted-foreground">
        <MutedAgentSpinner /> Loading providers
      </div>
    );
  }
  let list: ProvidersListResponse;
  if (query.isError) {
    const kept = listKeptForSignIn(
      query,
      signInWaiting,
      signInHolds.held,
      localSignIn,
    );
    if (kept === undefined) {
      // A PRE-SEND transport failure says nothing about the RPC or the host's
      // version - the request was never put on the wire. On a remote host this
      // is routinely just the session's first dial still in flight, and the
      // ready boundary refetches this query the moment the session is up, so
      // describe the connection instead of blaming the host.
      //
      // Deliberately the `RetryableTransportError` subclass and not its
      // `HostTransportFailureError` base: an AMBIGUOUS post-send drop (the
      // socket died after the request frame went out) keeps the base class
      // precisely because nothing may assume it will resolve itself. Nothing
      // refetches it either - `useHostQuery` pins `retry: false`, and a healthy
      // independent stream connection need not emit any recovery event - so
      // showing it as "connecting" would park the panel on a spinner that never
      // resolves and offers no way to report the fault.
      //
      // REMOTE only, for exactly the same reason. A spinner is a promise that
      // something will refetch, and only the remote path can keep it: the
      // messenger holds a remote binding for the selected host whose ready
      // boundary invalidates this query (`subscribeRemoteAvailability` ->
      // `onRemoteAvailabilityRecovered`). A local host has no such binding, and
      // by the time this error arrives the retry wrapper has already spent its
      // whole budget - its final attempt rethrows unchanged, so "retryable" here
      // describes what the class of failure WAS, not that anything is still
      // retrying. The only thing that could refetch a local host is a durable
      // stream tab that happens to be bound to it, which Settings cannot assume
      // exists. So local falls through to the actionable card, which at worst
      // shows a recoverable fault with a way out and is replaced the moment a
      // recovery invalidation does land.
      //
      // A remote host that dialed and then went TERMINAL - an incompatible
      // handshake, a rejected credential, the reconnect cap -
      // owes no boundary either, and would strand this spinner just as badly.
      // That case never PERSISTS here, enforced at two layers. New requests:
      // `RemoteSession.sendUnary` rejects a closed session as a non-retryable
      // `HostTransportFailureError` - and, since it now AWAITS a session that is
      // merely dialing, a retryable error reaching this branch means a whole
      // attach attempt failed with another already armed on backoff. Either way
      // the class keeps meaning "still dialing" here. The query that already
      // CACHED a retryable error from racing the dial:
      // `RuntimeHostMessenger` records the terminal verdict, fires one
      // host-scope invalidation, and rejects the resulting refetch with the
      // verdict instead of transparently redialing - without that, the refetch
      // would race a FRESH dial, cache "retryable" again, and spin forever.
      if (
        query.error instanceof RetryableTransportError &&
        !isSelectedHostLocal
      ) {
        return (
          <div className="flex items-center gap-2 px-6 py-8 text-ui-sm text-muted-foreground">
            <MutedAgentSpinner />
            Connecting to the remote host…
          </div>
        );
      }
      // The host read its provider-settings file and failed - which it now
      // says rather than answering with a synthesized all-disabled list. The
      // generic card below would report it as an unexplained fault for a
      // transient `EIO` and offer no reset: `useHostQuery` pins
      // `retry: false` on this query's condition-poll branch, so nothing
      // refetches on its own and the panel would sit on a wrong explanation
      // until the user navigated away. The host already retried the read once
      // itself, so this is a second attempt seconds later, not a first.
      if (isProviderSettingsUnreadableError(query.error)) {
        return (
          <div className="flex flex-wrap items-center gap-2 px-6 py-8 text-ui-sm text-destructive">
            {PROVIDER_SETTINGS_UNREADABLE_COPY}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              Retry
            </Button>
            {canReset ? <ProviderSettingsResetAction /> : null}
          </div>
        );
      }
      // Each card says only what happened. The version sentence is reserved
      // for the one verdict that proves a version gap: a host that was blocked
      // or unreachable used to be told to update, and a current host has no
      // update to find. `retry: false` on this query means nothing refetches on
      // its own, so every card that is not a version gap carries Retry.
      if (query.error.code === "E_HOST_UNSUPPORTED") {
        return (
          <div className="px-6 py-8 text-ui-sm text-destructive">
            {HOST_UNSUPPORTED_MESSAGE}
          </div>
        );
      }
      const retryButton = (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (hostId !== null) redialHostForRetry(hostId);
            void query.refetch();
          }}
          disabled={query.isFetching}
        >
          Retry
        </Button>
      );
      if (isHostTransportFailure(query.error)) {
        return (
          <div className="flex flex-wrap items-center gap-2 px-6 py-8 text-ui-sm text-destructive">
            Couldn't reach the host.
            {retryButton}
          </div>
        );
      }
      return (
        <div className="flex flex-wrap items-center gap-2 px-6 py-8 text-ui-sm text-destructive">
          {PROVIDER_STATE_UNREADABLE_COPY}
          {retryButton}
          <ReportIssueAction
            context={createReportIssueContext({
              title: "Couldn't load provider state",
              message: null,
              code: query.error.code,
              source: "Providers",
            })}
            presentation="link"
            className={undefined}
          />
        </div>
      );
    }
    list = kept;
  } else {
    list = query.data;
  }
  if (list.providers.length === 0) {
    return (
      <div className="px-6 py-8 text-ui-sm text-muted-foreground">
        No providers reported by the host.
      </div>
    );
  }
  const hostProviders = antigravityAccountTabsAllowed
    ? list.providers
    : list.providers.map((state) =>
        stripAntigravityNativeCapabilitiesForPreV1016(state),
      );
  // On MCP servers and Skills, only the providers that have that tab: the
  // permissions tab is never one of them, so its gate does not matter here.
  const providers =
    view === "providers"
      ? hostProviders.map((state) =>
          state.profiles.some(
            (profile) =>
              profile.kind === "managed" &&
              profile.terminalOnThisComputer === true,
          )
            ? {
                ...state,
                profiles: state.profiles.filter(
                  (profile) => profile.kind !== "ambient",
                ),
              }
            : state,
        )
      : hostProviders.filter(
          (state) => viewTabs(state, false, view).length > 0,
        );
  if (providers.length === 0) {
    return (
      <div className="px-6 py-8 text-ui-sm text-muted-foreground">
        {VIEW_COPY[view].empty}
      </div>
    );
  }
  const rail = (
    <ProvidersPageSignInHoldProvider value={signInHolds.hold}>
      <ProvidersRailLayout
        providers={providers}
        profileRecordsEnvironmentId={list.profileRecordsEnvironmentId}
        hostId={hostId}
        isSelectedHostLocal={isSelectedHostLocal}
      />
    </ProvidersPageSignInHoldProvider>
  );
  if (!canReset || !wholeFileUnreadable) {
    return (
      <UnreadableProviderRows
        providers={list.providers}
        unreadableProviderIds={unreadableProviderIds}
        rail={rail}
      />
    );
  }
  return (
    <div className="flex flex-col gap-3 md:h-full md:min-h-0">
      <div
        role="alert"
        className="mx-6 mt-4 flex flex-wrap items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
      >
        <span className="min-w-0 flex-1">
          {PROVIDER_SETTINGS_UNUSABLE_COPY}
        </span>
        <ProviderSettingsResetAction />
      </div>
      <div className="flex-1 md:min-h-0">{rail}</div>
    </div>
  );
}

/**
 * The last list, kept through a failed read while a sign-in still needs this
 * page. A sign-in dialog of this page that holds an attempt keeps it through
 * any failed read: the dialog lives in the page, the read that failed can be
 * the one its named result waits on, and the dialog offers that read again.
 * A wait out on this page's host from anywhere else outlasts the host going
 * away (it is asked again once the host is back), so a read the host's
 * absence failed (unreachable, or closed by its own restart) keeps the page
 * as it was. Otherwise there is nothing to keep.
 */
function listKeptForSignIn(
  query: ProvidersListQuery,
  signInWaiting: boolean,
  signInHeld: boolean,
  localSignIn: Pick<ScopedLocalSignInContextValue, "attempt"> | null,
): ProvidersListResponse | undefined {
  if (!query.isError) return undefined;
  if (signInHeld) return query.data;
  return (signInWaiting || Boolean(localSignIn?.attempt)) &&
    lostWithHost(query.error)
    ? query.data
    : undefined;
}

const NO_UNREADABLE_PROVIDER_IDS: readonly string[] = [];

function useAntigravityAccountTabsAllowed(hostId: string | null): boolean {
  const listVersion = useHostMethodSchemaVersion(hostId, "providers.list");
  const mutateVersion = useHostMethodSchemaVersion(
    hostId,
    "providers.nativeMutate",
  );
  const mutateSupport = useHostMethodSupport(hostId, "providers.nativeMutate");
  if (mutateSupport === false) return false;
  if (
    listVersion !== null &&
    !negotiatedVersionMeetsRequirement(
      listVersion,
      ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
    )
  ) {
    return false;
  }
  if (
    mutateVersion !== null &&
    !negotiatedVersionMeetsRequirement(
      mutateVersion,
      ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Which of the two settings-file resets the scoped host offers, and the status
 * read both hang off.
 *
 * The whole-document reset is offered only by a host that has it, and only
 * where that host says the WHOLE settings document is unusable: a read fault
 * fails the list, while a document that does not parse is answered normally -
 * every provider at its default - so only the status read can tell that apart
 * from a user who switched them off.
 *
 * The per-provider reset of one unreadable row rides on the same read (1.1
 * names the rows; an older host's answer is upgraded to an empty list), so the
 * read runs when either reset is available, and the rows it names count only
 * where `resetProvider` does.
 */
function useProviderSettingsFileResets(hostId: string | null): {
  readonly canReset: boolean;
  /** The status read says the WHOLE document is unusable. */
  readonly wholeFileUnreadable: boolean;
  readonly unreadableProviderIds: readonly string[];
} {
  const supportsReset = useHostSupportsMethod(
    hostId,
    "providers.settingsFile.reset",
  );
  const supportsStatus = useHostSupportsMethod(
    hostId,
    "providers.settingsFile.status",
  );
  const supportsRowReset = useHostSupportsMethod(
    hostId,
    "providers.settingsFile.resetProvider",
  );
  const canReset = supportsReset && supportsStatus;
  const canResetRow = supportsRowReset && supportsStatus;
  const settingsFileStatus = useProvidersSettingsFileStatus(
    canReset || canResetRow,
  );
  const listed = settingsFileStatus.data?.unreadableProviderIds;
  return {
    canReset,
    wholeFileUnreadable: settingsFileStatus.data?.unreadable === true,
    unreadableProviderIds:
      canResetRow && listed !== undefined ? listed : NO_UNREADABLE_PROVIDER_IDS,
  };
}

/**
 * One warning banner per provider whose own row the host cannot read, each with
 * that provider's reset, above the rail. Only providers this list names: an id
 * the host reports that this build has no provider for has no row here to
 * reset either.
 */
function UnreadableProviderRows({
  providers,
  unreadableProviderIds,
  rail,
}: {
  readonly providers: readonly ProviderListState[];
  readonly unreadableProviderIds: readonly string[];
  readonly rail: ReactNode;
}): ReactNode {
  const unreadableIds = new Set(unreadableProviderIds);
  const unreadableRows = providers.filter((state) =>
    unreadableIds.has(state.providerId),
  );
  if (unreadableRows.length === 0) return rail;
  return (
    <div className="flex flex-col gap-3 md:h-full md:min-h-0">
      {unreadableRows.map((state) => {
        const label = PROVIDER_DISPLAY_NAMES[state.providerId];
        return (
          <div
            key={state.providerId}
            role="alert"
            className="mx-6 mt-4 flex flex-wrap items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
          >
            <span className="min-w-0 flex-1">
              {providerRowUnreadableCopy(label)}
            </span>
            <ProviderRowResetAction
              providerId={state.providerId}
              providerLabel={label}
            />
          </div>
        );
      })}
      <div className="flex-1 md:min-h-0">{rail}</div>
    </div>
  );
}

function ProvidersRailLayout({
  providers,
  profileRecordsEnvironmentId,
  hostId,
  isSelectedHostLocal,
}: {
  readonly providers: readonly ProviderListState[];
  readonly profileRecordsEnvironmentId: string | undefined;
  readonly hostId: string | null;
  readonly isSelectedHostLocal: boolean;
}) {
  const view = useContext(ProvidersPanelViewContext);
  const localSignIn = useContext(ScopedLocalSignInContext);
  const orderedProviders = useMemo(
    () => sortProviderStatesByProviderOrder(providers),
    [providers],
  );
  const [initialFocus, setInitialFocus] = useState(() => {
    const focus = useProvidersFocusStore.getState();
    // The intent is consumed only by the rail of the host it NAMES. A profile
    // deep link whose target is unreachable never mounts a rail
    // there, so the harness / profile / sign-in halves stay armed; without
    // this check the next reachable host the user picked consumed them and
    // could start an automatic sign-in on that machine whenever the same
    // profile id existed. `null` target = "no host in particular".
    if (
      focus.focusTargetHostId !== null &&
      focus.focusTargetHostId !== hostId
    ) {
      return { harnessId: null, profileId: null, startSignIn: false };
    }
    return {
      harnessId: focus.focusHarnessId,
      profileId: focus.focusProfileId,
      startSignIn: focus.startSignIn,
    };
  });
  const onInitialSignInOpened = useCallback(() => {
    setInitialFocus((focus) =>
      focus.startSignIn ? { ...focus, startSignIn: false } : focus,
    );
  }, []);
  // A deep-link entry point (e.g. the model picker's "Add API key" CTA) can ask
  // the panel to open on a specific provider (and optional tab) via the focus
  // store. Read both once for the initial selection, then clear so a later
  // manual open starts on the first provider / first tab again.
  const resumedAttempt =
    initialFocus.harnessId === null ? localSignIn?.attempt : null;
  const initialHarnessId = resumedAttempt
    ? providerIdToGuiHarnessId(resumedAttempt.state.providerId)
    : initialFocus.harnessId;
  const [activeId, setActiveId] = useState<ProviderId>(() =>
    initialActiveProviderId(orderedProviders, initialHarnessId),
  );
  const active =
    orderedProviders.find((p) => p.providerId === activeId) ??
    orderedProviders[0];
  // Same provider id as `activeId` above, deliberately: the default tab is now
  // provider-dependent (account → usage → …), so deriving it from the rail's
  // first provider lands the deep link on the wrong tab. The "Add API key" CTA
  // sets `focusHarnessId` with no `focusTab`; with a first provider defaulting
  // to `usage`, a focused provider that also supports `usage` would keep
  // "Profiles & Limits" instead of opening its own first tab, "Account" — the
  // one field the CTA exists to reach. When the deep link is not consumed (no
  // focus, or a different host) `initialFocus.harnessId` is already null, so
  // this stays the rail's first provider.
  // Whether the Permissions tab is drawn at all: only a host that supports
  // auto mode has a judge to name. Every provider gets the tab then - the
  // section inside decides between a switch, a read-only line and the
  // can't-write panel - so the flag is one boolean for the whole rail, not a
  // per-provider lookup. While the catalog is loading it reads `false` and the
  // tab appears when the rows land; the active tab is re-resolved against the
  // live list on every render.
  //
  // **Derived from the negotiated catalog LINE, not from `autoJudge.get` and
  // not from the rows.** Two corrections, in order.
  //
  // It first gated on `autoJudge.get`, which is a different question one method
  // over: that method names the HOST-WIDE judge (which agent runs Traycer's
  // judge on this machine), while the tab's own content is the PER-PROVIDER
  // classifier choice behind `providers.setAutoJudge`. RPC support is
  // negotiated per method, so a host answering the setter and a
  // `nativeAutoJudge` row while not advertising the host-wide getter had the
  // tab removed above the section that handles exactly that case.
  //
  // It then gated on `auto` appearing in the catalog's UNION of
  // `supportedPermissionModes`, which is wrong for a reason the empty-array
  // work made visible: an unconstrained row (`[]`) is one the host accepts
  // every mode on, and it contributes nothing to a union - so a catalog of
  // unconstrained rows names no modes and the union test hides the tab on
  // precisely the host that would run Auto.
  //
  // The line is the fact that survives both. `auto` became expressible in
  // `supportedPermissionModes` at `agent.gui.listHarnesses@9.1`, so the
  // negotiated minor says whether this machine HAS Auto mode, independently of
  // what any row chooses to constrain. Whether a given provider then declines
  // the mode is a per-provider fact the tab's own content already answers -
  // switch, read-only line, or can't-write panel.
  //
  // An unrecorded handshake reads `false` and the tab appears once the first
  // RPC to this host lands, which is the same hold the previous two gates had.
  const listHarnessesLine = useHostMethodSchemaVersion(
    hostId,
    "agent.gui.listHarnesses",
  );
  const permissionsTab = catalogLineKnowsAutoMode(listHarnessesLine);
  const [activeTab, setActiveTab] = useState<ProviderTabKey>(() =>
    initialActiveTab(active, permissionsTab, view, resumedAttempt?.tab),
  );
  useEffect(() => {
    const store = useProvidersFocusStore.getState();
    store.clearFocusHarnessId();
    store.clearFocusTab();
  }, []);
  const resolvedTab = resolveTabForProvider(
    active,
    activeTab,
    permissionsTab,
    view,
  );

  const onSelectProvider = (providerId: ProviderId): void => {
    if (providerId !== active.providerId) localSignIn?.close();
    setInitialFocus({ harnessId: null, profileId: null, startSignIn: false });
    setActiveId(providerId);
    const next =
      orderedProviders.find((p) => p.providerId === providerId) ??
      orderedProviders[0];
    setActiveTab(resolveTabForProvider(next, activeTab, permissionsTab, view));
  };

  return (
    <ProvidersLayout
      rows={orderedProviders.map((state) => ({
        providerId: state.providerId,
        enabled: state.enabled,
        subtitle: providerRailStateWord(state),
      }))}
      providerId={active.providerId}
      onSelect={onSelectProvider}
    >
      <ProviderDetail
        key={`${hostId}:${active.providerId}`}
        state={active}
        providers={orderedProviders}
        profileRecordsEnvironmentId={profileRecordsEnvironmentId}
        activeTab={resolvedTab}
        onActiveTabChange={setActiveTab}
        hostId={hostId}
        isSelectedHostLocal={isSelectedHostLocal}
        initialProfileId={initialFocus.profileId}
        initialSignIn={initialFocus.startSignIn}
        onInitialSignInOpened={onInitialSignInOpened}
        permissionsTab={permissionsTab}
      />
    </ProvidersLayout>
  );
}

// Gates the subscription card to the Traycer provider here (not via an inline
// ternary in ProviderDetail) so the credits query never fires while viewing
// another provider, and ProviderDetail's branch count stays put.
function TraycerSubscriptionForProvider({
  providerId,
}: {
  readonly providerId: ProviderId;
}): ReactNode {
  if (providerId !== "traycer") return null;
  return <TraycerSubscriptionSection />;
}

interface ScopedLocalSignInInput {
  readonly state: ProviderListState;
  readonly hostId: string | null;
  readonly isSelectedHostLocal: boolean;
  readonly activeTab: ProviderTabKey;
  readonly initialProfileId: string | null;
  readonly initialSignIn: boolean;
  readonly onInitialSignInOpened: () => void;
}

interface ScopedLocalSignInRequest {
  readonly hostId: string;
  readonly hostName: string;
  readonly state: ProviderListState;
  readonly isSelectedHostLocal: boolean;
  readonly mode: LocalProviderSignInMode;
  readonly tab: ProviderTabKey;
}

interface ScopedLocalSignInAttempt extends ScopedLocalSignInRequest {
  readonly pickValue: string;
  readonly servingHostId: string | null;
}

interface ScopedLocalSignInContextValue {
  readonly attempt: ScopedLocalSignInAttempt | null;
  readonly open: (request: ScopedLocalSignInRequest) => void;
  readonly close: () => void;
}

const ScopedLocalSignInContext =
  createContext<ScopedLocalSignInContextValue | null>(null);

function scopedLocalSignInMatchesFocus(
  attempt: ScopedLocalSignInAttempt,
  focusTargetHostId: string | null,
  focusHarnessId: GuiHarnessId | null,
): boolean {
  return (
    (focusTargetHostId === null || focusTargetHostId === attempt.hostId) &&
    (focusHarnessId === null ||
      focusHarnessId === providerIdToGuiHarnessId(attempt.state.providerId))
  );
}

function ScopedLocalSignInOwner(props: {
  readonly scope: HostScope;
  readonly children: ReactNode;
}): ReactNode {
  const { scope, children } = props;
  const pick = useEnvironmentPick();
  const pickValue = environmentPickValue(pick);
  const servingHostId = useEffectiveHostId();
  const selectedHostId = pick.kind === "local" ? pick.hostId : scope.hostId;
  const scopeUsable =
    isHostScopeUsable(scope.status) && !hostScopeNeedsUpdate(scope.host);
  const focusTargetHostId = useProvidersFocusStore(
    (state) => state.focusTargetHostId,
  );
  const focusHarnessId = useProvidersFocusStore(
    (state) => state.focusHarnessId,
  );
  const [attempt, setAttempt] = useState<ScopedLocalSignInAttempt | null>(null);
  const active =
    attempt !== null &&
    scope.status !== "vanished" &&
    attempt.hostId === selectedHostId &&
    scopedLocalSignInMatchesFocus(attempt, focusTargetHostId, focusHarnessId)
      ? attempt
      : null;
  if (active !== attempt) setAttempt(null);
  const open = useCallback(
    (next: ScopedLocalSignInRequest) => {
      if (
        scopeUsable &&
        scope.hostId === next.hostId &&
        selectedHostId === next.hostId
      )
        setAttempt(
          (current) => current ?? { ...next, pickValue, servingHostId },
        );
    },
    [scopeUsable, scope.hostId, selectedHostId, pickValue, servingHostId],
  );
  const close = useCallback(() => setAttempt(null), []);
  const context = useMemo(
    () => ({ attempt: active, open, close }),
    [active, open, close],
  );
  return (
    <ScopedLocalSignInContext.Provider value={context}>
      {children}
      {/* The scoped page can detach its runtime and effects while this host is away. */}
      {active === null ? null : (
        <ScopedLocalSignInDialog
          key={`${active.hostId}:${active.state.providerId}`}
          attempt={active}
          scopeUsable={scopeUsable ? scope.hostId === active.hostId : false}
          readHostAtDispatch={scope.readHostAtDispatch}
          onClose={() =>
            setAttempt((current) => (current === active ? null : current))
          }
        />
      )}
    </ScopedLocalSignInContext.Provider>
  );
}

function scopedLocalSignInSelectionIsCurrent(
  attempt: ScopedLocalSignInAttempt,
): boolean {
  const pick = readEnvironmentPickSnapshot();
  const { pendingHostId } = useSettingsHostScopeStore.getState();
  const { focusTargetHostId, focusHarnessId } =
    useProvidersFocusStore.getState();
  return (
    environmentPickValue(pick) === attempt.pickValue &&
    (pendingHostId === null || pendingHostId === attempt.hostId) &&
    scopedLocalSignInMatchesFocus(attempt, focusTargetHostId, focusHarnessId) &&
    (pick.kind === "local" ||
      readEffectiveHostIdSnapshot() === attempt.servingHostId)
  );
}

function ScopedLocalSignInDialog(props: {
  readonly attempt: ScopedLocalSignInAttempt;
  readonly scopeUsable: boolean;
  readonly readHostAtDispatch: HostScope["readHostAtDispatch"];
  readonly onClose: () => void;
}): ReactNode {
  const { attempt, scopeUsable, readHostAtDispatch, onClose } = props;
  const { hostId, hostName, mode, isSelectedHostLocal } = attempt;
  const client = useHostClientForHostId(hostId);
  const readiness = useReactiveHostReadiness(client);
  const ready =
    scopeUsable && readiness.hostId === hostId && readiness.canExecute;
  const concealed = usePortalConcealed();
  const readyRef = useRef(false);
  useLayoutEffect(() => {
    readyRef.current = ready;
    return () => {
      readyRef.current = false;
    };
  }, [ready]);
  const queryClient = useQueryClient();
  const listKey = providersListQueryKey(hostId);
  const { data, isSuccess } = useProvidersListForClient(client, {
    enabled: false,
    subscribed: true,
  });
  const state = data?.providers.find(
    (provider) => provider.providerId === attempt.state.providerId,
  );
  const availableMode = useLocalProviderSignInMode(
    state,
    hostId,
    isSelectedHostLocal,
  );
  const canRetry =
    ready &&
    isSuccess &&
    availableMode === mode &&
    state !== undefined &&
    scopedLocalSignInNeeded(state);
  return (
    <PortalConcealmentProvider value={concealed || !ready}>
      <LocalProviderSignInDialog
        state={state ?? attempt.state}
        hostId={hostId}
        hostName={hostName}
        mode={mode}
        canRetry={canRetry}
        admitScopedStart={() =>
          Promise.resolve({
            signal: guardHostDispatch(AbortSignal.any([]), () => {
              // A list can settle while this start is still in the host FIFO,
              // before React renders the updated eligibility.
              const report =
                queryClient.getQueryState<ProvidersListResponse>(listKey);
              if (report?.status !== "success") return false;
              const current = report.data?.providers.find(
                (provider) => provider.providerId === attempt.state.providerId,
              );
              const currentReadiness = readHostReadiness(client);
              return (
                readyRef.current &&
                scopedLocalSignInSelectionIsCurrent(attempt) &&
                readHostAtDispatch(hostId)?.hostId === hostId &&
                currentReadiness.hostId === hostId &&
                currentReadiness.canExecute &&
                current !== undefined &&
                scopedLocalSignInNeeded(current) &&
                readLocalProviderSignInMode(
                  current,
                  hostId,
                  isSelectedHostLocal,
                ) === mode
              );
            }),
            release: () => {},
          })
        }
        beforeWrite={null}
        onClose={() => {
          readyRef.current = false;
          onClose();
        }}
      />
    </PortalConcealmentProvider>
  );
}

function scopedLocalSignInFocusMode(
  input: ScopedLocalSignInInput,
  mode: LocalProviderSignInMode | null,
): LocalProviderSignInMode | null {
  const { state, initialProfileId, initialSignIn } = input;
  if (
    !initialSignIn ||
    initialProfileId !== AMBIENT_PROFILE_ID_SENTINEL ||
    mode === null
  )
    return null;
  if (state.localSignIn !== undefined)
    return scopedLocalSignInNeeded(state) ? mode : null;
  const legacyProfileReauth =
    mode === "browser" &&
    state.profiles.some((profile) => profile.kind === "ambient");
  return !legacyProfileReauth && isProviderAmbientSignedOut(state)
    ? mode
    : null;
}

function scopedLocalSignInNeeded(state: ProviderListState): boolean {
  const local = state.localSignIn;
  return local === undefined
    ? isProviderAmbientSignedOut(state)
    : local.status === "signed-out" && local.needsSignIn;
}

function useScopedLocalSignIn(input: ScopedLocalSignInInput): {
  readonly profile: ProviderProfile | undefined;
  readonly disabledProfile: ProviderProfile | undefined;
  readonly rows: ReactNode;
} {
  const {
    state,
    hostId,
    isSelectedHostLocal,
    activeTab,
    onInitialSignInOpened,
  } = input;
  const open = useContext(ScopedLocalSignInContext)?.open;
  const hostName = computerNameFromLabel(usePersonalHostName(), hostId ?? "");
  const needsSignIn = state.localSignIn?.needsSignIn === true;
  const disabledProfile = state.localSignIn?.disabledProfile;
  const availableMode = useLocalProviderSignInMode(
    state,
    hostId,
    isSelectedHostLocal,
  );
  const focusMode = scopedLocalSignInFocusMode(input, availableMode);
  const request = useCallback(
    (mode: LocalProviderSignInMode): void => {
      if (hostId !== null)
        open?.({
          hostId,
          hostName,
          state,
          mode,
          isSelectedHostLocal,
          tab: activeTab,
        });
    },
    [hostId, hostName, open, state, isSelectedHostLocal, activeTab],
  );
  useEffect(() => {
    if (focusMode !== null) {
      request(focusMode);
      onInitialSignInOpened();
    }
  }, [focusMode, onInitialSignInOpened, request]);
  const profile =
    disabledProfile ??
    (state.localSignIn?.status === "signed-in"
      ? state.profiles.find((candidate) => candidate.kind === "ambient")
      : undefined);
  const rows =
    hostId !== null && (needsSignIn || profile !== undefined) ? (
      <EnvironmentLocalSignIns
        inMenu={false}
        canEdit
        rows={[
          {
            computer: {
              hostId,
              name: hostName,
              offline: false,
              authorizeWrite: null,
            },
            state,
            profile: profile ?? null,
          },
        ]}
        onSignIn={() => {
          if (availableMode !== null) request(availableMode);
        }}
      />
    ) : null;
  return { profile, disabledProfile, rows };
}

function startsFocusedProfileReauth(input: {
  readonly initialSignIn: boolean;
  readonly initialProfileId: string | null;
  readonly selectedProfileId: string | null;
  readonly state: ProviderListState;
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly canAddProfile: boolean;
}): boolean {
  const { initialProfileId, state, removedProfiles } = input;
  if (!input.initialSignIn || initialProfileId === null || !input.canAddProfile)
    return false;
  // A focus request may predate a profile entering the waiting state.
  const focusedProfile = focusedSettingsProfile(
    state.profiles,
    removedProfiles,
    initialProfileId,
  );
  if (
    focusedProfile === null ||
    input.selectedProfileId !== profileCommitId(focusedProfile) ||
    profileSignInWithheld(focusedProfile)
  )
    return false;
  if (focusedProfile.kind !== "ambient") return true;
  // A usage response can ask for sign-in before the provider report catches up.
  return (
    focusedProfile.enabled &&
    (state.localSignIn === undefined ||
      state.localSignIn.status === "signed-in")
  );
}

function ProviderDetail({
  state,
  providers,
  profileRecordsEnvironmentId,
  activeTab,
  onActiveTabChange,
  hostId,
  isSelectedHostLocal,
  initialProfileId,
  initialSignIn,
  onInitialSignInOpened,
  permissionsTab,
}: {
  readonly state: ProviderListState;
  readonly providers: readonly ProviderCliState[];
  readonly profileRecordsEnvironmentId: string | undefined;
  readonly activeTab: ProviderTabKey;
  readonly onActiveTabChange: (tab: ProviderTabKey) => void;
  readonly hostId: string | null;
  readonly isSelectedHostLocal: boolean;
  readonly initialProfileId: string | null;
  readonly initialSignIn: boolean;
  readonly onInitialSignInOpened: () => void;
  /** Whether the host supports auto mode, which is what draws the Permissions tab. */
  readonly permissionsTab: boolean;
}) {
  const providerId = state.providerId;
  // Whichever host `useHostClient()` currently resolves to - the app-wide
  // default, or the Settings-selected host if `ProvidersSettingsPanel`
  // re-provided `HostRuntimeContext` for a non-default selection. Every
  // provider mutation in this subtree already reads `useHostClient()`
  // internally to the same effect; the add-profile dialog needs it as an
  // explicit prop since it's also reused by the picker's tab-scoped flow.
  const hostClient = useHostClient();
  // The API-key draft outlives the `account` tab body that renders it. Radix
  // keeps every pane's div in the DOM but unmounts an inactive pane's BODY,
  // so holding this inside the section
  // would blank a pasted key on any tab switch. Held HERE for the same reason
  // `selectedProfileId` is below: `ProvidersRailLayout` keys `<ProviderDetail>`
  // by provider, so a provider switch still discards the draft - a key typed
  // for one provider must never appear in another's field.
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [addProfileOpen, setAddProfileOpen] = useState(false);
  const localSignIn = useScopedLocalSignIn({
    state,
    hostId,
    isSelectedHostLocal,
    activeTab,
    initialProfileId,
    initialSignIn,
    onInitialSignInOpened,
  });
  const [failedProfileAttempt, setFailedProfileAttempt] =
    useState<FailedProviderProfileAttempt | null>(null);
  // Which profile the profile-scoped section is inspecting - local UI state,
  // lifted here (rather than owned by the section itself) so completing the
  // add-profile flow below can jump it straight to the new profile. Resets to
  // ambient/first on every provider switch for free: `ProvidersRailLayout`
  // keys `<ProviderDetail>` by `active.providerId`, remounting this component
  // (and this `useState`'s lazy initializer) whenever the active provider
  // changes.
  const list = useProvidersList({ enabled: true, subscribed: true }).data;
  const removedProfiles = removedProfilesForProvider(list, providerId);
  const localSignInProfile = localSignIn.profile;
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(
    () =>
      initialSelectedProfileId(
        state.profiles,
        removedProfiles,
        initialProfileId,
      ),
  );
  const setProfileEnabled = useAccountProfileSetEnabledForClient(
    hostClient,
    providerId,
    { profiles: state.profiles, environmentId: profileRecordsEnvironmentId },
  );
  const profileEnablementPending = useProviderProfileEnablementPending(
    hostClient,
    providerId,
  );
  const supportsProfileEnablement = useHostSupportsMethod(
    hostId,
    "providers.setProfileEnabled",
  );
  // Whether the detail pane below the header is inert - the Account controls
  // included. The Profiles tab is the one exception (`tab !== "usage"` below)
  // and holds its own controls instead (`ProviderProfileScopedSection`),
  // because one of them has to stay live while the provider is off: the host
  // refuses to turn a provider on while none of its profiles is on, so with
  // every profile off, turning one on is the step this pane's own switch is
  // waiting for. An inert tab would leave that provider off for good.
  //
  // Keyed on the effective `enabled` flag, which is now the only thing it could
  // be keyed on. Not because `false` has a single cause - boot seeding leaves
  // plenty of providers off that nobody ever touched - but because every cause
  // is now a STICKY row: seeded once, or set by the user's toggle, and never
  // re-derived. So the pane is inert precisely when the provider is off, and
  // turning it on is the one gesture that revives it.
  //
  // Under the retired tri-state that did not hold: an auto-undetected provider
  // read disabled from a verdict that could flip under the user without anyone
  // choosing anything, which is why this gate used to read the sticky mode
  // instead of the effective flag.
  const detailPaneInert = !state.enabled;
  const canAddProfile = providerCanStartProfileOauth(
    state,
    isSelectedHostLocal,
  );
  const shouldStartInReauth = startsFocusedProfileReauth({
    initialSignIn,
    initialProfileId,
    selectedProfileId,
    state,
    removedProfiles,
    canAddProfile,
  });
  const tabs = viewTabs(
    state,
    permissionsTab,
    useContext(ProvidersPanelViewContext),
  );
  // Bundled once here (rather than threaded as eight separate props) since
  // only the "usage" ("Profiles & Limits") tab body needs the profile-
  // management surface - the other tabs never see it.
  const openAddProfile = (): void => setAddProfileOpen(true);
  const profileTab: ProviderProfileTabProps = {
    profileRecordsEnvironmentId,
    removedProfiles,
    hostId,
    isSelectedHostLocal,
    canAddProfile,
    startInReauth: shouldStartInReauth,
    onInitialSignInOpened,
    failedAttempt: failedProfileAttempt,
    onAddProfile: openAddProfile,
    onUsageSignIn: canAddProfile ? openAddProfile : null,
    onDismissFailedAttempt: () => setFailedProfileAttempt(null),
    selectedProfileId,
    onSelectedProfileIdChange: setSelectedProfileId,
    profileEnablementAvailable: supportsProfileEnablement,
    profileInventory: state.profiles,
    profileEnablementPending,
    onSetProfileEnabled: (profileId, enabled) =>
      setProfileEnabled.mutate({
        providerId,
        profileId: profileId ?? "ambient",
        enabled,
      }),
  };

  return (
    <>
      <ProviderSections
        providerId={providerId}
        badge={
          state.profiles.length === 0 ? (
            <ProviderAuthBadge state={state} />
          ) : null
        }
        footer={
          state.profiles.length === 0 ? (
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-2">
              <ProviderAuthLine state={state} />
            </div>
          ) : null
        }
        action={
          <ProviderEnabledAction
            state={state}
            providers={providers}
            hostId={hostId}
            canEdit
            disabledLocalProfile={localSignIn.disabledProfile !== undefined}
          />
        }
        beforeTabs={
          <>
            {localSignIn.rows}
            {activeTab === "usage" &&
            localSignInProfile !== undefined &&
            state.profiles.every((profile) => profile.kind === "ambient") &&
            canAddProfile ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="self-start"
                onClick={openAddProfile}
              >
                Add a profile
              </Button>
            ) : null}
          </>
        }
        tabs={tabs}
        activeTab={activeTab}
        onActiveTabChange={onActiveTabChange}
        detailPaneInert={detailPaneInert}
        renderSection={(tab) => (
          <ProviderTabBody
            tab={tab}
            state={
              tab === "usage" && localSignInProfile !== undefined
                ? {
                    ...state,
                    profiles: state.profiles.filter(
                      (profile) => profile.kind !== "ambient",
                    ),
                  }
                : state
            }
            providers={providers}
            hostId={hostId}
            detailPaneInert={detailPaneInert}
            profileTab={profileTab}
            apiKeyDraft={apiKeyDraft}
            onApiKeyDraftChange={setApiKeyDraft}
            onActiveTabChange={onActiveTabChange}
          />
        )}
      />
      {addProfileOpen ? (
        <AddProviderProfileDialog
          target={null}
          targetResult={null}
          key={state.providerId}
          state={state}
          client={hostClient}
          isLocalHost={isSelectedHostLocal}
          open
          onOpenChange={setAddProfileOpen}
          onFailedAttempt={setFailedProfileAttempt}
          onProfileCreated={setSelectedProfileId}
        />
      ) : null}
    </>
  );
}

// Profile-management surface handed to the "usage" ("Profiles & Limits") tab
// body - the only tab that renders `ProviderProfileScopedSection` (add/rename/
// remove/recolor, switch active profile). Profiles and limits stay on ONE tab
// because the section already owns the SELECTED PROFILE's limits; splitting
// those two meant a provider's limits were reported in two places at once. The
// API key is a different question (how the provider authenticates at all) and
// moved to its own `account` tab. Bundled into one object rather than eight
// individual props on `ProviderTabBody`, since the other tabs
// (general/account/env/mcp/plugins/skills) are provider-level and never touch
// it.
interface ProviderProfileTabProps {
  readonly profileRecordsEnvironmentId: string | undefined;
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly hostId: string | null;
  readonly isSelectedHostLocal: boolean;
  readonly canAddProfile: boolean;
  readonly onUsageSignIn: (() => void) | null;
  readonly startInReauth: boolean;
  readonly onInitialSignInOpened: () => void;
  readonly failedAttempt: FailedProviderProfileAttempt | null;
  readonly onAddProfile: () => void;
  readonly onDismissFailedAttempt: () => void;
  readonly selectedProfileId: string | null;
  readonly onSelectedProfileIdChange: (profileId: string | null) => void;
  readonly profileEnablementAvailable: boolean;
  readonly profileInventory: readonly ProviderProfile[];
  readonly profileEnablementPending: (profileId: string | null) => boolean;
  readonly onSetProfileEnabled: (
    profileId: string | null,
    enabled: boolean,
  ) => void;
}

function ProviderEnvTab(props: {
  readonly state: ProviderCliState;
}): ReactNode {
  const { state } = props;
  const configurationKey = useConfigurationKey();
  return (
    <ProviderEnvOverridesSection
      // Keyed by configuration and provider: a row's draft stays with the
      // configuration it was typed in.
      key={`${configurationKey}:${state.providerId}`}
      providerId={state.providerId}
      overrides={state.envOverrides}
      envOverrideScope={state.nativeCapabilities.envOverrideScope}
    />
  );
}

function buildAntigravityAccountContext(
  state: ProviderCliState,
  profileTab: ProviderProfileTabProps,
): AntigravityAccountTabContext | null {
  if (state.providerId !== "antigravity") {
    return null;
  }
  return {
    state,
    removedProfiles: profileTab.removedProfiles,
    selectedProfileId: profileTab.selectedProfileId,
    onSelectedProfileIdChange: profileTab.onSelectedProfileIdChange,
    onAddProfile: profileTab.onAddProfile,
    canAddProfile: profileTab.canAddProfile,
    addProfileDisabledReason: profileControlsHold(
      state,
      profileTab.isSelectedHostLocal,
    ).signInUnavailableHint,
    profileEnablementAvailable: profileTab.profileEnablementAvailable,
    profileEnablementPending: profileTab.profileEnablementPending,
    onSetProfileEnabled: profileTab.onSetProfileEnabled,
  };
}

function ProviderTabBody({
  tab,
  state,
  providers,
  hostId,
  detailPaneInert,
  profileTab,
  apiKeyDraft,
  onApiKeyDraftChange,
  onActiveTabChange,
}: {
  readonly tab: ProviderTabKey;
  readonly state: ProviderCliState;
  readonly providers: readonly ProviderCliState[];
  readonly hostId: string | null;
  readonly detailPaneInert: boolean;
  readonly profileTab: ProviderProfileTabProps;
  readonly apiKeyDraft: string;
  readonly onApiKeyDraftChange: (draft: string) => void;
  readonly onActiveTabChange: (tab: ProviderTabKey) => void;
}): ReactNode {
  const antigravityAccountContext = buildAntigravityAccountContext(
    state,
    profileTab,
  );
  switch (tab) {
    case "env":
      return <ProviderEnvTab state={state} />;
    // Account is the key's place. The draft is threaded in because this
    // body unmounts with the tab (Radix `TabsContent`).
    case "account":
      return (
        <ProviderApiKeySection
          state={state}
          draft={apiKeyDraft}
          onDraftChange={onApiKeyDraftChange}
          expectedEnvironmentId={null}
          environmentName={null}
        />
      );
    case "usage":
      return (
        <div className="flex flex-col gap-3">
          <ProviderProfileScopedSection
            state={state}
            {...profileTab}
            onOpenCliSettings={() => onActiveTabChange("general")}
          />
          <div
            className={cn(
              "flex flex-col gap-3 transition-opacity duration-150",
              detailPaneInert && "pointer-events-none opacity-50",
            )}
            {...(detailPaneInert ? { inert: true } : {})}
          >
            <TraycerSubscriptionForProvider providerId={state.providerId} />
            {/* The unscoped card is the ZERO-profile shape, which is what
                `ProviderProfileScopedSection` documents it as. With profiles on
                this same tab its per-profile limits are already rendered above,
                scoped to the selected profile - mounting this too would show two
                near-identical limits blocks and leave the ambient one looking
                authoritative when the selected profile is what actually runs. */}
            {state.profiles.length === 0 ? (
              <ProviderRateLimitForProvider
                providerId={state.providerId}
                onSignIn={profileTab.onUsageSignIn}
                profileId={null}
                usageUpdatedAt={null}
                fetchEligible={resolveRateLimitFetchEligibility(state).ambient}
                onOpenModelProviders={() => onActiveTabChange("modelProviders")}
              />
            ) : null}
          </div>
          {/* Outside the inert block: neither is profile-scoped, so dimming
              them while a profile switch settles would suggest it is. */}
          <ProviderUsageLimitsSection providerId={state.providerId} />
          <FallbackCrossLinkRow />
        </div>
      );
    case "mcp":
      return (
        <ProviderMcpTabBody
          state={state}
          accountContext={antigravityAccountContext}
        />
      );
    default:
      return (
        <ComputerProviderSection
          tab={tab}
          state={state}
          providers={providers}
          hostId={hostId}
          accountContext={antigravityAccountContext}
        />
      );
  }
}

/**
 * The MCP tab. On Personal, read here through the window's host that runs
 * it, it switches Personal's own servers for this provider; a Local row
 * keeps that computer's own list.
 */
function ProviderMcpTabBody(props: {
  readonly state: ProviderCliState;
  readonly accountContext: AntigravityAccountTabContext | null;
}): ReactNode {
  const { state, accountContext } = props;
  const personal = useEnvironmentPick().kind === "personal";
  const mcp = state.nativeCapabilities.mcp;
  if (mcp === null) {
    return (
      <ProviderTabPlaceholder
        title="MCP servers"
        description="This provider does not support MCP servers."
      />
    );
  }
  if (personal)
    return (
      <ConfigurationSourceBoundary target={{ kind: "personal" }} section={null}>
        <EnvironmentProviderMcpTab providerId={state.providerId} />
      </ConfigurationSourceBoundary>
    );
  return (
    <ProviderMcpTab
      providerId={state.providerId}
      capabilities={mcp}
      providerLabel={PROVIDER_DISPLAY_NAMES[state.providerId]}
      accountContext={accountContext}
      // An old host omits the key entirely; `?? true` matches the schema's
      // own `.catch(true)` - assume resolved, show no notice - so a host
      // that cannot report this never accuses a provider of a missing
      // binary it knows nothing about.
      cliBinaryResolved={state.cliBinaryResolved ?? true}
    />
  );
}
