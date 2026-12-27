import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  Query,
  QueryClient,
  QueryFilters,
  QueryKey,
  UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  BotConnectorSettingsAnswer,
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { DiscordServersResponse } from "@traycer/protocol/environment/connector-discord-bots";
import {
  liveSignIn,
  sameSignIn,
  useBotConnectorSettingsClient,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  botConnectorQueryKeys,
  isBotConnectorRead,
  isDiscordServersRead,
  isGitlabProjectRead,
  type BotConnectorReadScope,
} from "@/lib/query-keys";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";

/** A call to a bot's connector settings that did not answer `ok`. */
export class BotConnectorSettingsError extends Error {
  readonly failure: BotConnectorSettingsFailure;

  constructor(failure: BotConnectorSettingsFailure) {
    super(`bot connector settings: ${failure.kind}`);
    this.name = "BotConnectorSettingsError";
    this.failure = failure;
  }
}

/** Only an outage is worth asking again. Every other answer is the server's decision. */
export function isBotConnectorOutage(error: unknown): boolean {
  return (
    !(error instanceof BotConnectorSettingsError) ||
    error.failure.kind === "unavailable"
  );
}

/**
 * How the server turned a read down. It gives its 404 alike for no access, no
 * bot and no sandbox. Null for a read that failed in another way, or not at all.
 */
export function botConnectorRefusal(
  error: unknown,
): "forbidden" | "not_found" | null {
  if (!(error instanceof BotConnectorSettingsError)) return null;
  const { kind } = error.failure;
  return kind === "forbidden" || kind === "not_found" ? kind : null;
}

/** The bot already has the trigger that was sent. */
export function isBotConnectorDuplicate(error: unknown): boolean {
  return (
    error instanceof BotConnectorSettingsError &&
    error.failure.kind === "duplicate"
  );
}

/** The write named a version that is no longer the stored one. */
export function isBotConnectorStale(error: unknown): boolean {
  return (
    error instanceof BotConnectorSettingsError && error.failure.kind === "stale"
  );
}

export function retryBotConnectorRead(
  failureCount: number,
  error: Error,
): boolean {
  return failureCount < 2 && isBotConnectorOutage(error);
}

/** Answers every call as signed out; what a read holds while no client exists. */
const SIGNED_OUT_CLIENT: BotConnectorSettingsClient = {
  signIn: () => null,
  subscribe: () => () => undefined,
  send: () => Promise.resolve({ kind: "unauthorized" }),
};

/** The signed-in viewer and the client their reads go through. */
export interface BotConnectorViewer {
  readonly client: BotConnectorSettingsClient;
  readonly userId: string | null;
  /**
   * The client's sign-in as of this render, while it is `userId`'s; null
   * while signed out or while the client and the signed-in viewer disagree
   * (one has moved to another account before the other).
   */
  readonly signIn: BotConnectorSignIn | null;
  /** Whether a read may be sent, or an edit made, now. */
  readonly ready: boolean;
}

export function useBotConnectorViewer(): BotConnectorViewer {
  const client = useBotConnectorSettingsClient();
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const live = client ?? SIGNED_OUT_CLIENT;
  // Draws again on every move of the client's own sign-in, including a
  // sign-out and sign-in the store's values do not show.
  const read = useMemo(() => signInReader(live), [live]);
  const signIn = useSyncExternalStore(
    useCallback((listener: () => void) => live.subscribe(listener), [live]),
    read,
  );
  const agreed =
    signedIn && signIn !== null && signIn.identity === userId ? signIn : null;
  return {
    client: live,
    userId,
    signIn: agreed,
    ready: client !== null && agreed !== null,
  };
}

// A client can return a fresh object for the same sign-in on each read.
function signInReader(client: BotConnectorSettingsClient) {
  let previous: BotConnectorSignIn | null = null;
  return () => {
    const current = client.signIn();
    if (previous !== null && sameSignIn(current, previous)) return previous;
    previous = current;
    return current;
  };
}

/** The `ok` answer of a call, narrowed to the op it was for. */
type AnswerFor<Request extends BotConnectorSettingsRequest> = Extract<
  BotConnectorSettingsAnswer,
  { readonly op: Request["op"] }
>;

/**
 * Sends one call under the sign-in it was started for (`origin`), which it is
 * never sent outside, and answers its `ok` body; any other answer throws a
 * {@link BotConnectorSettingsError}.
 */
export async function sendBotConnectorCall<
  Request extends BotConnectorSettingsRequest,
>(
  client: BotConnectorSettingsClient,
  request: Request,
  origin: BotConnectorSignIn,
): Promise<AnswerFor<Request>> {
  const result = await client.send(request, origin);
  if (result.kind !== "ok") throw new BotConnectorSettingsError(result);
  const answer = result.answer;
  if (!isAnswerFor(answer, request)) {
    throw new BotConnectorSettingsError({ kind: "unavailable" });
  }
  return answer;
}

function isAnswerFor<Request extends BotConnectorSettingsRequest>(
  answer: BotConnectorSettingsAnswer,
  request: Request,
): answer is AnswerFor<Request> {
  return answer.op === request.op;
}

/**
 * A read for `viewer`, sent only under the session its key names; one asked
 * after the sign-in moved is refused unsent.
 */
export function sendBotConnectorRead<
  Request extends BotConnectorSettingsRequest,
>(viewer: BotConnectorViewer, request: Request): Promise<AnswerFor<Request>> {
  const origin = liveSignIn(viewer.client, viewer.signIn);
  if (origin === null) {
    return Promise.reject(
      new BotConnectorSettingsError({ kind: "unauthorized" }),
    );
  }
  return sendBotConnectorCall(viewer.client, request, origin);
}

/** Reads again as the person comes back from where it may have changed. */
export function useReadOnFocus(
  query: Pick<UseQueryResult, "isFetching" | "refetch">,
  watched: boolean,
): void {
  const fetching = useLiveFlag(query.isFetching);
  const { refetch } = query;
  useEffect(() => {
    if (!watched) return;
    const onFocus = (): void => {
      if (!fetching()) void refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [watched, fetching, refetch]);
}

/** The bot's settings and any catalogue that may include it. */
export function botConnectorReadsOf(
  scope: BotConnectorReadScope,
  bot: ConnectorBotKey,
): QueryFilters {
  return {
    predicate: (query) => isBotConnectorRead(query.queryKey, scope, bot),
  };
}

/**
 * Asks the reads `filters` names again, once something may have moved them,
 * and settles when they have answered. A read in flight is dropped first: a
 * first read, with nothing shown yet, would otherwise be joined rather than
 * asked again, and its answer predates the move. An answer a write put into
 * a read before this is replaced by the server's.
 */
export async function refreshBotConnectorReads(
  queryClient: QueryClient,
  filters: QueryFilters,
): Promise<void> {
  // Ordinary triggers, mention choices and Slack bindings all settle by
  // refreshing the bindings prefix. Include the catalogue even when the
  // bot editor has already closed and its own query is inactive.
  const key = filters.queryKey;
  if (
    key &&
    !filters.exact &&
    botConnectorQueryKeys.bindingsPrefix.every(
      (part, index) => key[index] === part,
    )
  )
    void refreshConnectorUsage(queryClient);
  await queryClient.cancelQueries(filters);
  await queryClient.invalidateQueries(filters);
  void queryClient.invalidateQueries({ queryKey: taskMoveQueryKeys.moves() });
}

/** Asks again which GitLab projects reach bots, once one was connected or
 * taken off. All bots of an environment share its projects. */
export function refreshGitlabProjectReads(client: QueryClient): Promise<void> {
  return refreshBotConnectorReads(client, {
    predicate: (query) => isGitlabProjectRead(query.queryKey),
  });
}

const DISCORD_RENAME_READS_MS = [3_000, 6_000, 10_000, 15_000];

/**
 * Asks the Discord lists that show a renamed bot again until its new name has
 * reached Discord. One that is not on screen is asked when it next is. A read
 * in flight goes on, as an add or a removal may be waiting for its answer. It
 * may have left before the rename, so the list is asked again after it.
 */
export function followDiscordRename(
  client: QueryClient,
  taskId: string,
  botChatId: string,
): void {
  const shows = (queryKey: QueryKey): boolean => {
    const list = client.getQueryData<DiscordServersResponse | null>(queryKey);
    return [
      ...(list?.servers.flatMap(({ bots }) => bots) ?? []),
      ...(list?.waiting ?? []),
    ].some((bot) => bot.taskId === taskId && bot.botChatId === botChatId);
  };
  const readAgain = async (query: Query): Promise<void> => {
    const { queryKey } = query;
    if (query.state.fetchStatus === "fetching")
      await query.promise?.catch(() => undefined);
    if (shows(queryKey))
      await client.invalidateQueries(
        { queryKey, exact: true },
        { cancelRefetch: false },
      );
  };
  for (const delay of DISCORD_RENAME_READS_MS)
    window.setTimeout(() => {
      for (const query of client.getQueryCache().findAll({
        predicate: ({ queryKey }) => isDiscordServersRead(queryKey),
      }))
        void readAgain(query);
    }, delay);
}

/** A task loss can affect every account in a catalogue, including reads
 * still in flight. Reset drops cached titles and cancels the old promise
 * before asking active viewers again, even if the new read stays offline. */
export function refreshConnectorUsage(client: QueryClient): Promise<void> {
  return client.resetQueries({ queryKey: botConnectorQueryKeys.usagePrefix });
}
