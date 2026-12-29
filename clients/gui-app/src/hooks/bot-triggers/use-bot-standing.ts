import {
  hashKey,
  queryOptions,
  useQuery,
  useQueryClient,
  type Mutation,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBotKey,
  ConnectorStandingAction,
  ConnectorStandingRow,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  BotConnectorSettingsError,
  botConnectorRefusal,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { isBotKey } from "@/hooks/bot-triggers/bot-trigger-model";
import {
  selectMutationVariables,
  useMutationStateOf,
} from "@/hooks/use-mutation-state-of";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

/** What one bot may do without asking, and the two presses that change it. */
export interface BotStanding {
  /** `unsupported`: this server keeps no such list, so nothing offers one. */
  readonly status: "loading" | "failed" | "unsupported" | "ready";
  /** Empty unless `ready`. */
  readonly rows: readonly ConnectorStandingRow[];
  readonly retry: (() => void) | null;
  /** Whether a press on this action waits for its answer, wherever it was made. */
  readonly pending: (action: ConnectorStandingAction) => boolean;
  /**
   * Both settle with the server's answer and reject when the write failed. A
   * press that repeats the action's newest waiting one joins it and sends
   * nothing; the opposite press goes out once that one has ended.
   */
  readonly allow: (action: ConnectorStandingAction) => Promise<void>;
  readonly askAgain: (action: ConnectorStandingAction) => Promise<void>;
  /** A fresh read after a lost answer, even if the card has closed. */
  readonly verify: (action: ConnectorStandingAction) => Promise<boolean>;
}

interface StandingWrite extends ConnectorStandingAction {
  readonly kind: "allow" | "ask_again";
}

interface PressedStanding {
  readonly queryClient: QueryClient;
  readonly client: BotConnectorSettingsClient;
  readonly drawn: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
  /** The write on the same action this one goes out after; null for none. */
  readonly earlier: Promise<unknown> | null;
}

/** Null where the server keeps no such list. */
type StandingRows = readonly ConnectorStandingRow[] | null;

const UNKEYED_BOT: ConnectorBotKey = {
  taskId: "unkeyed",
  botOwnerKey: "unkeyed",
  botChatId: "unkeyed",
};

/**
 * The bot's standing answers. Edit bot and the cards in chat hold one read, so
 * a press in either shows in both.
 */
export function useBotStanding(bot: ConnectorBotKey | null): BotStanding {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const keyed = bot !== null && isBotKey(bot);
  const shownBot = bot ?? UNKEYED_BOT;
  const query = useQuery(
    queryOptions<StandingRows>({
      queryKey: botConnectorQueryKeys.standing(viewer, shownBot),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: () => readStanding(viewer, shownBot),
      enabled: keyed && viewer.ready,
      retry: retryBotConnectorRead,
    }),
  );
  const mutationKey = botConnectorMutationKeys.standingWrites(viewer, shownBot);
  const sending = useMutationStateOf(
    { mutationKey, status: "pending" },
    selectMutationVariables,
  );
  // The cache holds a press from the moment it is made, on every surface.
  const newestWaiting = (
    action: ConnectorStandingAction,
  ): Mutation | undefined =>
    queryClient
      .getMutationCache()
      .findAll({
        mutationKey,
        status: "pending",
        predicate: ({ state }) => kindOf(state.variables, action) !== undefined,
      })
      .at(-1);
  const send = async (
    kind: StandingWrite["kind"],
    { provider, action, installKey }: ConnectorStandingAction,
  ): Promise<void> => {
    const write = { kind, provider, action, installKey };
    const newest = newestWaiting(write);
    if (
      newest !== undefined &&
      kindOf(newest.state.variables, write) === kind
    ) {
      await newest.continue();
      return;
    }
    // An approval can finish after this card has moved to a different bot.
    // Keep the viewer, mutation key and bot from the press together.
    const { client, signIn: drawn } = viewer;
    if (!keyed || drawn === null || liveSignIn(client, drawn) === null) {
      throw new BotConnectorSettingsError({ kind: "unauthorized" });
    }
    const pressed = {
      queryClient,
      client,
      drawn,
      bot: shownBot,
      earlier: newest?.continue() ?? null,
    };
    await queryClient
      .getMutationCache()
      .build(queryClient, {
        mutationKey,
        mutationFn: (request: StandingWrite) =>
          sendStandingWrite(request, pressed),
      })
      .execute(write);
  };
  const status = standingStatus(keyed, query);
  return {
    status,
    rows: status === "ready" ? (query.data ?? []) : [],
    retry:
      status === "failed"
        ? () => {
            void query.refetch({ cancelRefetch: false });
          }
        : null,
    pending: (action) =>
      sending.some((variables) => kindOf(variables, action) !== undefined),
    allow: (action) => send("allow", action),
    askAgain: (action) => send("ask_again", action),
    verify: async (action) => {
      const rows = await readStanding(viewer, shownBot);
      return (
        rows?.some((row) => standingKey(row) === standingKey(action)) === true
      );
    },
  };
}

async function readStanding(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): Promise<StandingRows> {
  try {
    return (await sendBotConnectorRead(viewer, { op: "standing.list", bot }))
      .standing;
  } catch (error: unknown) {
    // An answer rather than a failure, so asking again never reads as loading.
    if (botConnectorRefusal(error) === "not_found") return null;
    throw error;
  }
}

function standingStatus(
  keyed: boolean,
  query: UseQueryResult<StandingRows>,
): BotStanding["status"] {
  if (!keyed || query.data === null) return "unsupported";
  if (query.data !== undefined) return "ready";
  return query.isError ? "failed" : "loading";
}

/** Which press on `action` a cached write is; undefined for any other write. */
function kindOf(
  variables: unknown,
  { provider, action, installKey }: ConnectorStandingAction,
): StandingWrite["kind"] | undefined {
  const held = hashKey([variables]);
  return (["allow", "ask_again"] as const).find(
    (kind) => held === hashKey([{ kind, provider, action, installKey }]),
  );
}

async function sendStandingWrite(
  { kind, provider, action, installKey }: StandingWrite,
  { queryClient, client, drawn, bot, earlier }: PressedStanding,
): Promise<void> {
  const queryKey = botConnectorQueryKeys.standing(
    { client, signIn: drawn },
    bot,
  );
  const write = { ...bot, provider, action, installKey };
  // Sent together, the two could reach the server the other way round.
  await earlier?.catch(() => undefined);
  // The same sign-in's token may have been replaced meanwhile.
  const origin = liveSignIn(client, drawn);
  if (origin === null) {
    throw new BotConnectorSettingsError({ kind: "unauthorized" });
  }
  try {
    let row: ConnectorStandingRow | null = null;
    if (kind === "allow") {
      const request = { op: "standing.allow" as const, write };
      row = (await sendBotConnectorCall(client, request, origin)).row;
    } else {
      const request = { op: "standing.remove" as const, query: write };
      await sendBotConnectorCall(client, request, origin);
    }
    // A read begun before the write must not put the old rows back.
    await queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.setQueryData<StandingRows>(
      queryKey,
      (rows) => rows && withStanding(rows, write, row),
    );
  } finally {
    // A write without an answer may have landed.
    void queryClient.invalidateQueries({ queryKey, exact: true });
  }
}

/** `rows` with `row` in its action's place, or without the action. */
function withStanding(
  rows: readonly ConnectorStandingRow[],
  action: ConnectorStandingAction,
  row: ConnectorStandingRow | null,
): readonly ConnectorStandingRow[] {
  const key = standingKey(action);
  if (row === null) return rows.filter((held) => standingKey(held) !== key);
  return rows.some((held) => standingKey(held) === key)
    ? rows.map((held) => (standingKey(held) === key ? row : held))
    : [...rows, row];
}

/**
 * Names an action, such as a row of the list or its last failure. A yes for
 * another connection takes the row of the one before it.
 */
export function standingKey({
  provider,
  action,
}: ConnectorStandingAction): string {
  return hashKey([provider, action]);
}
