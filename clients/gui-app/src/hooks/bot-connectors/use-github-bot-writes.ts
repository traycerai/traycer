import {
  useQueryClient,
  type Mutation,
  type MutationStatus,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorMentionNameUpdateSchema,
  type ConnectorMentionNameUpdate,
  type ConnectorMentionUpdate,
} from "@traycer/protocol/environment/connector-mentions";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  refreshBotConnectorReads,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { botTriggerDescriptorsQueryOptions } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import {
  botMentionsQueryOptions,
  currentMentionRows,
} from "@/components/task-bots/bot-channels/use-bot-mentions";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import type { GithubChosenReach } from "@/components/task-bots/bot-channels/github/github-repositories-menu";
import type { MentionListing } from "@/components/task-bots/bot-channels/mention-model";
import { triggerServiceUnread } from "@/hooks/bot-triggers/bindings-cache";
import {
  botConnectorQueryKeys,
  botConnectorMutationKeys,
} from "@/lib/query-keys";

interface Pressed {
  readonly client: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
}

function githubUnread({ client, viewer, bot }: Pressed): boolean {
  return (
    triggerServiceUnread(client, viewer, bot, "github") ||
    serviceUnread(
      client.getQueryData<MentionListing>(
        botConnectorQueryKeys.mentions(viewer, bot),
      ),
      "github",
    )
  );
}

/** The row and its windows may have closed by the time a press settles. */
export function useGithubUnread(bot: ConnectorBotKey): () => boolean {
  const capture = useCapture(bot);
  return () => githubUnread(capture());
}

/** Closing settings leaves the previous press's invalidated reads inactive.
 * Fetch them for the captured bot, joining any refresh already in flight.
 */
async function settleGithubReads({
  client,
  viewer,
  bot,
}: Pressed): Promise<void> {
  const descriptors = botTriggerDescriptorsQueryOptions(viewer, bot, true);
  const mentions = botMentionsQueryOptions(viewer, bot, true);
  const needsRead = (key: readonly unknown[]): boolean => {
    const state = client.getQueryState(key);
    return (
      state === undefined || state.isInvalidated || state.fetchStatus !== "idle"
    );
  };
  await Promise.all([
    needsRead(descriptors.queryKey)
      ? client.fetchQuery({ ...descriptors, staleTime: 0 })
      : undefined,
    needsRead(mentions.queryKey)
      ? client.fetchQuery({ ...mentions, staleTime: 0 })
      : undefined,
  ]);
}

/** A preceding press refreshes the accounts before the next one can run. */
function requireGithub(
  { client, viewer, bot }: Pressed,
  targets: readonly { readonly installKey: string }[],
): void {
  const service = currentMentionRows(client, viewer, bot).find(
    ({ provider }) => provider === "github",
  );
  if (
    !service ||
    !targets.every((target) =>
      service.installs.some(
        ({ installKey }) => installKey === target.installKey,
      ),
    )
  )
    throw new BotConnectorSettingsError({ kind: "unavailable" });
}

function useCapture(bot: ConnectorBotKey): () => Pressed {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  return () => ({ client, viewer, bot });
}

/**
 * What is written about a bot on GitHub goes out in the order of the presses,
 * whichever they are, so the last press is the one that stands.
 */
function inPressOrder(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): { readonly id: string } {
  return { id: botConnectorMutationKeys.githubWrites(viewer, bot).join(":") };
}

/** A write that was refused or lost its answer may still have been stored. */
function reread({ client, viewer, bot }: Pressed): Promise<void> {
  return refreshBotConnectorReads(client, botConnectorReadsOf(viewer, bot));
}

/** Reads the bot's settings again, and the repositories it can be limited to. */
export function useGithubBotReread(bot: ConnectorBotKey): () => Promise<void> {
  const capture = useCapture(bot);
  return () => reread(capture());
}

/** Where a bot's name is to work: in one account and in others, or at all. */
export interface GithubReachWrite {
  readonly write: Pick<
    ConnectorMentionUpdate,
    "installKey" | "scopeKeys" | "otherInstalls"
  >;
  /** What `write` stands for, for the row to show until it is stored. */
  readonly reach: GithubChosenReach;
}

/** Where the bot's name works. Each write replaces the whole choice. */
export function useGithubBotReachSave(
  bot: ConnectorBotKey,
): UseMutationResult<void, Error, GithubReachWrite> {
  const viewer = useBotConnectorViewer();
  return usePressCapturedMutation<void, Error, GithubReachWrite, Pressed>(
    useCapture(bot),
    {
      mutationKey: botConnectorMutationKeys.githubReach(viewer, bot),
      scope: inPressOrder(viewer, bot),
      mutationFn: async ({ write, reach }, pressed) => {
        await settleGithubReads(pressed);
        requireGithub(pressed, [write, ...(write.otherInstalls ?? [])]);
        const { client, viewer, bot } = pressed;
        try {
          const { mention } = await sendBotConnectorRead(viewer, {
            op: "mentions.update",
            write: { ...bot, provider: "github", ...write },
          });
          // Closing settings drops the optimistic choice and leaves the list inactive.
          const queryKey = botConnectorQueryKeys.mentions(viewer, bot);
          await client.cancelQueries({ queryKey, exact: true });
          if (mention.provider !== "github") return;
          // The write returns ids only. A picked label can be on a later options page.
          const picked = reach.kind === "picked" ? reach.repositories : [];
          const scopes = mention.scopes.map((scope) => {
            const known = picked.find(
              (item) =>
                item.installKey === scope.installKey &&
                item.scopeKey === scope.scopeKey,
            );
            return known ? { ...scope, label: known.label } : scope;
          });
          client.setQueryData<MentionListing>(
            queryKey,
            (listing) =>
              listing && {
                ...listing,
                mentions: listing.mentions.map((choice) =>
                  choice.provider === "github"
                    ? {
                        ...choice,
                        state: mention.state,
                        scopes,
                      }
                    : choice,
                ),
              },
          );
        } finally {
          // The regular refresh only refetches active lists. A change of reach
          // can end or restore conversations while Listening is closed.
          await Promise.all([
            reread(pressed),
            client.refetchQueries({
              queryKey: botConnectorQueryKeys.places(
                viewer,
                bot,
                { provider: "github", installKey: null },
                "all",
              ),
              exact: true,
              type: "inactive",
            }),
          ]);
        }
      },
    },
  );
}

/** Putting a bot that was taken off GitHub back, in every repository. */
export interface GithubBotAdd {
  readonly pending: boolean;
  /** The last one failed, also one whose window was gone by then. */
  readonly failed: boolean;
  readonly put: () => void;
  /**
   * Taken at the press that connects an account first: what it returns adds
   * the bot of that press once there is one, whatever is on screen by then.
   */
  readonly whenConnected: () => () => void;
  /** Drops what `failed` says. */
  readonly forget: () => void;
}

function statusOf({ state }: Mutation): MutationStatus {
  return state.status;
}

/** How it went is kept by bot in the mutation cache, and not in the window. */
export function useGithubBotAdd(bot: ConnectorBotKey): GithubBotAdd {
  const capture = useCapture(bot);
  const viewer = useBotConnectorViewer();
  const mutations = useQueryClient().getMutationCache();
  const mutationKey = botConnectorMutationKeys.githubAdd(viewer, bot);
  const statuses = useMutationStateOf({ mutationKey }, statusOf);
  const pending = statuses.includes("pending");
  const forget = (): void => {
    for (const mutation of mutations.findAll({ mutationKey, status: "error" }))
      mutations.remove(mutation);
  };
  const whenConnected = (): (() => void) => {
    const pressed = capture();
    return () => {
      if (mutations.find({ mutationKey, status: "pending" })) return;
      forget();
      const mutation = mutations.build<void, Error, void, unknown>(
        pressed.client,
        {
          mutationKey,
          scope: inPressOrder(viewer, bot),
          gcTime: Number.POSITIVE_INFINITY,
          mutationFn: async () => {
            try {
              await addToGithub(pressed);
            } finally {
              await reread(pressed);
            }
          },
        },
      );
      void mutation
        .execute(undefined)
        .then(() => mutations.remove(mutation))
        .catch(() => undefined);
    };
  };
  return {
    pending,
    failed: !pending && statuses.includes("error"),
    put: () => whenConnected()(),
    whenConnected,
    forget,
  };
}

/** Reads how the bot stands itself: its account may be a moment old. */
async function addToGithub(pressed: Pressed): Promise<void> {
  const { viewer, bot } = pressed;
  if (githubUnread(pressed))
    throw new BotConnectorSettingsError({ kind: "unavailable" });
  const [{ descriptors }, listing] = await Promise.all([
    sendBotConnectorRead(viewer, { op: "descriptors.list", bot }),
    sendBotConnectorRead(viewer, { op: "mentions.list", bot }),
  ]);
  if (
    githubUnread(pressed) ||
    serviceUnread(descriptors, "github") ||
    serviceUnread(listing, "github") ||
    !listing.canEdit
  )
    throw new BotConnectorSettingsError({ kind: "unavailable" });
  const { mentions, githubRemoved } = listing;
  const install = descriptors.providers
    .find(({ provider }) => provider === "github")
    ?.installs.at(0);
  const choice = mentions.find(({ provider }) => provider === "github");
  const removed = githubRemoved || choice?.state === "removed";
  if (install === undefined || !removed) return;
  await sendBotConnectorRead(viewer, {
    op: "mentions.update",
    write: {
      ...bot,
      provider: "github",
      installKey: install.installKey,
      scopeKeys: ["all"],
    },
  });
}

/** Channels and Connectors share the same queue, checks and refresh. */
export function githubBotRemoveOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  beforeRemove: (() => Promise<void>) | null,
) {
  return {
    mutationKey: botConnectorMutationKeys.githubRemove(viewer, bot),
    scope: inPressOrder(viewer, bot),
    mutationFn: async (_none: void, { client }: Pick<Pressed, "client">) => {
      const pressed = { client, viewer, bot };
      if (beforeRemove) await beforeRemove();
      else {
        await settleGithubReads(pressed);
        requireGithub(pressed, []);
      }
      try {
        await sendBotConnectorRead(viewer, { op: "github.remove", bot });
      } finally {
        await reread(pressed);
      }
    },
  };
}

/** Takes the bot off GitHub, with its triggers there. */
export function useGithubBotRemove(
  bot: ConnectorBotKey,
): UseMutationResult<void, Error, void> {
  const client = useQueryClient();
  const viewer = useBotConnectorViewer();
  return usePressCapturedMutation(
    () => ({ client }),
    githubBotRemoveOptions(viewer, bot, null),
  );
}

/** One account to change the bot's name in. */
export interface GithubNameTarget {
  readonly installKey: string;
  readonly account: string;
}

/** A name another bot has in `account`. */
export class GithubNameTakenError extends Error {
  readonly account: string;

  constructor(account: string) {
    super("github mention name taken");
    this.name = "GithubNameTakenError";
    this.account = account;
  }
}

function taken(error: unknown): boolean {
  return (
    error instanceof BotConnectorSettingsError &&
    error.failure.kind === "mention_taken"
  );
}

async function sendNames(
  pressed: Pressed,
  name: string,
  targets: readonly GithubNameTarget[],
): Promise<void> {
  await settleGithubReads(pressed);
  const { viewer, bot } = pressed;
  const inAccount = async (
    target: GithubNameTarget,
    send: () => Promise<unknown>,
  ): Promise<void> => {
    try {
      requireGithub(pressed, targets);
      await send();
    } catch (error) {
      throw taken(error) ? new GithubNameTakenError(target.account) : error;
    }
  };
  const writes: {
    readonly target: GithubNameTarget;
    readonly write: ConnectorMentionNameUpdate;
  }[] = [];
  // Every account is asked first: a name taken in one changes it in none.
  for (const target of targets) {
    requireGithub(pressed, targets);
    const place = {
      ...bot,
      provider: "github",
      installKey: target.installKey,
      scopeKey: null,
    } as const;
    const { name: stored } = await sendBotConnectorRead(viewer, {
      op: "mention-name.get",
      query: place,
    });
    const write = connectorMentionNameUpdateSchema.parse({
      ...place,
      version: stored.version,
      mentionName: name,
    });
    await inAccount(target, () =>
      sendBotConnectorRead(viewer, { op: "mention-name.check", write }),
    );
    writes.push({ target, write });
  }
  for (const { target, write } of writes)
    await inAccount(target, () =>
      sendBotConnectorRead(viewer, { op: "mention-name.update", write }),
    );
}

export function useGithubBotRename(bot: ConnectorBotKey): UseMutationResult<
  void,
  Error,
  {
    readonly name: string;
    readonly targets: readonly GithubNameTarget[];
  }
> {
  const viewer = useBotConnectorViewer();
  return usePressCapturedMutation(useCapture(bot), {
    mutationKey: botConnectorMutationKeys.githubRename(viewer, bot),
    scope: inPressOrder(viewer, bot),
    mutationFn: async ({ name, targets }, pressed: Pressed) => {
      try {
        await sendNames(pressed, name, targets);
      } finally {
        await reread(pressed);
      }
    },
  });
}
