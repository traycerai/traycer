import { useQueries } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";
import {
  configurationRoleOf,
  mayChangeConfiguration,
} from "@/components/settings/environment/configuration-source";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { scopeOptionsQuery } from "@/hooks/bot-triggers/use-bot-connector-options";
import { unnamedPlace } from "@/hooks/bot-triggers/bot-trigger-model";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useConnectorServices,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import {
  useHostOwnEnvironment,
  type HostPlacement,
} from "@/hooks/environment/use-host-own-environment";
import { useConnectableHostIds } from "@/hooks/host/use-connectable-host-ids";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { MentionScope, MentionService } from "../mention-model";
import type {
  GithubBotName,
  GithubBotReach,
  GithubBotStanding,
  GithubBotTriggers,
} from "./github-bot-row-model";
import type { GithubMenuAccount } from "./github-repositories-menu";

/** What Connect says about GitHub where the bot lives. */
export interface GithubInEnvironment {
  readonly github: GithubBotStanding["github"];
  readonly environmentId: string | null;
  /** The environment's name. Null when unknown. */
  readonly name: string | null;
  /** False once it is known that the person may not change connectors. */
  readonly canConnect: boolean;
  /** Asks again. */
  readonly retry: () => void;
}

function githubTold(
  placement: HostPlacement,
  services: ConnectorServicesResult,
): GithubBotStanding["github"] {
  if (placement.failed) return "failed";
  if (!placement.resolved) return "reading";
  if (placement.environmentId === null || services.accessRefused)
    return "unknown";
  if (services.data !== undefined)
    return (
      services.data.connectors
        .flatMap((connector) =>
          "github" in connector ? [connector.github] : [],
        )
        .at(0) ?? "unknown"
    );
  if (services.isError) return "failed";
  return services.fetchStatus === "idle" ? "unknown" : "reading";
}

/**
 * Where Traycer lists a computer that can't say so itself because it is off.
 * Null while that isn't known, and while the computer can be asked.
 */
function useListedPlacement(
  hostId: string,
  environments: readonly EnvironmentDescriptor[] | undefined,
  enabled: boolean,
): Pick<HostPlacement, "environmentId" | "resolved" | "failed"> | null {
  const connectable = useConnectableHostIds();
  const off =
    enabled && connectable.resolved && !connectable.hostIds.includes(hostId);
  const ids = off
    ? (environments ?? []).map(({ environmentId }) => environmentId)
    : [];
  const { hostsByEnvironmentId } = useEnvironmentHostLists(ids, off, "listed");
  const holding = ids.find((id) =>
    hostsByEnvironmentId.get(id)?.some((host) => host.hostId === hostId),
  );
  if (holding !== undefined)
    return { environmentId: holding, resolved: true, failed: false };
  const answered = ids.length > 0 && hostsByEnvironmentId.size === ids.length;
  return answered
    ? { environmentId: null, resolved: true, failed: false }
    : null;
}

export function useGithubInEnvironment(
  /** The bot's own computer. */
  hostId: string,
  enabled: boolean,
): GithubInEnvironment {
  const client = useHostClientForHostId(hostId);
  const own = useHostOwnEnvironment(client, hostId, enabled);
  const environments = useEnvironmentListQuery(enabled).data?.environments;
  const listed = useListedPlacement(
    hostId,
    environments,
    enabled && !own.resolved,
  );
  const placement = listed === null ? own : { ...own, ...listed };
  const { environmentId } = placement;
  const services = useConnectorServices(environmentId);
  const entry = environments?.find(
    (item) => item.environmentId === environmentId,
  );
  return {
    github: githubTold(placement, services),
    environmentId,
    name:
      entry === undefined || entry.ownerKind !== "user"
        ? (entry?.label ?? null)
        : "Personal",
    canConnect:
      environmentId === null ||
      environments === undefined ||
      (entry !== undefined &&
        mayChangeConfiguration(configurationRoleOf(entry))),
    retry: () => {
      placement.retry();
      void services.refetch();
    },
  };
}

/**
 * Someone who can connect GitHub, an admin before an editor. An account
 * without a name of its own can carry its email address, which isn't shown.
 */
export function useGithubConnector(
  environmentId: string | null,
  enabled: boolean,
): string | null {
  const { members } = useEnvironmentMembersList(environmentId, enabled);
  const able = members.filter(
    ({ inviteState, effectiveRole, displayName }) =>
      inviteState !== "pending" &&
      displayName !== null &&
      !displayName.includes("@") &&
      mayChangeConfiguration(effectiveRole),
  );
  const person =
    able.find(({ effectiveRole }) => effectiveRole === "admin") ?? able.at(0);
  return person?.displayName ?? null;
}

/** The GitHub accounts the bot can answer in. */
export function githubMenuAccounts(
  service: MentionService,
): readonly GithubMenuAccount[] {
  return service.installs.map(({ installKey, accountDisplayName }) => ({
    installKey,
    account: accountDisplayName ?? installKey,
  }));
}

/** The bot's name in each account that knows it. */
export function githubBotNames(
  service: MentionService,
  /** A title being typed, which an automatic name follows. */
  title: string | null,
): readonly GithubBotName[] {
  return service.workspaces.map((workspace) => ({
    installKey: workspace.installKey,
    account:
      workspace.workspaceLabel ??
      service.installs.find(
        ({ installKey }) => installKey === workspace.installKey,
      )?.accountDisplayName ??
      workspace.installKey,
    name:
      title !== null && workspace.followsDisplayName === true
        ? title
        : workspace.mentionName,
  }));
}

/** The bot's triggers on GitHub. None while they aren't read. */
export function useGithubBotTriggers(
  /** Null for a bot that can have none, so nothing is read. */
  bot: ConnectorBotKey | null,
): GithubBotTriggers {
  const bindings = useBotConnectorBindings(bot).data?.bindings ?? [];
  const own = bindings.filter(({ provider }) => provider === "github");
  const paused = own.filter((binding) => binding.paused).length;
  return { on: own.length - paused, paused };
}

/**
 * Where the bot's name works, with each ticked repository by name. One that
 * its account's whole list lacks is off GitHub's list for Traycer; while that
 * list isn't read to its end, nothing is said against it.
 */
export function useGithubBotReach(
  bot: ConnectorBotKey,
  service: MentionService | null,
): GithubBotReach {
  const viewer = useBotConnectorViewer();
  const choice = service?.choice ?? null;
  const scopes: readonly MentionScope[] =
    choice?.state === "narrowed" ? choice.scopes : [];
  const accounts = [...new Set(scopes.map(({ installKey }) => installKey))];
  const lists = useQueries({
    queries: accounts.map((installKey) =>
      scopeOptionsQuery({
        viewer,
        bot,
        provider: "github",
        installKey,
        scopeKind: service?.where?.optionsKind ?? "repo",
        enabled: true,
      }),
    ),
  });
  if (choice?.state === "removed") return { kind: "removed" };
  if (choice?.state !== "narrowed") return { kind: "everywhere" };
  return {
    kind: "picked",
    repositories: scopes.map(({ installKey, scopeKey, label }) => {
      const page = lists[accounts.indexOf(installKey)]?.data;
      const option = page?.options.find(({ key }) => key === scopeKey);
      return {
        installKey,
        scopeKey,
        label: option?.label ?? label ?? unnamedPlace("github", scopeKey),
        connected:
          option !== undefined ||
          page === undefined ||
          page.nextCursor !== null,
      };
    }),
  };
}
