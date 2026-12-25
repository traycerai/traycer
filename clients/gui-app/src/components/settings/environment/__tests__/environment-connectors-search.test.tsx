import "./environment-mcp-servers-test-support";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { SELECTED_TOOLS_SERVER_ID } from "./environment-connectors-support";
import {
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  mountEnvPage,
  rereadServices,
  serverDeclaration,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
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
