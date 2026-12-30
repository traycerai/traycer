import { useHostReadRefusal } from "../host-scope/use-host-read-refusal";
import { Fragment, useLayoutEffect, useState, type ReactNode } from "react";
import { Layers } from "lucide-react";
import { providerIdOfHarness } from "@traycer/protocol/host/environment/item-identity";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { HostVariablesTab } from "@/components/settings/hosts/tabs/host-variables-tab";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { HostOverrideDropdown } from "./environment-host-controls";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  useSettingsScopeStore,
  type ScopedProviderLocation,
} from "@/stores/settings/settings-scope-store";
import type { ProviderRequest } from "@/stores/settings/settings-host-scope-store";
import {
  guiHarnessIdToProviderId,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import { PROVIDER_TAB_ORDER } from "../panels/provider-settings-tabs";
import { hostSegmentOfTab } from "@/stores/settings/settings-scope-store";
import { OwnSandboxConfigurationSource } from "./own-sandbox-configuration-source";
import { useCanEditConfiguration } from "./configuration-source";
import {
  useEnvironmentOverrideHostList,
  type EnvironmentOverrideHost,
  type EnvironmentOverrideHostList,
} from "./environment-host-controls-model";
import { useConfigurationName } from "./team-pick-label";

type Section = "providers" | "shell";

export function EditingScope(props: {
  readonly shared: boolean;
  readonly onEnvironment?: () => void;
  /** The host a host view edits; null on the Environment view. */
  readonly hostName: string | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
      {/* Too narrow for both, the host control takes its own line with its
          label rather than shrinking to an icon. */}
      <ButtonGroup
        aria-label="Editing scope"
        frame="shared"
        className="max-w-full flex-wrap"
      >
        <Button
          size="sm"
          type="button"
          variant={props.shared ? "default" : "outline"}
          aria-pressed={props.shared}
          aria-disabled={props.shared}
          onClick={props.onEnvironment}
        >
          <Layers aria-hidden /> Environment
        </Button>
        {props.children}
      </ButtonGroup>
      <ScopeHint shared={props.shared} hostName={props.hostName} />
    </div>
  );
}

function ScopeHint(props: {
  readonly shared: boolean;
  readonly hostName: string | null;
}): ReactNode {
  let hint: string | null = null;
  if (props.shared) {
    hint = "Used by every host unless it has its own.";
  } else if (props.hostName !== null) {
    hint = `Changes apply only to ${props.hostName}.`;
  }
  if (hint === null) return null;
  return (
    <p className="min-w-0 flex-[1_1_14rem] wrap-anywhere text-ui-sm text-muted-foreground">
      {hint}
    </p>
  );
}

export function HostScopeDropdown(props: {
  readonly label: string;
  /** The host a host view edits; null on the Environment view. */
  readonly selectedHostId: string | null;
  readonly hosts: readonly EnvironmentOverrideHost[];
  /** Lists only this OS's hosts, under its heading; null lists every host. */
  readonly os: HostOs | null;
  readonly onChoose: (id: string) => void;
}): ReactNode {
  const hosts =
    props.os === null
      ? props.hosts
      : props.hosts.filter((host) => host.os === props.os);
  if (hosts.length === 0) return null;
  return (
    <HostOverrideDropdown
      label={props.label}
      active={props.selectedHostId !== null}
      testId="settings-scope-host"
      candidateHosts={hosts}
      selectedHostId={props.selectedHostId}
      osFilter={props.os}
      onOpenForHost={(id) => {
        useSettingsEnvironmentPickStore.getState().endFollows();
        props.onChoose(id);
      }}
    />
  );
}

type ProviderLocation = ScopedProviderLocation;

export interface SharedScope {
  readonly chooseHost: (
    hostId: string,
    location: ProviderLocation | null,
  ) => void;
  readonly provider: ProviderLocation | null;
  /** Records where the Environment view is, so a modal promoted to a tab reopens there. */
  readonly onLocationChange: (location: ProviderLocation) => void;
}

interface Props {
  readonly request?: ProviderRequest | null;
  readonly section: Section;
  readonly environmentId: string;
  readonly children: (scope: SharedScope) => ReactNode;
}

export function ConfigurationScopePanel(props: Props): ReactNode {
  const viewer = useCloudChatViewerId();
  const scopeKey = JSON.stringify([viewer, props.environmentId]);
  return <ScopedPage key={scopeKey} scopeKey={scopeKey} {...props} />;
}

function providerLocation(request: ProviderRequest): ProviderLocation | null {
  if (request.field) {
    const { providerId, environmentTab, segment } = request.field;
    return { providerId, environmentTab, segment };
  }
  const providerId = guiHarnessIdToProviderId(request.harnessId);
  if (providerId === null) return null;
  const environmentTab = request.startSignIn
    ? "usage"
    : (PROVIDER_TAB_ORDER.find((value) => value === request.tab) ??
      (request.profileId ? "usage" : null));
  return {
    providerId,
    environmentTab,
    segment: environmentTab === null ? null : hostSegmentOfTab(environmentTab),
  };
}

function selectionFor(
  hostId: string,
  hosts: readonly EnvironmentOverrideHost[],
): { hostId: string; name: string } {
  const prior = useSettingsHostScopeStore.getState();
  const host = hosts.find((row) => row.hostId === hostId);
  return {
    hostId,
    name:
      host?.displayName ??
      Object.values(prior.hostByEnvironment).find(
        (row) => row?.hostId === hostId,
      )?.name ??
      hostId,
  };
}

function ScopedPage(props: Props & { readonly scopeKey: string }): ReactNode {
  const { section, scopeKey } = props;
  const hostList = useEnvironmentOverrideHostList();
  const { hosts } = hostList;

  const name = useConfigurationName();
  const stored = useSettingsScopeStore((s) => s.location);
  const [initial] = useState(() =>
    props.request ? providerLocation(props.request) : null,
  );
  // Record even an exact landing. The editor reports subsequent changes
  // (including a tab it had to resolve differently) through onLocationChange.
  useLayoutEffect(() => {
    if (initial && stored?.key !== scopeKey) {
      useSettingsScopeStore.getState().save(scopeKey, initial);
    }
  }, [initial, stored, scopeKey]);
  const location = stored?.key === scopeKey ? stored.provider : initial;
  const arrival = location === initial ? props.request : null;
  const provider = arrival?.field ?? location;
  const opens = useSettingsScopeStore((state) => state.opens[section]);
  // Accounts belong to the pool. Only the delivered account page uses
  // its editor; placement never changes the target of a different section.
  const account =
    arrival?.profileId ||
    arrival?.tab === "account" ||
    arrival?.tab === "usage";
  const editing = useSettingsHostScopeStore((s) =>
    account ? null : s.editing,
  );
  const selected = useSettingsHostScopeStore((s) =>
    s.editing === null ? undefined : s.hostByEnvironment[s.editing],
  );
  const hostId = selected?.hostId;
  const setProvider = (location: ProviderLocation): void =>
    useSettingsScopeStore.getState().save(scopeKey, location);
  const choose = (
    id: string | null,
    location: ProviderLocation | null,
  ): void => {
    const store = useSettingsHostScopeStore.getState();
    if (id === null) {
      store.editEnvironment();
      if (location !== null) setProvider(location);
      return;
    }
    store.editHost(hostList.scopeKey, {
      ...selectionFor(id, hosts),
      destination:
        location === null
          ? undefined
          : {
              harnessId: providerIdToGuiHarnessId(location.providerId),
              field: location,
            },
    });
    if (location !== null) useSettingsScopeStore.getState().open("providers");
  };

  // A missing target must never turn a one-host edit into an environment edit.
  // A listed host whose own status is unread is still loading, not missing.
  const targetState =
    hostId === hostList.pendingHostId ? "loading" : hostList.state;
  const host =
    editing === hostList.scopeKey
      ? hosts.find((row) => row.hostId === hostId)
      : undefined;
  if (editing === null) {
    return (
      <Fragment key={opens}>
        {props.children({
          provider,
          chooseHost: choose,
          onLocationChange: setProvider,
        })}
      </Fragment>
    );
  }
  if (hostId === undefined)
    return <p role="status">This host isn’t available. Choose another host.</p>;
  return (
    <ScopedHostShell
      retry={hostList.retry}
      section={props.section}
      environmentId={props.environmentId}
      environmentName={name}
      hostId={hostId}
      host={host}
      hosts={hosts}
      targetState={targetState}
      unreadHostId={hostList.pendingHostId}
      provider={provider}
      remembered={!props.request}
      onChooseHost={(id) => {
        choose(id, provider === null ? null : { ...provider, focusKey: null });
      }}
      onProviderChange={(location) => {
        setProvider(location);
      }}
    />
  );
}

function ScopedHostShell(props: {
  readonly retry: () => void;
  readonly section: Section;
  readonly environmentId: string;
  readonly environmentName: string;
  readonly hostId: string;
  readonly host: EnvironmentOverrideHost | undefined;
  readonly hosts: ReadonlyArray<EnvironmentOverrideHost>;
  readonly unreadHostId: string | null;
  readonly targetState: EnvironmentOverrideHostList["state"];
  readonly provider: ProviderLocation | null;

  readonly onChooseHost: (id: string | null) => void;
  readonly remembered: boolean;
  readonly onProviderChange: (location: ProviderLocation) => void;
}): ReactNode {
  const mobile = useIsMobileViewport();
  const { host } = props;
  const useProvidersCardShell =
    props.section === "providers" && host !== undefined;
  const fillHeight = useProvidersCardShell && !mobile;
  return (
    <SettingsPanelShell
      title={props.section === "providers" ? "Providers" : "Variables & shells"}
      description={
        host === undefined
          ? props.environmentName
          : `in ${props.environmentName}`
      }
      fillHeight={fillHeight}
      scopeControl={
        <EditingScope
          shared={false}
          hostName={host?.displayName ?? null}
          onEnvironment={() => props.onChooseHost(null)}
        >
          <HostScopeDropdown
            label={hostScopeLabel(host, props.targetState)}
            selectedHostId={props.hostId}
            hosts={props.hosts}
            os={null}
            onChoose={props.onChooseHost}
          />
        </EditingScope>
      }
      bodyClassName={
        useProvidersCardShell
          ? "has-[[data-settings-loading]]:border-transparent has-[[data-settings-loading]]:bg-transparent"
          : "overflow-visible border-none bg-transparent"
      }
    >
      <ScopedHostBody
        retry={props.retry}
        hostKnown={host !== undefined}
        failedHostId={
          host !== undefined && props.hostId === props.unreadHostId
            ? props.hostId
            : null
        }
        listState={props.targetState}
      >
        <OwnSandboxConfigurationSource own={host?.ownSandbox === true}>
          <HostEditor
            key={props.hostId}
            remembered={props.remembered}
            provider={props.provider}
            onProviderChange={props.onProviderChange}
            section={props.section}
            environmentId={props.environmentId}
            hostId={props.hostId}
          />
        </OwnSandboxConfigurationSource>
      </ScopedHostBody>
    </SettingsPanelShell>
  );
}

function hostScopeLabel(
  host: EnvironmentOverrideHost | undefined,
  state: EnvironmentOverrideHostList["state"],
): string {
  if (host !== undefined) return host.displayName;
  return state === "ready" ? "Host unavailable" : "Host";
}

/** The chosen host's editor, once the host list has it. */
function ScopedHostBody(props: {
  readonly retry: () => void;
  readonly failedHostId: string | null;
  readonly hostKnown: boolean;
  readonly listState: EnvironmentOverrideHostList["state"];
  readonly children: ReactNode;
}): ReactNode {
  if (props.hostKnown)
    return (
      <>
        {props.failedHostId === null ? null : (
          <UnreachableHost hostId={props.failedHostId} />
        )}
        {props.children}
      </>
    );
  if (props.listState === "loading") {
    return (
      <div role="status" aria-label="Loading hosts">
        <MutedAgentSpinner />
      </div>
    );
  }
  if (props.listState === "failed") {
    return (
      <p role="status" className="text-ui-sm text-muted-foreground">
        Can't reach{" "}
        <Button type="button" variant="outline" size="sm" onClick={props.retry}>
          Try again
        </Button>
      </p>
    );
  }
  return (
    <p role="status" className="text-ui-sm text-muted-foreground">
      This host isn’t available. Choose another host.{" "}
      <Button type="button" variant="outline" size="sm" onClick={props.retry}>
        Try again
      </Button>
    </p>
  );
}

function HostEditor(props: {
  readonly provider: ProviderLocation | null;
  readonly remembered: boolean;
  readonly onProviderChange: (location: ProviderLocation) => void;
  readonly section: Section;
  readonly environmentId: string;
  readonly hostId: string;
}): ReactNode {
  const { environmentId, hostId } = props;
  const canEdit = useCanEditConfiguration();
  if (props.section === "shell")
    return (
      <HostVariablesTab
        environmentId={environmentId}
        hostId={hostId}
        canEdit={canEdit}
        focusKey={null}
      />
    );
  return (
    <HostProvidersTab
      environmentId={environmentId}
      hostId={hostId}
      canEdit={canEdit}
      remembered={props.remembered}
      focusKey={props.provider?.focusKey ?? null}
      providerId={props.provider?.providerId ?? null}
      segment={props.provider?.segment ?? null}
      onSelect={(id, next) => {
        const providerId = providerIdOfHarness(id);
        if (providerId !== null)
          props.onProviderChange({
            providerId,
            segment: next,
            environmentTab: null,
          });
      }}
    />
  );
}

function UnreachableHost({ hostId }: { readonly hostId: string }): ReactNode {
  const { retryStatus } = useHostReadRefusal(hostId);
  return (
    <div role="status" className="flex items-center gap-2 text-ui-sm">
      Can't reach
      <Button type="button" variant="outline" size="sm" onClick={retryStatus}>
        Try again
      </Button>
    </div>
  );
}
