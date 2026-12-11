// Runs in desktop main, the phone's shell, or a browser shell: traycer-server's
// CORS list does not take the app renderer. Sent once, following no redirect;
// nothing here throws, logs or answers with any part of the server's body.
import { z } from "zod";
import {
  connectorBotAudienceQuerySchema,
  connectorBotAudienceResponseReaderSchema,
  connectorBotAudienceWriteSchema,
  type ConnectorBotAudienceResponse,
} from "@traycer/protocol/environment/connector-bot-audience";
import {
  CONNECTOR_BINDING_STALE,
  CONNECTOR_NOT_CONNECTED,
  CONNECTOR_BOT_SETTINGS_STALE,
  botChannelAnswerReaderSchema,
  botChannelRefusalBodySchema,
  botChannelWriteSchema,
  botChannelsResponseReaderSchema,
  connectorBindingAnswerReaderSchema,
  connectorBindingListResponseReaderSchema,
  connectorBindingOptionsQuerySchema,
  connectorBindingOptionsResponseReaderSchema,
  connectorBindingRemoveQuerySchema,
  connectorBindingWriteSchema,
  connectorBotKeySchema,
  type ConnectorBindingOptionsResponse,
  type ConnectorBindingRead,
  type ConnectorBotKey,
  type SlackBotChannel,
  type SlackChannelRefusal,
  type SlackConnectedChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import type {
  EnvironmentHttpMethod,
  EnvironmentTransport,
} from "../environment/environment-cloud";

/** The routes run on the server's `standard` forward tier (60 s); the margin lets its own answer arrive first. */
const BOT_CONNECTOR_SETTINGS_TIMEOUT_MS = 70_000;

/** One call to a bot's settings routes. Every bot is named by its full key. */
export const botConnectorSettingsRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("options.list"),
    query: connectorBindingOptionsQuerySchema,
  }),
  z.strictObject({
    op: z.literal("bindings.list"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("bindings.create"),
    binding: connectorBindingWriteSchema,
  }),
  z.strictObject({
    op: z.literal("bindings.update"),
    binding: connectorBindingWriteSchema,
  }),
  z.strictObject({
    op: z.literal("bindings.remove"),
    query: connectorBindingRemoveQuerySchema,
  }),
  z.strictObject({
    op: z.literal("channels.list"),
    bot: connectorBotKeySchema,
  }),
  z.strictObject({
    op: z.literal("channels.update"),
    write: botChannelWriteSchema,
  }),
  z.strictObject({
    op: z.literal("audience.get"),
    bot: connectorBotAudienceQuerySchema,
  }),
  z.strictObject({
    op: z.literal("audience.update"),
    write: connectorBotAudienceWriteSchema,
  }),
]);

export type BotConnectorSettingsRequest = z.infer<
  typeof botConnectorSettingsRequestSchema
>;

export type BotConnectorSettingsAnswer =
  | {
      readonly op: "options.list";
      readonly page: ConnectorBindingOptionsResponse;
    }
  | {
      readonly op: "bindings.list";
      readonly bindings: ReadonlyArray<ConnectorBindingRead>;
    }
  | {
      readonly op: "bindings.create";
      readonly binding: ConnectorBindingRead;
    }
  | {
      readonly op: "bindings.update";
      readonly binding: ConnectorBindingRead;
    }
  | { readonly op: "bindings.remove" }
  | {
      readonly op: "channels.list";
      readonly channels: ReadonlyArray<SlackBotChannel>;
    }
  | {
      readonly op: "channels.update";
      readonly channel: SlackConnectedChannel;
    }
  | {
      readonly op: "audience.get";
      readonly audience: ConnectorBotAudienceResponse;
    }
  | {
      readonly op: "audience.update";
      readonly audience: ConnectorBotAudienceResponse;
    };

/**
 * A non-`ok` answer:
 *  - `unauthorized`     — the session was rejected (401).
 *  - `forbidden`        — signed in, but without write access where the bot lives (403).
 *  - `not_found`        — the bot is not visible or editable to this person, or
 *                         the server serves no such route (404).
 *  - `stale`            — a versioned write lost to a newer one; read again (409).
 *  - `channel_refused`  — Slack refused the handle for a known reason (409).
 *  - `not_connected`    — the install a channel write named is gone or no
 *                         longer the environment's current one (409).
 *  - `unavailable`      — transport, timeout, 5xx, or an answer this build
 *                         cannot read. Retryable.
 */
export type BotConnectorSettingsFailure =
  | { readonly kind: "unauthorized" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" }
  | { readonly kind: "stale" }
  | { readonly kind: "channel_refused"; readonly code: SlackChannelRefusal }
  | { readonly kind: "not_connected" }
  | { readonly kind: "unavailable" };

export type BotConnectorSettingsResult =
  | { readonly kind: "ok"; readonly answer: BotConnectorSettingsAnswer }
  | BotConnectorSettingsFailure;

interface RouteCall {
  readonly method: EnvironmentHttpMethod;
  readonly path: string;
  readonly query: Readonly<Record<string, string>> | null;
  readonly body: unknown;
}

const staleBodySchema = z.object({
  code: z.enum([CONNECTOR_BOT_SETTINGS_STALE, CONNECTOR_BINDING_STALE]),
});
const notConnectedBodySchema = z.object({
  code: z.literal(CONNECTOR_NOT_CONNECTED),
});

function botQuery(bot: ConnectorBotKey): Record<string, string> {
  return {
    taskId: bot.taskId,
    botOwnerKey: bot.botOwnerKey,
    botChatId: bot.botChatId,
  };
}

function routeOf(request: BotConnectorSettingsRequest): RouteCall {
  switch (request.op) {
    case "options.list": {
      const { cursor, ...rest } = request.query;
      return {
        method: "GET",
        path: "options",
        query: cursor === undefined ? rest : { ...rest, cursor },
        body: null,
      };
    }
    case "bindings.list":
      return {
        method: "GET",
        path: "",
        query: botQuery(request.bot),
        body: null,
      };
    case "bindings.create":
      return { method: "POST", path: "", query: null, body: request.binding };
    case "bindings.update":
      return { method: "PUT", path: "", query: null, body: request.binding };
    case "bindings.remove":
      return {
        method: "DELETE",
        path: "",
        query: {
          ...botQuery(request.query),
          bindingId: request.query.bindingId,
        },
        body: null,
      };
    case "channels.list":
      return {
        method: "GET",
        path: "channels",
        query: botQuery(request.bot),
        body: null,
      };
    case "channels.update":
      return {
        method: "PUT",
        path: "channels",
        query: null,
        body: request.write,
      };
    case "audience.get":
      return {
        method: "GET",
        path: "audience",
        query: botQuery(request.bot),
        body: null,
      };
    case "audience.update":
      return {
        method: "PUT",
        path: "audience",
        query: null,
        body: request.write,
      };
  }
}

function answerOf(
  request: BotConnectorSettingsRequest,
  body: unknown,
): BotConnectorSettingsAnswer | null {
  switch (request.op) {
    case "options.list": {
      const parsed =
        connectorBindingOptionsResponseReaderSchema.safeParse(body);
      return parsed.success ? { op: request.op, page: parsed.data } : null;
    }
    case "bindings.list": {
      const parsed = connectorBindingListResponseReaderSchema.safeParse(body);
      if (!parsed.success) return null;
      return parsed.data.bindings.every((binding) =>
        sameBot(binding, request.bot),
      )
        ? { op: request.op, bindings: parsed.data.bindings }
        : null;
    }
    case "bindings.create":
    case "bindings.update": {
      const parsed = connectorBindingAnswerReaderSchema.safeParse(body);
      return parsed.success &&
        parsed.data.binding.id === request.binding.id &&
        sameBot(parsed.data.binding, request.binding)
        ? request.op === "bindings.create"
          ? { op: "bindings.create", binding: parsed.data.binding }
          : { op: "bindings.update", binding: parsed.data.binding }
        : null;
    }
    case "bindings.remove":
      return { op: request.op };
    case "channels.list": {
      const parsed = botChannelsResponseReaderSchema.safeParse(body);
      return parsed.success
        ? { op: request.op, channels: parsed.data.channels }
        : null;
    }
    case "channels.update": {
      const parsed = botChannelAnswerReaderSchema.safeParse(body);
      return parsed.success &&
        parsed.data.channel.installKey === request.write.installKey &&
        parsed.data.channel.enabled === request.write.enabled
        ? { op: request.op, channel: parsed.data.channel }
        : null;
    }
    case "audience.get":
    case "audience.update": {
      const parsed = connectorBotAudienceResponseReaderSchema.safeParse(body);
      if (!parsed.success) return null;
      return request.op === "audience.get"
        ? { op: "audience.get", audience: parsed.data }
        : { op: "audience.update", audience: parsed.data };
    }
  }
}

function sameBot(
  binding: Pick<ConnectorBindingRead, "taskId" | "botOwnerKey" | "botChatId">,
  bot: ConnectorBotKey,
): boolean {
  return (
    binding.taskId === bot.taskId &&
    binding.botOwnerKey === bot.botOwnerKey &&
    binding.botChatId === bot.botChatId
  );
}

function parsedText(text: string | null): unknown {
  if (text === null || text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function conflictOf(body: unknown): BotConnectorSettingsFailure {
  if (staleBodySchema.safeParse(body).success) return { kind: "stale" };
  if (notConnectedBodySchema.safeParse(body).success) {
    return { kind: "not_connected" };
  }
  const refusal = botChannelRefusalBodySchema.safeParse(body);
  if (refusal.success) {
    return { kind: "channel_refused", code: refusal.data.code };
  }
  return { kind: "unavailable" };
}

function failureOf(status: number, body: unknown): BotConnectorSettingsFailure {
  switch (status) {
    case 401:
      return { kind: "unauthorized" };
    case 403:
      return { kind: "forbidden" };
    case 404:
      return { kind: "not_found" };
    case 409:
      return conflictOf(body);
    default:
      return { kind: "unavailable" };
  }
}

function urlOf(serverBaseUrl: string, call: RouteCall): string {
  const base = serverBaseUrl.endsWith("/")
    ? serverBaseUrl
    : `${serverBaseUrl}/`;
  const url = new URL(
    call.path.length === 0
      ? "api/connector-bindings"
      : `api/connector-bindings/${call.path}`,
    base,
  );
  if (call.query !== null) {
    for (const [key, value] of Object.entries(call.query)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

/**
 * One call to traycer-server's bot settings routes under the person's
 * session. The request is checked against the wire before anything is sent,
 * so a shell that forwards a renderer's request sends only a well-formed one.
 * `proxyToken`: the IAP id-token a staging desktop's main mints, sent as
 * `Proxy-Authorization`; every other caller passes `null`.
 */
export async function botConnectorSettingsViaHttp(
  serverBaseUrl: string,
  bearerToken: string,
  proxyToken: string | null,
  transport: EnvironmentTransport,
  request: BotConnectorSettingsRequest,
): Promise<BotConnectorSettingsResult> {
  if (!botConnectorSettingsRequestSchema.safeParse(request).success) {
    return { kind: "unavailable" };
  }
  const call = routeOf(request);
  const headers: Record<string, string> =
    proxyToken === null
      ? {}
      : { "Proxy-Authorization": `Bearer ${proxyToken}` };
  headers.Authorization = `Bearer ${bearerToken}`;
  headers.Accept = "application/json";
  if (call.body !== null) headers["Content-Type"] = "application/json";
  const abort = composeRequestAbort(null, BOT_CONNECTOR_SETTINGS_TIMEOUT_MS);
  let answer: { readonly status: number; readonly text: string | null };
  try {
    answer = await untilAborted(
      transport({
        url: urlOf(serverBaseUrl, call),
        method: call.method,
        headers,
        body: call.body,
        signal: abort.signal,
      }),
      abort.signal,
    );
  } catch {
    return { kind: "unavailable" };
  } finally {
    abort.clear();
  }
  const body = parsedText(answer.text);
  if (answer.status < 200 || answer.status >= 300) {
    return failureOf(answer.status, body);
  }
  const parsed = answerOf(request, body);
  return parsed === null
    ? { kind: "unavailable" }
    : { kind: "ok", answer: parsed };
}
