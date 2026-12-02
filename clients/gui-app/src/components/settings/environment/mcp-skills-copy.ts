import type {
  ProviderNativeMutateErrorCode,
  ProviderNativeMutateErrorCodeV15,
} from "@traycer/protocol/host/provider-native-schemas";
import { ENVIRONMENT_SKILL_READ_ONLY_REASON } from "@traycer/protocol/host/environment/configuration-contracts";
import { formatCount } from "@/lib/format-count";
import { teamCustodySentence } from "@/lib/sandboxes/secrets-page-copy";

/**
 * The words of the MCP servers and Skills pages and of each provider's MCP
 * and Skills tabs. `name` is the configuration's: "Personal" or the team's.
 */

/**
 * Which providers use a server or a skill, mid-line after "·": every provider,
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

/**
 * A skill's row on its configuration's Skills page: "Built-in" for Traycer's
 * own, then its version when it has one, then the providers; the
 * configuration's own carry no source word, since the page already says
 * whose skills these are.
 */
export function skillPageLine(
  skill: SkillSource,
  name: string,
  version: string | null,
  providers: string,
): string {
  return [
    skill.origin === "room" ? null : skillSourceLine(skill, name),
    version,
    providers,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/** What a skill's source line needs of it: where it came from, and its name. */
export interface SkillSource {
  readonly name: string;
  readonly origin: "bundled" | "room";
  /** Whether the configuration's own files stand in for the bundled ones. */
  readonly edited: boolean;
}

/**
 * A skill's source as a LINE, where there is room to say what the source
 * means: for a built-in whose files the configuration replaced, the
 * configuration's name and the built-in it stands in for.
 *
 * Deliberately not `skillSourcePhrase`, which is a word's worth of room for a
 * badge and names the skill the badge already sits beside. The page's own row
 * drops the word for the configuration's own skills (`skillPageLine`), since
 * the page already says whose skills these are; a provider's tab, where
 * sources mix, names every one of them.
 */
export function skillSourceLine(skill: SkillSource, name: string): string {
  if (skill.origin === "room") return name;
  return skill.edited
    ? `${name} · used instead of the built-in ${skill.name}`
    : "Built-in";
}

/** The update policy control's options, as the page names them. */
export const SKILL_POLICY_LABELS = {
  "auto-update": "Auto-update",
  evolve: "Evolve",
  frozen: "Frozen",
} as const;

/** What each policy does, under the page's list. */
export const SKILL_POLICIES_LINE =
  "Auto-update: follows upstream, cannot be edited here. Evolve: you and your agents can change it. Upstream updates require your action. Frozen: nothing changes it.";

export const SKILL_UPDATE_AVAILABLE = "Update available";
export const SKILL_UPDATE_NOW_LABEL = "Update now";

export function evolveTitle(skill: string): string {
  return `Stop updates for ${skill}?`;
}

export function evolveDescription(skill: string): string {
  return `You and your agents can change ${skill}. New versions stop landing on their own; Update now brings one in when you choose.`;
}

export const EVOLVE_LABEL = "Stop updates";

export function autoUpdateTitle(skill: string): string {
  return `Replace your changes to ${skill}?`;
}

export function autoUpdateDescription(skill: string): string {
  return `${skill} follows upstream again, and your changes to it are replaced by the current version.`;
}

export const AUTO_UPDATE_LABEL = "Replace changes";

export function updateTitle(skill: string): string {
  return `Update ${skill}?`;
}

export function updateDescription(skill: string): string {
  return `The upstream version replaces ${skill}, and your changes to it are lost.`;
}

export const DELETED_BUILT_INS_HEADING = "Deleted built-ins";
export const RESTORE_SKILL_LABEL = "Restore";

/** An edit the host refused because the skill's policy takes none. */
export const READ_ONLY_EDIT_REFUSAL =
  "This skill can't be edited while it's set to Auto-update or Frozen. Switch it to Evolve to edit it.";

/** An open draft whose skill another editor removed meanwhile. */
export function skillRemovedLine(configuration: string): string {
  return `This skill was removed from ${configuration}.`;
}

/** An upload over a skill whose policy takes no edit. */
function readOnlyUploadRefusal(skill: string): string {
  return `${skill} is set to Auto-update or Frozen, so it can't be replaced. Switch it to Evolve first.`;
}

/**
 * Why a skill upload was refused, by its outcome and reason; `skill` is the
 * name it was sent under, `configuration` "Personal" or the team's.
 */
export function skillUploadRefusal(
  answer: {
    readonly outcome: "forbidden" | "refused";
    readonly reason: string | null;
  },
  skill: string,
  configuration: string,
): string {
  if (answer.outcome === "forbidden")
    return `Only ${configuration}'s editors can add skills to it.`;
  switch (answer.reason) {
    case ENVIRONMENT_SKILL_READ_ONLY_REASON:
      return readOnlyUploadRefusal(skill);
    case "not_ready":
      return "This configuration isn't ready to change these settings yet.";
    case "invalid_name":
      return `${skill} has a name a skill can't have.`;
    case "too_large":
      return "Choose a skill smaller than 32 MB.";
    case "invalid_archive":
      return "Couldn't read the skill archive.";
    case "no_skill_md":
      return "No SKILL.md found in that source.";
    default:
      return "Couldn't add this skill.";
  }
}

/** Why a policy, update or restore write did not land, by its reason. */
export function skillWriteRefusal(
  reason: string | null,
  failedLine: string,
): string {
  if (reason === "not_ready")
    return "This configuration isn't ready to change these settings yet.";
  if (reason === "policies_unreadable")
    return "This configuration's skill update settings couldn't be read.";
  if (reason === "no_upstream")
    return "This skill has no source to update from.";
  if (reason === "fetch_failed")
    return "Couldn't reach this skill's source. Try again later.";
  return failedLine;
}

/**
 * Where a skill from a source came from, under its name: the source as
 * typed, without its scheme, then the branch it follows unless it is the
 * default one.
 */
export function skillUpstreamLine(source: string, ref: string): string {
  const where = source.replace(/^[a-z+]+:\/\//i, "").replace(/\.git$/i, "");
  return ref === "HEAD" ? `From ${where}` : `From ${where} · ${ref}`;
}

export const CHECK_SKILL_UPDATES_LABEL = "Check for updates";
export const IMPORT_SKILL_LABEL = "Import from source";

/** A source holding more skills than one import installs. */
export function skillImportLimitLine(max: number): string {
  return `You can import up to ${String(max)} skills at a time.`;
}
export const IMPORT_SKILL_TITLE = "Import skills from a source";
export const IMPORT_SKILL_DESCRIPTION =
  "Paste a public repository. Imported skills update from it on their own until you change their updates setting.";
export const IMPORT_SOURCE_HINT =
  "owner/repo, or an https link to a repository or a folder in it. An npx skills command works too.";

export const SKILLS_DIRECTORY_SEARCH_LABEL = "Search skills.sh";

/** Under the directory search: where results come from, and what a pick reads. */
export const SKILLS_DIRECTORY_NOTE =
  "Results come from a public directory. Importing reads the skill from its own repository.";

export const SKILLS_DIRECTORY_NO_RESULTS = "No results";

/** A directory pick the configuration already holds: nothing starts chosen. */
export function directoryPickInstalledLine(
  skill: string,
  configuration: string,
): string {
  return `${configuration} already has ${skill}. Choose another skill from this source, or go back.`;
}

/** A directory pick its source no longer lists: nothing starts chosen. */
export function directoryPickMissingLine(skill: string): string {
  return `This source no longer has a skill named ${skill}. Choose from what it holds, or go back.`;
}

/** A directory result's install count, as the page counts. */
export function skillInstallsPhrase(count: number): string {
  return count === 1 ? "1 install" : `${formatCount(count)} installs`;
}

/** Why an import was refused, by its reason; `name` is the skill it names. */
export function skillImportRefusal(
  reason: string,
  name: string | null,
  configuration: string,
): string {
  const skill = name ?? "A chosen skill";
  switch (reason) {
    case "not_ready":
      return "This configuration isn't ready to change these settings yet.";
    case "invalid_source":
      return "Only a public repository can be imported. Paste owner/repo or its https link.";
    case "fetch_failed":
      return "Couldn't reach this source. Check it and try again.";
    case "expired":
      return "This source changed since it was read. Read it again.";
    case "not_found":
      return `${skill} isn't in this source anymore. Read it again.`;
    case "invalid_name":
      return `${skill} has a name a skill can't have.`;
    case "exists":
      return `${configuration} already has a skill named ${skill}. Remove it first.`;
    case "bundled_name":
      return `${skill} is the name of a built-in skill. It can't be imported under that name.`;
    case "too_large":
      return "These skills are larger than 32 MB together. Import fewer at once.";
    default:
      return "Couldn't import from this source.";
  }
}

/**
 * A skill's source beside a provider's switch, where sources mix: "Built-in"
 * for Traycer's own, else the configuration's name (`name`).
 */
export function skillSourcePhrase(
  origin: "bundled" | "room",
  name: string,
): string {
  return origin === "bundled" ? "Built-in" : name;
}

export function serverSwitchLabel(enabled: boolean): string {
  return enabled ? "Enabled" : "Disabled";
}

/** A failed send of the Enabled switch. */
export function serverSwitchFailed(server: string, enabled: boolean): string {
  return `Couldn't turn ${server} ${enabled ? "on" : "off"}. Try again.`;
}

export const MCP_PAGE_DESCRIPTION = "Tools agents can call.";

export const SKILLS_PAGE_DESCRIPTION =
  "Instructions agents follow for a kind of task.";

/** Said once above a list that holds a built-in skill, never per row. */
export const BUILT_IN_SKILL_LINE =
  "Built-in skills come with Traycer. Switch one off for any provider that shouldn't use it.";

/** The Skills page while the configuration's skills are being read. */
export function skillsReading(name: string): string {
  return `Reading ${name}'s skills…`;
}

/** The Skills page with nothing in the configuration's skills. */
export function noSkillsLine(name: string): string {
  return `No skills added to ${name}.`;
}

/** A skill's row while its removal is under way. */
export const REMOVING_SKILL_LINE = "Removing…";

export function addServerTitle(name: string): string {
  return `Add an MCP server to ${name}`;
}

export function editServerTitle(server: string): string {
  return `Edit ${server}`;
}

export function mcpReadFailed(name: string): string {
  return `Couldn't read ${name}'s MCP servers.`;
}

export function skillsReadFailed(name: string): string {
  return `Couldn't read ${name}'s skills.`;
}

export function addServerReach(): string {
  return "It reaches every provider on every host running this environment.";
}

export const SECRET_OPTION_LINE =
  "Pick or add a secret. It is sent only to this server's address.";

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

export function skillsCardHeading(name: string, provider: string): string {
  return `${name}'s skills · for ${provider}`;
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

/** What removing a server or a skill does, on every place it reaches. */
export function removeReach(
  personal: boolean,
  name: string,
  entry: string,
): string {
  return personal
    ? `This removes ${entry} from every provider on every computer and sandbox running Personal.`
    : `This removes ${entry} from every provider on every host running ${name}.`;
}

export function removeSkillReach(
  personal: boolean,
  name: string,
  entry: string,
): string {
  return `${removeReach(personal, name, entry)} Its folder in Traycer's skills folder is deleted on each of them.`;
}

/** A removed server's secret: one added with it goes, a picked one stays. */
export function removeSecretLine(secret: string, owned: boolean): string {
  return owned
    ? `Its secret, ${secret}, was added with this server and is deleted with it.`
    : `Its secret, ${secret}, stays on Secrets.`;
}

export const REMOVE_SERVER_LABEL = "Remove server";
export const REMOVE_SKILL_LABEL = "Remove skill";

/** A secret's hosts, as the chips name them: two by name, then a count. */
export function hostsPhrase(hosts: readonly string[]): string {
  const [first, second, third] = hosts;
  if (hosts.length === 0) return "";
  if (hosts.length === 1) return first;
  if (hosts.length === 2) return `${first} and ${second}`;
  if (hosts.length === 3) return `${first}, ${second} and ${third}`;
  return `${first}, ${second} and ${hosts.length - 2} more`;
}

export const SKILL_SWITCHES_UNAVAILABLE =
  "Choosing skills per provider isn't available in this version. Every skill reaches every provider.";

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
