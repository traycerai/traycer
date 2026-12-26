import type { ListedMentionChoice } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorMentionProviderSchema,
  connectorMentionUpdateSchema,
  type ConnectorChatMention,
  type ConnectorMentionChoice,
  type ConnectorMentionUpdate,
  type ConnectorNamedProvider,
} from "@traycer/protocol/environment/connector-mentions";
import {
  connectorMentionPrefix,
  connectorTeamsMentionText,
  normalizeConnectorMentionName,
} from "@traycer/protocol/environment/connector-mention-text";
import {
  mergeServices,
  serviceUnread,
} from "@/hooks/bot-connectors/service-unread";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";

/** GitLab knows each bot by a username of its own, so none has a name here. */
export type MentionProvider = Exclude<ConnectorNamedProvider, "gitlab">;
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
  readonly mentions: readonly MentionChoice[];
  /** Discord and Teams. Null when the server cannot answer them. */
  readonly chatMentions: readonly ConnectorChatMention[] | null;
  /** The services where the bot's name is still being registered. */
  readonly waitingNames: readonly string[];
  readonly failed?: readonly string[] | undefined;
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
  /** Whether the bot's name here is still to come. */
  readonly naming: boolean;
}
export interface MentionDraft {
  readonly identity: string;
  readonly state: ConnectorMentionChoice["state"];
  readonly scopes: readonly MentionScope[];
  readonly installKey: string;
}

export function mentionProviderOf(
  provider: string,
): Exclude<ConnectorMentionChoice["provider"], "gitlab"> | null {
  const parsed = connectorMentionProviderSchema.safeParse(provider);
  return parsed.success && parsed.data !== "gitlab" ? parsed.data : null;
}

export function mentionListing(answer: {
  readonly mentions: readonly ListedMentionChoice[];
  readonly failed?: readonly string[] | undefined;
  readonly githubRemoved: boolean;
  readonly waitingNames: readonly string[];
  readonly chatMentions: readonly ConnectorChatMention[] | null;
  readonly canEdit: boolean;
}): MentionListing {
  const mentions = answer.mentions.flatMap((choice) => {
    const provider = mentionProviderOf(choice.provider);
    return provider === null ? [] : [{ ...choice, provider }];
  });
  return {
    mentions,
    failed: answer.failed,
    chatMentions: answer.chatMentions,
    waitingNames: answer.waitingNames,
    githubRemoved: answer.githubRemoved,
    canEdit: answer.canEdit,
  };
}

export function mergeMentionListing(
  listing: MentionListing,
  previous: MentionListing | undefined,
): MentionListing {
  if (!previous || !listing.failed?.length) return listing;
  return {
    ...listing,
    mentions: mergeServices(listing, listing.mentions, previous.mentions),
    chatMentions:
      listing.chatMentions === null && !serviceUnread(listing, "teams")
        ? null
        : mergeServices(
            listing,
            listing.chatMentions ?? [],
            previous.chatMentions,
          ),
    githubRemoved: serviceUnread(listing, "github")
      ? previous.githubRemoved
      : listing.githubRemoved,
    waitingNames: [
      ...listing.waitingNames,
      ...previous.waitingNames.filter((name) => serviceUnread(listing, name)),
    ],
  };
}

function coversInstalls(
  choice: MentionChoice,
  keys: ReadonlySet<string>,
): boolean {
  const names = choice.names ?? [];
  if (!names.some((name) => name.workspaceKey !== undefined)) return true;
  if (names.some((name) => name.workspaceKey === undefined)) return false;
  return names.length === keys.size;
}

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
    if (!keys.has(installKey) || targets.has(target) || scopeKey !== null)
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

function isOn(choice: MentionChoice | null): boolean {
  return choice !== null && choice.state !== "removed";
}

export function mentionServices(
  descriptors: ConnectorTriggerDescriptors,
  listing: MentionListing,
): MentionService[] | null {
  const unread = (provider: string) =>
    serviceUnread(descriptors, provider) || serviceUnread(listing, provider);
  const choices = listing.mentions.filter(({ provider }) => !unread(provider));
  const rows: MentionService[] = [];
  const byProvider = new Map(
    choices.map((choice) => [choice.provider, choice]),
  );
  if (byProvider.size !== choices.length) return null;
  for (const descriptor of descriptors.providers.filter(
    ({ provider }) => !unread(provider),
  )) {
    const provider = mentionProviderOf(descriptor.provider);
    const scope = descriptor.bindingSchema.mentionScope;
    if (provider === null || !scope) continue;
    const installs = descriptor.installs;
    const keys = new Set(installs.map((item) => item.installKey));
    const optionsKind = scope.narrowKind;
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
      naming: listing.waitingNames.includes(provider),
      where: { allLabel: scope.label, optionsKind },
      removed: provider === "github" && listing.githubRemoved,
    });
    byProvider.delete(provider);
  }
  if (byProvider.size !== 0) return null;
  return withChats(
    rows,
    listing.chatMentions?.filter(({ provider }) => !unread(provider)) ?? null,
  );
}

function withChats(
  services: readonly MentionService[],
  mentions: MentionListing["chatMentions"],
): MentionService[] | null {
  const rows = [...services];
  for (const mention of mentions ?? []) {
    const { provider, installKey } = mention;
    // A Discord bot is reached by its own name, and its row is drawn apart.
    if (provider === "discord") continue;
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
      naming: false,
      where: null,
    });
  }
  return rows;
}

/** The address a person types before the bot's name. */
export function mentionAccount(provider: MentionProvider): string {
  return provider === "teams" ? "@Traycer" : "@traycerai";
}

/** What reaches the bot by `name`, or null for a name nothing can type. */
export function mentionText(
  provider: MentionProvider,
  name: string,
): string | null {
  return provider === "teams"
    ? connectorTeamsMentionText(name)
    : connectorMentionPrefix(name);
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
