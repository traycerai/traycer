import {
  hashKey,
  queryOptions,
  useQuery,
  useQueryClient,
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
  isBotConnectorNotFound,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { isBotKey } from "@/hooks/bot-triggers/bot-trigger-model";
import {
  selectMutationVariables,
  useMutationStateOf,
} from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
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
   * second press while the first waits joins it and sends nothing.
   */
  readonly allow: (action: ConnectorStandingAction) => Promise<void>;
  readonly askAgain: (action: ConnectorStandingAction) => Promise<void>;
}

interface StandingWrite extends ConnectorStandingAction {
  readonly kind: "allow" | "ask_again";
}

interface PressedStanding {
  readonly queryClient: QueryClient;
  readonly client: BotConnectorSettingsClient;
  readonly origin: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
}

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
    queryOptions<readonly ConnectorStandingRow[]>({
      queryKey: botConnectorQueryKeys.standing(viewer, shownBot),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () =>
        (
          await sendBotConnectorRead(viewer, {
            op: "standing.list",
            bot: shownBot,
          })
        ).standing,
      enabled: keyed && viewer.ready,
      retry: retryBotConnectorRead,
    }),
  );
  const mutationKey = botConnectorMutationKeys.standingWrites(viewer, shownBot);
  const sending = useMutationStateOf(
    { mutationKey, status: "pending" },
    selectMutationVariables,
  );
  const mutation = usePressCapturedMutation<
    void,
    Error,
    StandingWrite,
    PressedStanding
  >(
    () => {
      const origin = liveSignIn(viewer.client, viewer.signIn);
      if (!keyed || origin === null) {
        throw new BotConnectorSettingsError({ kind: "unauthorized" });
      }
      return { queryClient, client: viewer.client, origin, bot: shownBot };
    },
    { mutationKey, mutationFn: sendStandingWrite },
  );
  const send = async (
    kind: StandingWrite["kind"],
    { provider, action }: ConnectorStandingAction,
  ): Promise<void> => {
    const write = { kind, provider, action };
    // The cache holds a press from the moment it is made, on every surface.
    const sent = queryClient.getMutationCache().find({
      mutationKey,
      status: "pending",
      predicate: ({ state }) => isWrite(state.variables, write),
    });
    await (sent === undefined ? mutation.mutateAsync(write) : sent.continue());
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
    pending: ({ provider, action }) =>
      sending.some(
        (variables) =>
          isWrite(variables, { kind: "allow", provider, action }) ||
          isWrite(variables, { kind: "ask_again", provider, action }),
      ),
    allow: (action) => send("allow", action),
    askAgain: (action) => send("ask_again", action),
  };
}

function standingStatus(
  keyed: boolean,
  query: UseQueryResult<readonly ConnectorStandingRow[]>,
): BotStanding["status"] {
  if (!keyed || isBotConnectorNotFound(query.error)) return "unsupported";
  if (query.data !== undefined) return "ready";
  return query.isError ? "failed" : "loading";
}

function isWrite(variables: unknown, write: StandingWrite): boolean {
  return hashKey([variables]) === hashKey([write]);
}

async function sendStandingWrite(
  { kind, provider, action }: StandingWrite,
  { queryClient, client, origin, bot }: PressedStanding,
): Promise<void> {
  const queryKey = botConnectorQueryKeys.standing(
    { client, signIn: origin },
    bot,
  );
  const write = { ...bot, provider, action };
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
    queryClient.setQueryData<readonly ConnectorStandingRow[]>(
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
  const key = actionKey(action);
  if (row === null) return rows.filter((held) => actionKey(held) !== key);
  return rows.some((held) => actionKey(held) === key)
    ? rows.map((held) => (actionKey(held) === key ? row : held))
    : [...rows, row];
}

function actionKey({ provider, action }: ConnectorStandingAction): string {
  return hashKey([provider, action]);
}
