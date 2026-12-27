import "./environment-mcp-servers-test-support";
import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { LINEAR_ADMIN_NEEDED } from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { drawnFromNow } from "@/hooks/environment/__tests__/drawn-from-now";
import {
  openConnectors,
  pressHeld,
  rowSnapshot,
} from "./connector-switch-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  choose,
  connectorNamed,
  standingOf,
} from "./connector-list-test-support";
import { hostMcpServer } from "./mcp-skills-test-support";
import {
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
} from "./environment-connectors-support";
import { json } from "./environment-connectors-github-test-support";
import {
  CUSTOM_NAME,
  SERVICES_READ,
  catalogueEntryById,
  holdNext,
  mountEnvPage,
  serverDeclaration,
  settled,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  buttonIn,
  connectedEvents,
  connectedToolsService,
  moreOf,
  pastedTokenServer,
} from "./environment-connectors-plain-row-fixtures";
import { linearReported } from "./environment-connectors-linear-support";

const ITEMS_PATH = "/api/v3/environments/env-a/items/mcp_server";
const SERVERS_READ = `GET ${MCP_SERVERS_PATH}`;
const CUSTOM_URL = "https://tools.example.com/mcp";

function mountFencedSwitchedOff(options: {
  readonly id: string;
  /** What it reports beside its connected tools, or instead of them. */
  readonly service: Partial<EnvironmentConnectorSummary>;
}) {
  const entry = catalogueEntryById(options.id);
  let enabled = false;
  const makeServer = (): EnvironmentMcpServerDeclaration =>
    serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      options.id,
      entry.url,
      enabled
        ? { key: options.id, revision: 1, toolToggles: {}, offFor: [] }
        : null,
    );
  const harness = mountEnvPage({
    servers: () => [makeServer()],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [pastedTokenServer(makeServer())] }),
    services: () => ({
      connectors: [
        {
          ...connectedToolsService(options.id, SELECTED_TOOLS_SERVER_ID),
          ...options.service,
        },
      ],
    }),
  });
  harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, () => {
    enabled = true;
    return json(200, { item: null, replayed: false, revision: 1 });
  });
  return { harness, name: entry.name };
}

function mountTeamsWithAddLink() {
  let enabled = false;
  const makeServer = (): EnvironmentMcpServerDeclaration =>
    serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "teams",
      "https://teams.example.com/mcp",
      enabled
        ? { key: "teams", revision: 1, toolToggles: {}, offFor: [] }
        : null,
    );
  const ev = connectedEvents("teams");
  const harness = mountEnvPage({
    servers: () => [makeServer()],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [pastedTokenServer(makeServer())] }),
    services: () => ({
      connectors: [
        {
          catalogueId: "teams",
          tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
          events: ev.events,
          actionSnapshot: {
            tools: connectedToolsService("teams", SELECTED_TOOLS_SERVER_ID)
              .actionSnapshot.tools,
            install: ev.actionSnapshot.install,
          },
          teamsAddUrl:
            "https://teams.microsoft.com/l/app/7c9e6679?tenantId=vendor-account-1",
        },
      ],
    }),
  });
  harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, () => {
    enabled = true;
    return json(200, { item: null, replayed: false, revision: 1 });
  });
  return harness;
}

function mountCustomWithTools(signedOutOAuth: boolean) {
  let enabled = true;
  const makeServer = (): EnvironmentMcpServerDeclaration =>
    serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      CUSTOM_NAME,
      CUSTOM_URL,
      enabled
        ? { key: CUSTOM_NAME, revision: 1, toolToggles: {}, offFor: [] }
        : null,
    );
  const harness = mountEnvPage({
    servers: () => [makeServer()],
    hostServers: [hostMcpServer(CUSTOM_NAME, ["list_issues", "create_issue"])],
    revision: () => "1",
    mcpServers: () => ({
      servers: [
        signedOutOAuth
          ? startedOAuthAuthnServer(makeServer())
          : pastedTokenServer(makeServer()),
      ],
    }),
    services: () => ({ connectors: [] }),
  });
  harness.cloudResponses.set(
    `PATCH ${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`,
    () =>
      json(200, {
        server: signedOutOAuth
          ? startedOAuthAuthnServer(makeServer())
          : pastedTokenServer(makeServer()),
      }),
  );
  harness.cloudResponses.set(`DELETE ${ITEMS_PATH}`, () => {
    enabled = false;
    return { status: 204, text: "" };
  });
  return harness;
}

describe("connector switch guards, ordering, and sibling controls", () => {
  it.each([
    { first: "services", firstRoute: SERVICES_READ, secondRoute: SERVERS_READ },
    { first: "servers", firstRoute: SERVERS_READ, secondRoute: SERVICES_READ },
  ])(
    "holds a fenced service until both rereads settle when $first answers first",
    async ({ firstRoute, secondRoute }) => {
      const { harness, name } = mountFencedSwitchedOff({
        id: "square",
        service: {},
      });
      await openConnectors(harness, () => buttonIn(name, `Turn on ${name}`));

      const drawn = drawnFromNow(() => rowSnapshot(name));
      const write = holdNext(harness, `PUT ${ITEMS_PATH}`);
      choose(connectorNamed(name), `Turn on ${name}`);
      await write.asked();
      expect(rowSnapshot(name)).toBe("Connected|no-btn|held/spin");

      const first = holdNext(harness, firstRoute);
      const second = holdNext(harness, secondRoute);
      write.release(null);
      await first.asked();
      await second.asked();

      // Releasing only the first read must keep the row held until the second answers.
      first.release(null);
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));
      expect(rowSnapshot(name)).toBe("Connected|no-btn|held/spin");

      second.release(null);
      await waitFor(() =>
        expect(rowSnapshot(name)).toBe("Connected|no-btn|free/idle"),
      );
      await settled(harness);
      expect(drawn).toEqual([
        "Off|btn-enabled|free/idle",
        "Connected|no-btn|held/spin",
        "Connected|no-btn|free/idle",
      ]);
    },
  );

  it("stays held when a revision refresh cancels and replaces the list reread mid-flight", async () => {
    const harness = mountCustomWithTools(false);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));

    const drawn = drawnFromNow(() => rowSnapshot(CUSTOM_NAME));
    const write = await pressHeld(
      harness,
      `DELETE ${ITEMS_PATH}`,
      CUSTOM_NAME,
      "Turn off",
    );

    const firstRead = holdNext(harness, SERVERS_READ);
    write.release(null);
    await firstRead.asked();

    // Simulate useRereadOnRevision: cancelQueries().then(() => invalidateQueries()).
    const replacement = holdNext(harness, SERVERS_READ);
    await act(async () => {
      await harness.queryClient.cancelQueries({
        predicate: (q) =>
          q.queryKey.includes("environment.configuration.mcpServers.list"),
      });
      void harness.queryClient.invalidateQueries({
        predicate: (q) =>
          q.queryKey.includes("environment.configuration.mcpServers.list"),
      });
    });
    await replacement.asked();
    firstRead.release(null);

    // Must remain held until the replacement GET answers.
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));
    expect(rowSnapshot(CUSTOM_NAME)).toBe(
      "Off · tools.example.com|btn-disabled|held/spin",
    );

    replacement.release(null);
    await waitFor(() =>
      expect(rowSnapshot(CUSTOM_NAME)).toBe(
        "Off · tools.example.com|btn-enabled|free/idle",
      ),
    );
    await settled(harness);
    expect(drawn).toEqual([
      "tools.example.com|no-btn|free/idle",
      "Off · tools.example.com|btn-disabled|held/spin",
      "Off · tools.example.com|btn-enabled|free/idle",
    ]);
  });

  it("keeps a signed-out OAuth server on signed-out during Turn off and disables Connect until settled", async () => {
    const harness = mountCustomWithTools(true);
    await openConnectors(harness, () => buttonIn(CUSTOM_NAME, "Connect"));

    const beforeStatus = standingOf(connectorNamed(CUSTOM_NAME));
    expect(beforeStatus).toContain("Not logged in");

    const write = await pressHeld(
      harness,
      `DELETE ${ITEMS_PATH}`,
      CUSTOM_NAME,
      "Turn off",
    );

    // Must stay signed-out (never flip to "Off"), and Connect must be disabled while switching.
    expect(standingOf(connectorNamed(CUSTOM_NAME))).toBe(beforeStatus);
    expect(buttonIn(CUSTOM_NAME, "Connect")).toHaveProperty("disabled", true);

    write.release(null);
    await waitFor(() =>
      expect(buttonIn(CUSTOM_NAME, "Connect")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(standingOf(connectorNamed(CUSTOM_NAME))).toBe(beforeStatus);
    await settled(harness);
  });

  it("disables Reconnect on a switched-off service with disconnected events while Turn on is in flight", async () => {
    const { harness, name } = mountFencedSwitchedOff({
      id: "linear",
      service: { events: { status: "disconnected", installs: [] } },
    });
    await openConnectors(harness, () => buttonIn(name, `Turn on ${name}`));

    const write = await pressHeld(
      harness,
      `PUT ${ITEMS_PATH}`,
      name,
      `Turn on ${name}`,
    );

    // Standing flips to unfinished, mounting Reconnect disabled while switching.
    const reconnect = buttonIn(name, "Reconnect");
    expect(reconnect).toHaveProperty("disabled", true);
    expect(moreOf(name).getAttribute("aria-disabled")).toBe("true");

    write.release(null);
    await waitFor(() =>
      expect(buttonIn(name, "Reconnect")).toHaveProperty("disabled", false),
    );
    await settled(harness);
  });

  it("disables what Linear's row offers for its admin while Turn on is in flight", async () => {
    const { harness, name } = mountFencedSwitchedOff({
      id: "linear",
      service: linearReported("env-a", LINEAR_ADMIN_NEEDED, true),
    });
    await openConnectors(harness, () => buttonIn(name, `Turn on ${name}`));

    const write = await pressHeld(
      harness,
      `PUT ${ITEMS_PATH}`,
      name,
      `Turn on ${name}`,
    );

    const offered = ["Copy link for an admin", "Cancel"];
    for (const label of offered)
      expect(buttonIn(name, label)).toHaveProperty("disabled", true);

    write.release(null);
    await waitFor(() => {
      for (const label of offered)
        expect(buttonIn(name, label)).toHaveProperty("disabled", false);
    });
    await settled(harness);
  });

  it("disables Add to a team while Turn on is in flight", async () => {
    const harness = mountTeamsWithAddLink();
    await openConnectors(harness, () => buttonIn("teams", "Turn on teams"));

    const write = await pressHeld(
      harness,
      `PUT ${ITEMS_PATH}`,
      "teams",
      "Turn on teams",
    );

    expect(buttonIn("teams", "Add to a team")).toHaveProperty("disabled", true);

    write.release(null);
    await waitFor(() =>
      expect(buttonIn("teams", "Add to a team")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await settled(harness);
  });

  it("disables open ConnectorToolsPanel edits while Turn off is in flight", async () => {
    const harness = mountCustomWithTools(false);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));

    choose(connectorNamed(CUSTOM_NAME), "Tools");
    const toolSwitch = await screen.findByRole("switch", {
      name: `${CUSTOM_NAME} list_issues`,
    });
    expect(toolSwitch).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();

    const write = await pressHeld(
      harness,
      `DELETE ${ITEMS_PATH}`,
      CUSTOM_NAME,
      "Turn off",
    );

    // Tool switch is disabled and Save changes is hidden while Turn off is in flight.
    expect(
      screen.getByRole("switch", { name: `${CUSTOM_NAME} list_issues` }),
    ).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();

    write.release(null);
    await waitFor(() =>
      expect(
        screen.getByText("Enable this server to discover tools."),
      ).toBeTruthy(),
    );
    await settled(harness);
  });

  it("releases the switch cleanly when sign-in ends mid-flight", async () => {
    const harness = mountCustomWithTools(false);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));

    const write = await pressHeld(
      harness,
      `DELETE ${ITEMS_PATH}`,
      CUSTOM_NAME,
      "Turn off",
    );
    expect(rowSnapshot(CUSTOM_NAME)).toBe(
      "Off · tools.example.com|btn-disabled|held/spin",
    );

    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
    write.release(null);
    await settled(harness);
    expect(screen.queryByRole("listitem")).toBeNull();
  });
});
