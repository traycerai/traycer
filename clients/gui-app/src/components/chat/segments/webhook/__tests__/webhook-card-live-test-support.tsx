import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { create } from "zustand";
import type {
  ConnectorWebhook,
  WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import type { ChatTriggerProposalRequest } from "@traycer/protocol/host/chat/trigger-proposal";
import type { BotConnectorSettingsRequest } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { mentionsAnswer } from "@/components/chat/segments/__tests__/connector-right-fixture";
import { ChatRowTurnContext } from "@/components/chat/chat-row-turn-context";
import {
  ProposalEditContext,
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { closeBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import {
  ALERTS,
  ALERTS_ID,
  answerWebhookRequest,
  webhookServer,
  type WebhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { WebhookCardLive } from "../webhook-card-live";

export const BOT = {
  taskId: "task-1",
  botOwnerKey: "user-1",
  botChatId: "bot-chat",
};
export const WORKER_ID = "worker-chat";
/** A thread of the bot, as the thread's own tile keys it. */
export const THREAD = { ...BOT, botChatId: "thread-chat" };
export const HOUR_MS = 3_600_000;

type Told = (request: ChatTriggerProposalRequest) => Promise<unknown>;

const hoisted = vi.hoisted(() => ({
  computer: null as Told | null,
  openedChats: [] as string[],
  /** Whether the card's computer has `chat.triggerProposal`. */
  settles: true,
  /** The task's own record of the thread; null for a teammate's, not held. */
  thread: {} as { readonly userId?: string; readonly threadOf?: string } | null,
  /** The threads only the cloud's list names, by id: the bot of each. */
  listedThreads: {} as Record<string, string>,
  /** The computers the app knows, by id: the name of each. */
  computers: {} as Record<string, string>,
}));
export const state = hoisted;

export const chatStore = create<
  Pick<ChatSessionState, "runStatus" | "activeTurn">
>()(() => ({ runStatus: "idle", activeTurn: null }));

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useExistingChatSessionHandle: () => ({ store: chatStore }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => state.settles,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostMutation: () => ({
    mutateAsync: (request: ChatTriggerProposalRequest) =>
      state.computer?.(request),
  }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId !== null && Object.hasOwn(state.computers, hostId)
      ? { label: state.computers[hostId] }
      : null,
}));
vi.mock(
  "@/lib/bots-in-tasks/unlabelled-cloud-chat",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/bots-in-tasks/unlabelled-cloud-chat")
    >()),
    useListedCloudChat: (read: {
      ownerUserId: string | null;
      chatId: string;
    }) =>
      read.ownerUserId === BOT.botOwnerKey &&
      Object.hasOwn(state.listedThreads, read.chatId)
        ? { threadOf: state.listedThreads[read.chatId] }
        : null,
  }),
);
vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useMaybeEpicStore: (
    selector: (epic: {
      chats: { byId: Record<string, { title: string }> };
    }) => unknown,
  ) =>
    selector({
      chats: {
        byId: {
          [WORKER_ID]: chatProjection(WORKER_ID, { title: "Alert watcher" }),
          [BOT.botChatId]: chatProjection(BOT.botChatId, {
            title: "The bot",
            userId: BOT.botOwnerKey,
            hostId: "bot-host",
          }),
          ...(state.thread === null
            ? {}
            : {
                [THREAD.botChatId]: chatProjection(THREAD.botChatId, {
                  title: "The thread",
                  threadOf: BOT.botChatId,
                  ...state.thread,
                }),
              }),
        },
      },
    }),
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskChat: (_taskId: string, chatId: string) => {
      state.openedChats.push(chatId);
      return true;
    },
  }),
);

export let server: WebhookServer;
/** Every call, to the server and to the bot's computer, in the order sent. */
export let calls: Array<
  BotConnectorSettingsRequest | ChatTriggerProposalRequest
>;
export let queryClient: QueryClient;
const RIGHT = "mentions.list";
let readsRight = false;

export function writes() {
  const reads = ["webhooks.list", "descriptors.list", "mentions.list"];
  return calls.filter((call) => !("op" in call) || !reads.includes(call.op));
}

export function stamp(changes: Partial<WebhookStamp>): WebhookStamp {
  return {
    kind: "ask",
    bindingId: ALERTS_ID,
    name: ALERTS.name,
    instruction: ALERTS.instruction,
    receiverChatId: null,
    state: "waiting",
    reason: null,
    ...changes,
  };
}

export const ADDED = stamp({ kind: "added", state: "done" });
export const RESUME = stamp({ kind: "resume" });
export const PAUSED: ConnectorWebhook = { ...ALERTS, state: "paused" };

/** The computer that writes down what the card was answered. */
function settles(card: WebhookStamp): Told {
  return (request) =>
    Promise.resolve({
      kind: "webhook",
      webhook: {
        ...card,
        state: request.action === "dismiss" ? "dismissed" : "done",
      },
    });
}

interface Scene {
  readonly stamp: WebhookStamp;
  readonly webhooks: ReadonlyArray<ConnectorWebhook>;
  readonly canEdit: boolean;
  /** Whether they may change the bot's connectors; "unread" never answers. */
  readonly right: "may" | "may_not" | "unread" | "failed";
  readonly session: boolean;
  /** The chat the card is in. */
  readonly chat: typeof BOT;
  /** Drawn as the chat's published copy does. */
  readonly copy: boolean;
  readonly startedAt: number;
  readonly turnId: string | null;
  /** What the cards' block ids begin with. */
  readonly block: string;
}

const SCENE: Scene = {
  stamp: stamp({}),
  webhooks: [],
  canEdit: true,
  right: "may",
  session: true,
  chat: BOT,
  copy: false,
  startedAt: 0,
  turnId: null,
  block: "block",
};

export function mount(changes: Partial<Scene>) {
  const scene = {
    ...SCENE,
    startedAt: Date.now() - HOUR_MS,
    ...changes,
  };
  server.webhooks = scene.webhooks;
  readsRight = scene.session && scene.right !== "unread";
  state.computer = (request) => {
    calls.push(request);
    return settles(scene.stamp)(request);
  };
  const client: BotConnectorSettingsClient = {
    signIn: () => ({ identity: "user-1", session: 1, credential: 1 }),
    subscribe: () => () => undefined,
    send: async (request) => {
      calls.push(request);
      if (request.op === "descriptors.list")
        return {
          kind: "ok",
          answer: {
            op: "descriptors.list",
            descriptors: { providers: [] },
          },
        };
      if (request.op === "mentions.list" && scene.right === "failed")
        return { kind: "not_found" };
      if (request.op === "mentions.list")
        return scene.right === "unread"
          ? new Promise<never>(() => undefined)
          : mentionsAnswer(scene.right === "may");
      return (
        (await answerWebhookRequest(server, request)) ?? { kind: "not_found" }
      );
    },
  };
  const session: TriggerProposalSession = {
    bot: scene.chat,
    hostId: "host-1",
    canEdit: scene.canEdit,
    publishedCopy: scene.copy,
    connecting: false,
    connect: () => undefined,
    confirmation: () => null,
  };
  const canEditProposals = scene.canEdit && !scene.copy;
  const tree = (cards: ReadonlyArray<Scene>) => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={client}>
        <TriggerProposalContext value={scene.session ? session : null}>
          <ProposalEditContext value={canEditProposals}>
            <ChatRowTurnContext value={scene.turnId}>
              {cards.map((card, index) => (
                <WebhookCardLive
                  key={card.stamp.bindingId}
                  blockId={`${scene.block}-${index}`}
                  stamp={card.stamp}
                  startedAt={card.startedAt}
                />
              ))}
            </ChatRowTurnContext>
          </ProposalEditContext>
        </TriggerProposalContext>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  const view = render(tree([scene]));
  return {
    redraw: (cards: ReadonlyArray<Partial<Scene>>) =>
      view.rerender(tree(cards.map((card) => ({ ...scene, ...card })))),
  };
}

/** Until the connector right that the adding answers wait for is read. */
async function rightRead(): Promise<void> {
  if (!readsRight) return;
  await waitFor(() => {
    expect(calls.some((call) => "op" in call && call.op === RIGHT)).toBe(true);
    expect(
      queryClient.isFetching({
        predicate: (query) => query.queryKey.includes("mentions"),
      }),
    ).toBe(0);
  });
  // The query client tells its watchers a timer turn after it has answered.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

export async function card(heading: string, name: string) {
  const region = await screen.findByRole("region", {
    name: `${heading}: ${name}`,
  });
  await rightRead();
  return region;
}

export function button(name: string) {
  return screen.getByRole("button", { name });
}

/** An answer as it stands once the connector right is read. */
export async function findButton(name: string) {
  await rightRead();
  return screen.findByRole("button", { name });
}

export function maybeButton(name: string) {
  return screen.queryByRole("button", { name });
}

/** A call the test lets go when it likes. */
export function hold() {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release: () => act(() => Promise.resolve(release())) };
}

beforeEach(() => {
  server = webhookServer([]);
  calls = [];
  state.openedChats = [];
  readsRight = false;
  state.settles = true;
  state.thread = {};
  state.listedThreads = {};
  state.computers = {};
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  chatStore.setState({ runStatus: "idle", activeTurn: null });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  closeBotSettings();
  useWebhookPressStore.setState({ presses: {}, toCopy: {} });
  vi.useRealTimers();
});

export const ADD_WRITE = {
  ...BOT,
  bindingId: ALERTS_ID,
  name: ALERTS.name,
  instruction: ALERTS.instruction,
  receiverChatId: null,
};
export const TOLD = {
  epicId: BOT.taskId,
  chatId: BOT.botChatId,
  blockId: "block-0",
};
