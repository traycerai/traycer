import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import {
  queryOptions,
  useQuery,
  infiniteQueryOptions,
  useInfiniteQuery,
  replaceEqualDeep,
  useQueryClient,
  type InfiniteData,
  type UseInfiniteQueryResult,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorWebhook,
  ConnectorWebhookRequest,
} from "@traycer/protocol/environment/connector-webhooks";
import type { BotConnectorSettingsRequest } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  isBotConnectorOutage,
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useAppReturn } from "@/hooks/use-app-return";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

const WEBHOOKS_POLL_MS = 10_000;
/** While a person waits for the request they sent, for so long at most. */
const AWAITED_POLL_MS = 1_000;
const AWAITED_FOR_MS = 15_000;

/**
 * `GET /api/connector-bindings/webhooks`: every webhook of the bot, in one
 * read its cards and rows share. It is asked again every ten seconds while one
 * of them is drawn, and when the window is focused. A person who may not edit
 * the bot gets no address and no key hint.
 */
export function useBotWebhooksQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<ReadonlyArray<ConnectorWebhook>> {
  const viewer = useBotConnectorViewer();
  const live = viewer.ready && enabled;
  const query = useQuery(
    queryOptions<ReadonlyArray<ConnectorWebhook>>({
      queryKey: botConnectorQueryKeys.webhooks(viewer, bot),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () =>
        (await sendBotConnectorRead(viewer, { op: "webhooks.list", bot }))
          .webhooks,
      enabled: live,
      retry: retryBotConnectorRead,
      staleTime: WEBHOOKS_POLL_MS,
      refetchInterval: WEBHOOKS_POLL_MS,
    }),
  );
  const fetching = useLiveFlag(query.isFetching);
  const { refetch } = query;
  useEffect(() => {
    if (!live) return;
    const onFocus = (): void => {
      if (!fetching()) void refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [live, fetching, refetch]);
  return query;
}

/** A request a person just sent to the bot, by Send to bot or by Test. */
export interface AwaitedWebhookRequest {
  /** Null for a Test, which is the newest one. */
  readonly id: string | null;
  readonly since: number;
}

export function rememberWebhookSend(
  previous: readonly AwaitedWebhookRequest[],
  id: string,
  since: number,
): readonly AwaitedWebhookRequest[] {
  return [
    ...previous.filter(
      (press) => press.id !== id && since - press.since < AWAITED_FOR_MS,
    ),
    { id, since },
  ];
}

function isStillAwaited(
  awaited: AwaitedWebhookRequest,
  requests: ReadonlyArray<ConnectorWebhookRequest> | undefined,
): boolean {
  if (Date.now() - awaited.since > AWAITED_FOR_MS) {
    return false;
  }
  const request =
    awaited.id === null
      ? requests?.at(0)
      : requests?.find((entry) => entry.id === awaited.id);
  return request?.outcome === "waiting";
}

/** Whether a request that waited for the bot in `before` waits no longer. */
function stoppedWaiting(
  before: ReadonlyArray<ConnectorWebhookRequest> | undefined,
  after: ReadonlyArray<ConnectorWebhookRequest>,
): boolean {
  const waiting = new Set(
    after.flatMap(({ id, outcome }) => (outcome === "waiting" ? [id] : [])),
  );
  return (
    before?.some(
      ({ id, outcome }) => outcome === "waiting" && !waiting.has(id),
    ) === true
  );
}

/** A changed head or a delivery check refreshes at most 200 lines. The last
 * continuation remains usable, even when deeper pages have been discarded. */
const REFRESH_PAGES = 4;

interface RequestPage {
  readonly requests: ReadonlyArray<ConnectorWebhookRequest>;
  readonly nextCursor?: string;
}

interface PageStart {
  readonly before: string;
  /** Only during a poll that returned exactly the same head. */
  readonly reuse?: number;
}

type RequestChain = InfiniteData<RequestPage, PageStart | null>;

export interface WebhookRequestList {
  readonly query: UseInfiniteQueryResult<RequestChain>;
  readonly denied: boolean;
  readonly rows: ReadonlyArray<ConnectorWebhookRequest>;
  readonly showOlder: (() => void) | null;
  readonly loadingOlder: boolean;
}

function movesOlder(cursor: string, before: string): boolean {
  const [time, id] = cursor.split(".");
  const [endTime, endId] = before.split(".");
  return Number(time) === Number(endTime)
    ? id < endId
    : Number(time) < Number(endTime);
}

/** One query owns the whole chain. A continuation names the last raw record
 * consumed by the server, which can differ from the last visible group. */
export function useBotWebhookRequestsQuery(
  bot: ConnectorBotKey,
  bindingId: string,
  awaited: readonly AwaitedWebhookRequest[],
): WebhookRequestList {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const key = botConnectorQueryKeys.webhookRequests(viewer, bot, bindingId);
  const cached = () => client.getQueryData<RequestChain>(key);
  const query = useInfiniteQuery(
    infiniteQueryOptions<
      RequestPage,
      Error,
      RequestChain,
      readonly unknown[],
      PageStart | null
    >({
      queryKey: key,
      meta: signInReadMeta(viewer.userId, null),
      enabled: viewer.ready,
      gcTime: 0,
      initialPageParam: null,
      refetchOnWindowFocus: false,
      retry: (count, error) =>
        !cached()?.pages.length && retryBotConnectorRead(count, error),
      queryFn: async ({ pageParam, signal, queryKey, client: reader }) => {
        signal.throwIfAborted();
        const previous = reader.getQueryData<RequestChain>(queryKey);
        if (pageParam?.reuse !== undefined) {
          const kept = previous?.pages[pageParam.reuse];
          if (kept) return kept;
        }
        const answer = await sendBotConnectorRead(viewer, {
          op: "webhooks.requests",
          bindingId,
          bot,
          ...(pageParam && { before: pageParam.before }),
        }).catch((error: unknown) => {
          signal.throwIfAborted();
          if (!isBotConnectorOutage(error)) {
            // No sibling page fetches. Throwing stops this chain, and the
            // next read must start from a newly authorized head.
            reader.setQueryData<RequestChain>(queryKey, {
              pages: [],
              pageParams: [],
            });
          }
          throw error;
        });
        signal.throwIfAborted();
        const page: RequestPage = {
          requests: answer.requests,
          nextCursor: answer.nextCursor,
        };
        const head = previous?.pages[0];
        if (
          !pageParam &&
          previous &&
          head &&
          !reader.getQueryState(queryKey)?.isInvalidated &&
          !previous.pages
            .slice(1)
            .some(({ requests }) =>
              requests.some((row) => row.outcome === "waiting"),
            ) &&
          replaceEqualDeep(head, page) === head
        )
          return head;
        return page;
      },
      getNextPageParam: ({ nextCursor }, pages, start) => {
        if (!nextCursor || (start && !movesOlder(nextCursor, start.before)))
          return undefined;
        const previous = cached();
        // An append starts with the entire cached chain. During a refresh
        // TanStack walks a new chain from the head, one page at a time.
        if (previous && pages.length < previous.pages.length) {
          if (pages[0] === previous.pages[0])
            return { before: nextCursor, reuse: pages.length };
          if (pages.length >= REFRESH_PAGES) return undefined;
        }
        return { before: nextCursor };
      },
      refetchInterval: ({ state }) => {
        const visible = state.data?.pages.flatMap((page) => page.requests);
        return awaited.some((press) => isStillAwaited(press, visible))
          ? AWAITED_POLL_MS
          : WEBHOOKS_POLL_MS;
      },
    }),
  );
  const rows = useMemo(
    () => query.data?.pages.flatMap((page) => page.requests) ?? [],
    [query.data],
  );
  const prior = useRef<ReadonlyArray<ConnectorWebhookRequest>>([]);
  const refreshCount = useEffectEvent(() => {
    void refreshBotConnectorReads(client, {
      queryKey: botConnectorQueryKeys.webhooks(viewer, bot),
      exact: true,
    });
  });
  useEffect(() => {
    if (stoppedWaiting(prior.current, rows)) refreshCount();
    prior.current = rows;
  }, [rows]);
  useAppReturn(viewer.ready, () =>
    client.invalidateQueries({ queryKey: key, exact: true }),
  );
  return {
    query,
    denied: query.data?.pages.length === 0,
    rows,
    showOlder: query.hasNextPage
      ? () => {
          void query.fetchNextPage();
        }
      : null,
    loadingOlder: query.isFetchingNextPage,
  };
}

/** Asks the bot's reads again, for a request of a webhook seen in the chat. */
export function useRefreshBotWebhooks(bot: ConnectorBotKey): () => void {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return () => {
    void refreshBotConnectorReads(
      queryClient,
      botConnectorReadsOf(viewer, bot),
    );
  };
}

interface PressedWebhookWrite {
  readonly queryClient: QueryClient;
  readonly client: BotConnectorSettingsClient;
  readonly drawn: BotConnectorSignIn;
  readonly origin: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
}

function usePressedWebhookWrite(
  bot: ConnectorBotKey,
  viewer: BotConnectorViewer,
): () => PressedWebhookWrite {
  const queryClient = useQueryClient();
  return () => {
    const drawn = viewer.signIn;
    const origin = liveSignIn(viewer.client, drawn);
    if (drawn === null || origin === null) {
      throw new BotConnectorSettingsError({ kind: "unauthorized" });
    }
    return { queryClient, client: viewer.client, drawn, origin, bot };
  };
}

/** One press on a webhook, as it is sent; `bot` in it is the hook's own bot. */
export type BotWebhookWrite = Extract<
  BotConnectorSettingsRequest,
  {
    readonly op:
      | "webhooks.create"
      | "webhooks.update"
      | "webhooks.key.change"
      | "webhooks.address.replace"
      | "webhooks.test"
      | "webhooks.remove"
      | "bindings.state";
  }
>;

type WebhookList = ReadonlyArray<ConnectorWebhook>;

interface SettledWebhookWrite {
  /** The webhook after the write, when the answer carries it. */
  readonly webhook: ConnectorWebhook | null;
  /** The shared list with the answer in it, until the read that follows. */
  readonly listed: (webhooks: WebhookList) => WebhookList;
}

function isNewerInstant(
  candidate: string | null,
  current: string | null,
): boolean {
  if (candidate === null) return false;
  if (current === null) return true;
  return Date.parse(candidate) > Date.parse(current);
}

async function sendWebhookWrite(
  pressed: PressedWebhookWrite,
  write: BotWebhookWrite,
): Promise<SettledWebhookWrite> {
  const answer = await sendBotConnectorCall(
    pressed.client,
    write,
    pressed.origin,
  );
  if (answer.op === "bindings.state") {
    const { id, paused, updatedAt } = answer.binding;
    return {
      webhook: null,
      listed: (webhooks) =>
        webhooks.map((entry) =>
          entry.bindingId === id
            ? { ...entry, state: paused ? "paused" : "active", updatedAt }
            : entry,
        ),
    };
  }
  if (answer.op === "webhooks.remove") {
    const removed = write.op === "webhooks.remove" ? write.bindingId : null;
    return {
      webhook: null,
      listed: (webhooks) =>
        webhooks.filter((entry) => entry.bindingId !== removed),
    };
  }
  const { webhook } = answer;
  if (answer.op === "webhooks.test") {
    return {
      webhook,
      listed: (webhooks) =>
        webhooks.map((entry) =>
          entry.bindingId === webhook.bindingId &&
          isNewerInstant(webhook.lastTest, entry.lastTest)
            ? { ...entry, lastTest: webhook.lastTest }
            : entry,
        ),
    };
  }
  if (answer.op === "webhooks.create") {
    return {
      webhook,
      listed: (webhooks) =>
        webhooks.some((entry) => entry.bindingId === webhook.bindingId)
          ? webhooks.map((entry) =>
              entry.bindingId === webhook.bindingId ? webhook : entry,
            )
          : [...webhooks, webhook],
    };
  }
  return {
    webhook,
    listed: (webhooks) =>
      webhooks.map((entry) =>
        entry.bindingId === webhook.bindingId ? webhook : entry,
      ),
  };
}

async function writeWebhook(
  pressed: PressedWebhookWrite,
  write: BotWebhookWrite,
): Promise<ConnectorWebhook | null> {
  const scope = { client: pressed.client, signIn: pressed.drawn };
  const queryKey = botConnectorQueryKeys.webhooks(scope, pressed.bot);
  try {
    const settled = await sendWebhookWrite(pressed, write);
    await pressed.queryClient.cancelQueries({ queryKey, exact: true });
    pressed.queryClient.setQueryData<WebhookList>(queryKey, (webhooks) =>
      webhooks === undefined ? undefined : settled.listed(webhooks),
    );
    return settled.webhook;
  } finally {
    void refreshBotConnectorReads(
      pressed.queryClient,
      botConnectorReadsOf(scope, pressed.bot),
    );
  }
}

/**
 * Add, Save, Pause, Resume, Replace, a change of key kind, Test and Remove.
 * Each control uses its own, so its wait and its failure are its own. A call
 * that did not answer may still have landed, so the bot's reads are asked
 * again whatever the answer.
 */
export function useBotWebhookWriteMutation(
  bot: ConnectorBotKey,
): UseMutationResult<ConnectorWebhook | null, Error, BotWebhookWrite> {
  const viewer = useBotConnectorViewer();
  const mutation = usePressCapturedMutation<
    ConnectorWebhook | null,
    Error,
    BotWebhookWrite,
    PressedWebhookWrite
  >(usePressedWebhookWrite(bot, viewer), {
    mutationKey: botConnectorMutationKeys.writeWebhooks(viewer, bot),
    gcTime: 0,
    mutationFn: (write, pressed) => writeWebhook(pressed, write),
  });
  // A write can carry a tool's own secret, and the cache keeps a write for as
  // long as the control that sent it is drawn. So it lets go once it settled.
  const { isIdle, isPending, reset } = mutation;
  const settled = !isIdle && !isPending;
  useEffect(() => {
    if (settled) reset();
  }, [settled, reset]);
  return mutation;
}

/**
 * `POST /api/connector-bindings/webhooks/:bindingId/key/reveal`, for Copy. The
 * key goes to the caller alone: no query or mutation cache ever holds it.
 */
export function useRevealBotWebhookKey(
  bot: ConnectorBotKey,
): (bindingId: string) => Promise<string> {
  const viewer = useBotConnectorViewer();
  return async (bindingId) =>
    (
      await sendBotConnectorRead(viewer, {
        op: "webhooks.key.reveal",
        bindingId,
        bot,
      })
    ).key;
}

async function sendWebhookRequest(
  pressed: PressedWebhookWrite,
  bindingId: string,
  requestId: string,
): Promise<ConnectorWebhookRequest> {
  const scope = { client: pressed.client, signIn: pressed.drawn };
  const queryKey = botConnectorQueryKeys.webhookRequests(
    scope,
    pressed.bot,
    bindingId,
  );
  const affected = { queryKey, exact: true };
  const update = async (
    change: (row: ConnectorWebhookRequest) => ConnectorWebhookRequest,
  ) => {
    await pressed.queryClient.cancelQueries(affected);
    pressed.queryClient.setQueryData<RequestChain>(
      queryKey,
      (chain) =>
        chain && {
          ...chain,
          pages: chain.pages.map((page) => ({
            ...page,
            requests: page.requests.map((row) =>
              row.id === requestId ? change(row) : row,
            ),
          })),
        },
    );
  };
  try {
    const { request } = await sendBotConnectorCall(
      pressed.client,
      {
        op: "webhooks.requests.send",
        bindingId,
        requestId,
        bot: pressed.bot,
      },
      pressed.origin,
    );
    await update(() => request);
    return request;
  } catch (error) {
    if (
      error instanceof BotConnectorSettingsError &&
      error.failure.kind === "webhook_refused" &&
      error.failure.code === "WEBHOOK_REQUEST_GONE"
    ) {
      await update((row) => ({ ...row, canSend: false, outcome: "expired" }));
    } else if (isBotConnectorOutage(error)) {
      // The write may already have arrived. Wait for a successful read
      // before offering to send this request a second time.
      await update((row) =>
        row.canSend ? { ...row, canSend: false, outcome: "waiting" } : row,
      );
    }
    throw error;
  } finally {
    void refreshBotConnectorReads(pressed.queryClient, affected);
    void refreshBotConnectorReads(pressed.queryClient, {
      queryKey: botConnectorQueryKeys.webhooks(scope, pressed.bot),
      exact: true,
    });
  }
}

/** `POST …/requests/:requestId/send`: Send to bot, in Recent requests. */
export function useSendBotWebhookRequestMutation(
  bot: ConnectorBotKey,
  bindingId: string,
): UseMutationResult<ConnectorWebhookRequest, Error, string> {
  const viewer = useBotConnectorViewer();
  return usePressCapturedMutation<
    ConnectorWebhookRequest,
    Error,
    string,
    PressedWebhookWrite
  >(usePressedWebhookWrite(bot, viewer), {
    mutationKey: botConnectorMutationKeys.sendWebhookRequest(viewer, bot),
    mutationFn: (requestId, pressed) =>
      sendWebhookRequest(pressed, bindingId, requestId),
  });
}
