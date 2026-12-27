import { useQueries } from "@tanstack/react-query";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { EnvironmentDescriptor } from "@traycer/protocol/host/environment/contracts";
import {
  canEditSource,
  configurationSourceOf,
  mayChangeConfiguration,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  UNKEYED_BOT,
  useBotConnectorBindings,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { scopeOptionsQuery } from "@/hooks/bot-triggers/use-bot-connector-options";
import {
  advertisementsFromDescriptors,
  eventBindings,
  unnamedPlace,
  type BotTriggerServiceAdvertisement,
} from "@/hooks/bot-triggers/bot-trigger-model";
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
import { useWindowHostOwnership } from "@/hooks/environment/use-window-host-is-team-computer";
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

type PoolSource = Extract<ConfigurationSource, { readonly kind: "pool" }>;

/** Who connects GitHub where the bot lives. */
export type GithubConnector =
  /** The person, in the bot's own row. */
  | "person"
  /** Somebody else: the person may not change the environment's connectors. */
  | "other"
  /** Not known, or not from here. Settings says what stands in the way. */
  | "unknown";

/** What Connect says about GitHub where the bot lives. */
export interface GithubInEnvironment {
  readonly github: GithubBotStanding["github"];
  readonly environmentId: string | null;
  /** The environment's name. Null when unknown. */
  readonly name: string | null;
  readonly connector: GithubConnector;
  /** The environment as its own settings read it. Null while it isn't listed. */
  readonly source: ConfigurationSource | null;
  readonly services: ConnectorServicesResult;
  /** Asks again. */
  readonly retry: () => void;
}

function githubTold(
  placement: HostPlacement,
  services: ConnectorServicesResult,
  roleRead: boolean,
): GithubBotStanding["github"] {
  if (placement.failed) return "failed";
  if (!placement.resolved || !roleRead) return "reading";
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

function connectorOf(
  source: PoolSource | null,
  read: {
    readonly accessRefused: boolean;
    /** What the environments say of the person's role holds. */
    readonly roleKnown: boolean;
  },
): GithubConnector {
  if (source !== null && canEditSource(source) && !read.accessRefused)
    return "person";
  // Personal is always its owner's: there is nobody else to ask.
  if (source?.configuration === "personal") return "unknown";
  return read.roleKnown || read.accessRefused ? "other" : "unknown";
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
  const list = useEnvironmentListQuery(enabled);
  const onTeamComputer = useWindowHostOwnership() !== "not-team";
  const environments = list.data?.environments;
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
  const source: PoolSource | null =
    entry === undefined
      ? null
      : configurationSourceOf(entry, {
          listFailed: list.isError,
          onTeamComputer,
        });
  return {
    github: githubTold(placement, services, !list.isLoading),
    environmentId,
    name:
      entry === undefined || entry.ownerKind !== "user"
        ? (entry?.label ?? null)
        : "Personal",
    connector: connectorOf(source, {
      accessRefused: services.accessRefused,
      roleKnown:
        environmentId !== null && environments !== undefined && !list.isError,
    }),
    source,
    services,
    retry: () => {
      placement.retry();
      // On a Personal computer the placement is a read of its own.
      if (list.isError) void list.refetch({ cancelRefetch: false });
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

/** The kind the server lists repositories by. */
export function githubScopeKind(service: MentionService | null): string {
  return service?.where?.optionsKind ?? "repo";
}

/** The bot's name in each account that knows it. */
export function githubBotNames(
  service: MentionService,
): readonly GithubBotName[] {
  return service.workspaces.map((workspace) => ({
    installKey: workspace.installKey,
    account:
      workspace.workspaceLabel ??
      service.installs.find(
        ({ installKey }) => installKey === workspace.installKey,
      )?.accountDisplayName ??
      workspace.installKey,
    name: workspace.mentionName,
  }));
}

/** What starts the bot on GitHub without its name, as its Triggers list it. */
export interface GithubEventTriggers {
  readonly accounts: readonly BotTriggerServiceAdvertisement[];
  readonly bindings: readonly ConnectorBindingDetails[];
  /** Whether the server can pause one. */
  readonly supportsPause: boolean;
}

/** Null while they aren't read. */
export function useGithubEventTriggers(
  /** Null for a bot that can have none, so nothing is read. */
  bot: ConnectorBotKey | null,
): GithubEventTriggers | null {
  const list = useBotConnectorBindings(bot).data;
  const descriptors = useBotTriggerDescriptorsQuery(
    bot ?? UNKEYED_BOT,
    bot !== null,
  ).data;
  if (
    list === undefined ||
    descriptors === undefined ||
    serviceUnread(descriptors, "github")
  )
    return null;
  const accounts = advertisementsFromDescriptors(descriptors.providers).filter(
    ({ provider }) => provider === "github",
  );
  return {
    accounts,
    bindings: eventBindings(accounts, list.bindings),
    supportsPause: list.supportsPause,
  };
}

/** How many of them run. Null while they aren't read. */
export function githubTriggerCounts(
  triggers: GithubEventTriggers | null,
): GithubBotTriggers | null {
  if (triggers === null) return null;
  const paused = triggers.bindings.filter((binding) => binding.paused).length;
  return { on: triggers.bindings.length - paused, paused };
}

/**
 * Where the bot's name works, with each ticked repository by name. One that
 * its account's whole list lacks is off GitHub's list for Traycer; while that
 * list isn't read to its end, nothing is said against it.
 */
export function useGithubBotReach(
  bot: ConnectorBotKey,
  service: MentionService | null,
  /** Whether they may read the lists: a person without the right is refused. */
  readable: boolean,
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
        scopeKind: githubScopeKind(service),
        enabled: readable,
      }),
    ),
  });
  if (service?.removed === true || choice?.state === "removed")
    return { kind: "removed" };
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
