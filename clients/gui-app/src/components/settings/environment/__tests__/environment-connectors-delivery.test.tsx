import "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it } from "vitest";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { HostConnectorsSegment } from "@/components/settings/hosts/tabs/providers/host-connectors-segment";
import { EnvironmentMcpServersPage } from "../environment-mcp-servers";
import { useConnectorSearchEntries } from "../use-connector-search-entries";
import {
  connectorNamed,
  isTile,
  listedConnectors,
  waitForConnectorList,
} from "./connector-list-test-support";
import {
  mountConnectorReturns,
  wireRefusal,
} from "./connector-return-runtime-test-support";
import {
  connectedOAuthAuthnServer,
  defaultSlackStartEntry,
  mountEnvPage,
  press,
  serverDeclaration,
  settled,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import { pastedTokenServer } from "./environment-connectors-plain-row-fixtures";
import {
  usageBot,
  SlackServer,
} from "./environment-connectors-slack-page-support";
import { MCP_SERVERS_PATH } from "./environment-connectors-support";

const slack = {
  ...defaultSlackStartEntry(),
  item: { key: "slack", revision: 1, toolToggles: {}, offFor: [] },
};

it("drops an old server failure while keeping the Slack bots and the snapshot for the next connection", async () => {
  let omitted = false;
  let connected = true;
  const service = () => ({
    ...slackServiceRow(slack.serverId, connected),
    tools: null,
  });
  const harness = mountEnvPage({
    servers: () => [slack],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: [
        {
          ...startedOAuthAuthnServer(slack),
          ...(omitted && { omittedFromComputers: true }),
        },
      ],
    }),
    services: () => ({ connectors: [service()] }),
  });
  const { wire } = await mountConnectorReturns(harness, {
    prepare: () =>
      omitted ? null : wireRefusal(409, "revision_conflict", null),
  });
  const bots = new SlackServer();
  bots.slackBots = Array.from({ length: 5 }, (_, index) =>
    usageBot(`bot-${index}`, `Agent ${index}`, "task-a"),
  );
  render(
    <BotConnectorSettingsClientContext value={bots}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
  );
  await waitForConnectorList();
  const connect = await screen.findByRole("button", { name: "Connect" });
  fireEvent.click(connect);
  await screen.findByText("Couldn't connect Slack.");
  omitted = true;
  await act(() => harness.queryClient.invalidateQueries());
  await settled(harness);
  expect(listedConnectors().rows).toEqual(["Slack"]);
  expect(screen.getByRole("tab", { name: "Your connectors 1" })).toBeTruthy();
  await within(connectorNamed("Slack")).findByRole("button", {
    name: "5 bots",
  });
  expect(screen.queryByText("Couldn't connect Slack.")).toBeNull();

  connected = false;
  bots.slackBots = [];
  await act(() => harness.queryClient.invalidateQueries());
  await waitFor(() => expect(isTile(connectorNamed("Slack"))).toBe(true));
  await press("Slack", "Connect");
  await waitFor(() =>
    expect(wire.prepares().at(-1)).toMatchObject({
      provider: "slack",
      body: {
        purpose: "install",
        selection: {
          catalogueId: "slack",
          part: "events",
          serverId: null,
          actionSnapshot: service().actionSnapshot,
        },
      },
    }),
  );
});

it("keeps a saved token with old sign-in data beside the disconnected Slack tile", async () => {
  const token = serverDeclaration(
    "21111111-1111-4111-8111-111111111111",
    "Work chat",
    slack.url ?? "",
    { ...slack.item, key: "work-chat" },
  );
  const harness = mountEnvPage({
    servers: () => [slack, token],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: [
        { ...startedOAuthAuthnServer(slack), omittedFromComputers: true },
        { ...connectedOAuthAuthnServer(token), status: "DISCONNECTED" },
      ],
    }),
    services: () => ({
      connectors: [{ ...slackServiceRow(slack.serverId, false), tools: null }],
    }),
  });
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
  await waitForConnectorList();
  expect(listedConnectors().rows).toEqual(["Work chat"]);
  expect(isTile(connectorNamed("Slack"))).toBe(true);
});

it("keeps direct credentials in Settings search and the computer's list", async () => {
  const token = serverDeclaration(
    "21111111-1111-4111-8111-111111111111",
    "Work chat",
    slack.url ?? "",
    slack.item,
  );
  const headers = serverDeclaration(
    "31111111-1111-4111-8111-111111111111",
    "Other chat",
    slack.url ?? "",
    slack.item,
  );
  const withHeaders = startedOAuthAuthnServer(headers);
  const harness = mountEnvPage({
    servers: () => [slack, token, headers],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: [
        {
          ...startedOAuthAuthnServer(slack),
          name: "Old chat",
          omittedFromComputers: true,
        },
        pastedTokenServer(token),
        {
          ...withHeaders,
          credentials: {
            ...withHeaders.credentials,
            customHeaders: { present: true, secretId: null },
          },
        },
      ],
    }),
    services: () => ({
      connectors: [{ ...slackServiceRow(slack.serverId, true), tools: null }],
    }),
  });
  const { result } = renderHook(
    () => useConnectorSearchEntries({ kind: "team", environmentId: "env-a" }),
    { wrapper: harness.Wrapper },
  );
  await waitFor(() =>
    expect(
      result.current
        ?.map(({ label }) => label)
        .filter((name) => name.endsWith("chat")),
    ).toEqual(["Work chat", "Other chat"]),
  );
  render(
    <HostConnectorsSegment
      environmentId="env-a"
      hostId="host-a"
      hostDisplayName="Computer"
      environmentName="Acme"
      providerId="claude-code"
      canEdit
      focusKey={null}
      overridesReady
      envItems={[]}
      overrides={[]}
      antigravityContext={null}
      antigravitySelection={null}
    />,
    { wrapper: harness.Wrapper },
  );
  const segment = within(screen.getByTestId("host-connectors-segment"));
  await segment.findByText("Work chat");
  expect(segment.getByText("Other chat")).toBeTruthy();
  expect(segment.queryByText("Old chat")).toBeNull();
  const reads = harness.cloudRequests
    .map(({ url }) => new URL(url))
    .filter(({ pathname }) => pathname === MCP_SERVERS_PATH);
  expect(reads.map(({ search }) => search)).toEqual([
    "?include=delivery",
    "?include=delivery",
  ]);
});
