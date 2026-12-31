import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, vi, type Mock } from "vitest";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import type { WaitingBot } from "@traycer/protocol/environment/connector-chat-services";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { SLACK_SERVICE } from "@/components/epic-canvas/__tests__/chat-service-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  directHistoryGrant,
  taskContextsAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  CONNECTOR_SERVICES_PATH,
  MCP_SERVERS_PATH,
} from "./environment-connectors-support";
import {
  LINEAR_ON,
  QUIET,
  SLACK_READ,
  slackOn,
} from "./environment-connectors-slack-support";
import {
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  connectedOAuthAuthnServer,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  waitForConnectorList,
} from "./connector-list-test-support";
import { negotiateMethods } from "./mcp-skills-test-support";
import {
  TEAM_TEST_VIEWER,
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";

/**
 * The Connectors page over Slack and Linear, with the bot routes behind a
 * stand-in and a task that can be opened beside it. A suite that uses it mocks
 * `@/lib/tab-navigation` itself.
 */

export const OPEN_TASK = "open-task";
/** The row's own button. */
export const ADD = "Add a bot";

export function usageBot(
  botChatId: string,
  title: string,
  taskId: string,
): ConnectorUsageBot {
  return { taskId, botOwnerKey: TEAM_TEST_VIEWER, botChatId, title };
}

export const REVIEWER = usageBot("chat-reviewer", "Reviewer", "task-a");
export const TRIAGE = usageBot("chat-triage", "Triage", "task-b");
export const HELPER = usageBot("chat-helper", "Helper", "task-unnamed");
const TASK_NAMES: Readonly<Record<string, string>> = {
  "task-a": "Release",
  "task-b": "Support queue",
};

/** A bot that waits for Slack's admins to let it in, the viewer's to end. */
export function waitingBot(
  taskId: string,
  botChatId: string,
  title: string,
  waitsFor: WaitingBot["for"],
): WaitingBot {
  return {
    taskId,
    botOwnerKey: TEAM_TEST_VIEWER,
    botChatId,
    provider: "slack",
    title,
    for: waitsFor,
    canEdit: true,
  };
}

/** A bot of the open task, the viewer's own on this environment's computer. */
export function openTaskBot(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title,
    chatKind: "bot",
    userId: TEAM_TEST_VIEWER,
    ...overrides,
  });
}

/** Opens a task holding `chats` in the active tab. */
export function openTask(
  /** Null for a task the person may only view. */
  role: "editor" | null,
  chats: ReadonlyArray<ChatProjection>,
): void {
  const handle = warmTask(OPEN_TASK, chats);
  act(() => {
    handle.store.setState((state) => ({
      permissionRole: role,
      epic: { ...state.epic, title: "Launch" },
    }));
    const canvas = useEpicCanvasStore.getState();
    canvas.setActiveTab(canvas.openEpicTabInBackground(OPEN_TASK, undefined));
  });
}

interface Write {
  readonly botChatId: string;
  readonly provider: string;
  readonly action: string;
}

/** The connector routes of the app's own server, behind its client. */
export class SlackServer implements BotConnectorSettingsClient {
  /** The bots in Slack. Null: the read can't name them all. */
  slackBots: readonly ConnectorUsageBot[] | null = [];
  linearBots: readonly ConnectorUsageBot[] = [];
  /**
   * The environment's bots that wait. Null: a server without the answer.
   * "unread": the read fails.
   */
  waiting: readonly WaitingBot[] | null | "unread" = [];
  usageUnavailable = false;
  replaced = new Set<string>();
  removed: string[] = [];
  refuseWrites = false;
  /** chat-services.update refuses these bots before waiting on held. */
  refusedAtOnce: readonly string[] = [];
  writes: Write[] = [];
  held: Promise<void> | null = null;
  private readonly signInValue: BotConnectorSignIn = {
    identity: TEAM_TEST_VIEWER,
    session: 1,
    credential: 1,
  };

  signIn(): BotConnectorSignIn {
    return this.signInValue;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  private async disconnect(
    request: Extract<
      BotConnectorSettingsRequest,
      { op: "slack-app.disconnect" }
    >,
  ): Promise<BotConnectorSettingsResult> {
    this.removed.push(request.write.installKey);
    const id = request.write.botChatId;
    if (id === TRIAGE.botChatId) await this.held;
    if (this.refusedAtOnce.includes(id)) return { kind: "not_found" };
    this.slackBots =
      this.slackBots?.filter((bot) => bot.botChatId !== id) ?? null;
    return {
      kind: "ok",
      answer: { op: request.op, slackApp: { state: "none", refusal: null } },
    };
  }
  async send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op === "usage.list" && request.part === "github")
      return emptyConnectorUsage(request.environmentId);
    if (request.op === "usage.list" && this.usageUnavailable)
      return { kind: "unavailable" };
    if (request.op === "usage.list")
      return { kind: "ok", answer: { op: "usage.list", usage: this.usage() } };
    if (request.op === "chat-services.waiting")
      return this.waiting === "unread"
        ? { kind: "not_found" }
        : { kind: "ok", answer: { op: request.op, bots: this.waiting } };
    if (request.op === "chat-services.list")
      return {
        kind: "ok",
        answer: { op: request.op, services: [SLACK_SERVICE] },
      };
    if (request.op === "slack-app.get")
      return {
        kind: "ok",
        answer: {
          op: request.op,
          slackApp: {
            state: "connected",
            name: "Slack bot",
            installKey:
              request.bot.botChatId +
              (this.replaced.has(request.bot.botChatId) ? "-new" : "-install"),
            openUrl: "https://slack.com",
          },
        },
      };
    if (request.op === "slack-app.disconnect") return this.disconnect(request);
    if (request.op !== "chat-services.update") return { kind: "not_found" };
    const { botChatId, provider, action } = request.write;
    this.writes.push({ botChatId, provider, action });
    if (this.refusedAtOnce.includes(botChatId)) return { kind: "not_found" };
    await this.held;
    if (this.refuseWrites) return { kind: "not_found" };
    return {
      kind: "ok",
      answer: {
        op: "chat-services.update",
        service: SLACK_SERVICE,
        openUrl: null,
      },
    };
  }

  private usage(): ConnectorUsageResponse {
    const row = (
      provider: "slack" | "linear",
      installKey: string,
      bots: readonly ConnectorUsageBot[] | null,
    ): ConnectorUsageResponse["installs"][number] => {
      const install = {
        provider,
        installKey,
        ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
      };
      return bots === null
        ? { ...install, complete: false, total: null, bots: [] }
        : { ...install, complete: true, total: bots.length, bots: [...bots] };
    };
    const linear = LINEAR_ON.events;
    if (linear === null || !("installs" in linear))
      throw new Error("Linear has no install");
    return {
      environmentId: "env-a",
      installs: [
        row("slack", SLACK_INSTALL_KEY, this.slackBots),
        row("linear", linear.installs[0].id, this.linearBots),
      ],
    };
  }
}

export interface Setup {
  readonly slack: EnvironmentConnectorSummary;
  readonly read: SlackServiceResponse;
  readonly role: "editor" | "viewer";
  /** The connected server that holds Slack's tools, when it has any. */
  readonly tools: EnvironmentMcpServerDeclaration | null;
}

export const CONNECTED: Setup = {
  slack: slackOn(),
  read: QUIET,
  role: "editor",
  tools: null,
};

interface Mounted {
  readonly harness: TeamPageHarness;
  readonly closeSettings: Mock<() => void>;
}

export async function mountPage(
  server: SlackServer,
  setup: Setup,
): Promise<Mounted> {
  negotiateMethods({
    ...ALL_METHODS,
    "epic.getTaskContexts": { major: 1, minor: 4 },
  });
  const closeSettings = vi.fn<() => void>();
  setSystemTabModalApi({
    active: { kind: "settings", section: null },
    openSettings: () => undefined,
    openHistory: () => undefined,
    close: closeSettings,
    setSection: () => undefined,
    isOverlayActive: () => true,
  });
  const harness = mountSignedInTeamPage(poolSource(setup.role), {
    ...handlers({
      servers: () => (setup.tools === null ? [] : [setup.tools]),
      hostServers: [],
    }),
    "epic.getTaskContexts": ({ taskIds }) =>
      taskContextsAt14(
        taskIds,
        taskIds.map((taskId) =>
          taskId in TASK_NAMES
            ? {
                kind: "cloud-found",
                taskId,
                title: TASK_NAMES[taskId],
                grant: directHistoryGrant("owner", TEAM_TEST_VIEWER),
                recentAt: 10,
                pinned: false,
              }
            : { kind: "confirmed-absent", taskId },
        ),
      ),
  });
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({ connectors: [setup.slack, LINEAR_ON] }),
  }));
  if (setup.tools !== null) {
    const servers = [connectedOAuthAuthnServer(setup.tools)];
    harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({ servers }),
    }));
  }
  harness.cloudResponses.set(SLACK_READ, () => ({
    status: 200,
    text: JSON.stringify(setup.read),
  }));
  render(
    <BotConnectorSettingsClientContext value={server}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
  );
  await waitForConnectorList();
  expect(connectorNamed("Linear")).toBeTruthy();
  await settled(harness);
  return { harness, closeSettings };
}

export function slack(): HTMLElement {
  return connectorNamed("Slack");
}

/** A row's whole line. */
export function lineOf(row: HTMLElement): string {
  return (
    row.querySelector("[data-connector-status]")?.parentElement?.textContent ??
    ""
  );
}

export async function slackSays(line: string): Promise<void> {
  await waitFor(() => expect(lineOf(slack())).toBe(line));
}

export function button(row: HTMLElement, name: string): HTMLElement | null {
  return within(row).queryByRole("button", { name });
}

export function itemNames(): string[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

/** The bots that "Add a bot" lists from the row. */
export async function openPick(): Promise<string[]> {
  await userEvent.click(
    await within(slack()).findByRole("button", { name: ADD }),
  );
  return itemNames();
}

/** Undoes what `mountPage` and `openTask` leave behind. */
export function leavePage(): void {
  setSystemTabModalApi(null);
  act(() => {
    closeBotSettings();
    useBotSettingsDialogStore.setState({ pendingUsage: null });
    useEpicCanvasStore.getState().closeTabsForEpics([OPEN_TASK]);
  });
  coolAllEpics();
}
