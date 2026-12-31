import { useEffect, useState } from "react";
import {
  queryOptions,
  useQuery,
  useQueries,
  useQueryClient,
  type Query,
  type QueryFunction,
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
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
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

interface RequestPage {
  readonly denied?: boolean;
  readonly requests: ReadonlyArray<ConnectorWebhookRequest>;
  readonly nextCursor?: string;
}

export interface WebhookRequestList {
  readonly first: UseQueryResult<RequestPage>;
  readonly denied: boolean;
  readonly rows: ReadonlyArray<ConnectorWebhookRequest>;
  readonly showOlder: (() => void) | null;
  readonly loadingOlder: boolean;
}

/** Keep the cursor a person followed. A poll can push rows off the first
 * page. Read through that boundary so none disappear between the pages. */
export function useBotWebhookRequestsQuery(
  bot: ConnectorBotKey,
  bindingId: string,
  awaited: AwaitedWebhookRequest | null,
): WebhookRequestList {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const key = botConnectorQueryKeys.webhookRequests(viewer, bot, bindingId);
  const scope = hashAppQueryKey(key);
  const [expanded, setExpanded] = useState<{
    scope: string;
    cursors: string[];
  } | null>(null);
  const cursors = expanded?.scope === scope ? expanded.cursors : [];
  // The start cursor identifies a page. Its lower boundary and the request
  // being watched only determine how far to refresh that same cache entry.
  const loadPage =
    (
      start: string | undefined,
      boundary: string | undefined,
    ): QueryFunction<RequestPage> =>
    async ({ client, queryKey }) => {
      const previous = client.getQueryData<RequestPage>(queryKey);
      const refresh =
        client.getQueryState(queryKey)?.isInvalidated ||
        previous?.requests.some(
          (row) => row.id === awaited?.id && row.outcome === "waiting",
        );
      const page = await readRequestPage(
        start,
        boundary,
        refresh ? undefined : previous?.requests,
        (before) =>
          sendBotConnectorRead(viewer, {
            op: "webhooks.requests",
            bindingId,
            bot,
            ...(before !== undefined && { before }),
          }).catch((error: unknown) => {
            if (isBotConnectorOutage(error)) throw error;
            // Lost access or the webhook went away. Discard every page,
            // including those we no longer poll, before offering Retry.
            client.setQueriesData<RequestPage>({ queryKey: key }, () => ({
              requests: [],
              denied: true,
            }));
            setExpanded((current) =>
              current?.scope === scope ? null : current,
            );
            throw error;
          }),
      );
      if (stoppedWaiting(previous?.requests, page.requests)) {
        void refreshBotConnectorReads(client, {
          queryKey: botConnectorQueryKeys.webhooks(viewer, bot),
          exact: true,
        });
      }
      return page;
    };
  const pages = useQueries({
    queries: [undefined, ...cursors].map((start, index) =>
      queryOptions<RequestPage>({
        gcTime: 0,
        queryKey: start === undefined ? key : [...key, start],
        meta: signInReadMeta(viewer.userId, null),
        queryFn: loadPage(start, cursors[index]),
        enabled: viewer.ready,
        retry: index === 0 ? retryBotConnectorRead : false,
        staleTime: 0,
        refetchOnWindowFocus: index === 0,
        refetchInterval: ({ state }) => {
          if (
            (index === 0 || awaited?.id !== null) &&
            isStillAwaited(awaited, state.data?.requests)
          )
            return AWAITED_POLL_MS;
          return index === 0 ||
            state.data?.requests.some(
              (row) => row.id === awaited?.id && row.outcome === "waiting",
            )
            ? WEBHOOKS_POLL_MS
            : false;
        },
      }),
    ),
  });
  const denied = pages.find(
    (page) =>
      page.data?.denied || (page.isError && !isBotConnectorOutage(page.error)),
  );
  if (denied)
    return {
      first: denied,
      denied: true,
      rows: [],
      showOlder: null,
      loadingOlder: false,
    };
  const first = pages[0];
  const last = pages[pages.length - 1];
  const next = last.data?.nextCursor;
  const rows = new Map<string, ConnectorWebhookRequest>();
  for (const page of pages) {
    for (const row of page.data?.requests ?? []) {
      if (!rows.has(row.id)) rows.set(row.id, row);
    }
  }
  let showOlder: (() => void) | null = null;
  if (next !== undefined && !cursors.includes(next)) {
    showOlder = () => {
      // A poll begun before the click does not yet know which boundary
      // must survive. Keep the page the person actually followed.
      void queryClient.cancelQueries({ queryKey: key, exact: true });
      setExpanded({ scope, cursors: [...cursors, next] });
    };
  } else if (last !== first && !last.data) {
    showOlder = () => {
      void last.refetch();
    };
  }
  return {
    first,
    denied: false,
    rows: [...rows.values()],
    showOlder,
    loadingOlder: last !== first && last.isFetching && !last.data,
  };
}

function cursorOf(row: ConnectorWebhookRequest): string {
  return `${Date.parse(row.at)}.${row.id}`;
}

/** When a poll displaces a line, retain the rest of the page from the
 * overlap to the cursor already followed. A Send needs the fresh line even
 * if it is in that tail, so read through the boundary again. */
async function readRequestPage(
  start: string | undefined,
  boundary: string | undefined,
  tail: ReadonlyArray<ConnectorWebhookRequest> | undefined,
  read: (before: string | undefined) => Promise<RequestPage>,
): Promise<RequestPage> {
  const requests: ConnectorWebhookRequest[] = [];
  let before: string | undefined = start;
  do {
    const page = await read(before);
    requests.push(...page.requests);
    if (
      boundary !== undefined &&
      page.nextCursor &&
      newerThan(page.nextCursor, boundary) &&
      tail &&
      page.requests.some(
        (row) =>
          row.outcome !== "repeat" &&
          row.outcome !== "refused" &&
          tail.some((old) => old.id === row.id),
      )
    ) {
      // A poll pushed rows below the fold. Keep that tail without
      // fetching the entire expanded history again on each poll.
      const edge = page.nextCursor;
      requests.push(...tail.filter((row) => newerThan(edge, cursorOf(row))));
      before = boundary;
      break;
    }
    if (page.nextCursor === before) {
      before = undefined;
      break;
    }
    before = page.nextCursor;
  } while (
    before !== undefined &&
    boundary !== undefined &&
    newerThan(before, boundary)
  );
  return {
    requests:
      boundary === undefined
        ? requests
        : requests.filter((row) => !newerThan(boundary, cursorOf(row))),
    nextCursor: before,
  };
}

function newerThan(cursor: string, boundary: string): boolean {
  const [time, id] = cursor.split(".");
  const [endTime, endId] = boundary.split(".");
  return time === endTime ? id > endId : Number(time) > Number(endTime);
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
  const affected = {
    queryKey,
    predicate: (query: Query) =>
      query.queryKey.length === queryKey.length ||
      pressed.queryClient
        .getQueryData<RequestPage>(query.queryKey)
        ?.requests.some((row) => row.id === requestId) === true,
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
    await pressed.queryClient.cancelQueries(affected);
    pressed.queryClient.setQueriesData<RequestPage>(
      affected,
      (page) =>
        page && {
          ...page,
          requests: page.requests.map((entry) =>
            entry.id === request.id ? request : entry,
          ),
        },
    );
    return request;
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
