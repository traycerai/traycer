import { lazy, Suspense, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type {
  ConnectorWebhook,
  WebhookRequestDrawing,
  WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import { assistantRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  ProposalEditContext,
  ProposalDismissConnectContext,
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { ChannelRequest } from "@/components/chat/segments/channel-request";
import { ConnectorProposalLive } from "@/components/chat/segments/connector-proposal-live";
import { TriggerProposalLive } from "@/components/chat/segments/trigger-proposal-live";
import { ProposalRequestShell } from "@/components/chat/segments/request-shell";
import { WebhookCardLive } from "@/components/chat/segments/webhook/webhook-card-live";
import { CourierTeamChatContext } from "@/components/courier/courier-thread-context";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  ALERTS as ALERTS_AT_REST,
  answerWebhookRequest,
  webhookServer,
  type WebhookOp,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import "@/lib/theme-applier";
import "@/index.css";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  openFixtureSessionAtHost,
  setMessageButtonPositionFromLocation,
} from "./chat-tree-fixture-session";
import { connectorRightAnswer, untilAnswered } from "./held-connector-reads";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import { createPageQueryClient } from "./page-query-client";
import { ViewerContext } from "./viewer-context";

/**
 * Webhooks in a conversation, one scene per approved screen, by the screen's
 * own name (`?scene=c-ask`): the card alone in each state, and a request in
 * the bot's real message list, or in a worker's chat with `&worker`.
 *
 * `&fail=add,test` leaves those calls without an answer, `&slow=1000` holds
 * every write that many milliseconds, `&viewer` draws it for someone who can
 * only look, and `&copy` as the chat's published copy does.
 * `window.__webhookCalls` lists what was sent. The read of the person's
 * connector right can be held, as in `held-connector-reads.ts`.
 *
 * A conversation scene also answers `window.__openFind()`, which no keybinding
 * reaches here, and `window.__receive(n)`, which brings that many more
 * requests in below as a running webhook would.
 */

// The whole chat, which the scenes of a card alone do without.
const WebhookConversation = lazy(() => import("./webhook-conversation"));

declare global {
  interface Window {
    __webhookCalls: string[];
    /** Where Edit bot was asked to open, and what the focus returns to. */
    __openedAt: () => string | null;
  }
}

const PARAMS = new URLSearchParams(window.location.search);
const EPIC_ID = "webhook-task";
const BOT_ID = "webhook-bot";
const PERSON_ID = FIXTURE_ORGANIZATION_OWNER_ID;
const WORKER_ID = "webhook-worker";
const HOST_ID = "webhook-host";
const DRAWN_AT = Date.now() - 20 * 60_000;

// The computer can keep a "Not now".
recordNegotiatedHostManifest(HOST_ID, {
  "chat.triggerProposal": { major: 1, minor: 2 },
  "chat.connectorProposal": { major: 1, minor: 2 },
});

function ago(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

const ALERTS: ConnectorWebhook = {
  ...ALERTS_AT_REST,
  address: PARAMS.has("viewer") ? null : "https://hooks.traycer.ai/a7k2m9qx4t",
  keyHint: PARAMS.has("viewer") ? null : ALERTS_AT_REST.keyHint,
};
const SIGNUPS: ConnectorWebhook = {
  ...ALERTS,
  name: "Signups",
  instruction: "Draft a welcome email for each new signup.",
  keyKind: "none",
  keyHint: null,
  address: "https://hooks.traycer.ai/q8d3r6vnh5w2",
  addressHint: "h5w2",
};
const USED = { ...ALERTS, lastDelivered: ago(2) };

interface CardScene {
  readonly stamp: WebhookStamp;
  /** The bot's webhook as its list has it; null where the list has none. */
  readonly webhook: ConnectorWebhook | null;
}

function stampOf(
  webhook: ConnectorWebhook,
  drawn: Pick<WebhookStamp, "kind" | "state">,
): WebhookStamp {
  return {
    ...drawn,
    bindingId: webhook.bindingId,
    name: webhook.name,
    instruction: webhook.instruction,
    receiverChatId: webhook.receiverChatId,
    reason: null,
  };
}

function added(changes: Partial<ConnectorWebhook>): CardScene {
  const webhook = { ...ALERTS, ...changes };
  return { stamp: stampOf(webhook, { kind: "added", state: "done" }), webhook };
}

const WAITING = { count: 3, since: ago(18) };
const ASK = stampOf(ALERTS, { kind: "ask", state: "waiting" });
const NO_KEY = stampOf(SIGNUPS, { kind: "no-key", state: "waiting" });
const RESUME = stampOf(ALERTS, { kind: "resume", state: "waiting" });
const PAUSED = { ...USED, state: "paused" } as const;

const CARDS: Readonly<Record<string, CardScene>> = {
  "c-ask": { stamp: ASK, webhook: null },
  "dismissed-cards": { stamp: { ...ASK, state: "dismissed" }, webhook: null },
  "s-addfail": {
    stamp: {
      ...stampOf(ALERTS, { kind: "added", state: "failed" }),
      reason: "no connection",
    },
    webhook: null,
  },
  "c-url": { stamp: NO_KEY, webhook: null },
  "c-notnow": { stamp: { ...NO_KEY, state: "dismissed" }, webhook: null },
  "l-gone": {
    stamp: stampOf(ALERTS, { kind: "added", state: "done" }),
    webhook: null,
  },
  "c-propose": { stamp: RESUME, webhook: PAUSED },
  "c-propose-yes": { stamp: { ...RESUME, state: "done" }, webhook: USED },
  "c-propose-no": { stamp: { ...RESUME, state: "dismissed" }, webhook: PAUSED },
  "c-allowed": added({}),
  "c-url-on": {
    stamp: { ...NO_KEY, state: "done" },
    webhook: SIGNUPS,
  },
  "c-tested": added({ lastTest: ago(1) }),
  "c-used": added(USED),
  "c-paused": added(PAUSED),
  "c-missed": added({ ...PAUSED, notDelivered: 3 }),
  "c-resumed": added({ ...USED, notDelivered: 3 }),
  "c-show": {
    stamp: stampOf(ALERTS, { kind: "shown", state: "done" }),
    webhook: USED,
  },
  "s-offline": added({ ...USED, waiting: WAITING }),
  "s-nokey": added({ lastRefused: { at: ago(1), reason: "no_key" } }),
  "s-wrongkey": added({ lastRefused: { at: ago(1), reason: "wrong_key" } }),
  "s-sig": added({
    lastRefused: { at: ago(1), reason: "signature_not_recognised" },
  }),
  "l-recard": added({
    ...USED,
    lastDelivered: ago(30),
    changed: { what: "key", at: ago(1) },
  }),
  "l-tool": added({ ...USED, keyKind: "tool", keyHint: null }),
  "l-straight": added({ receiverChatId: WORKER_ID }),
  "wide-card": added({ name: "n".repeat(200), instruction: "i".repeat(200) }),
};

/** What each call is called in `&fail=` and in `window.__webhookCalls`. */
const CALLS: Readonly<Record<string, WebhookOp>> = {
  add: "webhooks.create",
  reveal: "webhooks.key.reveal",
  key: "webhooks.key.change",
  address: "webhooks.address.replace",
  test: "webhooks.test",
  remove: "webhooks.remove",
  state: "bindings.state",
};

/** The signed-in person's server, holding the scene's one webhook. */
function cardServer(
  webhook: ConnectorWebhook | null,
): BotConnectorSettingsClient {
  const server = webhookServer(webhook === null ? [] : [webhook]);
  for (const call of (PARAMS.get("fail") ?? "").split(",")) {
    if (Object.hasOwn(CALLS, call)) {
      server.failures[CALLS[call]] = { kind: "unavailable" };
    }
  }
  const slow = Number(PARAMS.get("slow") ?? "0");
  return {
    signIn: () => ({ identity: PERSON_ID, session: 1, credential: 0 }),
    subscribe: () => () => undefined,
    send: async (request) => {
      const call = Object.keys(CALLS).find(
        (name) => CALLS[name] === request.op,
      );
      if (call !== undefined) {
        window.__webhookCalls.push(call);
        if (slow > 0) await new Promise((resolve) => setTimeout(resolve, slow));
      }
      await untilAnswered(request.op);
      if (request.op === "descriptors.list")
        return {
          kind: "ok",
          answer: { op: request.op, descriptors: { providers: [] } },
        };
      if (request.op === "mentions.list") return connectorRightAnswer();
      return (
        (await answerWebhookRequest(server, request)) ?? { kind: "not_found" }
      );
    },
  };
}

/** Today at that time, as the rows' clocks draw it. */
function today(hour: number, minute: number): number {
  return new Date().setHours(hour, minute, 0, 0);
}

function request(
  at: number,
  record: Pick<WebhookRequestDrawing, "name" | "title" | "fields" | "raw">,
): ChatMessage {
  return {
    ...makeMessageAt(at, "user", at),
    // What the agent reads; the row draws the request itself.
    content: `${ALERTS.instruction}\n\n${record.raw}`,
    externalMessage: {
      sender: { displayName: null, provider: "webhook" },
      replyable: false,
      late: false,
      webhook: {
        bindingId: ALERTS.bindingId,
        cut: false,
        test: false,
        ...record,
      },
    },
  };
}

function botRow(at: number, segment: ToolSegment): ChatMessage {
  return {
    ...makeMessageAt(at, "assistant", at),
    completedAt: at,
    persistentMessageId: segment.id,
    segments: [segment],
  };
}

function botSays(at: number, message: string): ChatMessage {
  return botRow(at, personSend(`send-${String(at)}`, message, at));
}

function cardRow(at: number, { stamp }: CardScene): ChatMessage {
  return botRow(at, {
    ...personSend("webhook-block", "", at),
    toolName: "mcp__traycer_a2a__traycer_set_webhook",
    agentMessageSend: null,
    webhook: stamp,
  });
}

/** A request the bot is done with, and its own words on it, sent to nobody. */
function finished(
  at: number,
  title: string,
  words: string,
): ReadonlyArray<ChatMessage> {
  const turnKey = `turn-${String(at)}`;
  return [
    {
      ...request(at, {
        name: "Alerts",
        title,
        fields: [],
        raw: JSON.stringify({ title }),
      }),
      finishedInTurn: turnKey,
    },
    {
      ...makeMessageAt(at + 1_000, "assistant", at + 1_000),
      id: assistantRowId(turnKey),
      completedAt: at + 1_000,
      segments: [
        {
          id: `words-${String(at)}`,
          kind: "text",
          markdown: words,
          isStreaming: false,
        },
      ],
    },
  ];
}

const CHECKOUT = request(today(18, 31), {
  name: "Alerts",
  title: "Checkout errors above 5%",
  fields: [
    { label: "Service", value: "web-checkout" },
    { label: "Status", value: "Triggered" },
  ],
  raw: '{"title":"Checkout errors above 5%","Service":"web-checkout","Status":"Triggered"}',
});

/** Scenes of the conversation itself, in the real message list. */
const CONVERSATIONS: Readonly<Record<string, ChatMessage[]>> = {
  "c-arrives": [
    {
      ...makeMessageAt(1, "user", today(18, 20)),
      content:
        "Add a webhook for our alerting tool. Investigate each alert and tell me what broke.",
    },
    cardRow(today(18, 20) + 1_000, CARDS["c-used"]),
    CHECKOUT,
    botSays(
      today(18, 33),
      "Checkout is failing for card payments. The errors began with the 18:24 deploy, which renamed **card_token**. I can open a fix.",
    ),
  ],
  "c-day": [
    ...finished(
      today(17, 22),
      "p95 latency above 2 s",
      "One slow query, started by the index rebuild. Nothing to do.",
    ),
    ...[25, 28, 31, 34].flatMap((minute) =>
      finished(
        today(17, minute),
        "Queue is growing",
        "It follows the index rebuild and is draining.",
      ),
    ),
    ...finished(
      today(17, 40),
      "p95 latency recovered",
      "The index rebuild has finished.",
    ),
    {
      ...makeMessageAt(1, "user", today(17, 52)),
      content: "Did search recover?",
    },
    botSays(today(17, 52), "Yes, at 17:40, when the index rebuild finished."),
    CHECKOUT,
    botSays(
      today(18, 33),
      "Checkout is failing for card payments. The errors began with the 18:24 deploy, which renamed **card_token**. I can open a fix.",
    ),
  ],
  "e-any": [
    request(today(18, 31), {
      name: "Alerts",
      title: null,
      fields: [
        { label: "monitor.name", value: "p95 latency" },
        { label: "monitor.state", value: "alert" },
        { label: "region", value: "eu-west" },
        { label: "value", value: "2.31" },
      ],
      raw: '{"monitor":{"name":"p95 latency","state":"alert"},"region":"eu-west","value":2.31,"tags":["web","search"],"window":{"from":"18:26","to":"18:31"},"run":88412}',
    }),
    botSays(
      today(18, 32),
      "Search in eu-west is slow: 2.31 s at the 95th percentile since 18:26.",
    ),
    request(today(18, 40), {
      name: "Backups",
      title: null,
      fields: [],
      raw: "Backup finished with 2 warnings",
    }),
  ],
  // The app's owner, a teammate and the bot in one chat: faces stand beside it.
  "group-request": [
    {
      ...makeMessageAt(1, "user", today(18, 20)),
      content: "Keep an eye on checkout tonight.",
    },
    {
      ...makeMessageAt(2, "user", today(18, 22)),
      content: "I’m on call until midnight.",
      senderUserId: "webhook-teammate",
      senderLabel: "Dana Okafor",
    },
    botSays(today(18, 23), "I’ll look into each alert as it arrives."),
    CHECKOUT,
    botSays(today(18, 33), "Checkout is failing for card payments."),
  ],
  "wide-request": [
    request(today(18, 40), {
      name: "n".repeat(200),
      title: "t".repeat(120),
      fields: [{ label: "l".repeat(200), value: "v".repeat(200) }],
      raw: "r".repeat(200),
    }),
  ],
  "long-text": [
    request(today(18, 40), {
      name: "Backups",
      title: null,
      fields: [],
      raw: Array.from(
        { length: 30 },
        (_, line) => `disk ${String(line)}: 2 warnings`,
      ).join("\n"),
    }),
  ],
  "long-field": [
    request(today(18, 40), {
      name: "Alerts",
      title: "Nightly latency check",
      fields: [
        {
          label: "monitoring.subsystem.latency.p95.rolling.window",
          value: "2.31 s above the agreed 1.80 s",
        },
        { label: "region", value: "eu-west" },
      ],
      raw: '{"monitoring.subsystem.latency.p95.rolling.window":"2.31 s above the agreed 1.80 s","region":"eu-west"}',
    }),
  ],
  "c-remove-out": [
    cardRow(today(18, 20), CARDS["c-used"]),
    botSays(today(18, 21), "I’ll look into each alert as it arrives."),
  ],
};

/** A request and the bot's reply to it, arriving below what is drawn. */
function arrival(nth: number): ReadonlyArray<ChatMessage> {
  const at = today(19, 0) + nth * 60_000;
  return [
    request(at, {
      name: "Alerts",
      title: `Checkout errors above 5% · ${String(nth)}`,
      fields: [
        { label: "Service", value: "web-checkout" },
        { label: "Status", value: "Triggered" },
      ],
      raw: `{"title":"Checkout errors above 5% · ${String(nth)}","Service":"web-checkout","Status":"Triggered"}`,
    }),
    botSays(at + 10_000, `Alert ${String(nth)} investigated.`),
  ];
}

const sceneName = PARAMS.get("scene") ?? "";
// The fourth request is beyond the three previews in the chat.
const history = sceneName === "long-field" && PARAMS.has("history");
const rows = Object.hasOwn(CONVERSATIONS, sceneName)
  ? CONVERSATIONS[sceneName]
  : null;
const conversation =
  history && rows
    ? [
        ...rows,
        ...[41, 42, 43].map((minute) =>
          request(today(18, minute), {
            name: "Alerts",
            title: "Latency recovered",
            fields: [],
            raw: "OK",
          }),
        ),
      ]
    : rows;
const scene = CARDS[conversation === null ? sceneName : "c-used"];

window.__webhookCalls = [];
window.__openedAt = () => {
  const { target } = useBotSettingsDialogStore.getState();
  if (target === null) return null;
  const { opener, webhook } = target;
  const from = opener?.getAttribute("aria-label") ?? opener?.textContent;
  return `${webhook?.kind ?? "none"} from ${from ?? "nowhere"}`;
};

const epic = openFixtureSessionAtHost(
  {
    epicId: EPIC_ID,
    userId: PERSON_ID,
    context: {
      epicLight: {
        id: EPIC_ID,
        title: "Task",
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "open",
        createdAt: 0,
        updatedAt: 0,
        createdBy: PERSON_ID,
        version: "1",
      },
      permissionRole: "owner",
      repos: [],
      workspaces: [],
      repoMapping: [],
      workspaceFolders: [],
      unresolvedRepos: [],
    },
  },
  HOST_ID,
);
epic.store.setState({
  chats: {
    allIds: [BOT_ID, WORKER_ID],
    byId: {
      [BOT_ID]: chatProjection(BOT_ID, {
        title: "On-call",
        hostId: HOST_ID,
        userId: PERSON_ID,
        chatKind: "bot",
      }),
      [WORKER_ID]: chatProjection(WORKER_ID, {
        title: "Alert watcher",
        hostId: HOST_ID,
        userId: PERSON_ID,
        parentId: BOT_ID,
      }),
    },
  },
});
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/webhook-chat",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "webhook-fixture",
    displayName: "Maya’s MacBook",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "webhook-chat",
  extra: {
    "chat.triggerProposal": ({ action }) => {
      window.__webhookCalls.push(action);
      if (PARAMS.get("fail") === action) {
        return { kind: "error", code: "session-unavailable" };
      }
      return {
        kind: "webhook",
        webhook: {
          ...scene.stamp,
          state: action === "dismiss" ? "dismissed" : "done",
        },
      };
    },
  },
});
const session: TriggerProposalSession = {
  bot: { taskId: EPIC_ID, botOwnerKey: PERSON_ID, botChatId: BOT_ID },
  hostId: HOST_ID,
  canEdit: !PARAMS.has("viewer"),
  publishedCopy: PARAMS.has("copy"),
  connecting: false,
  connect: () => undefined,
  confirmation: () => null,
};
const CAN_EDIT_PROPOSALS = session.canEdit && !session.publishedCopy;
const queryClient = createPageQueryClient();
const server = cardServer(scene.webhook);
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: PERSON_ID, username: PERSON_ID },
});
if (sceneName === "l-recard" && scene.webhook !== null) {
  useWebhookPressStore.getState().offerReplaced("key", scene.webhook);
}

function DismissedCards(): ReactElement {
  return (
    <ChatTileSessionContext
      value={{ epicId: EPIC_ID, address: BOT_ID, hostId: HOST_ID }}
    >
      <ProposalDismissConnectContext value>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
          <div data-testid="dismissed-webhook">
            <WebhookCardLive
              blockId="webhook"
              stamp={scene.stamp}
              startedAt={DRAWN_AT}
            />
          </div>
          <div data-testid="dismissed-trigger">
            <TriggerProposalLive
              blockId="trigger"
              proposal={{
                catalogueId: "sentry",
                scopeKey: "project:checkout",
                scopeLabel: "checkout",
                eventKind: "issue.created",
                filters: { levels: ["fatal"] },
                reason: "Find fatal checkout errors.",
                installSnapshot: { state: "disconnected" },
                dismissed: true,
              }}
            />
          </div>
          <div data-testid="dismissed-connector">
            <ConnectorProposalLive
              blockId="connector"
              catalogueId="slack"
              dismissed
              repository={undefined}
              place={undefined}
              environmentResolver={undefined}
              connect={undefined}
              dismiss={undefined}
            />
          </div>
          <div data-testid="dismissed-channel">
            <ChannelRequest
              blockId="channel"
              catalogueId="slack"
              dismissed
              channel={{ state: "asked", name: null, url: null }}
              renderRequest={(request) => (
                <ProposalRequestShell
                  blockId="channel"
                  request={request}
                  askedAt={DRAWN_AT}
                />
              )}
            />
          </div>
        </div>
      </ProposalDismissConnectContext>
    </ChatTileSessionContext>
  );
}

// Exported, though nothing imports it: `react(only-export-components)` reads a
// file with components and no export as a mistake.
export function Fixture(): ReactElement {
  const cards =
    sceneName === "dismissed-cards" ? (
      <DismissedCards />
    ) : (
      <div
        data-testid="webhook-scene"
        className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4"
      >
        <WebhookCardLive
          blockId="webhook-block"
          stamp={scene.stamp}
          startedAt={DRAWN_AT}
        />
      </div>
    );
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <ViewerContext>
        <EpicSessionContext value={epic}>
          <BotConnectorSettingsClientContext value={server}>
            <TriggerProposalContext value={session}>
              <ProposalEditContext value={CAN_EDIT_PROPOSALS}>
                <main className="flex h-safe-dvh flex-col bg-canvas text-canvas-foreground">
                  {conversation === null ? (
                    cards
                  ) : (
                    <div
                      data-testid="webhook-scene"
                      data-active="true"
                      data-chat-keyboard-scroll-scope=""
                      className="flex min-h-0 w-full flex-1 flex-col"
                    >
                      <Suspense fallback={null}>
                        <CourierTeamChatContext
                          value={sceneName === "group-request"}
                        >
                          <WebhookConversation
                            epicId={EPIC_ID}
                            chatId={PARAMS.has("worker") ? WORKER_ID : BOT_ID}
                            hostId={HOST_ID}
                            bot={!PARAMS.has("worker")}
                            history={history}
                            userId={PERSON_ID}
                            messages={conversation}
                            arrival={arrival}
                          />
                        </CourierTeamChatContext>
                      </Suspense>
                    </div>
                  )}
                </main>
              </ProposalEditContext>
            </TriggerProposalContext>
          </BotConnectorSettingsClientContext>
        </EpicSessionContext>
      </ViewerContext>
    </FixtureProviders>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root was not found");
setMessageButtonPositionFromLocation();
createRoot(root).render(<Fixture />);
