import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import {
  queryOptions,
  useMutation,
  useQuery,
  replaceEqualDeep,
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
import { useWriteSlot } from "@/hooks/use-write-slot";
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

/** Lines one read answers at most. */
const SPAN_LINES = 50;
/** Reads a refresh makes below the newest lines. */
const MORE_READS = 3;
/**
 * Twice the 1,000 saved copies a webhook keeps. Past it new arrivals lengthen
 * the list no further: the oldest stretch goes, and Show older reads it again.
 */
const HELD_LINES = 2_000;

/** A stretch of the list, as one read answered it. */
interface RequestSpan {
  /** The continuation the read started from; null for the newest lines. */
  readonly before: string | null;
  readonly requests: ReadonlyArray<ConnectorWebhookRequest>;
  /**
   * The last record the server consumed, which a grouped line need not name.
   * Undefined when nothing older exists.
   */
  readonly nextCursor: string | undefined;
  /** The refresh that read it, counted up; 0 once it is known to be stale. */
  readonly read: number;
}

interface RequestHistory {
  /**
   * Newest first, each starting where the one above stopped. Empty once a
   * read was refused.
   */
  readonly spans: ReadonlyArray<RequestSpan>;
  /** Requests whose Send got no answer, until a read tells what became of them. */
  readonly unsettled: ReadonlyArray<string>;
  /** Whether Show older lengthened it; until then it is the newest lines alone. */
  readonly expanded: boolean;
}

const REFUSED: RequestHistory = { spans: [], unsettled: [], expanded: false };

export interface WebhookRequestList {
  readonly query: UseQueryResult<RequestHistory>;
  readonly denied: boolean;
  readonly rows: ReadonlyArray<ConnectorWebhookRequest>;
  /** Requests whose Send may or may not have arrived. */
  readonly unsettled: ReadonlyArray<string>;
  readonly showOlder: (() => void) | null;
  readonly loadingOlder: boolean;
  readonly olderFailed: boolean;
}

interface WebhookRef {
  readonly bot: ConnectorBotKey;
  readonly bindingId: string;
}

function movesOlder(cursor: string, before: string): boolean {
  const [time, id] = cursor.split(".");
  const [endTime, endId] = before.split(".");
  return Number(time) === Number(endTime)
    ? id < endId
    : Number(time) < Number(endTime);
}

/** Whether a line starts below the record a continuation names. */
function isOlder(row: ConnectorWebhookRequest, cursor: string): boolean {
  const [time, id] = cursor.split(".");
  const at = Date.parse(row.at);
  return at === Number(time) ? row.id < id : at < Number(time);
}

/** A continuation that does not move older ends the list. */
async function readRequestSpan(
  viewer: BotConnectorViewer,
  { bot, bindingId }: WebhookRef,
  before: string | null,
  read: number,
): Promise<RequestSpan> {
  const { requests, nextCursor } = await sendBotConnectorRead(viewer, {
    op: "webhooks.requests",
    bindingId,
    bot,
    ...(before !== null && { before }),
  });
  const moves =
    nextCursor !== undefined &&
    (before === null || movesOlder(nextCursor, before));
  return { before, requests, nextCursor: moves ? nextCursor : undefined, read };
}

/**
 * What stays of a stretch under a fresh read that stopped at `end`. A line
 * the fresh read holds too has moved up, as a summary of the hour does, so
 * what it stood for here is no longer known.
 */
function keptBelow(
  span: RequestSpan,
  end: string,
  fresh: ReadonlySet<string>,
): ReadonlyArray<RequestSpan> {
  const older = span.requests.filter((row) => isOlder(row, end));
  const requests = older.filter((row) => !fresh.has(row.id));
  const reaches =
    span.nextCursor !== undefined && movesOlder(span.nextCursor, end);
  if (requests.length === 0 && !reaches) return [];
  if (requests.length === span.requests.length) return [span];
  const known = requests.length > 0 && requests.length === older.length;
  return [{ ...span, requests, read: known ? span.read : 0 }];
}

/** Neighbours one read would answer become one stretch, as stale as either. */
function joined(spans: ReadonlyArray<RequestSpan>): ReadonlyArray<RequestSpan> {
  const out: RequestSpan[] = [];
  for (const span of spans) {
    const above = out.at(-1);
    if (
      above !== undefined &&
      above.nextCursor === span.before &&
      above.requests.length + span.requests.length <= SPAN_LINES
    ) {
      out[out.length - 1] = {
        before: above.before,
        requests: [...above.requests, ...span.requests],
        nextCursor: span.nextCursor,
        read: Math.min(above.read, span.read),
      };
    } else {
      out.push(span);
    }
  }
  return out;
}

/**
 * A read of lines the list already holds, cut where the last Show older
 * stopped: a refresh reads no history a person did not ask for.
 */
function withinList(
  read: RequestSpan,
  bottom: string | undefined,
): RequestSpan {
  if (bottom === undefined) return read;
  if (read.nextCursor !== undefined && !movesOlder(read.nextCursor, bottom)) {
    return read;
  }
  return {
    ...read,
    requests: read.requests.filter((row) => !isOlder(row, bottom)),
    nextCursor: bottom,
  };
}

/**
 * The list with a fresh read in place of what it held from the read's start
 * down to the record the server stopped at. Lines below that record stay as
 * they were, so nothing a person loaded goes with a refresh. A read that
 * starts where the list ends lengthens it, and a list nobody lengthened is
 * its newest read alone.
 */
function spliced(history: RequestHistory, read: RequestSpan): RequestHistory {
  const found = history.spans.findIndex((span) => span.before === read.before);
  const bottom = history.spans.at(-1)?.nextCursor;
  if (found === -1 && bottom !== read.before) return history;
  const whole = found === -1 || !history.expanded;
  const fresh = whole ? read : withinList(read, bottom);
  const ids = new Set(fresh.requests.map((row) => row.id));
  const unsettled = history.unsettled.filter((id) => !ids.has(id));
  if (found === 0 && !history.expanded) {
    return { ...history, spans: [fresh], unsettled };
  }
  const at = found === -1 ? history.spans.length : found;
  const end = fresh.nextCursor;
  const untouched = new Set(history.spans);
  const below =
    end === undefined
      ? []
      : history.spans
          .slice(at)
          .flatMap((span) => keptBelow(span, end, ids))
          .map((span, index) =>
            index === 0 && span.before !== end
              ? {
                  ...span,
                  before: end,
                  // It lost no line to the fresh read, so the two may not
                  // meet: more arrived between them than one read answers.
                  read: untouched.has(span) ? 0 : span.read,
                }
              : span,
          );
  return {
    spans: [...history.spans.slice(0, at), fresh, ...joined(below)],
    unsettled,
    expanded: history.expanded || found === -1,
  };
}

function lineCount(spans: ReadonlyArray<RequestSpan>): number {
  return spans.reduce((count, span) => count + span.requests.length, 0);
}

/** The count a read made now carries: one above every read so far. */
function nextRead(history: RequestHistory | undefined): number {
  return 1 + Math.max(0, ...(history?.spans.map((span) => span.read) ?? []));
}

/**
 * The stretch below the newest lines that this refresh reads next. One that
 * holds a request on its way to the bot, or is known to be stale, goes first
 * and is all a poll with nothing new asks for. Among equals, the one read
 * longest ago. One this refresh could not reach waits for the next.
 */
function staleSpan(
  history: RequestHistory,
  quiet: boolean,
  turn: number,
  unreached: ReadonlySet<string | null>,
): RequestSpan | undefined {
  const unsettled = new Set(history.unsettled);
  const owed = (span: RequestSpan): boolean =>
    span.read === 0 ||
    span.requests.some(
      (row) => row.outcome === "waiting" || unsettled.has(row.id),
    );
  return history.spans
    .slice(1)
    .filter(
      (span) =>
        span.read < turn &&
        (!quiet || owed(span)) &&
        !unreached.has(span.before),
    )
    .sort((a, b) => Number(owed(b)) - Number(owed(a)) || a.read - b.read)
    .at(0);
}

/**
 * The list after the reads a refresh makes below its newest lines. `read`
 * answers null in an outage: that stretch is owed a read at the next refresh,
 * and the others still get theirs in this one.
 */
async function refreshedBelow(
  start: RequestHistory,
  quiet: boolean,
  turn: number,
  read: (before: string | null) => Promise<RequestSpan | null>,
): Promise<RequestHistory> {
  let history = start;
  const unreached = new Set<string | null>();
  for (let more = 0; more < MORE_READS; more += 1) {
    const stale = staleSpan(history, quiet, turn, unreached);
    if (stale === undefined) break;
    const below = await read(stale.before);
    if (below === null) {
      unreached.add(stale.before);
      history = {
        ...history,
        spans: history.spans.map((span) =>
          span === stale ? { ...span, read: 0 } : span,
        ),
      };
    } else {
      history = spliced(history, below);
    }
  }
  return history;
}

function capped(history: RequestHistory, held: RequestHistory): RequestHistory {
  const limit = Math.max(HELD_LINES, lineCount(held.spans));
  let { spans } = history;
  while (spans.length > 1 && lineCount(spans) > limit) {
    spans = spans.slice(0, -1);
  }
  return spans === history.spans ? history : { ...history, spans };
}

/** Show older: one read from where the list ends, put below it. */
async function readOlderRequests(
  client: QueryClient,
  viewer: BotConnectorViewer,
  webhook: WebhookRef,
  cursor: string,
): Promise<void> {
  const queryKey = botConnectorQueryKeys.webhookRequests(
    viewer,
    webhook.bot,
    webhook.bindingId,
  );
  const list = { queryKey, exact: true };
  const span = await readRequestSpan(viewer, webhook, cursor, 0).catch(
    async (error: unknown) => {
      if (!isBotConnectorOutage(error)) {
        await client.cancelQueries(list);
        client.setQueryData<RequestHistory>(
          queryKey,
          (held) => held && REFUSED,
        );
      }
      throw error;
    },
  );
  // A refresh that began before this answer would put the list back without it.
  await client.cancelQueries(list);
  const asked = client.getQueryState(queryKey)?.isInvalidated === true;
  client.setQueryData<RequestHistory>(
    queryKey,
    (held) => held && spliced(held, { ...span, read: nextRead(held) }),
  );
  // Writing the list marks it fresh, which a refresh somebody asked for and
  // this press cut short must not be taken for.
  if (asked) void client.invalidateQueries(list);
}

/**
 * One query holds the whole list. A refresh reads the newest lines and puts
 * them in place of the ones it held, then reads a few stretches below; what
 * it does not read stays on screen as it was.
 */
export function useBotWebhookRequestsQuery(
  bot: ConnectorBotKey,
  bindingId: string,
  awaited: readonly AwaitedWebhookRequest[],
): WebhookRequestList {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const key = botConnectorQueryKeys.webhookRequests(viewer, bot, bindingId);
  const query = useQuery(
    queryOptions<RequestHistory>({
      queryKey: key,
      meta: signInReadMeta(viewer.userId, null),
      enabled: viewer.ready,
      gcTime: 0,
      refetchOnWindowFocus: false,
      retry: (count, error) =>
        !client.getQueryData<RequestHistory>(key)?.spans.length &&
        retryBotConnectorRead(count, error),
      queryFn: async ({ signal, queryKey, client: reader }) => {
        const held = reader.getQueryData<RequestHistory>(queryKey);
        const turn = nextRead(held);
        // A Send or Show older that writes the list cancels this refresh
        // first, so `held` is the list for as long as the signal holds.
        const read = async (before: string | null): Promise<RequestSpan> => {
          signal.throwIfAborted();
          const span = await readRequestSpan(
            viewer,
            { bot, bindingId },
            before,
            turn,
          ).catch((error: unknown) => {
            signal.throwIfAborted();
            // Nothing is drawn again until a read from the top is allowed.
            if (!isBotConnectorOutage(error)) {
              reader.setQueryData<RequestHistory>(queryKey, REFUSED);
            }
            throw error;
          });
          signal.throwIfAborted();
          return span;
        };
        const head = await read(null);
        const newest = held?.spans.at(0);
        if (held === undefined || newest === undefined) {
          return { spans: [head], unsettled: [], expanded: false };
        }
        // The same newest lines tell nothing new, unless a Send, a Show older
        // or a return to the window asked for this refresh.
        const quiet =
          !reader.getQueryState(queryKey)?.isInvalidated &&
          newest.nextCursor === head.nextCursor &&
          replaceEqualDeep(newest.requests, head.requests) === newest.requests;
        const history = await refreshedBelow(
          quiet ? held : spliced(held, head),
          quiet,
          turn,
          // An outage below keeps the newest lines just read.
          (before) =>
            read(before).catch((error: unknown) => {
              signal.throwIfAborted();
              if (isBotConnectorOutage(error)) return null;
              throw error;
            }),
        );
        return capped(history, held);
      },
      refetchInterval: ({ state }) => {
        const visible = state.data?.spans.flatMap((span) => span.requests);
        return awaited.some((press) => isStillAwaited(press, visible))
          ? AWAITED_POLL_MS
          : WEBHOOKS_POLL_MS;
      },
    }),
  );
  const history = query.data;
  const rows = useMemo(() => {
    const lines = history?.spans.flatMap((span) => span.requests) ?? [];
    const unsettled = new Set(history?.unsettled);
    // Send to bot stays away until a read tells whether the first one went.
    return unsettled.size === 0
      ? lines
      : lines.map((row) =>
          row.canSend && unsettled.has(row.id)
            ? { ...row, canSend: false }
            : row,
        );
  }, [history]);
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
  const older = useWriteSlot<"older">();
  const readOlder = useMutation({
    mutationKey: key,
    mutationFn: (cursor: string) =>
      readOlderRequests(client, viewer, { bot, bindingId }, cursor),
  });
  const end = history?.spans.at(-1)?.nextCursor;
  return {
    query,
    denied: history?.spans.length === 0,
    rows,
    unsettled: history?.unsettled ?? [],
    showOlder:
      end === undefined
        ? null
        : () => {
            const release = older.take("older");
            if (release === null) return;
            void readOlder
              .mutateAsync(end)
              .catch(() => undefined)
              .finally(release);
          },
    loadingOlder: older.holder !== null,
    olderFailed:
      older.holder === null &&
      readOlder.isError &&
      readOlder.variables === end &&
      isBotConnectorOutage(readOlder.error),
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
  // Null when no answer came: the request may or may not have arrived.
  const answer = async (
    change: ((row: ConnectorWebhookRequest) => ConnectorWebhookRequest) | null,
  ) => {
    await pressed.queryClient.cancelQueries(affected);
    pressed.queryClient.setQueryData<RequestHistory>(
      queryKey,
      (held) =>
        held && {
          ...held,
          spans:
            change === null
              ? held.spans
              : held.spans.map((span) => ({
                  ...span,
                  requests: span.requests.map((row) =>
                    row.id === requestId ? change(row) : row,
                  ),
                })),
          unsettled: [
            ...held.unsettled.filter((id) => id !== requestId),
            ...(change === null ? [requestId] : []),
          ],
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
    await answer(() => request);
    return request;
  } catch (error) {
    if (
      error instanceof BotConnectorSettingsError &&
      error.failure.kind === "webhook_refused" &&
      error.failure.code === "WEBHOOK_REQUEST_GONE"
    ) {
      await answer((row) => ({ ...row, canSend: false, outcome: "expired" }));
    } else if (isBotConnectorOutage(error)) {
      await answer(null);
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
