import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { isListedSecret } from "@/components/settings/secrets/listed-secrets";
import {
  secretNotOnComputerLine,
  secretSandboxesOnlyLine,
} from "@/lib/sandboxes/secrets-page-copy";
import {
  readHostVariables,
  type HostVariables,
} from "@traycer-clients/shared/environment/configuration-hosts";
import type { ListedSecret } from "@traycer-clients/shared/environment/configuration-secrets";
import { readSecretsCapabilities } from "@traycer-clients/shared/environment/configuration-secrets-broker";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import type { AccountReads } from "../../accountReads";
import { cloudCall } from "../../cloud";
import { Group, Note, Pending, Row, useReading } from "../../controls";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import type { Answer } from "./live";
import type { HostState } from "./state";

type Status = Answer<"environment.status">;
type Binding = Answer<"environment.host.read">;

/** The account lists this computer under the owner its environment names. */
function ownersAgree(
  host: HostScopeOption,
  { ownerKind, ownerId }: Binding["environment"],
): boolean {
  const team = ownerKind === "organization";
  if (host.kind === "machine" && !team) return false;
  return [host.item?.owner, host.entry?.owner].every(
    (owner) =>
      !owner ||
      (owner.kind === (team ? "team" : "user") && owner.id === ownerId),
  );
}

/**
 * The environment whose names this computer's page may list: the one it runs,
 * and only while that is also the one the page shows.
 */
function environmentShown(
  host: HostScopeOption,
  status: Status,
  binding: Binding,
  pick: EnvironmentPick,
  viewerId: string,
): string | null {
  const { environment } = binding;
  const team = environment.ownerKind === "organization";
  const settled =
    status.reachability === "connected" &&
    status.stoppedAt === null &&
    status.bindingGeneration !== null &&
    status.principal !== null;
  const picked =
    pick.kind === "team"
      ? team && environment.environmentId === pick.environmentId
      : pick.kind === "personal" && !team && environment.ownerId === viewerId;
  return settled &&
    picked &&
    binding.hostId === host.hostId &&
    binding.explicit === team &&
    team === (status.principal?.kind === "team") &&
    ownersAgree(host, environment)
    ? environment.environmentId
    : null;
}

/** The secrets and variables a computer takes from its environment, by name. */
export function NamesGroups({ host }: { host: HostState }) {
  const { account, environments, remote: own } = useSettings();
  const { option, remote, live } = host;
  const readable =
    remote !== null &&
    option !== null &&
    option.sandbox === null &&
    option.item !== null &&
    host.supports("environment.status") &&
    host.supports("environment.host.read");
  const status = useCell(readable ? (live?.placement ?? null) : null).data;
  const binding = useCell(readable ? (live?.binding ?? null) : null).data;
  if (
    account === null ||
    own === null ||
    option === null ||
    status === null ||
    binding === null
  )
    return null;
  const environmentId = environmentShown(
    option,
    status,
    binding,
    environments.pick,
    own.userId,
  );
  return environmentId === null ? null : (
    <Names
      key={environmentId}
      account={account}
      environmentId={environmentId}
      personal={binding.environment.ownerKind === "user"}
      hostId={host.hostId}
    />
  );
}

function missingLine(
  secret: ListedSecret,
  report: HostVariables["computerSecrets"],
): string | null {
  if (report === null) return null;
  const lacked = report.missing.find(
    ({ secretId }) => secretId === secret.secretId,
  );
  if (lacked !== undefined) return secretNotOnComputerLine(lacked.code);
  return secret.computerRelease === undefined
    ? null
    : secretSandboxesOnlyLine(secret.computerRelease);
}

function Names({
  account,
  environmentId,
  personal,
  hostId,
}: {
  account: AccountReads;
  environmentId: string;
  personal: boolean;
  hostId: string;
}) {
  const frame = useSettings();
  const reading = useReading(`${environmentId}:${hostId}`, async () => {
    const [host, secrets, capabilities] = await Promise.all([
      readHostVariables(account.cloud, environmentId, hostId),
      cloudCall(frame, "environment.secrets.list", { environmentId }),
      // Without an answer the names are shown with no word on who gets them.
      readSecretsCapabilities(account.cloud, environmentId).catch(() => null),
    ]);
    return {
      host,
      secrets,
      reaches: capabilities?.environmentSecretsReachComputers === true,
    };
  });
  if (reading.data === null)
    return <Pending label="secrets and variables" reading={reading} />;
  const { host, secrets, reaches } = reading.data;
  if (host?.kind !== "personal" || (personal && host.hasLocalRow === true))
    return (
      <Note>Secrets and variables are unavailable for this computer.</Note>
    );
  const told = host.computerSecrets;
  const report =
    !reaches || (told?.set === null && told.missing.length === 0) ? null : told;
  const removed = new Set(secrets.removed.map(({ id }) => id));
  const live = secrets.secrets.filter(
    (secret) =>
      isListedSecret(secret) &&
      !secret.revoked &&
      !removed.has(secret.secretId),
  );
  return (
    <>
      <Group
        title="Secret names"
        footer={
          report === null
            ? "Viewing these names doesn’t grant this host access."
            : undefined
        }
      >
        {live.length === 0 && <Row label="No secrets listed." />}
        {live.map((secret) => (
          <Row
            key={secret.secretId}
            label={secret.name}
            detail={[
              secret.variables.length > 0
                ? `${secret.variables.length === 1 ? "Variable" : "Variables"} · ${secret.variables.join(", ")}`
                : null,
              missingLine(secret, report),
            ]
              .filter((line) => line !== null)
              .join("\n")}
          />
        ))}
      </Group>
      <Group title="Applied variables">
        {host.variableNames.length === 0 && (
          <Row label="This host hasn't reported any applied variables." />
        )}
        {host.variableNames.map((name) => (
          <Row key={name} label={name} />
        ))}
      </Group>
    </>
  );
}
