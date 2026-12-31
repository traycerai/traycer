/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  readHostVariables,
  type HostVariables,
} from "@traycer-clients/shared/environment/configuration-hosts";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import { isListedSecret } from "@/components/settings/secrets/listed-secrets";
import { useInventoryAnswer } from "@/components/settings/panels/use-overview-inventory";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  environmentCloudQuery,
  useEnvironmentCloudRead,
  useEnvironmentCloudOwnRead,
} from "@/hooks/environment/use-environment-cloud";
import { useEnvironmentSecretsReachComputers } from "@/hooks/environment/team/use-environment-secret-access";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";

type LackedReport = NonNullable<HostVariables["computerSecrets"]>["missing"];

export interface MissingSecret {
  readonly name: string;
  readonly code: LackedReport[number]["code"];
}

interface MissingSecretsProps {
  /** Draws with the secrets the computer lacks: none while it isn't known. */
  readonly children: (missing: readonly MissingSecret[]) => ReactNode;
}

const NONE_MISSING: readonly MissingSecret[] = [];

/**
 * The environment's secrets the computer itself says it lacks. Those kept to
 * sandboxes on purpose are not among them. A read that waits or fails has
 * none: Environment ▸ Secrets has the list and its errors.
 */
export function SecretsMissingOnComputer(
  props: MissingSecretsProps & { readonly binding: EnvironmentHostBinding },
): ReactNode {
  const { binding } = props;
  return (
    <ReportedSecrets
      key={JSON.stringify([
        binding.hostId,
        binding.environment.environmentId,
        binding.environment.ownerId,
        "sharingGeneration" in binding ? binding.sharingGeneration : null,
      ])}
      {...props}
    />
  );
}

/** The selected computer must still be listed to supply its report. */
function ReportedSecrets({
  binding,
  children,
}: MissingSecretsProps & {
  readonly binding: EnvironmentHostBinding;
}): ReactNode {
  const { environmentId, ownerKind } = binding.environment;
  const cacheKeyIdentity = ["variables", binding.hostId];
  const hosts = useEnvironmentCloudOwnRead({
    method: "environment.host.list",
    params: { environmentId },
    cacheKeyIdentity,
    read: (cloud) => readHostVariables(cloud, environmentId, binding.hostId),
    enabled: true,
    poll: true,
  });
  const viewer = useCloudChatViewerId();
  const membership = useInventoryAnswer(
    environmentCloudQuery(
      "environment.host.list",
      { environmentId },
      viewer,
      cacheKeyIdentity,
    ).queryKey,
    hosts,
    binding.hostId,
  );
  // Until the server gives secrets to computers, nothing here speaks of it.
  const reach = useEnvironmentSecretsReachComputers(environmentId);
  const host = membership?.data;
  const listed =
    host?.kind === "personal" &&
    !(ownerKind === "user" && host.hasLocalRow === true);
  const lacked = listed ? (host.computerSecrets?.missing ?? []) : [];
  if (!reach || membership === null || lacked.length === 0)
    return children(NONE_MISSING);
  return (
    <LackedSecrets
      key={membership.version}
      current={membership.isCurrent}
      environmentId={environmentId}
      hostId={binding.hostId}
      viewer={viewer}
      lacked={lacked}
    >
      {children}
    </LackedSecrets>
  );
}

/**
 * A computer can still name a secret removed since its report, so only those
 * the environment lists now are told. Losing membership must remove the
 * observer so a queued retry cannot run against an unconfirmed computer.
 */
function LackedSecrets({
  current,
  environmentId,
  hostId,
  viewer,
  lacked,
  children,
}: MissingSecretsProps & {
  readonly environmentId: string;
  readonly hostId: string;
  readonly current: () => boolean;
  readonly viewer: string;
  readonly lacked: LackedReport;
}): ReactNode {
  const client = useQueryClient();
  const read = useEnvironmentCloudRead();
  const method = "environment.secrets.list";
  // A shared revision change invalidates both lists before the next render.
  // Keep this gate local to Overview, including refetches and queued retries.
  const scope = environmentCloudQuery(method, { environmentId }, viewer, [
    "overview",
    hostId,
  ]);
  const secrets = useQuery(
    queryOptions({
      ...getConditionPollEpisodeCoordinator(client).pollOptionsFor(
        method,
        true,
      ),
      ...scope,
      enabled: current,
      queryFn: (query) =>
        current()
          ? read(method, { environmentId }, query)
          : Promise.resolve(null),
    }),
  );
  const names =
    useInventoryAnswer(scope.queryKey, secrets, hostId)?.data ?? null;
  if (names === null) return children(NONE_MISSING);
  const removed = new Set(names.removed.map((entry) => entry.id));
  const codes = new Map(lacked.map(({ secretId, code }) => [secretId, code]));
  return children(
    names.secrets.flatMap((secret) => {
      const code = codes.get(secret.secretId);
      return code === undefined ||
        !isListedSecret(secret) ||
        secret.revoked ||
        removed.has(secret.secretId)
        ? []
        : [{ name: secret.name, code }];
    }),
  );
}
