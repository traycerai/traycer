import { useMemo, type ReactNode } from "react";
import { LineChart } from "lucide-react";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_LABEL } from "@traycer-clients/shared/host-client/host-directory";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { UnresolvedEnvironmentPage } from "@/components/settings/environment/unresolved-environment-page";
import { useAccountHostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  useUsageAccount,
  type ResolvedEnvironmentPick,
  type UsageAccount,
} from "@/components/settings/panels/use-usage-account";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { UsageSummaryPanel } from "@/components/usage-analytics/usage-summary-panel";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useAccountUsageClient } from "@/hooks/usage-analytics/use-account-usage-client";
import type { HostRpcRegistry } from "@/lib/host";
import { negotiatedUsageServesLocalOnly } from "@/lib/usage-plane-admission";
import {
  accountUserId,
  authorizesCloudCapability,
  signedInUserId,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

/** The host the page reads through, and what Settings knows of it. */
interface UsageHost {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly name: string;
  readonly hostNames: ReadonlyMap<string, string>;
  /** The host lists are still in flight, so a null host is not yet an answer. */
  readonly resolving: boolean;
  readonly cloudAuthorized: boolean;
  /** A team's computer serves the app, and nothing else can read for the person. */
  readonly needsPersonalHost: boolean;
}

/**
 * The route / modal entry point: the usage of the account the Environment
 * picker is on.
 *
 * The reads go through the serving peer whatever the picker names. A team
 * computer can read an attached task, but its credential cannot represent a
 * member's account, so the person's cloud session is used instead.
 */
export function UsageSettingsPanel(): ReactNode {
  const pick = useEnvironmentPick();
  return pick.kind === "unresolved" ? (
    <UnresolvedEnvironmentPage />
  ) : (
    <UsagePage pick={pick} />
  );
}

function UsagePage(props: {
  readonly pick: ResolvedEnvironmentPick;
}): ReactNode {
  const { client, activeHostId, viaPool, cloudAuthorized, needsPool } =
    useAccountUsageClient();
  const scope = useAccountHostScope();
  const userId = useAuthStore(accountUserId);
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
  return (
    <SettingsPanelShell
      title="Usage"
      description="Token and cost usage across agents."
      fillHeight
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
      headerAction={undefined}
    >
      <UsageAccountPanel
        // The next person to sign in starts with none of this one's choices.
        key={userId}
        pick={props.pick}
        host={{
          client,
          hostId: activeHostId,
          name: viaPool
            ? POOL_HOST_LABEL
            : (scope.activeHost?.name ?? "this host"),
          hostNames,
          resolving: scope.isLoading,
          cloudAuthorized,
          needsPersonalHost: needsPool,
        }}
      />
    </SettingsPanelShell>
  );
}

function UsageAccountPanel(props: {
  readonly pick: ResolvedEnvironmentPick;
  readonly host: UsageHost;
}): ReactNode {
  const { pick, host } = props;
  const { client, hostId, cloudAuthorized } = host;
  // `useHostMethodSupport`, not the boolean `useUsageSummarySupported`: this
  // distinguishes "the host answered and does not have it" from "no
  // handshake has completed yet", so a cold start shows a spinner instead of
  // claiming the active host is too old to report usage.
  const support = useHostMethodSupport(hostId, "host.usage.summary");
  // The VERSION on the same manifest `support` reads. `@2.0` carries the
  // `plane: "local-only"` selector, which is the only route a session without
  // a cloud verdict has into this section.
  const version = useHostNegotiatedMethodVersion(client, "host.usage.summary");
  const account = useUsageAccount(pick, {
    hostId,
    name: host.name,
    version,
    cloudAuthorized,
  });
  const signedIn = useAuthStore((state) => signedInUserId(state) !== null);
  const listsTransactions = signedIn && account.kind === "personal";
  return (
    <UsageSummaryPanel
      client={client}
      hostNames={host.hostNames}
      currentHostId={hostId}
      // Derived from the SAME `cloudAuthorized` the notice below uses, so
      // there is no path that admits a verdict-less session and then asks the
      // host for the cloud reader. A verdict-holding session sends nothing and
      // keeps the released host-picks-the-plane behavior.
      plane={cloudAuthorized ? null : "local-only"}
      account={account}
      notice={
        usageHostNotice(host, support, version) ??
        usageProblemNotice(account.problem)
      }
      transactions={listsTransactions}
    />
  );
}

/** Why the host can show no usage at all, or is still to say; else `null`. */
function usageHostNotice(
  host: UsageHost,
  support: boolean | null,
  version: SchemaVersion | null | false,
): ReactNode | null {
  if (host.needsPersonalHost && (host.client === null || support === false)) {
    return (
      <UsageNotice
        title="Usage needs a personal connection"
        detail="To see your usage, switch to Traycer cloud or a personal computer."
        testId="usage-personal-connection-notice"
      />
    );
  }
  // Checked BEFORE `support`, because with nothing serving `support` is
  // permanently `null` - there is no peer to hand shake with, so the pending
  // branch below could never resolve and would spin forever. Reached only
  // when neither a computer nor Traycer cloud serves the app (a build with no
  // cloud and no computer yet), which needs a terminal answer, as
  // `HostScopeGate`'s own empty branch used to provide here.
  if (host.hostId === null && !host.resolving) {
    return (
      <UsageNotice
        title="No host connected"
        detail="Install the Traycer host on a computer and sign in — your usage appears here on its own."
        testId="usage-no-host-notice"
      />
    );
  }
  if (support === null) {
    return (
      <SettingsPageLoading testId="usage-support-pending">
        Loading usage…
      </SettingsPageLoading>
    );
  }
  if (!support) {
    return (
      <UsageNotice
        title={`Usage isn't available on ${host.name} yet`}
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
  if (!host.cloudAuthorized && !negotiatedUsageServesLocalOnly(version)) {
    return <UsageUnverifiedNotice />;
  }
  return null;
}

/** What stands in for an account whose usage can't be shown. */
function usageProblemNotice(
  problem: UsageAccount["problem"],
): ReactNode | null {
  if (problem === null) return null;
  return problem.onRetry === null ? (
    <p
      role="status"
      className="text-ui-sm text-muted-foreground wrap-anywhere"
      data-testid="usage-account-problem"
    >
      {problem.line}
    </p>
  ) : (
    <TeamReadFailed message={problem.line} onRetry={problem.onRetry} />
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
  const pick = useEnvironmentPick();
  const hostId = useRequesterHostId(props.client);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  if (pick.kind === "unresolved") return null;
  return (
    <UsageAccountPanel
      pick={pick}
      host={{
        client: props.client,
        hostId,
        name: hostId ?? "this host",
        hostNames: EMPTY_HOST_NAMES,
        resolving: false,
        cloudAuthorized,
        needsPersonalHost: false,
      }}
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
