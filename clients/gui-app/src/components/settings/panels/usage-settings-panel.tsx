import { useMemo, type ReactNode } from "react";
import { LineChart } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { useAccountHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useUsageSummarySupported } from "@/hooks/usage-analytics/use-usage-summary-support";
import { useAccountUsageClient } from "@/hooks/usage-analytics/use-account-usage-client";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { UsageSummaryPanel } from "@/components/usage-analytics/usage-summary-panel";
import {
  negotiatedUsageServesLocalOnly,
  negotiatedUsageTakesOwnerScope,
} from "@/lib/usage-plane-admission";
import {
  useUsageOwnerControl,
  type UsageOwnerControl,
} from "@/hooks/usage-analytics/use-usage-owner-control";
import { POOL_HOST_LABEL } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@/lib/host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";

/**
 * The route / modal entry point. `host.usage.summary` is an OPTIONAL RPC
 * (see the protocol registry's `degrade: { kind: "unsupported" }`), so an
 * older host simply omits it from its handshake - this section stays in the
 * static `SETTINGS_SECTIONS` list either way (that list's ordering is
 * load-bearing for the leader-digit shortcuts, so it cannot vanish based on
 * runtime host capability) and instead swaps its BODY for a capability
 * notice, presented the same way `HostScopeGate` already presents every
 * other "nothing to show for this host" case - a normal host-capability
 * gap, not an error.
 *
 * Usage belongs under Account. The dashboard defaults to all hosts for
 * the selected owner. Keep its filter separate from the sidebar picker
 * so the two never compete.
 *
 * Account reads use the serving peer independently of the sidebar picker.
 * A team computer can read an attached task, but its credential cannot
 * represent a member's account. Use the person's cloud session instead.
 */
export function UsageSettingsPanel(): ReactNode {
  const { client, activeHostId, viaPool, cloudAuthorized, needsPool } =
    useAccountUsageClient();
  const scope = useAccountHostScope();
  // Names come from the scope's merged host model - the union of the runtime
  // directory and the account's registry (see SETTINGS.md's "One host
  // model"), so a host the account owns but this client cannot dial is still
  // named rather than falling back to its id. The summary itself carries no
  // host name: a name is directory state that changes without the fact
  // changing, so it is joined here, at read time.
  const hostNames = useMemo(
    () => new Map(scope.hosts.map((host) => [host.hostId, host.name])),
    [scope.hosts],
  );
  // `useHostMethodSupport`, not the boolean `useUsageSummarySupported`: this
  // distinguishes "the host answered and does not have it" from "no
  // handshake has completed yet", so a cold start shows a spinner instead of
  // claiming the active host is too old to report usage.
  const support = useHostMethodSupport(activeHostId, "host.usage.summary");
  // The VERSION on the same manifest `support` reads. `@2.0` carries the
  // `plane: "local-only"` selector, which is the only route a session without
  // a cloud verdict has into this section.
  const usageVersion = useHostNegotiatedMethodVersion(
    client,
    "host.usage.summary",
  );
  const ownerControl = useUsageOwnerControl(
    client,
    activeHostId,
    negotiatedUsageTakesOwnerScope(usageVersion),
    cloudAuthorized && !!usageVersion && usageVersion.major >= 4,
  );
  const missingPool = needsPool && (client === null || support === false);
  return (
    <SettingsPanelShell
      title="Usage"
      // Leave host scope to `servedByScopeNote`. Cloud totals span the
      // selected owner's hosts unless filtered. Local totals cover only
      // the computer serving the request.
      description="Token and cost usage across agents."
      fillHeight
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
      headerAction={undefined}
    >
      {missingPool ? (
        <UsageNotice
          title="Usage needs a personal connection"
          detail="To see your usage, switch to Traycer cloud or a personal computer."
          testId="usage-personal-connection-notice"
        />
      ) : (
        <UsageSettingsPanelBody
          support={support}
          cloudAuthorized={cloudAuthorized}
          servesLocalOnly={negotiatedUsageServesLocalOnly(usageVersion)}
          ownerControl={ownerControl}
          client={client}
          hostNames={hostNames}
          activeHostId={activeHostId}
          activeHostLabel={
            viaPool ? POOL_HOST_LABEL : (scope.activeHost?.name ?? "this host")
          }
          hostsResolving={scope.isLoading}
        />
      )}
    </SettingsPanelShell>
  );
}

function UsageSettingsPanelBody(props: {
  /** `null` = no handshake yet, so neither "supported" nor "too old" is known. */
  readonly support: boolean | null;
  /** `authorizesCloudCapability(status)` - see the notice below for why. */
  readonly cloudAuthorized: boolean;
  /**
   * `host.usage.summary@2.0` negotiated, i.e. this host takes the
   * `plane: "local-only"` selector. Fails closed - see
   * `negotiatedUsageServesLocalOnly`.
   */
  readonly servesLocalOnly: boolean;
  readonly ownerControl: UsageOwnerControl;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostNames: ReadonlyMap<string, string>;
  readonly activeHostId: string | null;
  readonly activeHostLabel: string;
  /** The host lists are still in flight, so a null active host is not yet an answer. */
  readonly hostsResolving: boolean;
}): ReactNode {
  // Checked BEFORE `support`, because with nothing serving `support` is
  // permanently `null` - there is no peer to hand shake with, so the pending
  // branch below could never resolve and would spin forever. Reached only
  // when neither a computer nor Traycer cloud serves the app (a build with no
  // cloud and no computer yet), which needs a terminal answer, as
  // `HostScopeGate`'s own empty branch used to provide here.
  if (props.activeHostId === null && !props.hostsResolving) {
    return (
      <UsageNotice
        title="No host connected"
        detail="Install the Traycer host on a computer and sign in — your usage appears here on its own."
        testId="usage-no-host-notice"
      />
    );
  }
  if (props.support === null) {
    return (
      <SettingsPageLoading testId="usage-support-pending">
        Loading usage…
      </SettingsPageLoading>
    );
  }
  if (!props.support) {
    return (
      <UsageNotice
        title={`Usage isn't available on ${props.activeHostLabel} yet`}
        detail="This host predates usage analytics. Update it to see token and cost usage here."
        testId="usage-unsupported-notice"
      />
    );
  }
  // The cloud-verdict gate, and the one capability that lifts it. Ordered
  // BELOW the two `support` branches on purpose: a host that does not have the
  // method at all cannot serve this cohort either, and "update this host" is
  // then the true blocker - telling that user to sign in would send them to
  // fix the one thing that would not help. The pending branch above covers the
  // same manifest read this gate depends on, so a cold start never asserts
  // "needs a verified sign-in" before the host has had a chance to say `@2.0`.
  if (!props.cloudAuthorized && !props.servesLocalOnly) {
    return <UsageUnverifiedNotice />;
  }
  return (
    <UsageSummaryPanel
      client={props.client}
      hostNames={props.hostNames}
      currentHostId={props.activeHostId}
      // Derived from the SAME `cloudAuthorized` the gate above just used, so
      // there is no path that admits a verdict-less session and then asks the
      // host for the cloud reader. A verdict-holding session sends nothing and
      // keeps the released host-picks-the-plane behavior.
      plane={props.cloudAuthorized ? null : "local-only"}
      ownerControl={props.ownerControl}
    />
  );
}

/**
 * Direct-client entry point for tests - bypasses `useHostScope`. Passes an
 * EMPTY host-name map,
 * which is the honest shape without the settings shell around it: every host
 * id then renders through the truncated-id fallback, exactly as one absent
 * from a real directory would.
 */
export function UsageSettingsPanelForClient(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
}): ReactNode {
  const hostId = useRequesterHostId(props.client);
  const supported = useUsageSummarySupported(hostId);
  const usageVersion = useHostNegotiatedMethodVersion(
    props.client,
    "host.usage.summary",
  );
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const ownerControl = useUsageOwnerControl(
    props.client,
    hostId,
    negotiatedUsageTakesOwnerScope(usageVersion),
    cloudAuthorized && !!usageVersion && usageVersion.major >= 4,
  );
  // Same two gates in the same order as `UsageSettingsPanelBody`, minus its
  // pending branch: `useUsageSummarySupported` is the boolean form, which
  // collapses "not yet known" into "unsupported", so there is no third state
  // to wait on here.
  if (!supported) {
    return (
      <UsageNotice
        title={`Usage isn't available on ${hostId ?? "this host"} yet`}
        detail="This host predates usage analytics. Update it to see token and cost usage here."
        testId="usage-unsupported-notice"
      />
    );
  }
  if (!cloudAuthorized && !negotiatedUsageServesLocalOnly(usageVersion)) {
    return <UsageUnverifiedNotice />;
  }
  return (
    <UsageSummaryPanel
      client={props.client}
      hostNames={EMPTY_HOST_NAMES}
      currentHostId={hostId}
      plane={cloudAuthorized ? null : "local-only"}
      ownerControl={ownerControl}
    />
  );
}

/** Stable identity so the panel's `hostOptions` memo is not invalidated every render. */
const EMPTY_HOST_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * What an `unverified` session sees instead of the dashboard, on a host that
 * cannot serve it locally.
 *
 * Without the local-only selector introduced in `@2.0`, an unverified session
 * could read account usage through a retained host credential. Withhold the
 * whole panel so Retry and filter changes cannot refetch either.
 */
function UsageUnverifiedNotice(): ReactNode {
  return (
    <UsageNotice
      title="Usage needs a verified sign-in"
      detail="Traycer couldn't confirm your session with the account service. Usage reads account-wide data, so it stays hidden until you're signed in again."
      testId="usage-unverified-notice"
    />
  );
}

/** Use status for a capability gap, which is an idle state. */
function UsageNotice(props: {
  readonly title: string;
  readonly detail: string;
  readonly testId: string;
}): ReactNode {
  return (
    <div
      role="status"
      className="flex flex-col items-start gap-2 rounded-lg border border-border/60 bg-card/40 px-5 py-6"
      data-testid={props.testId}
    >
      <span className="flex size-9 items-center justify-center rounded-lg bg-foreground/6 text-muted-foreground">
        <LineChart className="size-4.5" />
      </span>
      <div className="max-w-[60ch] space-y-1">
        <p className="font-medium text-ui-sm text-foreground">{props.title}</p>
        <p className="text-ui-sm text-muted-foreground">{props.detail}</p>
      </div>
    </div>
  );
}
