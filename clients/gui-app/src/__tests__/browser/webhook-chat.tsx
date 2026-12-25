import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type {
  ConnectorWebhook,
  WebhookRequestDrawing,
  WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import type {
  BotConnectorSettingsAnswer,
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  ProposalEditContext,
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { WebhookCardLive } from "@/components/chat/segments/webhook/webhook-card-live";
import { WebhookRequest } from "@/components/chat/segments/webhook/webhook-request";
import { webhookRequestParts } from "@/components/chat/segments/webhook/webhook-request-parts";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import "@/lib/theme-applier";
import "@/index.css";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import { createPageQueryClient } from "./page-query-client";
import { ViewerContext } from "./viewer-context";

/**
 * Webhooks in a conversation, one scene per approved screen, by the screen's
 * own name (`?scene=c-ask`): the card in each state and a request as its
 * sender wrote it, in the transcript's column.
 *
 * `&fail=add,test` leaves those calls without an answer, `&slow=1000` holds
 * every write that many milliseconds, and `&viewer` draws it for someone who
 * can only look. `window.__webhookCalls` lists what was sent.
 */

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

function ago(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

const ALERTS: ConnectorWebhook = {
  bindingId: "44444444-4444-4444-8444-444444444444",
  name: "Alerts",
  instruction: "Investigate each alert and tell me what broke.",
  state: "active",
  keyKind: "key",
  keyHint: "k3f9",
  address: "https://hooks.traycer.ai/a7k2m9qx4t",
  addressHint: "9qx4",
  receiverChatId: null,
  origin: "chat",
  waiting: null,
  notDelivered: 0,
  lastDelivered: null,
  lastTest: null,
  lastRefused: null,
  changed: null,
  updatedAt: ago(20),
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
};

/** What each call is called in `&fail=` and in `window.__webhookCalls`. */
const CALLS: Partial<Record<BotConnectorSettingsRequest["op"], string>> = {
  "webhooks.list": "list",
  "webhooks.create": "add",
  "webhooks.key.reveal": "reveal",
  "webhooks.key.change": "key",
  "webhooks.address.replace": "address",
  "webhooks.test": "test",
  "webhooks.remove": "remove",
  "bindings.state": "state",
};

/** The signed-in person's server, holding the scene's one webhook. */
class CardServer implements BotConnectorSettingsClient {
  readonly #failing = new Set((PARAMS.get("fail") ?? "").split(","));
  readonly #slow = Number(PARAMS.get("slow") ?? "0");
  #webhook: ConnectorWebhook | null;

  constructor(webhook: ConnectorWebhook | null) {
    this.#webhook = webhook;
  }

  signIn() {
    return { identity: PERSON_ID, session: 1, credential: 0 };
  }

  subscribe() {
    return () => undefined;
  }

  async send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    const call = CALLS[request.op] ?? request.op;
    if (call !== "list") {
      window.__webhookCalls.push(call);
      if (this.#slow > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.#slow));
      }
    }
    if (this.#failing.has(call)) return { kind: "unavailable" };
    const answer = this.#answer(request);
    return answer === null ? { kind: "not_found" } : { kind: "ok", answer };
  }

  #answer(
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsAnswer | null {
    switch (request.op) {
      case "webhooks.list": {
        const seen = PARAMS.has("viewer")
          ? { address: null, keyHint: null }
          : {};
        return {
          op: request.op,
          webhooks:
            this.#webhook === null ? [] : [{ ...this.#webhook, ...seen }],
        };
      }
      case "webhooks.create": {
        const { write } = request;
        window.__webhookCalls.push(
          "always" in write ? "always allowed" : `with ${write.keyKind}`,
        );
        const webhook = {
          ...(write.keyKind === "none" ? SIGNUPS : ALERTS),
          bindingId: write.bindingId,
        };
        this.#webhook = webhook;
        return { op: request.op, webhook };
      }
      case "webhooks.key.reveal":
        return { op: request.op, key: `whk_${"a".repeat(39)}` };
      case "webhooks.key.change": {
        const { keyKind } = request.write;
        return this.#changed(request.op, {
          keyKind,
          keyHint: keyKind === "key" ? "8qz2" : null,
          changed: { what: "key", at: ago(0) },
        });
      }
      case "webhooks.address.replace":
        return this.#changed(request.op, {
          changed: { what: "address", at: ago(0) },
        });
      case "webhooks.test":
        return this.#changed(request.op, { lastTest: ago(0) });
      case "webhooks.remove":
        this.#webhook = null;
        return { op: request.op };
      case "bindings.state":
        return this.#receiving(request.write);
      default:
        return null;
    }
  }

  #changed(
    op: "webhooks.key.change" | "webhooks.address.replace" | "webhooks.test",
    changes: Partial<ConnectorWebhook>,
  ): BotConnectorSettingsAnswer | null {
    if (this.#webhook === null) return null;
    this.#webhook = { ...this.#webhook, ...changes, updatedAt: ago(0) };
    return { op, webhook: this.#webhook };
  }

  #receiving(
    write: Extract<
      BotConnectorSettingsRequest,
      { readonly op: "bindings.state" }
    >["write"],
  ): BotConnectorSettingsAnswer | null {
    if (this.#webhook === null) return null;
    const { bindingId, paused, taskId, botOwnerKey, botChatId } = write;
    window.__webhookCalls.push(paused ? "paused" : "resumed");
    const updatedAt = ago(0);
    this.#webhook = {
      ...this.#webhook,
      state: paused ? "paused" : "active",
      updatedAt,
    };
    return {
      op: "bindings.state",
      binding: {
        id: bindingId,
        provider: "webhook",
        installKey: bindingId,
        taskId,
        botOwnerKey,
        botChatId,
        scopeKey: "webhook",
        triggers: [{ kind: "request", parameters: {} }],
        createdByUserId: PERSON_ID,
        createdAt: updatedAt,
        updatedAt,
        paused,
        origin: "chat",
      },
    };
  }
}

function request(
  time: string,
  record: Pick<WebhookRequestDrawing, "name" | "title" | "fields" | "raw">,
): ReactNode {
  return (
    <div className="w-full max-w-lg min-w-0 rounded-xl border border-input bg-foreground/3 px-3.5 py-3">
      <WebhookRequest
        parts={webhookRequestParts({
          bindingId: ALERTS.bindingId,
          cut: false,
          test: false,
          ...record,
        })}
        time={<time>{time}</time>}
        senderFindUnitId={undefined}
        contentFindUnitId={undefined}
      />
    </div>
  );
}

const ANY_FIELDS = [
  { label: "monitor.name", value: "p95 latency" },
  { label: "monitor.state", value: "alert" },
  { label: "region", value: "eu-west" },
  { label: "value", value: "2.31" },
];

const REQUESTS: Readonly<Record<string, ReactNode>> = {
  "c-arrives": request("18:31", {
    name: "Alerts",
    title: "Checkout errors above 5%",
    fields: [
      { label: "Service", value: "web-checkout" },
      { label: "Status", value: "Triggered" },
    ],
    raw: '{"title":"Checkout errors above 5%","Service":"web-checkout","Status":"Triggered"}',
  }),
  "e-any": (
    <>
      {request("18:31", {
        name: "Alerts",
        title: null,
        fields: ANY_FIELDS,
        raw: '{"monitor":{"name":"p95 latency","state":"alert"},"region":"eu-west","value":2.31,"tags":["web","search"],"window":{"from":"18:26","to":"18:31"},"run":88412}',
      })}
      {request("18:40", {
        name: "Backups",
        title: null,
        fields: [],
        raw: "Backup finished with 2 warnings",
      })}
    </>
  ),
  "long-text": request("18:40", {
    name: "Backups",
    title: null,
    fields: [],
    raw: Array.from(
      { length: 30 },
      (_, line) => `disk ${String(line)}: 2 warnings`,
    ).join("\n"),
  }),
};

const sceneName = PARAMS.get("scene") ?? "";
const scene = Object.hasOwn(CARDS, sceneName) ? CARDS[sceneName] : null;
if (scene === null && !Object.hasOwn(REQUESTS, sceneName)) {
  throw new Error(`no scene ${sceneName}`);
}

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
    allIds: [WORKER_ID],
    byId: {
      [WORKER_ID]: chatProjection(WORKER_ID, {
        title: "Alert watcher",
        hostId: HOST_ID,
        userId: PERSON_ID,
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
      if (scene === null || PARAMS.get("fail") === action) {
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
  connecting: false,
  connect: () => undefined,
  confirmation: () => null,
};
const queryClient = createPageQueryClient();
const server = new CardServer(scene?.webhook ?? null);
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: PERSON_ID, username: PERSON_ID },
});
if (sceneName === "l-recard") {
  useWebhookPressStore.getState().setToCopy(ALERTS.bindingId, ["key"]);
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root was not found");
createRoot(root).render(
  <FixtureProviders
    queryClient={queryClient}
    runnerHost={runnerHost}
    messengerFactory={messengerFactory}
  >
    <ViewerContext>
      <EpicSessionContext value={epic}>
        <BotConnectorSettingsClientContext value={server}>
          <TriggerProposalContext value={session}>
            <ProposalEditContext value={session.canEdit}>
              <main className="min-h-screen bg-background text-foreground">
                <div
                  data-testid="webhook-scene"
                  className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4"
                >
                  {scene === null ? (
                    REQUESTS[sceneName]
                  ) : (
                    <WebhookCardLive
                      blockId="webhook-block"
                      stamp={scene.stamp}
                      startedAt={DRAWN_AT}
                    />
                  )}
                </div>
              </main>
            </ProposalEditContext>
          </TriggerProposalContext>
        </BotConnectorSettingsClientContext>
      </EpicSessionContext>
    </ViewerContext>
  </FixtureProviders>,
);
