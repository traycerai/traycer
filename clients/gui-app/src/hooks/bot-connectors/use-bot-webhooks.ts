import { useEffect } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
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
  isBotConnectorNotFound,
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
 * the bot gets no address and no key hint. A server without webhooks answers
 * "not found" and is not asked again while the same screen is open: each ask
 * would show as a first load.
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
      refetchInterval: ({ state }) =>
        isWithoutWebhooks(state) ? false : WEBHOOKS_POLL_MS,
    }),
  );
  const fetching = useLiveFlag(query.isFetching);
  const { refetch } = query;
  const watched = live && !isWithoutWebhooks(query);
  useEffect(() => {
    if (!watched) return;
    const onFocus = (): void => {
      if (!fetching()) void refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [watched, fetching, refetch]);
  return query;
}

function isWithoutWebhooks(read: {
  readonly data: ReadonlyArray<ConnectorWebhook> | undefined;
  readonly error: Error | null;
}): boolean {
  return read.data === undefined && isBotConnectorNotFound(read.error);
}

/** A request a person just sent to the bot, by Send to bot or by Test. */
export interface AwaitedWebhookRequest {
  /** Null for a Test, which is the newest one. */
  readonly id: string | null;
  readonly since: number;
}

function isStillAwaited(
  awaited: AwaitedWebhookRequest | null,
  requests: ReadonlyArray<ConnectorWebhookRequest> | undefined,
): boolean {
  if (awaited === null || Date.now() - awaited.since > AWAITED_FOR_MS) {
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

/**
 * `GET /api/connector-bindings/webhooks/:bindingId/requests`: Recent requests.
 * `awaited` is read often until the bot has it. Any other that waits may wait
 * for a computer that is off, and keeps the usual pace. Once one waits no
 * longer, the webhook's card and row, which count those that do, are read
 * again too.
 */
export function useBotWebhookRequestsQuery(
  bot: ConnectorBotKey,
  bindingId: string,
  awaited: AwaitedWebhookRequest | null,
): UseQueryResult<ReadonlyArray<ConnectorWebhookRequest>> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<ReadonlyArray<ConnectorWebhookRequest>>({
      queryKey: botConnectorQueryKeys.webhookRequests(viewer, bot, bindingId),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async ({ client, queryKey }) => {
        const { requests } = await sendBotConnectorRead(viewer, {
          op: "webhooks.requests",
          bindingId,
          bot,
        });
        const before =
          client.getQueryData<ReadonlyArray<ConnectorWebhookRequest>>(queryKey);
        if (stoppedWaiting(before, requests)) {
          void refreshBotConnectorReads(client, {
            queryKey: botConnectorQueryKeys.webhooks(viewer, bot),
            exact: true,
          });
        }
        return requests;
      },
      enabled: viewer.ready,
      retry: retryBotConnectorRead,
      staleTime: 0,
      refetchInterval: ({ state }) =>
        isStillAwaited(awaited, state.data)
          ? AWAITED_POLL_MS
          : WEBHOOKS_POLL_MS,
    }),
  );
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
    await pressed.queryClient.cancelQueries({ queryKey, exact: true });
    pressed.queryClient.setQueryData<ReadonlyArray<ConnectorWebhookRequest>>(
      queryKey,
      (requests) =>
        requests?.map((entry) => (entry.id === request.id ? request : entry)),
    );
    return request;
  } finally {
    void refreshBotConnectorReads(
      pressed.queryClient,
      botConnectorReadsOf(scope, pressed.bot),
    );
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
