import "./environment-mcp-servers-test-support";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
  requireSingleItem,
  rereadServices,
  serverDeclaration,
  settled,
} from "./environment-connectors-plain-row-support";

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
    },
    {
      row: "a listed server's row",
      catalogueId: "linear",
      name: "Linear",
      listed: true,
      tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
    },
    {
      row: "a service with no tools",
      catalogueId: "teams",
      name: "Teams",
      listed: false,
      tools: null,
    },
  ] as const)(
    "finds $row by the workspace name only while it shows it",
    async ({ catalogueId, name, listed, tools }) => {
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
      await waitFor(() => requireSingleItem(name));
      await settled(harness);
      const find = (value: string) =>
        fireEvent.change(search, { target: { value } });

      find("quill");
      expect(screen.queryAllByRole("listitem")).toEqual([]);
      find(name);
      expect(within(requireSingleItem(name)).queryByText(WORKSPACE)).toBeNull();

      status = "connected";
      find("");
      await rereadServices(harness);
      await waitFor(() =>
        expect(
          within(requireSingleItem(name)).queryByText(WORKSPACE),
        ).not.toBeNull(),
      );

      find("quill");
      expect(screen.queryAllByRole("listitem")).toHaveLength(1);
      expect(
        within(requireSingleItem(name)).queryByText(WORKSPACE),
      ).not.toBeNull();
      find(name);
      expect(screen.queryAllByRole("listitem")).toHaveLength(1);
    },
  );
});
