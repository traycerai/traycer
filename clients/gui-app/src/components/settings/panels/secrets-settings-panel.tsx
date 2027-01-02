import { useItemContext, itemVisit } from "../environment/scoped-items";
import { ItemFailure } from "../environment/item-sharing";
import { ScopedSecrets } from "../secrets/scoped-secrets";
import { useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { SECRETS } from "@/components/settings/panels/secrets.definitions";
import { isListedSecret } from "@/components/settings/secrets/listed-secrets";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";
import { SecretsHeaderDetailsScope } from "@/components/settings/secrets/secrets-header-details";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import {
  secretsEmptyText,
  teamSecretsDescription,
} from "@/lib/sandboxes/secrets-page-copy";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";

import {
  useCanEditConfiguration,
  useConfigurationIsPersonal,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useEnvironmentSecretsQuery } from "@/hooks/environment/team/use-secrets-query";
import {
  useEnvironmentSecretsWriter,
  useSecretsReachComputers,
} from "@/hooks/environment/team/use-environment-secret-access";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";

/**
 * Settings > Personal > Secrets: the picked configuration's secrets
 * (`SecretsPage`), read from the cloud. A Local pick has none, so it never
 * mounts this page (`LocalMovePageOr`).
 */
export function SecretsSettingsPanel(): ReactNode {
  const source = useConfigurationSource();
  const ctx = useItemContext();
  if (ctx === "blocked") return <ItemFailure retry={null} />;
  // Only a complete owner count can establish that the released editor
  // cannot affect a sibling. A single visible home is not enough.
  if (
    ctx &&
    !(
      ctx.home.isDefault &&
      ctx.owner.total === 1 &&
      ctx.home.capabilities.includes("changeSettings")
    )
  )
    return <ScopedSecrets key={itemVisit(ctx)} ctx={ctx} />;
  return source.kind === "pool" ? (
    <TeamSecretsSettingsPanel />
  ) : (
    <HostSecretsSettingsPanel />
  );
}

function TeamSecretsSettingsPanel(): ReactNode {
  const client = useHostClient();
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const scope = useTeamViewingHost();
  return (
    <SecretsListPanel
      client={client}
      hostId={client.getActiveHostId()}
      teamName={personal ? null : name}
      hostName={(hostId) =>
        environmentReadData(scope.hosts)?.hosts.find(
          (host) => host.hostId === hostId,
        )?.hostLabel ?? "a host"
      }
    />
  );
}

/**
 * The shell over the secrets list. On the released form, no subtitle while an
 * editor's list is empty: that empty state says the same sentence, and a
 * reader who cannot edit reads "No secrets." instead, so the subtitle stays
 * here for them. The environment form opens Add instead of that sentence, so
 * its header is the same empty or not, and stays the same until the form is
 * known.
 */
function SecretsListPanel(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  /** Null for Personal, and for a computer's own. */
  readonly teamName: string | null;
  readonly hostName: (hostId: string) => string;
}): ReactNode {
  // The read pools the client itself, so the header and the page share one key.
  const list = useEnvironmentSecretsQuery(props.client);
  const canEdit = useCanEditConfiguration();
  const { form } = useEnvironmentSecretsWriter(props.client, canEdit);
  // Match the page's retained answer even if a refetch fails: the failure
  // stays beside that content rather than duplicating its empty-state copy.
  const empty =
    form === "released" &&
    canEdit &&
    list.data !== undefined &&
    !list.data.secrets.some(isListedSecret) &&
    list.data.removed.every((entry) => entry.removal.outcome === "destroyed");
  const [headerAction, setHeaderAction] = useState<ReactNode>(null);
  const { teamName } = props;
  const computers = useSecretsReachComputers(props.client);
  const teamDescription =
    teamName === null ? null : teamSecretsDescription(teamName, computers);
  return (
    <SecretsHeaderDetailsScope>
      <SettingsPanelShell
        title={SECRETS.page.label}
        description={
          empty ? undefined : (teamDescription ?? SECRETS.page.description)
        }
        headerAction={headerAction}
        bodyClassName="overflow-visible rounded-none border-none bg-transparent"
      >
        <SecretsPage
          client={props.client}
          hostId={props.hostId}
          emptyText={teamDescription ?? secretsEmptyText(computers)}
          hostName={props.hostName}
          onHeaderActionChange={setHeaderAction}
        />
      </SettingsPanelShell>
    </SecretsHeaderDetailsScope>
  );
}

/** Personal, on a computer that runs it, which names the hosts it lists. */
function HostSecretsSettingsPanel(): ReactNode {
  const scope = usePersonalHostScope();
  if (scope.client === null) {
    return <SettingsPageLoading testId="secrets-loading" />;
  }
  return (
    <SecretsListPanel
      client={scope.client}
      hostId={scope.hostId}
      teamName={null}
      hostName={(hostId) =>
        scope.hosts.find((host) => host.hostId === hostId)?.name ?? "a sandbox"
      }
    />
  );
}
