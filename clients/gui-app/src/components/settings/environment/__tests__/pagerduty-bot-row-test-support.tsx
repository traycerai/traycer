import { placeFixtureChat } from "@/__tests__/posted-transcript-jump";
import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import { setupConnectorUser } from "@/__tests__/connector-user";
import "../../../../../__tests__/test-browser-apis";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";

import { afterEach, vi, type Mock } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { PagerDutyTestReport } from "@traycer-clients/shared/environment/pagerduty-test";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  ConnectorBindingDetails,
  ConnectorReceivedEvent,
  ConnectorScopeCounts,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  CONNECTOR_ACCESS_ENDED,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";

import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { closeBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { formatMessageTime } from "@/lib/relative-time";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-tab-transcript-jump-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { connectorNamed } from "./connector-list-test-support";
import { CONNECTOR_SERVICES_PATH } from "./environment-connectors-support";
import {
  EVENTS_INSTALL_KEY,
  connectedEvents,
} from "./environment-connectors-plain-row-fixtures";
import {
  SLACK_OWNERSHIP_GENERATION,
  mountServiceRows,
} from "./environment-connectors-plain-row-support";
import {
  TEAM_TEST_VIEWER,
  resetTeamPageHarness,
} from "./team-configuration-test-support";

const opening = vi.hoisted((): { chat: unknown; readonly drafted: Mock } => ({
  chat: null,
  drafted: vi.fn(),
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  navigateToTabIntent: () => true,
}));
vi.mock("@/components/task-bots/task-panel/when-task-chat-ready", () => ({
  whenTaskChatReady: (
    _taskId: string,
    _chatId: string,
    run: (handle: unknown, chat: unknown) => void,
  ) =>
    run(
      {
        hostId: "host-a",
        store: { getState: () => ({ chatRecordStarters: {} }) },
      },
      opening.chat,
    ),
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskChat: (taskId: string, chatId: string) =>
      placeFixtureChat(taskId, chatId, "host-a"),
    openBotWithDraft: opening.drafted,
  }),
);

export const BOT: ConnectorUsageBot = {
  taskId: "task-a",
  botOwnerKey: "owner-a",
  botChatId: "chat-a",
  title: "Build bot",
};
export const BOT_KEY = {
  taskId: BOT.taskId,
  botOwnerKey: BOT.botOwnerKey,
  botChatId: BOT.botChatId,
};
export const LINE = "All services · Incident triggered · High and low urgency";
export const AT = "2026-01-05T10:00:00.000Z";
export const WEBHOOK = `${CONNECTOR_SERVICES_PATH}/pagerduty/webhook`;

export function listening(bot: Partial<ConnectorUsageBot>): ConnectorUsageBot {
  return {
    ...BOT,
    triggers: [{ bindingId: "binding-a", line: LINE }],
    ...bot,
  };
}

export function clock(at: string): string {
  return formatMessageTime(Date.parse(at), Date.now());
}

function service({
  provider,
  accessEnded,
}: Pick<Cloud, "provider" | "accessEnded">): EnvironmentConnectorSummary {
  const connected = connectedEvents("pagerduty");
  const status = accessEnded ? "disconnected" : "connected";
  return {
    catalogueId: provider,
    tools: null,
    events: {
      status,
      installs: (connected.events?.installs ?? []).map((install) => ({
        ...install,
        ...(accessEnded && { status, statusReason: CONNECTOR_ACCESS_ENDED }),
        provider,
        vendorAccountLabel: "acme",
      })),
    },
    actionSnapshot: connected.actionSnapshot,
  };
}

export interface Cloud {
  readonly provider: "pagerduty" | "sentry";
  /** Whether Sentry is connected as well. */
  readonly sentryToo: boolean;
  readonly role: "editor" | "viewer";
  bots: ConnectorUsageBot[];
  /** By the `before` asked with; the first page is under "". */
  readonly pages: Readonly<
    Record<
      string,
      { readonly received: ConnectorReceivedEvent[]; next: string | null }
    >
  >;
  readonly week: Pick<ConnectorScopeCounts, "byLevel" | "orMore">;
  readonly refuseCreate: boolean;
  /** The trigger is stored, but the create answer is lost. */
  readonly loseCreateAnswer: boolean;
  /** A matching binding made by someone else, with a different id. */
  externalBinding: ConnectorBindingDetails | null;
  /** The triggers that a Resume is refused for. */
  refuseResume: readonly string[];
  readonly accessEnded: boolean;
  readonly computer: ConnectorUsageBot["computer"] | null;
  /** What a read of the bots waits for. */
  held: Promise<void>;
  /** What adding a trigger waits for. */
  readonly addHeld: Promise<void>;
}

const CLOUD: Cloud = {
  provider: "pagerduty",
  sentryToo: false,
  role: "editor",
  bots: [],
  pages: {},
  week: { byLevel: { high: 4, low: 27 } },
  refuseCreate: false,
  loseCreateAnswer: false,
  externalBinding: null,
  refuseResume: [],
  accessEnded: false,
  computer: null,
  held: Promise.resolve(),
  addHeld: Promise.resolve(),
};

function botClient(cloud: Cloud) {
  const requests: BotConnectorSettingsRequest[] = [];
  const signIn = { identity: TEAM_TEST_VIEWER, session: 1, credential: 1 };
  let added: ConnectorBindingDetails | null = null;
  const paused = new Map(
    cloud.bots
      .filter((bot) => bot.paused)
      .flatMap((bot) => bot.triggers ?? [])
      .map(({ bindingId }): [string, ConnectorBindingDetails] => [
        bindingId,
        {
          ...BOT_KEY,
          id: bindingId,
          provider: "pagerduty",
          installKey: EVENTS_INSTALL_KEY,
          scopeKey: "all",
          triggers: [{ kind: "incident.triggered", parameters: {} }],
          createdByUserId: "user-a",
          createdAt: AT,
          updatedAt: AT,
          paused: true,
          origin: "manual",
        },
      ]),
  );
  const ok = (
    answer: Extract<BotConnectorSettingsResult, { kind: "ok" }>["answer"],
  ): Promise<BotConnectorSettingsResult> =>
    Promise.resolve({ kind: "ok", answer });
  const createBinding = async (
    request: Extract<BotConnectorSettingsRequest, { op: "bindings.create" }>,
  ): Promise<BotConnectorSettingsResult> => {
    await cloud.addHeld;
    if (cloud.refuseCreate) return { kind: "forbidden" };
    added = { ...request.binding, paused: false, origin: "manual" };
    cloud.bots = [
      ...cloud.bots,
      {
        ...BOT,
        ...(cloud.computer === null ? {} : { computer: cloud.computer }),
        lastEvent: null,
        triggers: [
          { bindingId: request.binding.id, line: LINE, answers: null },
        ],
      },
    ];
    return cloud.loseCreateAnswer
      ? { kind: "unavailable" }
      : ok({ op: "bindings.create", binding: added });
  };
  const client: BotConnectorSettingsClient = {
    signIn: () => signIn,
    subscribe: () => () => undefined,
    send: async (request) => {
      if (request.op === "usage.list" && request.part === "github")
        return emptyConnectorUsage(request.environmentId);
      requests.push(request);
      switch (request.op) {
        case "usage.list":
          await cloud.held;
          return ok({
            op: "usage.list",
            usage: {
              environmentId: "env-a",
              installs: [
                {
                  provider: cloud.provider,
                  installKey: EVENTS_INSTALL_KEY,
                  ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
                  complete: true,
                  total: cloud.bots.length,
                  bots: cloud.bots,
                },
                ...(cloud.sentryToo
                  ? [
                      {
                        provider: "sentry" as const,
                        installKey: EVENTS_INSTALL_KEY,
                        ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
                        complete: true as const,
                        total: 0,
                        bots: [],
                      },
                    ]
                  : []),
              ],
            },
          });
        case "bots.list":
          return ok({
            op: "bots.list",
            bots: [{ ...BOT, taskTitle: "Checkout" }],
          });
        case "options.list":
          return ok({
            op: "options.list",
            page: {
              options: [
                { key: "service:PCHECK", label: "checkout-api" },
                { key: "service:PPAY", label: "payments" },
              ],
              nextCursor: null,
            },
          });
        case "bindings.create":
          return createBinding(request);
        case "bindings.list":
          return ok({
            op: "bindings.list",
            bindings: [added, cloud.externalBinding, ...paused.values()].filter(
              (binding) => binding !== null,
            ),
            supportsPause: true,
          });
        case "bindings.state": {
          const { bindingId } = request.write;
          const binding = paused.get(bindingId);
          if (cloud.refuseResume.includes(bindingId) || binding === undefined)
            return { kind: "forbidden" };
          paused.delete(bindingId);
          // As the server has it: beside one that runs, no paused one is named.
          cloud.bots = cloud.bots.map(({ paused: _paused, ...bot }) => ({
            ...bot,
            triggers: bot.triggers?.filter(
              (line) => !paused.has(line.bindingId),
            ),
          }));
          return ok({
            op: "bindings.state",
            binding: { ...binding, paused: request.write.paused },
          });
        }
        case "bindings.remove":
          added = null;
          cloud.bots = cloud.bots.filter(({ title }) => title !== BOT.title);
          return ok({ op: "bindings.remove" });
        case "counts.list":
          return ok({
            op: "counts.list",
            counts: [
              { scopeKey: "all", week: null, open: null, ...cloud.week },
            ],
          });
        case "received.list": {
          const page = cloud.pages[request.query.before ?? ""];
          return ok({ op: "received.list", page });
        }
        default:
          return { kind: "not_found" };
      }
    },
  };
  const sent = (op: BotConnectorSettingsRequest["op"]) =>
    requests.filter((request) => request.op === op);
  return { client, sent };
}

/** The Connectors page with one connected service and the bots that use it. */
export async function draw(
  given: Partial<Cloud>,
  webhook: (() => PagerDutyTestReport) | null,
) {
  const cloud: Cloud = { ...CLOUD, ...given };
  const server = botClient(cloud);
  const harness = mountServiceRows(cloud.role, () => [
    service(cloud),
    ...(cloud.sentryToo
      ? [service({ provider: "sentry", accessEnded: false })]
      : []),
  ]);
  if (webhook !== null)
    harness.cloudResponses.set(`GET ${WEBHOOK}`, () => answered(webhook()));
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <harness.Wrapper>
          <BotConnectorSettingsClientContext value={server.client}>
            <EnvironmentMcpServersPage />
          </BotConnectorSettingsClientContext>
        </harness.Wrapper>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(<RouterProvider router={router} />);
  return { cloud, harness, server };
}

export function answered(
  report: PagerDutyTestReport,
): EnvironmentTransportAnswer {
  return { status: 200, text: JSON.stringify(report) };
}

/** Opens the list of a row's bots and returns the one bot's line. */
export async function openBot(connector: string): Promise<HTMLElement> {
  await setupConnectorUser().click(
    await screen.findByRole("button", { name: /^1 bot$/u }),
  );
  const title = await within(connectorNamed(connector)).findByText(BOT.title);
  const item = title.closest("li");
  if (item === null) throw new Error("The bot has no line.");
  return item;
}

/** Opens "Add a bot" and returns the one bot in it. */
export async function botToPick(
  row: "option" | "menuitem",
): Promise<HTMLElement> {
  await setupConnectorUser().click(
    await screen.findByRole("button", { name: "Add a bot" }),
  );
  return screen.findByRole(row, { name: /Build bot/u });
}

afterEach(() => {
  cleanup();
  closeBotSettings();
  resetTeamPageHarness();
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.setState({ profile: null });
  useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
  opening.drafted.mockClear();
  vi.restoreAllMocks();
});

export { opening };
