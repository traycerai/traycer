import type { ListedMentionChoice } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorMentionProviderSchema,
  connectorMentionUpdateSchema,
  type ConnectorChatMention,
  type ConnectorGitlabConnected,
  type ConnectorMentionChoice,
  type ConnectorMentionProject,
  type ConnectorMentionUpdate,
  type ConnectorNamedProvider,
} from "@traycer/protocol/environment/connector-mentions";
import {
  connectorChatMentionText,
  connectorMentionPrefix,
  normalizeConnectorMentionName,
} from "@traycer/protocol/environment/connector-mention-text";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";

export type MentionProvider = ConnectorNamedProvider;
type MentionChoice = Omit<ListedMentionChoice, "provider"> & {
  readonly provider: MentionProvider;
};
export type MentionScope = ListedMentionChoice["scopes"][number];
export type MentionWorkspace = NonNullable<
  ConnectorMentionChoice["names"]
>[number] & {
  readonly id: string;
};
/** What one read of the bot's mentions answers. */
export interface MentionListing {
  readonly mentions: readonly ListedMentionChoice[];
  readonly gitlabProjects: readonly ConnectorMentionProject[] | null;
  /** Discord and Teams. Null when the server cannot answer them. */
  readonly chatMentions: readonly ConnectorChatMention[] | null;
  /** Every connected GitLab project. Null when the server cannot list them. */
  readonly gitlabConnected: readonly ConnectorGitlabConnected[] | null;
  /** The bot was taken off GitHub, also where no account lists its choice. */
  readonly githubRemoved: boolean;
  /** False for a bot's owner who may not change what it is connected to. */
  readonly canEdit: boolean;
}
type Install = Pick<
  ConnectorTriggerDescriptors["providers"][number]["installs"][number],
  "installKey" | "accountDisplayName"
>;

export interface MentionService {
  readonly provider: MentionProvider;
  readonly installs: readonly Install[];
  /** The places a person can narrow to. Null where the bot has only on or off. */
  readonly where: {
    readonly allLabel: string;
    readonly optionsKind: string;
  } | null;
  readonly identity: string;
  readonly choice: MentionChoice | null;
  /** The server says the bot was taken off GitHub. False for the others. */
  readonly removed: boolean;
  /** Whether the bot answers here as saved, whatever is being edited. */
  readonly answers: boolean;
  readonly workspaces: readonly MentionWorkspace[];
  /** The connected GitLab projects. */
  readonly projects: readonly ConnectorGitlabConnected[];
  /** Whether `projects` is all of them, so that a missing one is off. */
  readonly listsProjects: boolean;
}
export interface MentionDraft {
  readonly identity: string;
  readonly state: ConnectorMentionChoice["state"];
  readonly scopes: readonly MentionScope[];
  readonly installKey: string;
}

function coversInstalls(
  choice: MentionChoice,
  keys: ReadonlySet<string>,
): boolean {
  const names = choice.names ?? [];
  if (!names.some((name) => name.workspaceKey !== undefined)) return true;
  if (names.some((name) => name.workspaceKey === undefined)) return false;
  // Grouped names outside GitLab cover every unique install. GitLab
  // lists only projects with reply identities and can have none.
  return choice.provider === "gitlab" || names.length === keys.size;
}

// An install can span many GitLab roots. A project is a route to its
// workspace, never the identity of the name being edited.
function groupedNames(
  choice: MentionChoice,
  keys: ReadonlySet<string>,
): MentionWorkspace[] | null {
  if (!coversInstalls(choice, keys)) return null;
  const groups = new Map<string, MentionWorkspace>();
  const targets = new Set<string>();
  for (const name of choice.names ?? []) {
    const { installKey, scopeKey, workspaceKey } = name;
    const target = JSON.stringify([installKey, scopeKey]);
    if (
      !keys.has(installKey) ||
      targets.has(target) ||
      (choice.provider === "gitlab"
        ? !scopeKey || !/^project:[1-9][0-9]*$/u.test(scopeKey)
        : scopeKey !== null)
    )
      return null;
    targets.add(target);
    const id = JSON.stringify([choice.provider, workspaceKey ?? target]);
    const prior = groups.get(id);
    if (prior === undefined) groups.set(id, { ...name, id });
    else if (
      prior.mentionName !== name.mentionName ||
      prior.workspaceLabel !== name.workspaceLabel ||
      prior.followsDisplayName !== name.followsDisplayName
    )
      return null;
  }
  return [...groups.values()];
}

function connectedProjects(
  listing: MentionListing,
): readonly ConnectorGitlabConnected[] {
  return (
    listing.gitlabConnected ??
    (listing.gitlabProjects ?? []).map(({ installKey, scopeKey, replies }) => ({
      installKey,
      scopeKey,
      state: replies,
    }))
  );
}

/** Beside a project that the bot's settings name and the Connectors list lacks. */
export const PROJECT_OFF_NOTE = "Not connected";

/** Whether a GitLab project is off the Connectors list. */
export function isProjectOff(
  { projects, listsProjects }: MentionService,
  scope: MentionScope,
): boolean {
  return (
    listsProjects &&
    scope.scopeKey !== "all" &&
    !projects.some((project) => sameScope(project, scope))
  );
}

/** Whether a place takes mentions. For a GitLab project the connected ones say
 * so, because the list of places can be older than they are. */
export function takesMentions(
  { projects, listsProjects }: MentionService,
  scope: MentionScope,
): boolean {
  const project = projects.find((item) => sameScope(item, scope));
  return project ? project.state === "ready" : !listsProjects;
}

function isOn(choice: MentionChoice | null): boolean {
  return choice !== null && choice.state !== "removed";
}

/** What the listing says about one service apart from the bot's choice. */
function besideChoice(
  provider: MentionProvider,
  listing: MentionListing,
): Pick<MentionService, "removed" | "projects" | "listsProjects"> {
  const gitlab = provider === "gitlab";
  return {
    removed: provider === "github" && listing.githubRemoved,
    projects: gitlab ? connectedProjects(listing) : [],
    listsProjects: gitlab && listing.gitlabConnected !== null,
  };
}

export function mentionServices(
  descriptors: ConnectorTriggerDescriptors["providers"],
  listing: MentionListing,
): MentionService[] | null {
  const choices = listing.mentions;
  const rows: MentionService[] = [];
  const byProvider = new Map(
    choices.map((choice) => [choice.provider, choice]),
  );
  if (byProvider.size !== choices.length) return null;
  for (const descriptor of descriptors) {
    const parsed = connectorMentionProviderSchema.safeParse(
      descriptor.provider,
    );
    const scope = descriptor.bindingSchema.mentionScope;
    if (!parsed.success || !scope) continue;
    const provider = parsed.data;
    const installs = descriptor.installs;
    const keys = new Set(installs.map((item) => item.installKey));
    const optionsKind =
      provider === "gitlab" ? "mention-project" : scope.narrowKind;
    const identity = JSON.stringify([provider, optionsKind, [...keys].sort()]);
    const choice = byProvider.get(provider) ?? null;
    if (
      keys.size !== installs.length ||
      (choice === null) !== (installs.length === 0) ||
      choice?.scopes.some((scope) => !keys.has(scope.installKey))
    )
      return null;
    const workspaces = choice === null ? [] : groupedNames(choice, keys);
    if (workspaces === null) return null;
    rows.push({
      provider,
      installs,
      identity,
      choice,
      answers: isOn(choice),
      workspaces,
      where: { allLabel: scope.label, optionsKind },
      ...besideChoice(provider, listing),
    });
    byProvider.delete(provider);
  }
  return byProvider.size === 0 ? withChats(rows, listing.chatMentions) : null;
}

function withChats(
  services: readonly MentionService[],
  mentions: MentionListing["chatMentions"],
): MentionService[] | null {
  const rows = [...services];
  for (const mention of mentions ?? []) {
    const { provider, installKey } = mention;
    const choice: MentionChoice = { ...mention, scopes: [] };
    const workspaces = groupedNames(choice, new Set([installKey]));
    if (workspaces === null) return null;
    rows.push({
      provider,
      installs: [{ installKey, accountDisplayName: null }],
      identity: JSON.stringify([provider, installKey]),
      choice,
      removed: false,
      answers: isOn(choice),
      workspaces,
      where: null,
      projects: [],
      listsProjects: false,
    });
  }
  return rows;
}

/** The address a person types before the bot's name. */
export function mentionAccount(provider: MentionProvider): string {
  if (provider === "discord") return "/traycer";
  return provider === "teams" ? "@Traycer" : "@traycerai";
}

/** What reaches the bot by `name`, or null for a name nothing can type. */
export function mentionText(
  provider: MentionProvider,
  name: string,
): string | null {
  return provider === "discord" || provider === "teams"
    ? connectorChatMentionText(provider, name)
    : connectorMentionPrefix(name);
}

/** The part of `mentionText` to paste: Discord picks the bot from its own list. */
export function mentionCopy(provider: MentionProvider, text: string): string {
  return provider === "discord" ? mentionAccount(provider) : text;
}

/** Whether an automatic name comes from `title`; a taken one gets a number. */
export function nameFollowsTitle(name: string, title: string): boolean {
  const base = normalizeConnectorMentionName(title);
  return (
    name === base ||
    (name.startsWith(`${base} `) &&
      /^[1-9][0-9]*$/u.test(name.slice(base.length + 1)))
  );
}

/** Whether every connected service answers names that fit a rename to `title`. */
export function mentionNamesFollow(
  listing: MentionListing,
  title: string,
): boolean {
  return [...listing.mentions, ...(listing.chatMentions ?? [])].every(
    ({ state, names }) => {
      if (state === "removed" || names === undefined) return true;
      return (
        names.length > 0 &&
        names.every(
          (name) =>
            name.followsDisplayName !== true ||
            nameFollowsTitle(name.mentionName, title),
        )
      );
    },
  );
}

export function sameChoice(
  choice: MentionChoice,
  draft: MentionDraft,
): boolean {
  return (
    choice.state === draft.state &&
    choice.scopes.length === draft.scopes.length &&
    draft.scopes.every((scope) =>
      choice.scopes.some((item) => sameScope(scope, item)),
    )
  );
}
export function sameScope(left: MentionScope, right: MentionScope): boolean {
  return (
    left.installKey === right.installKey && left.scopeKey === right.scopeKey
  );
}

export function mentionWrite(
  bot: ConnectorBotKey,
  provider: MentionProvider,
  draft: MentionDraft,
): ConnectorMentionUpdate | null {
  const input = { ...bot, provider, installKey: draft.installKey };
  if (draft.state === "removed") return { ...input, scopeKeys: [] };
  if (draft.state === "everywhere") return { ...input, scopeKeys: ["all"] };
  const grouped = new Map<string, string[]>();
  for (const scope of draft.scopes) {
    const keys = grouped.get(scope.installKey) ?? [];
    keys.push(scope.scopeKey);
    grouped.set(scope.installKey, keys);
  }
  if (grouped.size === 0) return null;
  const [primary, ...otherInstalls] = [...grouped].map(
    ([installKey, scopeKeys]) => ({ installKey, scopeKeys }),
  );
  const result = connectorMentionUpdateSchema.safeParse({
    ...input,
    ...primary,
    ...(otherInstalls.length ? { otherInstalls } : {}),
  });
  return result.success ? result.data : null;
}
