import userEvent from "@testing-library/user-event";
import "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { SettingsPane } from "@/components/settings/__tests__/settings-pane-fixture";
import { letLandingsEnd } from "@/components/settings/__tests__/settings-surface-fixture";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { connectorAnchor } from "@/stores/settings/connectors-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  EMPTY_ACTION_SNAPSHOT,
  SELECTED_TOOLS_SERVER_ID,
} from "./environment-connectors-support";
import {
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  mountEnvPage,
  rereadServices,
  serverDeclaration,
  settled,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  connectorsNamed,
  isTile,
  listedConnectors,
} from "./connector-list-test-support";

// No service, category or address holds either word.
const WORKSPACE = "Harbor Quill";

type EnvironmentService = Exclude<
  EnvironmentConnectorSummary,
  { readonly catalogueId: "github" }
>;

/** A service whose bot has, or had, an install in the workspace. */
function serviceWithWorkspace(
  catalogueId: string,
  tools: EnvironmentService["tools"],
  status: "connected" | "disconnected",
): EnvironmentConnectorSummary {
  return {
    catalogueId,
    tools,
    events: {
      status,
      installs: [
        {
          id: SLACK_INSTALL_KEY,
          environmentId: "env-a",
          provider: catalogueId,
          vendorAccountId: "vendor-1",
          vendorAccountLabel: WORKSPACE,
          botAddress: null,
          status,
          statusReason: null,
        },
      ],
    },
    actionSnapshot: {
      tools:
        tools === null || tools.serverId === null
          ? null
          : {
              serverId: tools.serverId,
              updatedAt: "2026-12-12T08:30:00.000Z",
            },
      install: {
        installKey: SLACK_INSTALL_KEY,
        ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
        credentialRevision: 1,
      },
    },
  };
}

describe("a service closed to new connections", () => {
  const closed = [
    "vercel",
    "figma",
    "intercom",
    "circleci",
    "dropbox",
    "pagerduty",
  ];
  const page = async (standing: "absent" | "unfinished" | "connected") => {
    const added = standing !== "absent";
    const connected = standing === "connected";
    const vercel = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "vercel",
      catalogueEntryById("vercel").url,
      { key: "vercel", revision: 1, toolToggles: {}, offFor: [] },
    );
    const harness = mountEnvPage({
      servers: () => (added ? [vercel] : []),
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: added
          ? [
              connected
                ? connectedOAuthAuthnServer(vercel)
                : startedOAuthAuthnServer(vercel),
            ]
          : [],
      }),
      services: () => ({
        connectors: [...closed, "square", "posthog"].map((catalogueId) => {
          const tools =
            added && catalogueId === "vercel"
              ? {
                  status: connected ? "connected" : "disconnected",
                  serverId: SELECTED_TOOLS_SERVER_ID,
                }
              : { status: "disconnected", serverId: null };
          return {
            catalogueId,
            tools,
            events:
              catalogueId === "pagerduty"
                ? { status: "disconnected", installs: [] }
                : null,
            actionSnapshot: {
              tools:
                tools.serverId === null
                  ? null
                  : {
                      serverId: tools.serverId,
                      updatedAt: "2026-12-12T08:30:00.000Z",
                    },
              install: null,
            },
          };
        }),
      }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() => connectorNamed("PostHog"));
    await settled(harness);
  };

  it("is neither offered nor found", async () => {
    await page("absent");

    const { rows, tiles } = listedConnectors();
    expect(rows).toEqual([]);
    expect(tiles).toContain("PostHog");
    expect(tiles).toContain("Square");
    for (const id of closed)
      expect(tiles).not.toContain(catalogueEntryById(id).name);
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search connectors" }),
      { target: { value: "pagerduty" } },
    );
    expect(connectorsNamed("PagerDuty")).toEqual([]);
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search connectors" }),
      { target: { value: "vercel" } },
    );
    expect(connectorsNamed("Vercel")).toEqual([]);
  });

  it.each(["connected", "unfinished"] as const)(
    "keeps its row where it is %s",
    async (standing) => {
      await page(standing);

      expect(listedConnectors().rows).toEqual(["Vercel"]);
      expect(isTile(connectorNamed("Vercel"))).toBe(false);
    },
  );
});

describe("searching Connectors by a workspace name", () => {
  it.each([
    {
      row: "a catalogue service's row",
      catalogueId: "linear",
      name: "Linear",
      listed: false,
      tools: { status: "disconnected", serverId: null },
      // Its tools aren't connected, so the row stays unfinished and names none.
      shows: false,
    },
    {
      row: "a listed server's row",
      catalogueId: "linear",
      name: "Linear",
      listed: true,
      tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
      shows: true,
    },
    {
      row: "a service with no tools",
      catalogueId: "teams",
      name: "Teams",
      listed: false,
      tools: null,
      shows: true,
    },
  ] as const)(
    "finds $row by the workspace name only while it shows it",
    async ({ catalogueId, name, listed, tools, shows }) => {
      const linear = serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        "linear",
        catalogueEntryById("linear").url,
        { key: "linear", revision: 1, toolToggles: {}, offFor: [] },
      );
      let status: "connected" | "disconnected" = "disconnected";
      const harness = mountEnvPage({
        servers: () => (listed ? [linear] : []),
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({
          servers: listed ? [connectedOAuthAuthnServer(linear)] : [],
        }),
        services: () => ({
          connectors: [serviceWithWorkspace(catalogueId, tools, status)],
        }),
      });
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const search = await screen.findByRole("searchbox", {
        name: "Search connectors",
      });
      await waitFor(() => connectorNamed(name));
      await settled(harness);
      const find = (value: string) =>
        fireEvent.change(search, { target: { value } });

      find("quill");
      expect(screen.queryAllByRole("listitem")).toEqual([]);
      find(name);
      expect(connectorNamed(name).textContent).not.toContain(WORKSPACE);

      status = "connected";
      find("");
      await rereadServices(harness);
      await settled(harness);
      await waitFor(() =>
        expect(connectorNamed(name).textContent.includes(WORKSPACE)).toBe(
          shows,
        ),
      );

      find("quill");
      expect(screen.queryAllByRole("listitem")).toHaveLength(shows ? 1 : 0);
      find(name);
      expect(screen.queryAllByRole("listitem")).toHaveLength(1);
    },
  );

  async function mountConnectorsRevealPage(): Promise<void> {
    letLandingsEnd();
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "checkVisibility");
      useSettingsSearchStore.setState({ pendingReveal: null });
    });
    const linear = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "linear",
      catalogueEntryById("linear").url,
      { key: "linear", revision: 1, toolToggles: {}, offFor: [] },
    );
    const harness = mountEnvPage({
      servers: () => [linear],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [connectedOAuthAuthnServer(linear)] }),
      services: () => ({
        connectors: [
          serviceWithWorkspace(
            "linear",
            { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
            "connected",
          ),
          {
            catalogueId: "sentry",
            tools: { status: "disconnected", serverId: null },
            events: { status: "disconnected", installs: [] },
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    });
    render(
      <SettingsPane section="mcp-servers">
        <EnvironmentMcpServersPage />
      </SettingsPane>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => connectorNamed("Linear"));
    await settled(harness);
  }

  it("reveals both a connected row and an unconnected tile by their connector anchors", async () => {
    await mountConnectorsRevealPage();

    const linearRow = connectorNamed("Linear");
    const sentryTile = connectorNamed("Sentry");
    expect(isTile(linearRow)).toBe(false);
    expect(isTile(sentryTile)).toBe(true);

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("mcp-servers", connectorAnchor("linear"));
    });
    await waitFor(() =>
      expect(linearRow.hasAttribute("data-settings-anchor-flash")).toBe(true),
    );

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("mcp-servers", connectorAnchor("sentry"));
    });
    await waitFor(() =>
      expect(sentryTile.hasAttribute("data-settings-anchor-flash")).toBe(true),
    );
  });

  it("clears an active search query hiding Sentry and flashes Sentry's tile on reveal", async () => {
    await mountConnectorsRevealPage();
    const search = screen.getByRole<HTMLInputElement>("searchbox", {
      name: "Search connectors",
    });

    fireEvent.change(search, { target: { value: "linear" } });
    expect(search.value).toBe("linear");
    expect(connectorsNamed("Sentry")).toEqual([]);

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("mcp-servers", connectorAnchor("sentry"));
    });

    expect(search.value).toBe("");
    await waitFor(() => {
      const sentryTile = connectorNamed("Sentry");
      expect(isTile(sentryTile)).toBe(true);
      expect(sentryTile.hasAttribute("data-settings-anchor-flash")).toBe(true);
    });
  });

  it("resets a selected category filter hiding Sentry and flashes Sentry's tile on reveal", async () => {
    await mountConnectorsRevealPage();
    const toAdd = screen.getByRole("tab", { name: /^Add a connector/ });
    await userEvent.click(toAdd);
    const categories = screen.getByRole("group", { name: "Category" });
    const all = within(categories).getByRole("button", { name: "All" });
    const development = within(categories).getByRole("button", {
      name: "Development",
    });

    fireEvent.click(development);
    expect(development.getAttribute("aria-pressed")).toBe("true");
    expect(all.getAttribute("aria-pressed")).toBe("false");
    expect(connectorsNamed("Sentry")).toEqual([]);

    // The person is on the other part when Settings asks for the tile.
    const yours = screen.getByRole("tab", { name: /^Your connectors/ });
    await userEvent.click(yours);

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("mcp-servers", connectorAnchor("sentry"));
    });

    expect(toAdd.getAttribute("aria-selected")).toBe("true");
    expect(all.getAttribute("aria-pressed")).toBe("true");
    expect(development.getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => {
      const sentryTile = connectorNamed("Sentry");
      expect(isTile(sentryTile)).toBe(true);
      expect(sentryTile.hasAttribute("data-settings-anchor-flash")).toBe(true);
    });
  });
});

it("finds Teams under Microsoft's name", async () => {
  const harness = mountEnvPage({
    servers: () => [],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [] }),
    services: () => ({
      connectors: [
        serviceWithWorkspace("teams", null, "disconnected"),
        serviceWithWorkspace("discord", null, "disconnected"),
      ],
    }),
  });
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
  await waitFor(() => connectorNamed("Teams"));

  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search connectors" }),
    {
      target: { value: "microsoft" },
    },
  );

  expect(listedConnectors()).toEqual({ rows: [], tiles: ["Teams"] });
});

it("offers a custom address only after Retry recovers the services list", async () => {
  let failServices = true;
  const harness = mountEnvPage({
    servers: () => [],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [] }),
    services: () => {
      if (failServices) throw new Error("services unavailable");
      return {
        connectors: [serviceWithWorkspace("linear", null, "disconnected")],
      };
    },
  });
  harness.queryClient.setQueryDefaults(
    connectorServicesEnvironmentKey("env-a"),
    { retryDelay: 0 },
  );
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

  const search = await screen.findByRole("searchbox", {
    name: "Search connectors",
  });
  const retry = await screen.findByRole("button", { name: "Retry" });
  fireEvent.change(search, {
    target: { value: "https://missing.example/mcp" },
  });

  expect(screen.queryByText("No matches", { exact: true })).toBeNull();
  expect(
    screen.queryByRole("button", {
      name: "Add “https://missing.example/mcp” as custom",
    }),
  ).toBeNull();

  failServices = false;
  await userEvent.click(retry);

  expect(await screen.findByText("No matches", { exact: true })).toBeTruthy();
  expect(
    await screen.findByRole("button", {
      name: "Add “https://missing.example/mcp” as custom",
    }),
  ).toBeTruthy();
});
