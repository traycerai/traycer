import { disconnectedFrom } from "@traycer/protocol/environment/connector-list";
import type {
  ProviderNativeMutateErrorCode,
  ProviderNativeMutateErrorCodeV15,
} from "@traycer/protocol/host/provider-native-schemas";

/**
 * The words of the MCP servers and Skills pages and of each provider's MCP
 * tab. `name` is the configuration's: "Personal" or the team's.
 */

/** A failed send of the Enabled switch. */
export function serverSwitchFailed(server: string, enabled: boolean): string {
  return `Couldn't turn ${server} ${enabled ? "on" : "off"}. Try again.`;
}

export const MCP_PAGE_DESCRIPTION = "Tools agents can call.";

export function connectorsReadFailed(name: string): string {
  return `Couldn't read ${name}'s connectors.`;
}

export function skillsReadFailed(name: string): string {
  return `Couldn't read ${name}'s skills.`;
}

export function skillRepositoriesReadFailed(name: string): string {
  return `Couldn't read ${name}'s repositories.`;
}

export function serversCardHeading(name: string, provider: string): string {
  return `${name}'s servers · for ${provider}`;
}

export function onHostOnlyHeading(host: string): string {
  return `On ${host} only · not shared`;
}

/** Under an empty MCP servers page: the servers a provider kept on this computer. */
export function onHostOnlyServersLine(count: number, name: string): string {
  return count === 1
    ? `1 server on this computer only, not in ${name}`
    : `${count} servers on this computer only, not in ${name}`;
}

export function onHostOnlyServersLink(count: number, provider: string): string {
  return count === 1
    ? `See it on ${provider} ▸ MCP`
    : `See them on ${provider} ▸ MCP`;
}

/**
 * Where an on-host entry lives: "all projects" for the provider's global
 * settings, or the project's or worktree's folder with its branch.
 */
export function onHostScopePhrase(
  target: { readonly name: string; readonly branch: string | null } | null,
): string {
  if (target === null) return "all projects";
  return target.branch === null
    ? target.name
    : `${target.name} · ${target.branch}`;
}

export function addToConfigurationLabel(name: string): string {
  return `Add to ${name}`;
}

export function addToConfigurationFailure(name: string): string {
  return `Couldn't add it to ${name}.`;
}

type PromoteRefusalCode = Exclude<
  ProviderNativeMutateErrorCodeV15,
  ProviderNativeMutateErrorCode
>;

const PROMOTE_REFUSALS: Readonly<
  Record<PromoteRefusalCode, (name: string) => string>
> = {
  needs_connection: (name) => `Connect to add this to ${name}.`,
  upload_refused: addToConfigurationFailure,
  needs_grant: (name) => `Adding this to ${name} needs your approval.`,
  environment_not_served: (name) =>
    `Add to ${name} is not available on this host.`,
  not_global_scope: (name) =>
    `Only entries in your global settings can be added to ${name}.`,
  bound_to_this_computer: () =>
    "This server's settings only work on this computer.",
  invalid_entry: (name) => `This entry cannot be added to ${name}.`,
};

function isPromoteRefusalCode(
  code: ProviderNativeMutateErrorCodeV15,
): code is PromoteRefusalCode {
  return Object.hasOwn(PROMOTE_REFUSALS, code);
}

/** The app's words for a coded refusal, the host's text for an uncoded one, else the failure line. */
export function promoteRefusalText(
  code: ProviderNativeMutateErrorCodeV15,
  detail: string | null,
  name: string,
): string {
  if (isPromoteRefusalCode(code)) return PROMOTE_REFUSALS[code](name);
  return detail ?? addToConfigurationFailure(name);
}

export function emptyServersTabLine(name: string): string {
  return `${name} has no servers.`;
}

export function removeTitle(entry: string): string {
  return `Remove ${entry}?`;
}

export function disconnectTitle(entry: string): string {
  return `Disconnect ${entry}?`;
}

/**
 * What a Disconnect costs the place the service is connected in, by the number
 * of bots that stop. Null when none does: there is nothing to say. A number
 * that couldn't be read (`bots` null) is never told as none.
 */
export function disconnectReach(
  { personal, name }: { readonly personal: boolean; readonly name: string },
  entry: string,
  catalogueId: string | null,
  bots: number | null,
): string | null {
  if (bots === 0) return null;
  const reach = disconnectedFrom(entry, catalogueId);
  if (bots === 1) return `1 bot stops working with ${reach}.`;
  if (bots !== null) return `${bots} bots stop working with ${reach}.`;
  return personal
    ? `Your bots stop working with ${reach}.`
    : `Bots in ${name} stop working with ${reach}.`;
}

export const ADD_BOT_TO_SLACK = "Add a bot to Slack";
/** A connected row's button while no bot has the connector. */
export const ADD_TO_A_BOT = "Add to a bot";

const botNames = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** What Slack's Disconnect does to the bots it names. */
export function slackDisconnectReach(names: readonly string[]): string {
  return names.length === 1
    ? `${names[0]} leaves Slack. Added again, it starts with no channels.`
    : `${botNames.format(names)} leave Slack. Added again, they start with no channels.`;
}

/** What removing a server does, on every place it reaches. */
export function removeReach(
  personal: boolean,
  name: string,
  entry: string,
): string {
  return personal
    ? `This removes ${entry} from every provider on every computer and sandbox running Personal.`
    : `This removes ${entry} from every provider on every host running ${name}.`;
}

/** A removed server's secret: one added with it goes, a picked one stays. */
export function removeSecretLine(secret: string, owned: boolean): string {
  return owned
    ? `Its secret, ${secret}, was added with this server and is deleted with it.`
    : `Its secret, ${secret}, stays on Secrets.`;
}

export const REMOVE_SERVER_LABEL = "Remove server";

/**
 * Why a server's switch was refused: a taken name as a save words it, any
 * other code as the switch failing.
 */
export function serverSwitchRefusal(
  reason: string | null,
  configuration: string,
  server: string,
  enabled: boolean,
): string {
  if (reason === "name_taken")
    return `${configuration} already has a server named ${server}. Pick another name.`;
  return serverSwitchFailed(server, enabled);
}
