import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
// Draws the Connectors page with a bot window over it.
import { BOT, readList, taskHandle } from "./bot-over-settings-test-support";
import { type ReactNode } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  createServer,
  DISABLED_SLACK,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  CONNECTOR_SERVICES_PATH,
  SELECTED_TOOLS_SERVER_ID,
} from "./environment-connectors-support";
import {
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  mountSettings,
  sentryServiceRow,
  slackServiceRow,
} from "./environment-connectors-plain-row-support";
import { connectorNamed } from "./connector-list-test-support";
import { TEAM_TEST_VIEWER } from "./team-configuration-test-support";
import { json } from "./environment-connectors-github-test-support";
import { BotOverSettings } from "../bot-over-settings";
import { SettingsOpenContext } from "./settings-presence-stand-in";

const SIGN_IN: BotConnectorSignIn = {
  identity: TEAM_TEST_VIEWER,
  session: 1,
  credential: 1,
};

/** Answers the usage read with Sentry's one bot, and everything else as the bot's own server does. */
class SentryBotClient implements BotConnectorSettingsClient {
  private readonly server: Server;
  /** Whether the bot is still among those using Sentry. */
  listed = true;

  constructor(server: Server) {
    this.server = server;
  }

  signIn(): BotConnectorSignIn {
    return SIGN_IN;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  send(
    request: BotConnectorSettingsRequest,
    origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op !== "usage.list")
      return this.server.client.send(request, origin);
    if (request.part === "github")
      return emptyConnectorUsage(request.environmentId);
    const usage: ConnectorUsageResponse = {
      environmentId: "env-a",
      installs: [
        {
          provider: "sentry",
          installKey: SLACK_INSTALL_KEY,
          ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
          complete: true,
          total: this.listed ? 1 : 0,
          bots: this.listed
            ? [
                {
                  taskId: BOT.taskId,
                  botOwnerKey: BOT.botOwnerKey,
                  botChatId: BOT.botChatId,
                  title: BOT.title,
                },
              ]
            : [],
        },
      ],
    };
    return Promise.resolve({ kind: "ok", answer: { op: "usage.list", usage } });
  }
}

interface Visit {
  readonly onReturn: (connected: boolean) => void;
}

export interface PageState {
  readonly settings: boolean;
  readonly visit: Visit | null;
  readonly taskTab: boolean;
}

export const DEFAULT_PAGE_STATE: PageState = {
  settings: true,
  visit: null,
  taskTab: false,
};

/** Settings' Connectors page with Slack and Sentry connected, and one bot using Sentry. */
export async function mountBotPage(initial: PageState) {
  const mounted = await mountSettings({});
  const { harness } = mounted;
  harness.queryClient.setDefaultOptions({
    queries: {
      ...harness.queryClient.getDefaultOptions().queries,
      retryDelay: 0,
    },
  });
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
    json(200, {
      connectors: [
        slackServiceRow(SELECTED_TOOLS_SERVER_ID, true),
        sentryServiceRow({
          status: "connected",
          statusReason: null,
          approval: null,
          tools: null,
        }),
      ],
    }),
  );
  const client = new SentryBotClient(
    createServer({ channels: [DISABLED_SLACK], bindings: [], descriptors: [] }),
  );
  let current = initial;
  const page = (state: PageState): ReactNode => (
    <BotConnectorSettingsClientContext value={client}>
      {state.settings ? <EnvironmentMcpServersPage /> : null}
      <SettingsOpenContext value={state.settings}>
        <BotOverSettings />
      </SettingsOpenContext>
      {state.visit === null ? null : (
        <EnvironmentMcpServersPage
          visit={{
            catalogueId: "slack",
            environmentId: "env-a",
            claimStart: () => false,
            onReturn: state.visit.onReturn,
          }}
        />
      )}
      {state.taskTab ? (
        <EpicSessionContext.Provider value={taskHandle()}>
          <EpicViewTabContext.Provider value="task-tab">
            <BotSettingsDialogMount epicId={BOT.taskId} />
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      ) : null}
    </BotConnectorSettingsClientContext>
  );
  const view = render(page(current), { wrapper: harness.Wrapper });
  const update = (patch: Partial<PageState>): void => {
    current = { ...current, ...patch };
    view.rerender(page(current));
  };
  return {
    ...mounted,
    client,
    showSettings: (settings: boolean) => update({ settings }),
    visit: (next: Visit | null) => update({ visit: next }),
  };
}

/** Presses Sentry's "1 bot" and then its Edit button, and gives the task its list. */
export async function editSentryBot(user: UserEvent) {
  const row = await waitFor(() => connectorNamed("Sentry"));
  await user.click(await within(row).findByRole("button", { name: "1 bot" }));
  const edit = await within(row).findByRole("button", {
    name: `Edit ${BOT.title}`,
  });
  await user.click(edit);
  readList(true);
  const dialog = await screen.findByRole("dialog");
  return { edit, dialog };
}

/** The Name field, changed from what the bot has. */
export async function typeName(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLInputElement> {
  await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
  const name = within(dialog).getByRole("textbox", { name: "Name" });
  if (!(name instanceof HTMLInputElement)) throw new Error("Name");
  fireEvent.change(name, { target: { value: "Triage Bot two" } });
  return name;
}

/** Sentry's row, found by its marker: the window over it hides it from roles. */
export function sentryRow(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-connector="sentry"]');
}

/** The control a row hands focus to: its first one that can take it. */
function firstControl(row: HTMLElement): Element | null {
  return row.querySelector("button:not(:disabled), input:not(:disabled)");
}

export function expectFocusOnRow(row: HTMLElement): void {
  expect(document.activeElement).toBe(firstControl(row));
  expect(document.activeElement).not.toBe(document.body);
}
