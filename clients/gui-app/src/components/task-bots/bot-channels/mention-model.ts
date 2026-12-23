import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorMentionProviderSchema,
  connectorMentionUpdateSchema,
  type ConnectorMentionChoice,
  type ConnectorMentionProject,
  type ConnectorMentionUpdate,
} from "@traycer/protocol/environment/connector-mentions";
import { normalizeConnectorMentionName } from "@traycer/protocol/environment/connector-mention-text";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";

export type MentionProvider = ConnectorMentionChoice["provider"];
export type MentionScope = ConnectorMentionChoice["scopes"][number] & {
  readonly label?: string;
};
export type MentionWorkspace = NonNullable<
  ConnectorMentionChoice["names"]
>[number] & {
  readonly id: string;
};
/** What one read of the bot's mentions answers. */
export interface MentionListing {
  readonly mentions: readonly ConnectorMentionChoice[];
  readonly gitlabProjects: readonly ConnectorMentionProject[] | null;
}
type Install =
  ConnectorTriggerDescriptors["providers"][number]["installs"][number];

export interface MentionService {
  readonly provider: MentionProvider;
  readonly installs: readonly Install[];
  readonly allLabel: string;
  readonly optionsKind: string;
  readonly identity: string;
  readonly choice: ConnectorMentionChoice | null;
  readonly workspaces: readonly MentionWorkspace[];
  /** The projects this bot keeps connected. Null when none can be connected. */
  readonly projects: readonly ConnectorMentionProject[] | null;
  /** The project the next save connects. */
  readonly connecting: MentionScope | null;
}
export interface MentionDraft {
  readonly identity: string;
  readonly state: ConnectorMentionChoice["state"];
  readonly scopes: readonly MentionScope[];
  readonly connecting: MentionScope | null;
  readonly installKey: string;
}

function coversInstalls(
  choice: ConnectorMentionChoice,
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
  choice: ConnectorMentionChoice,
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
      workspaces,
      optionsKind,
      allLabel: scope.label,
      projects: provider === "gitlab" ? listing.gitlabProjects : null,
      connecting: null,
    });
    byProvider.delete(provider);
  }
  return byProvider.size === 0 ? rows : null;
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
  choices: readonly ConnectorMentionChoice[],
  title: string,
): boolean {
  return choices.every(({ state, names }) => {
    if (state === "removed" || names === undefined) return true;
    return (
      names.length > 0 &&
      names.every(
        (name) =>
          name.followsDisplayName !== true ||
          nameFollowsTitle(name.mentionName, title),
      )
    );
  });
}

export function sameChoice(
  choice: ConnectorMentionChoice,
  draft: MentionDraft,
): boolean {
  return (
    draft.connecting === null &&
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
  if (draft.state === "everywhere")
    return {
      ...input,
      scopeKeys: draft.connecting
        ? ["all", draft.connecting.scopeKey]
        : ["all"],
    };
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
