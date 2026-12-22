/**
 * Docs: see ../SETTINGS.md (Model routing).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import {
  HostReadFailure,
  HostScopeGate,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  usePersonalHostScope,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import {
  RoutingPage,
  RoutingPageSkeleton,
  type RoutingUnreadable,
} from "@/components/settings/model-routing/routing-page";
import {
  useComputerRoutingPolicy,
  useEnvironmentRoutingPolicy,
} from "@/components/settings/model-routing/routing-store";
import {
  useEnvironmentRoutingComputer,
  useScopedRoutingComputer,
} from "@/components/settings/model-routing/use-routing-computer";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useFallbackInFlightCountQuery,
  useFallbackInFlightCountQueryForClient,
} from "@/hooks/providers/use-fallback-in-flight-count-query";
import { useFallbackPolicyQuery } from "@/hooks/providers/use-fallback-policy-query";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { HostRuntimeContext, useHostBinding, useHostClient } from "@/lib/host";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

const TEAM_READ_ONLY =
  "This is set for your whole team. You can look at it, but not change it.";

const TEAM_COMPUTER_READ_ONLY =
  "Model routing on this computer is set for the whole team, on the team’s page.";

const UNREADABLE: RoutingUnreadable = {
  title: "Your saved routing couldn’t be read",
  body: "We’re showing default settings, with automatic routing off. Changes save automatically and replace the settings we couldn’t read.",
};

const TEAM_UNREADABLE: RoutingUnreadable = {
  title: "Your team’s saved routing couldn’t be read",
  body: "This computer is running the default settings below, with automatic routing off. Saving the team’s routing again replaces the settings we couldn’t read.",
};

/**
 * Settings ▸ Model routing: the whole configuration surface for automatic
 * provider fallback. There is no per-chat and no per-task control anywhere in
 * the app, by decision.
 */
export function FallbackSettingsPanel(): ReactNode {
  const source = useConfigurationSource();
  // Keyed by configuration: a draft or a write's outcome stays with the
  // configuration it was made in.
  const configurationKey = useConfigurationKey();
  return source.kind === "pool" ? (
    <SettingsPanelShell title="Model routing">
      <EnvironmentRoutingPage key={configurationKey} />
    </SettingsPanelShell>
  ) : (
    <ComputerRoutingPanel />
  );
}

function EnvironmentRoutingPage(): ReactNode {
  const source = useConfigurationSource();
  const phone = useIsMobileViewport();
  const store = useEnvironmentRoutingPolicy();
  const computer = useEnvironmentRoutingComputer();
  const viewerId = useCloudChatViewerId();
  const inFlight = useFallbackInFlightCountQueryForClient(
    computer.client,
    viewerId,
  );
  return (
    <RoutingPage
      store={store}
      computer={computer}
      // Beside the page, the sidebar already says a team is view only; a phone
      // shows no sidebar here.
      readOnlyNote={
        phone && source.kind === "pool" && source.configuration === "team"
          ? TEAM_READ_ONLY
          : null
      }
      inFlightCount={inFlight.data?.inFlightCount ?? 0}
      unreadable={null}
    />
  );
}

function ComputerRoutingPanel(): ReactNode {
  const scope = usePersonalHostScope();
  const pick = useEnvironmentPick();
  const realBinding = useHostBinding();

  // Only a fully-resolved scope re-provides the client, so a connecting or
  // vanished pick renders under the ambient context where the gate holds it
  // inert rather than letting it read - or SAVE - through the active host's
  // client. `hostId` has to be spread explicitly; `...realBinding` satisfies
  // the field with the app-wide null.
  const scopedBinding =
    scope.status === "ready" && realBinding !== null && scope.client !== null
      ? { ...realBinding, hostClient: scope.client, hostId: scope.hostId }
      : null;

  // Keyed by host, so one computer's draft is never saved to another's policy.
  const body = <ComputerRoutingPage key={scope.hostId} scope={scope} />;
  return (
    <SettingsPanelShell
      title="Model routing"
      description={
        pick.kind === "personal"
          ? "Applies to your agents on every computer and sandbox running Personal."
          : computerDescription(scope)
      }
      bodyClassName="overflow-visible"
    >
      <HostScopeGate scope={scope} skeleton={<RoutingPageSkeleton />}>
        {scopedBinding === null ? (
          body
        ) : (
          <HostRuntimeContext.Provider value={scopedBinding}>
            {body}
          </HostRuntimeContext.Provider>
        )}
      </HostScopeGate>
    </SettingsPanelShell>
  );
}

/**
 * The one panel description in Settings that names its host: the policy is per
 * person per computer, and a link into this page from a chat on another
 * computer would otherwise silently edit the wrong one's.
 */
function computerDescription(scope: HostScope): string | undefined {
  if (scope.host === null) return undefined;
  return `Applies to your agents using the message interface on ${scope.hostLabel}.`;
}

function ComputerRoutingPage(props: { readonly scope: HostScope }): ReactNode {
  const { scope } = props;
  const store = useComputerRoutingPolicy();
  const query = useFallbackPolicyQuery();
  const policy = query.data;
  const client = useHostClient();
  const computer = useScopedRoutingComputer(
    client,
    scope.hostId,
    scope.host === null ? null : scope.hostLabel,
  );
  const inFlight = useFallbackInFlightCountQuery();
  const teamOwned = policy?.source === "team";
  let unreadable: RoutingUnreadable | null = null;
  if (policy?.storedPolicyUnreadable === true)
    unreadable = teamOwned ? TEAM_UNREADABLE : UNREADABLE;
  if (policy === undefined && query.isError) {
    return (
      <HostReadFailure
        scope="picked"
        error={query.error}
        form="notice"
        retry={null}
      >
        <div
          role="alert"
          className="px-5 py-6 text-ui-sm text-muted-foreground"
        >
          Couldn&apos;t load model routing for this host.
          <ReportIssueAction
            context={createReportIssueContext({
              title: "Couldn't load model routing",
              message: null,
              code: null,
              source: "Model routing",
            })}
            presentation="link"
            className="ml-1"
          />
        </div>
      </HostReadFailure>
    );
  }
  return (
    <RoutingPage
      store={store}
      computer={computer}
      readOnlyNote={teamOwned ? TEAM_COMPUTER_READ_ONLY : null}
      // The polled count once it has answered, else the one the policy carried.
      inFlightCount={inFlight.data?.inFlightCount ?? policy?.inFlightCount ?? 0}
      unreadable={unreadable}
    />
  );
}
