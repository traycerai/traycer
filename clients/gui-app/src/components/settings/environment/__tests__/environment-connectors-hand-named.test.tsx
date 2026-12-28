import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { authnWritesSince } from "./environment-mcp-servers-test-support";
import { declaredServer } from "./mcp-skills-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  TOOLS_ACTION_SNAPSHOT,
  confirmDisconnect,
} from "./environment-connectors-support";
import { poolSource } from "./team-configuration-test-support";
import {
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  mountEnvPage,
  press,
  settled,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  menuOf,
  offeredBy,
  waitForOffer,
} from "./connector-list-test-support";
import {
  BUILD_BOT,
  RELEASE_BOT,
  usageClient,
} from "./environment-connectors-plain-row-fixtures";

const NAME = "work-linear";
const SECRET_ID = "77777777-7777-4777-8777-777777777777";
const SERVER_PATH = `${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`;
const DISCONNECT_PATH = `${CONNECTOR_SERVICES_PATH}/linear/disconnect`;
const TITLE = "Disconnect work-linear?";
const REACH = "Bots in Acme stop working with work-linear.";
const SECRET_LINE = "Its secret, Linear token, stays on Secrets.";

type BotState = "disconnected" | "awaiting_approval" | "connected";

function linearService(bot: BotState): EnvironmentConnectorSummary {
  const installed = bot !== "disconnected";
  return {
    catalogueId: "linear",
    tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
    events: {
      status: bot,
      installs: installed
        ? [
            {
              id: SLACK_INSTALL_KEY,
              environmentId: "env-a",
              provider: "linear",
              vendorAccountId: "vendor-1",
              vendorAccountLabel: null,
              botAddress: null,
              status: bot,
              statusReason: null,
            },
          ]
        : [],
    },
    actionSnapshot: {
      tools: TOOLS_ACTION_SNAPSHOT.tools,
      install: installed
        ? {
            installKey: SLACK_INSTALL_KEY,
            ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
            credentialRevision: 1,
          }
        : null,
    },
  };
}

/** A server named by hand at Linear's address, its service partly connected. */
function mountHandNamed(signIn: "browser" | "pasted_token", bot: BotState) {
  const declaration = declaredServer({
    serverId: SELECTED_TOOLS_SERVER_ID,
    name: NAME,
    url: catalogueEntryById("linear").url,
    item: { key: NAME, revision: 1, toolToggles: {}, offFor: [] },
    credential:
      signIn === "browser"
        ? { kind: "oauth", secretId: null, secretName: null, owned: false }
        : {
            kind: "secret",
            secretId: SECRET_ID,
            secretName: "Linear token",
            owned: false,
          },
  });
  const started = startedOAuthAuthnServer(declaration);
  const listed =
    signIn === "browser"
      ? connectedOAuthAuthnServer(declaration)
      : {
          ...started,
          status: "CONNECTED",
          authType: "PAT" as const,
          credentials: {
            ...started.credentials,
            pat: { present: true, secretId: SECRET_ID },
          },
        };
  const service = linearService(bot);
  let removed = false;
  const harness = mountEnvPage({
    servers: () => (removed ? [] : [declaration]),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: removed ? [] : [listed] }),
    services: () => ({ connectors: removed ? [] : [service] }),
  });
  harness.cloudResponses.set("GET /api/v3/environments/env-a/secrets", () => ({
    status: 200,
    text: JSON.stringify({
      secrets: [
        { id: SECRET_ID, name: "Linear token", kind: "secret", hosts: [] },
      ],
    }),
  }));
  harness.cloudResponses.set(`POST ${DISCONNECT_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({ status: "disconnected" }),
  }));
  harness.cloudResponses.set(`DELETE ${SERVER_PATH}`, () => {
    removed = true;
    return { status: 200, text: JSON.stringify({ deleted: true }) };
  });
  return { harness, service };
}

/** Every piece of text the open question shows, in order. */
function questionText(): string[] {
  const walker = document.createTreeWalker(
    screen.getByRole("dialog"),
    NodeFilter.SHOW_TEXT,
  );
  const texts: string[] = [];
  while (walker.nextNode() !== null)
    texts.push(walker.currentNode.textContent ?? "");
  return texts;
}

/** What a partly connected server offers: on its row, then in its "⋯". */
const OFFERED = [
  "Reconnect",
  "Edit",
  "Tools",
  "Turn off",
];
const DISCONNECT = "Disconnect for Acme";

const CASES = [
  {
    state: "a browser sign-in and the bot off",
    signIn: "browser",
    bot: "disconnected",
    buttons: [...OFFERED, "Remove", DISCONNECT],
    question: [TITLE, REACH],
    removes: false,
  },
  {
    state: "a pasted token and the bot off",
    signIn: "pasted_token",
    bot: "disconnected",
    buttons: [...OFFERED, DISCONNECT],
    question: [TITLE, REACH, SECRET_LINE],
    removes: true,
  },
  {
    state: "a pasted token and the bot waiting for approval",
    signIn: "pasted_token",
    bot: "awaiting_approval",
    buttons: [...OFFERED, "Remove", DISCONNECT],
    question: [TITLE, REACH, SECRET_LINE],
    removes: false,
  },
] as const;

describe("Disconnect on a partly connected server named by hand", () => {
  it.each(CASES)(
    "asks under the row's name with $state, and sends one request only once answered",
    async ({ signIn, bot, buttons, question, removes }) => {
      const { harness, service } = mountHandNamed(signIn, bot);
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(NAME))).toEqual(buttons),
      );
      await settled(harness);

      await press(NAME, "Disconnect for Acme");
      await waitFor(() =>
        expect(questionText()).toEqual([...question, "Cancel", "Disconnect"]),
      );
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Cancel",
        }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([]);

      await press(NAME, "Disconnect for Acme");
      const confirm = within(screen.getByRole("dialog")).getByRole("button", {
        name: "Disconnect",
      });
      await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
      await holdingNotifications(async () => {
        await act(async () => {
          fireEvent.click(confirm);
          fireEvent.click(confirm);
          await Promise.resolve();
        });
      });
      await settled(harness);

      expect(authnWritesSince(harness, 0)).toEqual([
        removes
          ? {
              method: "DELETE",
              path: SERVER_PATH,
              body: {
                catalogueId: "linear",
                actionSnapshot: service.actionSnapshot,
              },
            }
          : {
              method: "POST",
              path: DISCONNECT_PATH,
              body: { actionSnapshot: service.actionSnapshot },
            },
      ]);
      if (removes)
        await waitFor(() => expect(screen.queryByText(NAME)).toBeNull());
    },
  );

  it("holds Remove while the service's Disconnect is unanswered", async () => {
    const { harness } = mountHandNamed("browser", "disconnected");
    const answer = Promise.withResolvers<void>();
    harness.cloudResponses.set(`POST ${DISCONNECT_PATH}`, async () => {
      await answer.promise;
      return {
        status: 200,
        text: JSON.stringify({ status: "disconnected" }),
      };
    });
    const buttons = [...OFFERED, "Remove", DISCONNECT];
    const menu = (): HTMLElement =>
      within(connectorNamed(NAME)).getByRole("button", {
        name: `More for ${NAME}`,
      });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed(NAME))).toEqual(buttons),
    );
    await settled(harness);

    await press(NAME, "Disconnect for Acme");
    confirmDisconnect();
    await waitFor(() => expect(authnWritesSince(harness, 0)).toHaveLength(1));
    // Remove is in the "⋯", which stays shut until the answer.
    await waitFor(() =>
      expect(menu().getAttribute("aria-disabled")).toBe("true"),
    );
    expect(menuOf(connectorNamed(NAME))).toEqual([]);

    answer.resolve();
    await settled(harness);
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed(NAME))).toEqual(buttons),
    );
  });

  it("asks under its own name, listing its bots and its secret, with its bots connected", async () => {
    const { harness } = mountHandNamed("pasted_token", "connected");
    const usage = usageClient(() => ({
      environmentId: "env-a",
      installs: [
        {
          provider: "linear",
          installKey: SLACK_INSTALL_KEY,
          ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
          complete: true,
          total: 2,
          bots: [BUILD_BOT, RELEASE_BOT],
        },
      ],
    }));
    render(
      <BotConnectorSettingsClientContext value={usage}>
        <EnvironmentMcpServersPage />
      </BotConnectorSettingsClientContext>,
      { wrapper: harness.Wrapper },
    );
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed(NAME))).toContain("Disconnect for Acme"),
    );
    await settled(harness);

    await press(NAME, "Disconnect for Acme");

    const question = within(screen.getByRole("dialog", { name: TITLE }));
    expect(await question.findByText(SECRET_LINE)).toBeTruthy();
    expect(
      question.getByText("2 bots stop working with work-linear."),
    ).toBeTruthy();
    expect(
      question.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual([BUILD_BOT.title, RELEASE_BOT.title]);
    expect(screen.getByRole("dialog").textContent).not.toContain(
      "other agents",
    );
  });

  it("speaks of your bots in Personal", async () => {
    const { harness } = mountHandNamed("browser", "disconnected");
    const source = poolSource("owner");
    if (source.kind !== "pool") throw new Error("poolSource reads the pool");
    render(
      <ConfigurationSourceContext.Provider
        value={{ ...source, configuration: "personal" }}
      >
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );

    await press(NAME, "Disconnect");

    expect(
      within(screen.getByRole("dialog", { name: TITLE })).getByText(
        "Your bots stop working with work-linear.",
      ),
    ).toBeTruthy();
  });
});
