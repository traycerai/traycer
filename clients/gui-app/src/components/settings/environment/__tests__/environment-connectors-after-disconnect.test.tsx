import { render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { json } from "./environment-connectors-github-test-support";
import {
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  TOOLS_ACTION_SNAPSHOT,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  SERVICES_READ,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  disconnectRoute,
  holdNext,
  mountEnvPage,
  press,
  rereadServices,
  serverDeclaration,
  settled,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import { mountBrowserSignIn } from "./environment-connectors-plain-row-fixtures";
import {
  CONNECTED,
  PROJECTS_READ,
  gitlabDeclaration,
  gitlabService,
  mountGitlab,
  projectsAnswer,
} from "./environment-connectors-gitlab-projects-support";
import {
  connectorNamed,
  expectTile,
  listedConnectors,
  spokenLine,
  standingOf,
} from "./connector-list-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

const SERVERS_READ = `GET ${MCP_SERVERS_PATH}`;

/** GitLab disconnected. It then has no tools to connect, only their old server. */
const GITLAB_OFF: EnvironmentConnectorSummary = {
  ...gitlabService({ tools: false, events: false, ended: false }),
  tools: null,
  actionSnapshot: TOOLS_ACTION_SNAPSHOT,
};

/** GitLab connected, until its Disconnect is answered. */
function mountGitlabToDisconnect(): TeamPageHarness {
  const harness = mountGitlab(CONNECTED, projectsAnswer({}));
  const server = gitlabDeclaration();
  let disconnected = false;
  harness.cloudResponses.set(SERVICES_READ, () =>
    json(200, {
      connectors: [disconnected ? GITLAB_OFF : gitlabService(CONNECTED)],
    }),
  );
  harness.cloudResponses.set(SERVERS_READ, () =>
    json(200, {
      servers: [
        disconnected
          ? startedOAuthAuthnServer(server)
          : connectedOAuthAuthnServer(server),
      ],
    }),
  );
  harness.cloudResponses.set(disconnectRoute("gitlab"), () => {
    disconnected = true;
    return json(200, { status: "disconnected" });
  });
  return harness;
}

function openPage(harness: TeamPageHarness): void {
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
}

describe("a connector right after its Disconnect", () => {
  it.each([
    {
      name: "GitLab",
      disconnect: "Disconnect for Acme",
      mount: mountGitlabToDisconnect,
    },
    {
      name: "Slack",
      disconnect: "Disconnect for Acme",
      mount: () => mountBrowserSignIn("slack", Promise.resolve()),
    },
    {
      name: "Notion",
      disconnect: "Disconnect",
      mount: () => mountBrowserSignIn("notion", Promise.resolve()),
    },
  ])(
    "is a tile while the server list still has $name's sign-in",
    async ({ name, disconnect, mount }) => {
      const harness = mount();
      openPage(harness);
      await waitFor(() =>
        expect(standingOf(connectorNamed(name))).toContain("Connected"),
      );
      await settled(harness);
      await press(name, disconnect);
      const late = holdNext(harness, SERVERS_READ);

      confirmDisconnect();
      await late.asked();

      await waitFor(() => expectTile(name));
      expect(spokenLine()).toBe("");
      late.release(null);
      await settled(harness);
      expectTile(name);
    },
  );

  it("leaves no standing for a screen reader that its row had", async () => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    const answer = (service: EnvironmentConnectorSummary): Promise<void> => {
      harness.cloudResponses.set(SERVICES_READ, () =>
        json(200, { connectors: [service] }),
      );
      return rereadServices(harness);
    };
    openPage(harness);
    await waitFor(() => connectorNamed("GitLab"));
    await answer(gitlabService({ ...CONNECTED, ended: true }));
    await waitFor(() =>
      expect(spokenLine()).toBe("GitLab: GitLab ended the access · sam-acme"),
    );
    await answer(gitlabService(CONNECTED));
    await waitFor(() =>
      expect(spokenLine()).toBe("GitLab: Connected · sam-acme"),
    );

    await answer(GITLAB_OFF);

    await waitFor(() => expectTile("GitLab"));
    await waitFor(() => expect(spokenLine()).toBe(""));
    await answer(gitlabService(CONNECTED));
    await waitFor(() =>
      expect(spokenLine()).toBe("GitLab: Connected · sam-acme"),
    );
  });
});

describe("a connector whose service ended the access", () => {
  const over = gitlabService({ tools: false, events: true, ended: true });
  const revoked = gitlabService({ tools: false, events: true, ended: false });
  it.each([
    {
      name: "GitLab",
      service: {
        ...over,
        tools: null,
      },
      listed: { rows: ["GitLab"], tile: false },
    },
    {
      name: "Linear",
      service: {
        ...revoked,
        catalogueId: "linear",
        tools: null,
        events: {
          status: "disconnected" as const,
          installs: (revoked.events?.installs ?? []).map((install) => ({
            ...install,
            provider: "linear",
            status: "disconnected" as const,
            statusReason: "credential_revoked",
          })),
        },
      },
      listed: { rows: [], tile: true },
    },
  ])(
    "is listed once while the server list still has $name's sign-in",
    async ({ name, service, listed }) => {
      const { id, url } = catalogueEntryById(service.catalogueId);
      const server = serverDeclaration(SELECTED_TOOLS_SERVER_ID, id, url, {
        key: id,
        revision: 1,
        toolToggles: {},
        offFor: [],
      });
      const signedIn = connectedOAuthAuthnServer(server);
      // The end of an access leaves the tools entry's own row as it was.
      const tools = {
        serverId: SELECTED_TOOLS_SERVER_ID,
        updatedAt: new Date(signedIn.updatedAt).toISOString(),
      };
      const actionSnapshot = { ...service.actionSnapshot, tools };
      const harness = mountEnvPage({
        servers: () => [server],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({ servers: [signedIn] }),
        services: () => ({ connectors: [{ ...service, actionSnapshot }] }),
      });
      harness.cloudResponses.set(PROJECTS_READ, () =>
        json(200, projectsAnswer({})),
      );

      openPage(harness);
      await waitFor(() => connectorNamed(name));
      await settled(harness);

      expect(listedConnectors().rows).toEqual(listed.rows);
      expect(listedConnectors().tiles.includes(name)).toBe(listed.tile);
    },
  );
});
