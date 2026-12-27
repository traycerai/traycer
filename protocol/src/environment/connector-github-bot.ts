/**
 * What a bot's GitHub row, its panel and its windows say. An account's own
 * lines are Connect's: `GITHUB_ACCOUNT_COPY` and `githubAccountView`.
 */
export const GITHUB_BOT_COPY = {
  listening: "Listening in GitHub",
  mentions: "Mentions",
  names: "Names",
  change: "Change",
  allRepositories: "All repositories",

  nameCount: (count: number) => `${count} names`,
  conversations: (count: number) =>
    count === 1 ? "1 conversation" : `${count} conversations`,
  allIn: (account: string) => `All in ${account}`,
  onlyIn: (repository: string) => `only in ${repository}`,
  notConnected: (repository: string) => `${repository} isn’t connected`,
  severalNotConnected: (count: number) =>
    `${count} repositories aren’t connected`,

  copyAddress: (address: string) => `Copy ${address}`,
  changeName: "Change name",
  removeFrom: "Remove from GitHub",

  triggerOn: "On",
  triggerPaused: "Paused",

  nameTitle: "Name on GitHub",
  nameTitleIn: (account: string) => `Name in ${account}`,
  nameTaken: (name: string, account: string) =>
    `${name} is taken in ${account}`,

  removeTitle: (bot: string) => `Remove ${bot} from GitHub?`,
  removeFailed: (bot: string) => `Couldn’t remove ${bot}. Try again.`,
  saveFailed: "Couldn’t save. Try again.",
  tooManyRepositories:
    "Too many repositories. Choose fewer, or All repositories.",
  addFailed: "Couldn’t add GitHub",
  canConnect: (person: string) => `${person} can connect GitHub`,
  copyRequest: "Copy request",
} as const;

/** "2 triggers", "1 trigger, 1 paused". Null for a bot without any. */
export function githubBotTriggerCount(triggers: {
  readonly on: number;
  readonly paused: number;
}): string | null {
  const { on, paused } = triggers;
  const parts = [
    ...(on > 0 ? [on === 1 ? "1 trigger" : `${on} triggers`] : []),
    ...(paused > 0 ? [`${paused} paused`] : []),
  ];
  return parts.length === 0 ? null : parts.join(", ");
}

/** What a person sends to someone who can connect GitHub. */
export function githubBotConnectRequest(environment: string | null): string {
  return environment === null
    ? "Can you connect GitHub in Traycer?"
    : `Can you connect GitHub for ${environment} in Traycer?`;
}

/**
 * What goes when a bot that answers to `addresses` is taken off GitHub.
 * `triggers` is null when they couldn't be read.
 */
export function githubBotRemoveLine(
  triggers: number | null,
  addresses: readonly string[],
): string {
  const silent = `it no longer answers to ${addresses.join(" or ")}`;
  if (triggers === null)
    return `Any triggers it has on GitHub are removed and ${silent}.`;
  if (triggers === 0) return `I${silent.slice(1)}.`;
  const removed =
    triggers === 1
      ? "Its trigger is removed"
      : `Its ${triggers} triggers are removed`;
  return `${removed} and ${silent}.`;
}

/** With a single connected owner the repository name is unambiguous. */
export function githubRepositoryLabel(
  label: string,
  severalOwners: boolean,
): string {
  return severalOwners ? label : label.slice(label.lastIndexOf("/") + 1);
}

/** A repository whose name can't be read, by its number on GitHub. */
export function unnamedGithubRepository(id: string): string {
  return `Repository ${id}`;
}
