import type {
  ConnectorWebhook,
  ConnectorWebhookRefusalReason,
  ConnectorWebhookRequest,
} from "@traycer/protocol/environment/connector-webhooks";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  ALERTS,
  ALERTS_ID,
  answerWebhookRequest,
  BACKUPS,
  webhookServer,
  type WebhookOp,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";

const MINUTE = 60_000;

function ago(minutes: number): string {
  return new Date(Date.now() - minutes * MINUTE).toISOString();
}

const USED: ConnectorWebhook = { ...ALERTS, lastDelivered: ago(2) };

const SCENARIOS: Readonly<
  Record<string, (handedTo: string) => ReadonlyArray<ConnectorWebhook>>
> = {
  none: () => [],
  alerts: () => [USED],
  two: () => [USED, { ...BACKUPS, lastDelivered: ago(12 * 60) }],
  new: () => [{ ...ALERTS, origin: "manual" }],
  paused: () => [{ ...USED, state: "paused" }],
  skipped: () => [{ ...USED, state: "paused", notDelivered: 3 }],
  resumed: () => [{ ...USED, notDelivered: 3 }],
  waiting: () => [{ ...USED, waiting: { count: 3, since: ago(20) } }],
  "old-key": () => [
    {
      ...USED,
      changed: { what: "key", at: ago(9) },
      lastRefused: { at: ago(1), reason: "old_key" },
    },
  ],
  signature: () => [
    {
      ...USED,
      lastRefused: { at: ago(1), reason: "signature_not_recognised" },
    },
  ],
  tool: () => [
    {
      ...USED,
      keyKind: "tool",
      keyHint: null,
      changed: { what: "key", at: ago(1) },
    },
  ],
  "no-key": () => [
    {
      ...USED,
      keyKind: "none",
      keyHint: null,
      changed: { what: "address", at: ago(1) },
    },
  ],
  handed: (handedTo) => [{ ...USED, receiverChatId: handedTo }],
  "handed-missed": (handedTo) => [
    { ...USED, receiverChatId: handedTo, notDelivered: 3 },
  ],
  viewer: () => [{ ...USED, address: null, keyHint: null }],
};

function request(
  id: string,
  minutes: number,
  title: string | null,
  [outcome, reason]: readonly [
    ConnectorWebhookRequest["outcome"],
    ConnectorWebhookRefusalReason | null,
  ],
): ConnectorWebhookRequest {
  return {
    id,
    at: ago(minutes),
    title,
    outcome,
    reason,
    count: id === "r-2" ? 3 : 1,
    cut: false,
    landed:
      outcome === "delivered"
        ? { chatId: "bot-row-idle", messageId: "message-1" }
        : null,
    canSend: outcome === "paused" || outcome === "expired",
  };
}

const MISSED: ReadonlyArray<ConnectorWebhookRequest> = [
  request("r-1", 1, "Payment queue is growing", ["paused", null]),
  request("r-3", 24, "Checkout errors above 5%", ["paused", null]),
  request("r-4", 37, "Checkout errors above 5%", ["paused", null]),
  request("r-5", 43, "Checkout errors above 5%", ["delivered", null]),
  request("r-2", 89, null, ["refused", "wrong_key"]),
];

const RECENT: ReadonlyArray<ConnectorWebhookRequest> = [
  request("r-1", 2, "Checkout errors above 5%", ["delivered", null]),
  request("r-2", 21, null, ["refused", "wrong_key"]),
  request("r-3", 53, "p95 latency recovered", ["delivered", null]),
  request("r-4", 71, "p95 latency above 2 s", ["delivered", null]),
  request("r-6", 148, null, ["refused", "too_large"]),
  request("r-7", 163, null, ["refused", "not_a_post"]),
];

const CALLS: Readonly<Record<string, WebhookOp>> = {
  list: "webhooks.list",
  add: "webhooks.create",
  state: "bindings.state",
  text: "webhooks.update",
  reveal: "webhooks.key.reveal",
  key: "webhooks.key.change",
  address: "webhooks.address.replace",
  test: "webhooks.test",
  requests: "webhooks.requests",
  send: "webhooks.requests.send",
  remove: "webhooks.remove",
};

type AnswerWebhooks = (
  request: BotConnectorSettingsRequest,
) => Promise<BotConnectorSettingsResult> | null;

/**
 * The webhooks of the fixture bot, for `?settings-webhooks=<scenario>`.
 * `&settings-webhooks-fail=add,state` leaves those calls without an answer,
 * `&settings-webhooks-hold=state` never answers those,
 * and `&settings-webhooks-slow=1000` holds every answer but the list's that
 * many milliseconds. Null for a call that is not about webhooks.
 */
export function fixtureWebhooks(
  params: URLSearchParams,
  handedTo: string,
): AnswerWebhooks {
  const webhooks =
    SCENARIOS[params.get("settings-webhooks") ?? "none"](handedTo);
  const server = webhookServer(webhooks);
  server.requests[ALERTS_ID] = webhooks.some((entry) => entry.notDelivered > 0)
    ? MISSED
    : RECENT;
  for (const call of params
    .getAll("settings-webhooks-fail")
    .join()
    .split(",")) {
    if (call !== "") server.failures[CALLS[call]] = { kind: "unavailable" };
  }
  const held = new Set<string>(
    params
      .getAll("settings-webhooks-hold")
      .join()
      .split(",")
      .map((call) => CALLS[call]),
  );
  const slow = Number(params.get("settings-webhooks-slow") ?? "0");
  return (call) => {
    if (held.has(call.op)) return new Promise(() => undefined);
    const answer = answerWebhookRequest(server, call);
    if (answer === null || slow === 0 || call.op === "webhooks.list") {
      return answer;
    }
    return new Promise((resolve) => setTimeout(resolve, slow)).then(
      () => answer,
    );
  };
}
