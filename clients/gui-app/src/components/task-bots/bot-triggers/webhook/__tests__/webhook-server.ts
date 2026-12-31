/**
 * The bot's webhooks as a fake server keeps them, for the suites of the
 * settings dialog and of the Triggers section. A call can be made to fail
 * (`failures`), answer a fixed result (`answers`), or be held until the test
 * lets it go (`holds`). An add can be refused for an id the server has ended
 * (`ended`), or land with its answer lost (`lost`).
 */
import {
  connectorWebhookRequestCursorSchema,
  type ConnectorWebhook,
  type ConnectorWebhookRequest,
} from "@traycer/protocol/environment/connector-webhooks";
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";

export const WEBHOOK_KEY_VALUE = `whk_${"a".repeat(39)}`;
export const ALERTS_ID = "44444444-4444-4444-8444-444444444444";
export const BACKUPS_ID = "55555555-5555-4555-8555-555555555555";

export const ALERTS: ConnectorWebhook = {
  bindingId: ALERTS_ID,
  name: "Alerts",
  instruction: "Investigate each alert and tell me what broke.",
  state: "active",
  keyKind: "key",
  keyHint: "k3f9",
  address: "https://hooks.example.test/a7k2m9qx4t",
  addressHint: "9qx4",
  receiverChatId: null,
  origin: "chat",
  waiting: null,
  notDelivered: 0,
  lastDelivered: null,
  lastTest: null,
  lastRefused: null,
  changed: null,
  updatedAt: "2026-12-12T08:30:00.000Z",
};

export const BACKUPS: ConnectorWebhook = {
  ...ALERTS,
  bindingId: BACKUPS_ID,
  name: "Backups",
  instruction: "Read each request and tell me what matters.",
  origin: "manual",
  address: "https://hooks.example.test/p4w8n3dz6r",
  keyHint: "7tb2",
};

export type WebhookOp =
  | "webhooks.list"
  | "webhooks.create"
  | "webhooks.update"
  | "webhooks.key.reveal"
  | "webhooks.key.change"
  | "webhooks.address.replace"
  | "webhooks.test"
  | "webhooks.requests"
  | "webhooks.requests.send"
  | "webhooks.remove"
  | "bindings.state";

type WebhookCall = Extract<BotConnectorSettingsRequest, { op: WebhookOp }>;

export interface WebhookServer {
  webhooks: ReadonlyArray<ConnectorWebhook>;
  /** Every kept request by webhook, newest first; a read answers a page. */
  requests: Partial<Record<string, ReadonlyArray<ConnectorWebhookRequest>>>;
  /** Pages told one by one, for cursors that name no line of `requests`. */
  requestPages: Partial<
    Record<
      string,
      ReadonlyArray<{
        readonly before?: string;
        readonly requests: ReadonlyArray<ConnectorWebhookRequest>;
        readonly nextCursor?: string;
      }>
    >
  >;
  /** A held read can resolve after another request has changed access. */
  requestHolds: Partial<Record<string, Promise<void>>>;
  requestFailures: Partial<Record<string, BotConnectorSettingsFailure>>;
  requestSendAnswers: Partial<Record<string, BotConnectorSettingsResult>>;
  requestSendFailures: Partial<Record<string, BotConnectorSettingsFailure>>;
  failures: Partial<Record<WebhookOp, BotConnectorSettingsFailure>>;
  answers: Partial<Record<WebhookOp, BotConnectorSettingsResult>>;
  holds: Partial<Record<WebhookOp, Promise<void>>>;
  /** Ids an add is not found under. */
  ended: ReadonlyArray<string>;
  /** Ids whose next add lands, but is answered as unavailable. */
  lost: ReadonlyArray<string>;
  /** How many writes moved a webhook's version. */
  writes: number;
}

export function webhookServer(
  webhooks: ReadonlyArray<ConnectorWebhook>,
): WebhookServer {
  return {
    webhooks,
    requests: {},
    requestPages: {},
    requestHolds: {},
    requestFailures: {},
    requestSendAnswers: {},
    requestSendFailures: {},
    failures: {},
    answers: {},
    holds: {},
    ended: [],
    lost: [],
    writes: 0,
  };
}

function webhookCallOf(
  state: WebhookServer,
  request: BotConnectorSettingsRequest,
): WebhookCall | null {
  if (request.op === "bindings.state") {
    const { bindingId } = request.write;
    return state.webhooks.some((entry) => entry.bindingId === bindingId)
      ? request
      : null;
  }
  switch (request.op) {
    case "webhooks.list":
    case "webhooks.create":
    case "webhooks.update":
    case "webhooks.key.reveal":
    case "webhooks.key.change":
    case "webhooks.address.replace":
    case "webhooks.test":
    case "webhooks.requests":
    case "webhooks.requests.send":
    case "webhooks.remove":
      return request;
    default:
      return null;
  }
}

/** The webhook after `change`, at a new version. */
function changeWebhook(
  state: WebhookServer,
  bindingId: string,
  change: Partial<ConnectorWebhook>,
): ConnectorWebhook {
  const stored = state.webhooks.find((entry) => entry.bindingId === bindingId);
  if (stored === undefined) throw new Error(`no webhook ${bindingId}`);
  state.writes += 1;
  const webhook: ConnectorWebhook = {
    ...stored,
    ...change,
    updatedAt: new Date(
      Date.parse("2026-12-12T10:00:00.000Z") + state.writes * 1_000,
    ).toISOString(),
  };
  state.webhooks = state.webhooks.map((entry) =>
    entry.bindingId === bindingId ? webhook : entry,
  );
  return webhook;
}

function nextName(state: WebhookServer): string {
  const taken = new Set(state.webhooks.map((entry) => entry.name));
  let number = 1;
  let name = "Webhook";
  while (taken.has(name)) {
    number += 1;
    name = `Webhook ${String(number)}`;
  }
  return name;
}

function createWebhook(
  state: WebhookServer,
  request: Extract<WebhookCall, { op: "webhooks.create" }>,
): BotConnectorSettingsResult {
  const { bindingId, keyKind } = request.write;
  if (state.ended.includes(bindingId)) return { kind: "not_found" };
  const existing = state.webhooks.find(
    (entry) => entry.bindingId === bindingId,
  );
  const webhook: ConnectorWebhook = existing ?? {
    ...ALERTS,
    bindingId,
    name: request.write.name ?? nextName(state),
    instruction:
      request.write.instruction ??
      "Read each request and tell me what matters.",
    receiverChatId: request.write.receiverChatId,
    keyKind,
    origin: "manual",
  };
  if (existing === undefined) state.webhooks = [...state.webhooks, webhook];
  if (state.lost.includes(bindingId)) {
    state.lost = state.lost.filter((id) => id !== bindingId);
    return { kind: "unavailable" };
  }
  return { kind: "ok", answer: { op: request.op, webhook } };
}

type ChangeOp =
  | "webhooks.update"
  | "webhooks.key.change"
  | "webhooks.address.replace"
  | "webhooks.test";

type OneWebhookCall = Exclude<
  WebhookCall,
  { op: "webhooks.list" | "webhooks.create" }
>;

function changed(
  state: WebhookServer,
  bindingId: string,
  op: ChangeOp,
  change: Partial<ConnectorWebhook>,
): BotConnectorSettingsResult {
  return {
    kind: "ok",
    answer: { op, webhook: changeWebhook(state, bindingId, change) },
  };
}

function pause(
  state: WebhookServer,
  webhook: ConnectorWebhook,
  request: Extract<OneWebhookCall, { op: "bindings.state" }>,
): BotConnectorSettingsResult {
  const { bindingId, paused, taskId, botOwnerKey, botChatId, updatedAt } =
    request.write;
  if (updatedAt !== webhook.updatedAt) return { kind: "stale" };
  const next = changeWebhook(state, bindingId, {
    state: paused ? "paused" : "active",
  });
  return {
    kind: "ok",
    answer: {
      op: request.op,
      binding: {
        id: bindingId,
        provider: "webhook",
        installKey: bindingId,
        taskId,
        botOwnerKey,
        botChatId,
        scopeKey: "webhook",
        triggers: [{ kind: "request", parameters: {} }],
        createdByUserId: "user-1",
        createdAt: next.updatedAt,
        updatedAt: next.updatedAt,
        paused,
        origin: next.origin,
      },
    },
  };
}

function saveText(
  state: WebhookServer,
  webhook: ConnectorWebhook,
  request: Extract<OneWebhookCall, { op: "webhooks.update" }>,
): BotConnectorSettingsResult {
  const { name, instruction, from } = request.write;
  const stored = (text: { name: string; instruction: string }): boolean =>
    text.name === webhook.name && text.instruction === webhook.instruction;
  if (!stored(from) && !stored({ name, instruction })) return { kind: "stale" };
  return changed(state, webhook.bindingId, request.op, { name, instruction });
}

function changeKey(
  state: WebhookServer,
  webhook: ConnectorWebhook,
  request: Extract<OneWebhookCall, { op: "webhooks.key.change" }>,
): BotConnectorSettingsResult {
  const { keyKind } = request.write;
  return changed(state, webhook.bindingId, request.op, {
    keyKind,
    keyHint: keyKind === "key" ? "8qz2" : null,
    changed: {
      what: keyKind === "none" ? "address" : "key",
      at: new Date().toISOString(),
    },
  });
}

function sendRequest(
  state: WebhookServer,
  request: Extract<OneWebhookCall, { op: "webhooks.requests.send" }>,
): BotConnectorSettingsResult {
  const { bindingId, requestId } = request;
  const kept = state.requests[bindingId] ?? [];
  const waiting = kept.find((entry) => entry.id === requestId);
  if (waiting === undefined) return { kind: "not_found" };
  const sent: ConnectorWebhookRequest = {
    ...waiting,
    outcome: "delivered",
    landed: { chatId: request.bot.botChatId, messageId: null },
    canSend: false,
  };
  state.requests = {
    ...state.requests,
    [bindingId]: kept.map((entry) => (entry.id === sent.id ? sent : entry)),
  };
  return { kind: "ok", answer: { op: request.op, request: sent } };
}

/** Lines one read answers at most. */
const PAGE_LINES = 50;

/** The page below `before`, cut from the kept lines as the server cuts it. */
function requestPage(
  kept: ReadonlyArray<ConnectorWebhookRequest>,
  before: string | undefined,
): {
  readonly requests: ReadonlyArray<ConnectorWebhookRequest>;
  readonly nextCursor?: string;
} {
  let below = kept;
  if (before !== undefined) {
    const [time, id] = connectorWebhookRequestCursorSchema
      .parse(before)
      .split(".");
    below = kept.filter((line) => {
      const at = Date.parse(line.at);
      return at === Number(time) ? line.id < id : at < Number(time);
    });
  }
  const requests = below.slice(0, PAGE_LINES);
  const last = requests.at(-1);
  return last === undefined || below.length === requests.length
    ? { requests }
    : { requests, nextCursor: `${String(Date.parse(last.at))}.${last.id}` };
}

function answerOne(
  state: WebhookServer,
  webhook: ConnectorWebhook,
  request: OneWebhookCall,
): BotConnectorSettingsResult {
  const { bindingId } = webhook;
  switch (request.op) {
    case "bindings.state":
      return pause(state, webhook, request);
    case "webhooks.update":
      return saveText(state, webhook, request);
    case "webhooks.key.reveal":
      return webhook.keyKind === "key"
        ? { kind: "ok", answer: { op: request.op, key: WEBHOOK_KEY_VALUE } }
        : { kind: "stale" };
    case "webhooks.key.change":
      return changeKey(state, webhook, request);
    case "webhooks.address.replace":
      return changed(state, bindingId, request.op, {
        address: "https://hooks.example.test/m2v7c5zt8y",
        changed: { what: "address", at: new Date().toISOString() },
      });
    case "webhooks.test":
      return changed(state, bindingId, request.op, {
        lastTest: new Date().toISOString(),
      });
    case "webhooks.requests":
      {
        const pages = state.requestPages[bindingId];
        const page = pages?.find(
          (candidate) => candidate.before === request.before,
        );
        if (page !== undefined) {
          return {
            kind: "ok",
            answer: { op: request.op, ...page },
          };
        }
        if (pages !== undefined) {
          throw new Error(
            `No webhook request page for cursor ${request.before ?? "head"}`,
          );
        }
      }
      return {
        kind: "ok",
        answer: {
          op: request.op,
          ...requestPage(state.requests[bindingId] ?? [], request.before),
        },
      };
    case "webhooks.requests.send":
      return sendRequest(state, request);
    case "webhooks.remove":
      state.webhooks = state.webhooks.filter(
        (entry) => entry.bindingId !== bindingId,
      );
      return { kind: "ok", answer: { op: request.op } };
  }
}

function answer(
  state: WebhookServer,
  request: WebhookCall,
): BotConnectorSettingsResult {
  if (request.op === "webhooks.list") {
    return {
      kind: "ok",
      answer: { op: request.op, webhooks: state.webhooks },
    };
  }
  if (request.op === "webhooks.create") return createWebhook(state, request);
  const bindingId =
    request.op === "bindings.state"
      ? request.write.bindingId
      : request.bindingId;
  const webhook = state.webhooks.find((entry) => entry.bindingId === bindingId);
  return webhook === undefined
    ? { kind: "not_found" }
    : answerOne(state, webhook, request);
}

/** The answer to a call about webhooks, or null for any other call. */
export function answerWebhookRequest(
  state: WebhookServer,
  request: BotConnectorSettingsRequest,
): Promise<BotConnectorSettingsResult> | null {
  const call = webhookCallOf(state, request);
  if (call === null) return null;
  if (call.op === "webhooks.requests" || call.op === "webhooks.requests.send")
    return answerPagedRequest(state, call);
  const settle = (): BotConnectorSettingsResult =>
    state.failures[call.op] ?? state.answers[call.op] ?? answer(state, call);
  const hold = state.holds[call.op];
  return hold === undefined ? Promise.resolve(settle()) : hold.then(settle);
}

type PagedWebhookCall = Extract<
  WebhookCall,
  { op: "webhooks.requests" | "webhooks.requests.send" }
>;

function answerPagedRequest(
  state: WebhookServer,
  call: PagedWebhookCall,
): Promise<BotConnectorSettingsResult> {
  const result =
    call.op === "webhooks.requests"
      ? (state.requestFailures[call.before ?? "head"] ??
        state.failures[call.op] ??
        state.answers[call.op] ??
        answer(state, call))
      : (state.requestSendAnswers[call.requestId] ??
        state.requestSendFailures[call.requestId] ??
        state.failures[call.op] ??
        state.answers[call.op] ??
        answer(state, call));
  const hold =
    call.op === "webhooks.requests"
      ? (state.requestHolds[call.before ?? "head"] ?? state.holds[call.op])
      : state.holds[call.op];
  return hold === undefined ? Promise.resolve(result) : hold.then(() => result);
}
