import type {
  ProviderNativeMutateErrorCode,
  ProviderNativeMutateErrorCodeV15,
} from "@traycer/protocol/host/provider-native-schemas";
import { teamCustodySentence } from "@/lib/sandboxes/secrets-page-copy";

/**
 * The words of the MCP servers and Skills pages and of each provider's MCP
 * tab. `name` is the configuration's: "Personal" or the team's.
 */

/**
 * Which providers use a server, mid-line after "·": every provider,
 * one, a few by name, or none.
 */
export function providersPhrase(
  using: readonly string[],
  total: number,
): string {
  if (using.length === 0) return "no provider uses it";
  if (using.length === total) return "all providers";
  const [first, second, third] = using;
  if (using.length === 1) return `${first} only`;
  if (using.length === 2) return `${first}, ${second}`;
  if (using.length === 3) return `${first}, ${second} and ${third}`;
  return `${first}, ${second} and ${using.length - 2} more`;
}

/** A server switched off for everyone. */
export const DISABLED_SERVER_PHRASE = "disabled · no provider uses it";

/** A server's tool count as a host reported it. */
export function toolCountPhrase(count: number): string {
  return count === 1 ? "1 tool" : `${count} tools`;
}

export function serverSwitchLabel(enabled: boolean): string {
  return enabled ? "Enabled" : "Disabled";
}

/** A failed send of the Enabled switch. */
export function serverSwitchFailed(server: string, enabled: boolean): string {
  return `Couldn't turn ${server} ${enabled ? "on" : "off"}. Try again.`;
}

export const MCP_PAGE_DESCRIPTION = "Tools agents can call.";

export function editServerTitle(server: string): string {
  return `Edit ${server}`;
}

export function mcpReadFailed(name: string): string {
  return `Couldn't read ${name}'s MCP servers.`;
}

export function skillsReadFailed(name: string): string {
  return `Couldn't read ${name}'s skills.`;
}

export function skillRepositoriesReadFailed(name: string): string {
  return `Couldn't read ${name}'s repositories.`;
}

/**
 * Over the secret pick. A picked secret goes to computers too once the server
 * gives secrets to them, so the second sentence is said only where it is
 * known not to.
 */
export function secretOptionLine(reach: boolean | null): string {
  return reach === false
    ? "Pick or add a secret. It is sent only to this server's address."
    : "Pick or add a secret.";
}

/** Personal's computers receive it as a value; a team's sentence is the one every team value shares. */
export function custodySentence(personal: boolean, name: string): string {
  return personal
    ? "Stored encrypted in Traycer's cloud. Computers running Personal receive the value, readable by their tools and agents; sandboxes use it without seeing it."
    : teamCustodySentence(name);
}

/**
 * A command server asked for a secret: the broker cannot bind one. `variable`
 * is the variable name typed, or `null` before one is.
 */
export function stdioSecretRefusal(variable: string | null): string {
  const secret = variable === null ? "a secret" : `a secret for ${variable}`;
  return `A server that runs as a command can't use ${secret}. Add the server without it, or choose Remote if the server has a web address.`;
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

/** What a Disconnect costs the place the service is connected in. */
export function disconnectReach(
  personal: boolean,
  name: string,
  entry: string,
): string {
  return personal
    ? `Your bots stop working with ${entry}.`
    : `Bots in ${name} stop working with ${entry}.`;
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

/** A secret's hosts, as the chips name them: two by name, then a count. */
export function hostsPhrase(hosts: readonly string[]): string {
  const [first, second, third] = hosts;
  if (hosts.length === 0) return "";
  if (hosts.length === 1) return first;
  if (hosts.length === 2) return `${first} and ${second}`;
  if (hosts.length === 3) return `${first}, ${second} and ${third}`;
  return `${first}, ${second} and ${hosts.length - 2} more`;
}

/** A refused server write's facts: the server and the secret it named. */
export interface ServerRefusalContext {
  readonly configuration: string;
  readonly server: string;
  /** The picked or bound secret, with the hosts it is sent to. */
  readonly secret: {
    readonly name: string;
    readonly hosts: readonly string[];
  } | null;
}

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
    return serverRefusal(reason, { configuration, server, secret: null });
  return serverSwitchFailed(server, enabled);
}

/** Why a server write was refused, by the host's or authn's code. */
export function serverRefusal(
  reason: string | null,
  context: ServerRefusalContext,
): string {
  if (reason === "name_taken")
    return `${context.configuration} already has a server named ${context.server}. Pick another name.`;
  if (reason === "stdio_credential") return stdioSecretRefusal(null);
  if (
    (reason === "secret_not_bindable" ||
      reason === "secret_destination_mismatch") &&
    context.secret !== null &&
    context.secret.hosts.length > 0
  )
    return `${context.secret.name} is only ever sent to ${hostsPhrase(context.secret.hosts)}, not to this server's address. Pick another secret, or add one for this address.`;
  return "Couldn't save this server. Try again.";
}
