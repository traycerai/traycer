import { connectorHandOver } from "./environment-mcp-servers-test-support";
import { rowSnapshot } from "./connector-switch-test-support";
import { answersShown } from "@/lib/query/answers-shown";
import { act, render, waitFor } from "@testing-library/react";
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
  connectorsNamed,
  expectTile,
  listedConnectors,
  offeredBy,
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
      disconnect: "Disconnect for Acme",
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

      const applied = Promise.withResolvers<void>();
      connectorHandOver.mockReturnValueOnce(applied.promise);
      confirmDisconnect();
      await waitFor(() =>
        expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
      );
      expect(standingOf(connectorNamed(name))).toBe("Disconnecting");
      expect(harness.queryClient.isMutating()).toBeGreaterThan(0);
      await rereadServices(harness);
      await act(answersShown);
      expect(standingOf(connectorNamed(name))).toBe("Disconnecting");
      applied.resolve();
      await late.asked();

      await waitFor(() => expectTile(name));
      expect(spokenLine()).toBe("");
      late.release(null);
      await settled(harness);
      expectTile(name);
    },
  );

  it("keeps GitLab disconnecting and busy when both lists refresh with Settings closed", async () => {
    const harness = mountGitlabToDisconnect();
    const page = render(<EnvironmentMcpServersPage />, {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => connectorNamed("GitLab"));
    await settled(harness);
    await press("GitLab", "Disconnect for Acme");
    const applied = Promise.withResolvers<void>();
    connectorHandOver.mockReturnValueOnce(applied.promise);
    confirmDisconnect();
    await waitFor(() =>
      expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
    );
    page.unmount();
    openPage(harness);
    await rereadServices(harness);
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    await act(answersShown);
    await waitFor(() =>
      expect(standingOf(connectorNamed("GitLab"))).toBe("Disconnecting"),
    );
    expect(rowSnapshot("GitLab")).toContain("held/spin");
    applied.resolve();
    await waitFor(() => expectTile("GitLab"));
  });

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
  const waiting = gitlabService({ tools: false, events: true, ended: false });
  const revoked = {
    ...waiting,
    catalogueId: "linear",
    tools: null,
    events: {
      status: "disconnected" as const,
      installs: (waiting.events?.installs ?? []).map((install) => ({
        ...install,
        provider: "linear",
        status: "disconnected" as const,
        statusReason: "credential_revoked",
      })),
    },
  };

  /** Its tools entry, as a server list that is still the old one shows it. */
  function openEnded(
    service: EnvironmentConnectorSummary,
    entry: "signed in" | "off, with a token",
  ): TeamPageHarness {
    const { id, url } = catalogueEntryById(service.catalogueId);
    const on = { key: id, revision: 1, toolToggles: {}, offFor: [] };
    const server = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      id,
      url,
      entry === "signed in" ? on : null,
    );
    const signedIn = connectedOAuthAuthnServer(server);
    const listed =
      entry === "signed in"
        ? signedIn
        : {
            ...signedIn,
            authType: "PAT" as const,
            credentials: {
              ...signedIn.credentials,
              pat: { present: true, secretId: null },
              oauth: { present: false },
            },
          };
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
      mcpServers: () => ({ servers: [listed] }),
      services: () => ({ connectors: [{ ...service, actionSnapshot }] }),
    });
    harness.cloudResponses.set(PROJECTS_READ, () =>
      json(200, projectsAnswer({})),
    );
    openPage(harness);
    return harness;
  }

  const approval = {
    line: "Needs approval again · sam-acme",
    actions: ["Reconnect", "Disconnect for Acme"],
  };

  function rowDetails(row: HTMLElement) {
    return { line: standingOf(row), actions: offeredBy(row) };
  }

  it.each([
    { name: "GitLab", service: { ...over, tools: null } },
    { name: "Linear", service: revoked },
  ])(
    "is listed once while the server list still has $name's sign-in",
    async ({ name, service }) => {
      const harness = openEnded(service, "signed in");
      await waitFor(() => connectorNamed(name));
      await settled(harness);

      expect(listedConnectors().rows).toEqual([name]);
      expect(listedConnectors().tiles).not.toContain(name);
      if (name === "Linear")
        expect(rowDetails(connectorNamed(name))).toEqual(approval);
    },
  );

  it("keeps the switched-off token entry beside the Linear approval that ended", async () => {
    const harness = openEnded(revoked, "off, with a token");
    await waitFor(() => expect(connectorsNamed("Linear")).toHaveLength(2));
    await settled(harness);

    const entries = connectorsNamed("Linear").map(rowDetails);
    expect(entries).toHaveLength(2);
    expect(entries).toContainEqual(approval);
    expect(entries).toContainEqual({
      line: "Off · mcp.linear.app",
      actions: ["Turn on Linear", "Edit", "Tools", "Turn on", "Remove"],
    });
  });
});
