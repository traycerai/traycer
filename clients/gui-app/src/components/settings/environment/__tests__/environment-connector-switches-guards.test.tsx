import {
  authnWritesSince,
  connectorHandOver,
} from "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { toast } from "sonner";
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
import { EnvironmentMcpServersPage } from "../environment-mcp-servers";
import { answersShown } from "@/lib/query/answers-shown";
import { configurationMcpServersKey } from "@/hooks/environment/team/use-mcp-servers";
import {
  controlTeamSignIn,
  TEAM_TEST_VIEWER,
} from "./team-configuration-test-support";
import {
  choose,
  connectorNamed,
  menuOf,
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
  readonly initiallyOn?: boolean;
  /** What it reports beside its connected tools, or instead of them. */
  readonly service: Partial<EnvironmentConnectorSummary>;
}) {
  const entry = catalogueEntryById(options.id);
  const name = options.initiallyOn ? "My Square" : options.id;
  let enabled = options.initiallyOn ?? false;
  const makeServer = (): EnvironmentMcpServerDeclaration =>
    serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      name,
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
  harness.cloudResponses.set(
    `PATCH ${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`,
    () => json(200, { server: pastedTokenServer(makeServer()) }),
  );
  harness.cloudResponses.set(`DELETE ${ITEMS_PATH}`, () => {
    enabled = false;
    return { status: 204, text: "" };
  });
  return { harness, name: options.initiallyOn ? name : entry.name };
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
  harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, () =>
    json(200, { item: null, replayed: false, revision: 2 }),
  );
  harness.cloudResponses.set(`DELETE ${ITEMS_PATH}`, () => {
    enabled = false;
    return { status: 204, text: "" };
  });
  return harness;
}

describe("connector switch guards, ordering, and sibling controls", () => {
  it("keeps a catalogue row connected through an early reread and reopening Settings", async () => {
    const { harness, name } = mountFencedSwitchedOff({
      id: "square",
      service: {},
      initiallyOn: true,
    });
    const page = render(<EnvironmentMcpServersPage />, {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => connectorNamed(name));
    await settled(harness);
    const applied = Promise.withResolvers<void>();
    connectorHandOver.mockReturnValueOnce(applied.promise);
    choose(connectorNamed(name), "Turn off");
    await waitFor(() =>
      expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
    );
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: configurationMcpServersKey("env-a", TEAM_TEST_VIEWER),
      });
    });
    expect(rowSnapshot(name)).toMatch(/^[^|]+\|no-btn\|held\/spin$/u);
    expect(rowSnapshot(name)).not.toContain("Off");
    page.unmount();
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() => connectorNamed(name));
    expect(rowSnapshot(name)).toMatch(/^[^|]+\|no-btn\|held\/spin$/u);
    expect(rowSnapshot(name)).not.toContain("Off");
    applied.resolve();
    await waitFor(() =>
      expect(rowSnapshot(name)).toMatch(/^Off.*\|btn-enabled\|free\/idle$/u),
    );
  });

  it("keeps a removed server busy across a reread and reopening until the computer answers", async () => {
    const harness = mountCustomWithTools(false);
    const page = render(<EnvironmentMcpServersPage />, {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => connectorNamed(CUSTOM_NAME));
    await settled(harness);
    choose(connectorNamed(CUSTOM_NAME), "Remove");
    const remove = await screen.findByRole("button", { name: "Remove server" });
    await waitFor(() => expect(remove).toHaveProperty("disabled", false));
    const route = `DELETE ${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`;
    harness.cloudResponses.set(route, () => json(200, { deleted: true }));
    const deletion = holdNext(harness, route);
    const applied = Promise.withResolvers<void>();
    connectorHandOver.mockReturnValueOnce(applied.promise);
    fireEvent.click(remove);
    await deletion.asked();
    // Remove deletes the item before it deletes the server.
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: configurationMcpServersKey("env-a", TEAM_TEST_VIEWER),
      });
      await answersShown();
    });
    const betweenDeletes = rowSnapshot(CUSTOM_NAME);
    deletion.release(null);
    expect(betweenDeletes).toBe("tools.example.com|no-btn|held/spin");
    await waitFor(() =>
      expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
    );
    harness.cloudResponses.set(SERVERS_READ, () => json(200, { servers: [] }));
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: configurationMcpServersKey("env-a", TEAM_TEST_VIEWER),
      });
      await answersShown();
    });
    expect(rowSnapshot(CUSTOM_NAME)).toContain("held/spin");
    page.unmount();
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() => connectorNamed(CUSTOM_NAME));
    expect(rowSnapshot(CUSTOM_NAME)).toContain("held/spin");
    applied.resolve();
    await waitFor(() => expect(rowSnapshot(CUSTOM_NAME)).toBe("gone"));
  });

  it("keeps the earlier computer read spinning after reopening Tools and losing a second answer", async () => {
    const harness = mountCustomWithTools(false);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));
    choose(connectorNamed(CUSTOM_NAME), "Tools");
    const first = Promise.withResolvers<void>();
    connectorHandOver.mockReturnValueOnce(first.promise);
    fireEvent.click(
      await screen.findByRole("switch", { name: `${CUSTOM_NAME} List issues` }),
    );
    await waitFor(() => expect(connectorHandOver).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: /Tools.*of/u })).toBeNull(),
    );
    choose(connectorNamed(CUSTOM_NAME), "Tools");
    const second = await screen.findByRole("switch", {
      name: `${CUSTOM_NAME} Create issue`,
    });
    const count = screen.getByRole("heading", { name: /Tools.*of/u });
    const spinner = () =>
      count.querySelector('[data-testid="muted-agent-spinner"]');
    expect(spinner()).not.toBeNull();
    harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, () => {
      throw new Error("lost answer");
    });
    const write = holdNext(harness, `PUT ${ITEMS_PATH}`);
    fireEvent.click(second);
    await write.asked();
    expect(second.getAttribute("aria-checked")).toBe("false");
    write.release(null);
    await settled(harness);
    await act(answersShown);
    await waitFor(() =>
      expect(second.getAttribute("aria-checked")).toBe("true"),
    );
    expect(connectorHandOver).toHaveBeenCalledTimes(1);
    expect(spinner()).not.toBeNull();
    first.resolve();
    await waitFor(() => expect(spinner()).toBeNull());
  });

  it("sends another tool press during the hand-over and spins until the latest answer", async () => {
    const harness = mountCustomWithTools(false);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));
    choose(connectorNamed(CUSTOM_NAME), "Tools");
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    connectorHandOver
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    fireEvent.click(
      await screen.findByRole("switch", { name: `${CUSTOM_NAME} List issues` }),
    );
    await waitFor(() => expect(connectorHandOver).toHaveBeenCalledTimes(1));
    const count = screen.getByRole("heading", { name: /Tools.*of/u });
    const spinner = () =>
      count.querySelector('[data-testid="muted-agent-spinner"]');
    expect(spinner()).not.toBeNull();
    fireEvent.click(
      screen.getByRole("switch", { name: `${CUSTOM_NAME} Create issue` }),
    );
    await waitFor(() => expect(connectorHandOver).toHaveBeenCalledTimes(2));
    await act(async () => {
      first.resolve();
      await first.promise;
    });
    expect(spinner()).not.toBeNull();
    second.resolve();
    await waitFor(() => expect(spinner()).toBeNull());
  });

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
    expect(rowSnapshot(CUSTOM_NAME)).toBe("tools.example.com|no-btn|held/spin");

    replacement.release(null);
    await waitFor(() =>
      expect(rowSnapshot(CUSTOM_NAME)).toBe(
        "Off · tools.example.com|btn-enabled|free/idle",
      ),
    );
    await settled(harness);
    expect(drawn).toEqual([
      "tools.example.com|no-btn|free/idle",
      "tools.example.com|no-btn|held/spin",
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

  it("disables More for Teams while Turn on is in flight", async () => {
    const harness = mountTeamsWithAddLink();
    await openConnectors(harness, () => buttonIn("teams", "Turn on teams"));

    const write = await pressHeld(
      harness,
      `PUT ${ITEMS_PATH}`,
      "teams",
      "Turn on teams",
    );

    expect(
      buttonIn("teams", "More for teams").getAttribute("aria-disabled"),
    ).toBe("true");

    write.release(null);
    await settled(harness);
    await waitFor(() =>
      expect(
        buttonIn("teams", "More for teams").getAttribute("aria-disabled"),
      ).not.toBe("true"),
    );
    expect(menuOf(connectorNamed("teams"))).toContain("Add to a team");
  });

  it("keeps tools available and holds server actions while an item save is pending", async () => {
    const harness = mountCustomWithTools(false);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));

    choose(connectorNamed(CUSTOM_NAME), "Tools");
    const toolSwitch = await screen.findByRole("switch", {
      name: `${CUSTOM_NAME} List issues`,
    });
    expect(toolSwitch).toHaveProperty("disabled", false);
    const write = holdNext(harness, `PUT ${ITEMS_PATH}`);
    fireEvent.click(toolSwitch);
    await write.asked();
    expect(
      screen.getByRole("switch", { name: `${CUSTOM_NAME} List issues` }),
    ).toHaveProperty("disabled", false);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(moreOf(CUSTOM_NAME), { key: "Enter" });
    const turnOff = screen.getByRole("menuitem", { name: "Turn off" });
    const remove = screen.getByRole("menuitem", { name: "Remove" });
    expect(turnOff.getAttribute("aria-disabled")).toBe("true");
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    const read = holdNext(harness, SERVERS_READ);
    write.release(null);
    await read.asked();
    expect(turnOff.getAttribute("aria-disabled")).toBe("true");
    read.release(null);
    await waitFor(() =>
      expect(turnOff.hasAttribute("aria-disabled")).toBe(false),
    );
    expect(remove.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.keyDown(turnOff, { key: "Escape" });
    choose(connectorNamed(CUSTOM_NAME), "Tools");
    expect(
      (
        await screen.findByRole("switch", {
          name: `${CUSTOM_NAME} List issues`,
        })
      ).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("keeps the first save when a second press during its reread is refused", async () => {
    const harness = mountCustomWithTools(false);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));
    choose(connectorNamed(CUSTOM_NAME), "Tools");
    const first = await screen.findByRole("switch", {
      name: `${CUSTOM_NAME} List issues`,
    });
    const second = screen.getByRole("switch", {
      name: `${CUSTOM_NAME} Create issue`,
    });
    const read = holdNext(harness, SERVERS_READ);
    fireEvent.click(first);
    const states = drawnFromNow(
      () => first.getAttribute("aria-checked") ?? "missing",
    );
    await read.asked();
    const write = holdNext(harness, `PUT ${ITEMS_PATH}`);
    fireEvent.click(second);
    await write.asked();
    expect(authnWritesSince(harness, 0).at(-1)?.body).toMatchObject({
      revision: 2,
      value: {
        toolToggles: { codex: { list_issues: false, create_issue: false } },
      },
    });
    write.release(json(403, {}));
    read.release(null);
    await settled(harness);
    await waitFor(() =>
      expect(second.getAttribute("aria-checked")).toBe("true"),
    );
    expect(states).toEqual(["false"]);
    expect(
      screen.getByText("You no longer have access to change these settings."),
    ).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
    expect(authnWritesSince(harness, 0)).toHaveLength(2);
  });

  it("holds tools until a successful removal's server reread has been drawn", async () => {
    const harness = mountCustomWithTools(false);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));
    choose(connectorNamed(CUSTOM_NAME), "Tools");
    const tool = await screen.findByRole("switch", {
      name: `${CUSTOM_NAME} List issues`,
    });
    choose(connectorNamed(CUSTOM_NAME), "Remove");
    const remove = await screen.findByRole("button", { name: "Remove server" });
    await waitFor(() => expect(remove).toHaveProperty("disabled", false));
    const read = holdNext(harness, SERVERS_READ);
    const applied = Promise.withResolvers<void>();
    connectorHandOver.mockReturnValueOnce(applied.promise);
    fireEvent.click(remove);
    await waitFor(() =>
      expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
    );
    await act(async () => {
      harness.queryClient.setQueryData(
        configurationMcpServersKey("env-a", TEAM_TEST_VIEWER),
        [],
      );
      await answersShown();
    });
    expect(remove.isConnected).toBe(true);
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(tool.isConnected).toBe(true);
    applied.resolve();
    await read.asked();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(tool).toHaveProperty("disabled", true);
    fireEvent.click(tool);
    expect(
      authnWritesSince(harness, 0).some((write) => write.method === "PUT"),
    ).toBe(false);
    read.release(json(200, { servers: [] }));
    await settled(harness);
    await waitFor(() => expect(tool.isConnected).toBe(false));
  });

  it("does not offer the old item when Turn off finished with Settings closed", async () => {
    const harness = mountCustomWithTools(false);
    const key = configurationMcpServersKey("env-a", TEAM_TEST_VIEWER);
    harness.queryClient.setQueryDefaults(key, { gcTime: Infinity });
    const page = render(<EnvironmentMcpServersPage />, {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => connectorNamed(CUSTOM_NAME));
    await settled(harness);
    const write = await pressHeld(
      harness,
      `DELETE ${ITEMS_PATH}`,
      CUSTOM_NAME,
      "Turn off",
    );
    page.unmount();
    expect(harness.queryClient.getQueryData(key)).toBeDefined();
    write.release(null);
    await waitFor(() =>
      expect(harness.queryClient.getQueryData(key)).toBeUndefined(),
    );
    const read = holdNext(harness, SERVERS_READ);
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await read.asked();
    expect(
      screen.queryByRole("button", { name: `More for ${CUSTOM_NAME}` }),
    ).toBeNull();
    read.release(null);
    await screen.findByRole("button", { name: `Turn on ${CUSTOM_NAME}` });
  });

  it("disables open Tools edits while Turn off is in flight", async () => {
    const harness = mountCustomWithTools(false);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));

    choose(connectorNamed(CUSTOM_NAME), "Tools");
    const toolSwitch = await screen.findByRole("switch", {
      name: `${CUSTOM_NAME} List issues`,
    });
    expect(toolSwitch).toHaveProperty("disabled", false);

    const write = await pressHeld(
      harness,
      `DELETE ${ITEMS_PATH}`,
      CUSTOM_NAME,
      "Turn off",
    );

    expect(
      screen.getByRole("switch", { name: `${CUSTOM_NAME} List issues` }),
    ).toHaveProperty("disabled", true);

    const applied = Promise.withResolvers<void>();
    connectorHandOver.mockReturnValueOnce(applied.promise);
    write.release(null);
    await waitFor(() =>
      expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
    );
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: configurationMcpServersKey("env-a", TEAM_TEST_VIEWER),
      });
      await answersShown();
    });
    expect(toolSwitch.isConnected).toBe(true);
    expect(toolSwitch).toHaveProperty("disabled", true);
    expect(toolSwitch.getAttribute("aria-checked")).toBe("true");
    applied.resolve();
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
    expect(rowSnapshot(CUSTOM_NAME)).toBe("tools.example.com|no-btn|held/spin");

    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
    write.release(null);
    await settled(harness);
    expect(screen.queryByRole("listitem")).toBeNull();
  });

  it("does not carry a pending tool save across a sign-in change", async () => {
    const harness = mountCustomWithTools(false);
    const signIn = controlTeamSignIn(harness);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));
    choose(connectorNamed(CUSTOM_NAME), "Tools");
    const write = holdNext(harness, `PUT ${ITEMS_PATH}`);
    fireEvent.click(
      await screen.findByRole("switch", {
        name: `${CUSTOM_NAME} List issues`,
      }),
    );
    await write.asked();
    fireEvent.click(
      screen.getByRole("switch", {
        name: `${CUSTOM_NAME} Create issue`,
      }),
    );

    signIn.switchTo("other-user");
    write.release(null);
    await settled(harness);

    expect(authnWritesSince(harness, 0)).toHaveLength(1);
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
