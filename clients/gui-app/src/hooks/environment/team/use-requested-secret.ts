import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  listSecretHoldings,
  type SecretHolding,
} from "@traycer-clients/shared/environment/configuration-secrets-broker";
import { personalReadOnlyOnTeamComputer } from "@/components/settings/environment/configuration-source";
import { refreshComputerPlacementReads } from "@/hooks/environment/environment-host-list-key";
import {
  givesSecretsToComputers,
  useSecretsCapabilitiesOf,
  type SecretsCapabilities,
  type SecretsCloudRead,
} from "@/hooks/environment/team/use-environment-secret-access";
import { useEnvironmentCloudOwnRead } from "@/hooks/environment/use-environment-cloud";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  useHostOwnEnvironment,
  type HostPlacement,
} from "@/hooks/environment/use-host-own-environment";
import { useWindowHostOwnership } from "@/hooks/environment/use-window-host-is-team-computer";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { isSandboxHostId } from "@/lib/sandboxes/sandbox-host-directory";

/** Whether this person may save a secret in an environment, from this window. */
export type SecretSaveRight =
  | "checking"
  /** The read failed: nobody knows. */
  | "unknown"
  | "may"
  /** Another role is needed. */
  | "refused"
  /** The server saves no typed secrets. */
  | "off"
  /** Personal is never changed from a window on a team's computer. */
  | "elsewhere";

/** The environment a requested secret is saved in. */
export interface SecretEnvironment {
  readonly environmentId: string;
  /** "Personal", or the team's name. */
  readonly label: string;
  readonly personal: boolean;
}

/** Where a secret asked for on a host is saved, by what this app verified. */
export type SecretPlace =
  | { readonly kind: "checking" }
  | { readonly kind: "unknown" }
  /** The host is in no environment and keeps the value itself. */
  | { readonly kind: "this_machine" }
  /** A computer whose programs get none of its environment's secrets. */
  | {
      readonly kind: "computer_without_secrets";
      readonly environment: SecretEnvironment;
    }
  | EnvironmentSecretPlace;

/** A sandbox, or a computer, whose programs get its environment's secrets. */
export interface EnvironmentSecretPlace {
  readonly kind: "environment";
  readonly host: "sandbox" | "computer";
  readonly environment: SecretEnvironment;
  readonly right: SecretSaveRight;
  /** The environment gives its secrets to its computers too. */
  readonly reachesComputers: boolean;
  /** Null before the first answer. */
  readonly holdings: readonly SecretHolding[] | null;
  readonly holdingsFailed: boolean;
}

export interface RequestedSecretPlace {
  readonly place: SecretPlace;
  /** Asks again for whatever failed, and what is saved. */
  readonly retry: () => void;
  /** The host says it saves elsewhere now: asks for its environment again. */
  readonly reread: () => void;
}

/**
 * Where a secret asked for on `hostId` goes, asked while `enabled`.
 * `programsGetSecrets` is the host's own word, which only a computer's place
 * needs: a sandbox's programs always get its environment's secrets.
 */
export function useRequestedSecretPlace(
  hostId: string | null,
  enabled: boolean,
  programsGetSecrets: boolean,
): RequestedSecretPlace {
  const queryClient = useQueryClient();
  const binding = useHostBinding();
  const client = useMemo(
    () => (hostId === null ? null : resolveNamedHostClient(binding, hostId)),
    [binding, hostId],
  );
  const placement = useHostOwnEnvironment(client, hostId, enabled);
  const readSandbox = useCallback(() => isSandboxHostId(hostId), [hostId]);
  const sandbox = useSyncExternalStore(
    subscribeAnyHostRowChanged,
    readSandbox,
    readSandbox,
  );
  const environments = useEnvironmentListQuery(
    enabled && placement.environmentId !== null,
  );
  const environment = secretEnvironmentOf(
    placement,
    environments.data?.environments,
  );
  const environmentId =
    sandbox || programsGetSecrets ? (environment?.environmentId ?? null) : null;
  const capabilities = useSecretsCapabilitiesOf({
    environmentId,
    resolved: enabled,
  });
  const holdings = useEnvironmentCloudOwnRead({
    method: "environment.secrets.list",
    params: { environmentId: environmentId ?? "" },
    cacheKeyIdentity: HOLDINGS_IDENTITY,
    read: (cloud) => listSecretHoldings(cloud, environmentId ?? ""),
    enabled: enabled && environmentId !== null,
    poll: true,
  });
  const windowHost = useWindowHostOwnership();

  const { retry: retryPlacement } = placement;
  const { isError: listFailed, refetch: refetchList } = environments;
  const { refetch: refetchCapabilities } = capabilities.query;
  const { refetch: refetchHoldings } = holdings;
  const reread = useCallback(
    () => refreshComputerPlacementReads(queryClient, hostId),
    [queryClient, hostId],
  );
  const retry = useCallback(() => {
    if (environmentId === null) {
      // Not only what failed: the host may be newer than a list that was read.
      reread();
      return;
    }
    retryPlacement();
    if (listFailed) void refetchList();
    void refetchCapabilities();
    void refetchHoldings();
  }, [
    retryPlacement,
    listFailed,
    refetchList,
    environmentId,
    reread,
    refetchCapabilities,
    refetchHoldings,
  ]);

  const place = ((): SecretPlace => {
    if (placement.local) return { kind: "this_machine" };
    if (environment === null) {
      const waiting = !placement.failed && !environments.isError;
      const named =
        placement.resolved &&
        (placement.environmentId === null || environments.data !== undefined);
      return { kind: waiting && !named ? "checking" : "unknown" };
    }
    if (environmentId === null) {
      return { kind: "computer_without_secrets", environment };
    }
    return {
      kind: "environment",
      host: sandbox ? "sandbox" : "computer",
      environment,
      right: personalReadOnlyOnTeamComputer(
        environment.personal ? "personal" : "team",
        windowHost !== "not-team",
      )
        ? "elsewhere"
        : saveRightOf(capabilities),
      reachesComputers: givesSecretsToComputers(capabilities),
      holdings: holdings.data ?? null,
      holdingsFailed: holdings.isError,
    };
  })();
  return { place, retry, reread };
}

const HOLDINGS_IDENTITY = ["holdings"] as const;

function secretEnvironmentOf(
  placement: HostPlacement,
  environments:
    | readonly {
        readonly environmentId: string;
        readonly ownerKind: string;
        readonly label: string;
      }[]
    | undefined,
): SecretEnvironment | null {
  const row = environments?.find(
    (entry) => entry.environmentId === placement.environmentId,
  );
  if (row === undefined) return null;
  const personal = row.ownerKind === "user";
  return {
    environmentId: row.environmentId,
    label: personal ? "Personal" : row.label,
    personal,
  };
}

function saveRightOf(
  capabilities: SecretsCloudRead<SecretsCapabilities>,
): SecretSaveRight {
  const { query, canAsk } = capabilities;
  if (query.data === undefined) {
    return canAsk && !query.isError ? "checking" : "unknown";
  }
  if (query.data.answer?.environmentSecretsWrite === true) return "may";
  return query.data.refused ? "refused" : "off";
}
