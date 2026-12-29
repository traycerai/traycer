import { withRouter } from "@/__tests__/connector-router";
import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  redialRemoteSessionsFor,
  CAPABLE,
  ALL_METHODS,
  SWITCH_FAILURE_CASES,
  handlers,
  authnWritesSince,
  refuseNextMcpItemPut,
  offFor,
} from "./environment-mcp-servers-test-support";
import { render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { hostMcpServer } from "./mcp-skills-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { configurationItem } from "./team-configuration-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import type {
  EnvironmentConfigurationItemWriteResponse,
  EnvironmentMcpServerDeclaration,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import { press, settled } from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  connectorsNamed,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";

async function expectStanding(name: string, line: string): Promise<void> {
  await waitFor(() => expect(standingOf(connectorNamed(name))).toBe(line));
}

function githubToolsHandlers(toolNames: readonly string[]) {
  return handlers({
    servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
    hostServers: [hostMcpServer("github", toolNames)],
  });
}

describe("MCP server and tool switches", () => {
  it("reads a server with no item as disabled, and Turn on restores its item", async () => {
    negotiateMethods(ALL_METHODS);
    let enabled = false;
    const item = {
      key: "github",
      revision: 5,
      toolToggles: {},
      offFor: [],
    };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: enabled ? item : null,
          }),
        ],
        hostServers: [],
      }),
      "environment.configuration.items": () => ({
        items: enabled
          ? [
              configurationItem({
                kind: "mcp_server",
                key: item.key,
                value: {
                  mcpServerId: "srv-1",
                  toolToggles: item.toolToggles,
                  offFor: item.offFor,
                },
                revision: item.revision,
              }),
            ]
          : [],
      }),
      "environment.configuration.items.put": () => {
        enabled = true;
        return { outcome: "saved", revision: 5 };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await expectStanding("github", "Off · github.invalid");
    const listReadsBefore = harness.paramsOf(
      "environment.configuration.mcpServers.list",
    ).length;
    const fetchStart = harness.cloudRequests.length;
    await press("github", "Turn on github");

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
      expect(
        harness.paramsOf("environment.configuration.mcpServers.list").length,
      ).toBeGreaterThan(listReadsBefore + 1);
    });
    expect(authnWritesSince(harness, fetchStart)).toEqual([
      {
        method: "PUT",
        path: "/api/v3/environments/env-a/items/mcp_server",
        body: {
          key: "github",
          os: null,
          value: { mcpServerId: "srv-1", toolToggles: {} },
          revision: null,
          upload: null,
        },
      },
    ]);
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
    await expectStanding("github", "github.invalid");
  });

  it("turns an enabled server off by preserving its switches and deleting its shown item revision", async () => {
    negotiateMethods(ALL_METHODS);
    let enabled = true;
    const item = { key: "github", revision: 4, toolToggles: {}, offFor: [] };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: enabled ? item : null,
          }),
        ],
        hostServers: [],
      }),
      "environment.configuration.items.delete": () => {
        enabled = false;
        return { outcome: "saved", revision: null };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await expectStanding("github", "github.invalid");
    const listReadsBefore = harness.paramsOf(
      "environment.configuration.mcpServers.list",
    ).length;
    const fetchStart = harness.cloudRequests.length;
    await press("github", "Turn off");

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.delete"),
      ).toHaveLength(1);
      expect(
        harness.paramsOf("environment.configuration.mcpServers.list").length,
      ).toBeGreaterThan(listReadsBefore);
    });
    expect(authnWritesSince(harness, fetchStart)).toEqual([
      {
        method: "PATCH",
        path: "/api/v3/environments/env-a/mcp-servers/srv-1",
        body: { toolToggles: {} },
      },
      {
        method: "DELETE",
        path: "/api/v3/environments/env-a/items/mcp_server",
        body: { key: "github", os: null, revision: 4, upload: null },
      },
    ]);
    expect(harness.paramsOf("environment.configuration.items.delete")).toEqual([
      {
        environmentId: "env-a",
        kind: "mcp_server",
        key: "github",
        os: null,
        revision: 4,
      },
    ]);
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
    await expectStanding("github", "Off · github.invalid");
  });

  it("removes a server that was switched off with only the server DELETE, after the switch's PATCH and item DELETE", async () => {
    negotiateMethods(ALL_METHODS);
    let enabled = true;
    let removed = false;
    const item = { key: "github", revision: 4, toolToggles: {}, offFor: [] };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () =>
          removed
            ? []
            : [
                declaredServer({
                  serverId: "srv-1",
                  name: "github",
                  item: enabled ? item : null,
                }),
              ],
        hostServers: [],
      }),
      "environment.configuration.items.delete": () => {
        enabled = false;
        return { outcome: "saved", revision: null };
      },
      "environment.configuration.mcpServers.delete": () => {
        removed = true;
        return { outcome: "saved", reason: null };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await expectStanding("github", "github.invalid");
    const fetchStart = harness.cloudRequests.length;

    await press("github", "Turn off");
    await expectStanding("github", "Off · github.invalid");
    await press("github", "Remove");
    const remove = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Remove server" },
    );
    await waitFor(() => expect(remove).toHaveProperty("disabled", false));
    await setupConnectorUser().click(remove);

    await waitFor(() => expect(connectorsNamed("github")).toEqual([]));
    expect(
      authnWritesSince(harness, fetchStart).map(({ method, path }) => [
        method,
        path,
      ]),
    ).toEqual([
      ["PATCH", "/api/v3/environments/env-a/mcp-servers/srv-1"],
      ["DELETE", "/api/v3/environments/env-a/items/mcp_server"],
      ["DELETE", "/api/v3/environments/env-a/mcp-servers/srv-1"],
    ]);
  });

  it("keeps the server enabled when authn refuses its revision-guarded item DELETE", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [declaredServer({ serverId: "srv-1", name: "github" })],
        hostServers: [],
      }),
      "environment.configuration.items.delete": () => ({
        outcome: "conflict",
        current: { revision: 5, changedBy: "Teammate", changedAt: 2 },
      }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    const fetchStart = harness.cloudRequests.length;
    await press("github", "Turn off");

    expect(
      await screen.findByText("Couldn't turn github off. Try again."),
    ).toBeTruthy();
    expect(harness.paramsOf("environment.configuration.items.delete")).toEqual([
      expect.objectContaining({ key: "github", revision: 4 }),
    ]);
    expect(authnWritesSince(harness, fetchStart)).toEqual([
      {
        method: "PATCH",
        path: "/api/v3/environments/env-a/mcp-servers/srv-1",
        body: { toolToggles: {} },
      },
      {
        method: "DELETE",
        path: "/api/v3/environments/env-a/items/mcp_server",
        body: { key: "github", os: null, revision: 4, upload: null },
      },
    ]);
    expect(standingOf(connectorNamed("github"))).toBe("github.invalid");
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("github"))).toContain("Turn off"),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each(SWITCH_FAILURE_CASES)(
    "shows the inline refusal line when authn answers 5xx: $message",
    async ({ item, message }) => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...handlers({
          servers: () => [
            declaredServer({ serverId: "srv-1", name: "github", item }),
          ],
          hostServers: [],
        }),
      });
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

      harness.cloudResponses.set(
        `${item === null ? "PUT" : "DELETE"} /api/v3/environments/env-a/items/mcp_server`,
        () => ({ status: 503, text: "{}" }),
      );

      await press("github", item === null ? "Turn on github" : "Turn off");

      expect(await screen.findByText(message)).toBeTruthy();
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it.each(SWITCH_FAILURE_CASES)(
    "toasts $message when the authn transport rejects without an answer",
    async ({ item, message }) => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...handlers({
          servers: () => [
            declaredServer({ serverId: "srv-1", name: "github", item }),
          ],
          hostServers: [],
        }),
      });
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

      await waitForOffer(() =>
        expect(offeredBy(connectorNamed("github"))).toContain("Edit"),
      );
      harness.cloudResponses.set(
        `${item === null ? "PUT" : "DELETE"} /api/v3/environments/env-a/items/mcp_server`,
        () => {
          throw new Error("The transport did not answer.");
        },
      );
      await press("github", item === null ? "Turn on github" : "Turn off");

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledTimes(1);
      });
      expect(JSON.stringify(vi.mocked(toast.error).mock.calls)).toContain(
        message,
      );
      expect(
        harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
      ).toHaveLength(0);
    },
  );

  it.each([
    {
      reason: "name_taken",
      line: "Acme already has a server named github. Pick another name.",
    },
    { reason: "invalid_body", line: "Couldn't turn github on. Try again." },
  ])(
    "shows the switch's refusal line for an authn item-write answer ($reason)",
    async ({ reason, line }) => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...handlers({
          servers: () => [
            declaredServer({ serverId: "srv-1", name: "github", item: null }),
          ],
          hostServers: [],
        }),
      });
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

      const requests = refuseNextMcpItemPut(400, reason);
      await press("github", "Turn on github");

      expect(await screen.findByText(line)).toBeTruthy();
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual(
        [],
      );
      expect(
        harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
      ).toEqual([]);
      expect(
        requests.map(({ method, url, body }) => ({
          method,
          path: new URL(url).pathname,
          body,
        })),
      ).toEqual([
        {
          method: "PUT",
          path: "/api/v3/environments/env-a/items/mcp_server",
          body: {
            key: "github",
            os: null,
            value: { mcpServerId: "srv-1", toolToggles: {} },
            revision: null,
            upload: null,
          },
        },
      ]);
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it("shows the standing permission refusal when authn forbids the switch item write", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({ serverId: "srv-1", name: "github", item: null }),
        ],
        hostServers: [],
      }),
      "environment.configuration.items.put": () => ({
        outcome: "forbidden" as const,
      }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Turn on github");

    expect(
      await screen.findByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeTruthy();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows a mixed tool off and restores its switches through item writes", async () => {
    negotiateMethods(ALL_METHODS);
    const host = {
      enabled: true,
      toolToggles: { [providerIdToGuiHarnessId("codex")]: { search: false } },
    };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: host.enabled
              ? {
                  key: "github",
                  revision: 4,
                  toolToggles: host.toolToggles,
                  offFor: [],
                }
              : null,
          }),
        ],
        hostServers: [hostMcpServer("github", ["search", "open"])],
      }),
      "environment.configuration.items.delete": () => {
        host.enabled = false;
        return { outcome: "saved" as const, revision: null };
      },
      "environment.configuration.items.put": () => {
        host.enabled = true;
        return { outcome: "saved" as const, revision: 5 };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Turn off");
    await expectStanding("github", "Off · github.invalid");
    await press("github", "Turn on github");
    await expectStanding("github", "github.invalid");
    await press("github", "Tools");

    const sharedSearch = await screen.findByRole("switch", {
      name: "github Search",
    });
    expect(sharedSearch.getAttribute("aria-checked")).toBe("false");
    const searchName = screen.getByText("Search");
    expect(searchName.tagName).toBe("SPAN");
    expect(searchName.className).toContain("truncate");
    expect(
      screen.queryByRole("switch", { name: /github .+ Search/ }),
    ).toBeNull();
    const ordinaryOpen = screen.getByRole("switch", { name: "github Open" });
    expect(ordinaryOpen.getAttribute("aria-checked")).toBe("true");
    expect(screen.getAllByRole("switch", { name: "github Open" })).toHaveLength(
      1,
    );
    expect(screen.getByRole("button", { name: "Enable all" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Disable all" })).toBeTruthy();
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
    expect(
      harness.paramsOf("environment.configuration.items.delete"),
    ).toHaveLength(1);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
  });

  it("saves Enable all across providers in one item write", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: {
              key: "github",
              revision: 4,
              toolToggles: { claude: { search: false } },
              offFor: [],
            },
          }),
        ],
        hostServers: [hostMcpServer("github", ["search"])],
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    const sharedSwitch = await screen.findByRole("switch", {
      name: "github Search",
    });
    expect(sharedSwitch.getAttribute("aria-checked")).toBe("false");
    expect(
      screen.getAllByRole("switch", { name: "github Search" }),
    ).toHaveLength(1);
    expect(
      screen.queryByRole("switch", { name: /github .+ Search/ }),
    ).toBeNull();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Enable all" }),
    );
    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({
        environmentId: "env-a",
        kind: "mcp_server",
        key: "github",
        value: {
          mcpServerId: "srv-1",
          toolToggles: Object.fromEntries(
            CAPABLE.map((providerId) => [
              providerIdToGuiHarnessId(providerId),
              { search: true },
            ]),
          ),
        },
        revision: 4,
      });
    });
    expect(
      harness.paramsOf("environment.configuration.mcpServers.put"),
    ).toHaveLength(0);
  });

  it("renders sentence-case tool names and preserves raw keys for ambiguous labels", async () => {
    negotiateMethods(ALL_METHODS);
    const toolNames = [
      "delete_monitor_environment",
      "getURLInfo",
      "getURLs",
      "listAPIsByName",
      "fetch-API-tokens",
      "doThing",
      "do-thing",
      "---",
    ];
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      githubToolsHandlers(toolNames),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    await screen.findAllByRole("switch");
    expect(
      screen
        .getAllByRole("switch")
        .map((toggle) => [
          toggle.parentElement?.querySelector("span")?.textContent ?? null,
          toggle.getAttribute("aria-label"),
        ]),
    ).toEqual([
      ["Delete monitor environment", "github Delete monitor environment"],
      ["Get URL info", "github Get URL info"],
      ["Get URLs", "github Get URLs"],
      ["List APIs by name", "github List APIs by name"],
      ["Fetch API tokens", "github Fetch API tokens"],
      ["doThing", "github doThing"],
      ["do-thing", "github do-thing"],
      ["---", "github ---"],
    ]);

    await setupConnectorUser().click(
      screen.getByRole("switch", { name: "github Fetch API tokens" }),
    );
    await settled(harness);
    expect(
      harness.paramsOf("environment.configuration.items.put")[0],
    ).toHaveProperty("value.toolToggles.codex.fetch-API-tokens", false);
  });

  it("saves an individual tool switch immediately and updates the count", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      githubToolsHandlers(["search", "open"]),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", { name: "github Search" });
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.getByText("2 of 2")).toBeTruthy();
    await setupConnectorUser().click(search);

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    });
    expect(screen.getByText("1 of 2")).toBeTruthy();
    expect(
      harness.paramsOf("environment.configuration.items.put")[0],
    ).toMatchObject({
      environmentId: "env-a",
      kind: "mcp_server",
      key: "github",
      revision: 4,
      value: {
        mcpServerId: "srv-1",
        toolToggles: { codex: { search: false } },
      },
    });
  });

  it("coalesces tool presses behind a held item write at its returned revision", async () => {
    negotiateMethods(ALL_METHODS);
    const writes = [
      Promise.withResolvers<{ outcome: "saved"; revision: number }>(),
      Promise.withResolvers<{ outcome: "saved"; revision: number }>(),
    ] as const;
    let writeIndex = 0;
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...githubToolsHandlers(["search", "open"]),
      "environment.configuration.items.put": () => {
        const write = writes.at(writeIndex);
        if (write === undefined) throw new Error("Unexpected extra item PUT.");
        writeIndex += 1;
        return write.promise;
      },
    });
    const page = render(<EnvironmentMcpServersPage />, {
      wrapper: withRouter(harness),
    });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", { name: "github Search" });
    await setupConnectorUser().click(search);
    expect(document.activeElement).toBe(search);
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    });
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Close" }),
    );
    expect(screen.queryByRole("switch", { name: "github Search" })).toBeNull();
    await press("github", "Tools");
    const reopenedSearch = await screen.findByRole("switch", {
      name: "github Search",
    });
    expect(reopenedSearch.getAttribute("aria-checked")).toBe("false");
    await setupConnectorUser().click(
      screen.getByRole("switch", { name: "github Open" }),
    );
    await setupConnectorUser().click(reopenedSearch);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
    page.unmount();

    writes[0].resolve({ outcome: "saved", revision: 5 });
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(2);
    });
    expect(
      harness.paramsOf("environment.configuration.items.put")[1],
    ).toMatchObject({
      revision: 5,
      value: {
        toolToggles: { codex: { search: true, open: false } },
      },
    });
    writes[1].resolve({ outcome: "saved", revision: 6 });
    await settled(harness);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(2);
  });

  it("shows a queued conflict on the remounted page without a toast", async () => {
    negotiateMethods(ALL_METHODS);
    const writes = [
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>(),
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>(),
    ] as const;
    let writeIndex = 0;
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...githubToolsHandlers(["search", "open"]),
      "environment.configuration.items.put": () => {
        const write = writes.at(writeIndex);
        if (write === undefined) throw new Error("Unexpected extra item PUT.");
        writeIndex += 1;
        return write.promise;
      },
    });
    const firstPage = render(<EnvironmentMcpServersPage />, {
      wrapper: withRouter(harness),
    });

    await press("github", "Tools");
    await setupConnectorUser().click(
      await screen.findByRole("switch", { name: "github Search" }),
    );
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    });
    firstPage.unmount();

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await press("github", "Tools");
    await setupConnectorUser().click(
      await screen.findByRole("switch", { name: "github Open" }),
    );
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);

    writes[0].resolve({ outcome: "saved", revision: 5 });
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(2);
    });
    writes[1].resolve({
      outcome: "conflict",
      current: { revision: 6, changedBy: "Teammate", changedAt: 2 },
    });
    await settled(harness);

    expect(
      await screen.findByText("Changed by Teammate a moment ago"),
    ).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps one connector's conflict visible after another connector saves", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({ serverId: "srv-1", name: "github" }),
          declaredServer({ serverId: "srv-2", name: "linear" }),
        ],
        hostServers: [
          hostMcpServer("github", ["search"]),
          hostMcpServer("linear", ["search"]),
        ],
      }),
      "environment.configuration.items.put": ({ key }) =>
        key === "github"
          ? {
              outcome: "conflict" as const,
              current: { revision: 5, changedBy: "Teammate", changedAt: 2 },
            }
          : { outcome: "saved" as const, revision: 5 },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    await press("linear", "Tools");
    await setupConnectorUser().click(
      await screen.findByRole("switch", { name: "github Search" }),
    );
    expect(
      await screen.findByText("Changed by Teammate a moment ago"),
    ).toBeTruthy();

    await setupConnectorUser().click(
      await screen.findByRole("switch", { name: "linear Search" }),
    );
    await settled(harness);

    expect(screen.getByText("Changed by Teammate a moment ago")).toBeTruthy();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toMatchObject([{ key: "github" }, { key: "linear" }]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("rolls back a conflict without retrying and keeps the teammate's issue visible", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...githubToolsHandlers(["search"]),
      "environment.configuration.items.put": () => ({
        outcome: "conflict" as const,
        current: { revision: 5, changedBy: "Teammate", changedAt: 2 },
      }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", { name: "github Search" });
    await setupConnectorUser().click(search);

    expect(
      await screen.findByText("Changed by Teammate a moment ago"),
    ).toBeTruthy();
    expect(search.getAttribute("aria-checked")).toBe("true");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    {
      outcome: "conflict" as const,
      current: { revision: 5, changedBy: "Teammate", changedAt: 2 },
    },
    { outcome: "forbidden" as const },
  ])(
    "toasts once for a late $outcome after the page closes",
    async (result) => {
      negotiateMethods(ALL_METHODS);
      const answer = Promise.withResolvers<typeof result>();
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...githubToolsHandlers(["search"]),
        "environment.configuration.items.put": () => answer.promise,
      });
      const page = render(<EnvironmentMcpServersPage />, {
        wrapper: withRouter(harness),
      });

      await press("github", "Tools");
      await setupConnectorUser().click(
        await screen.findByRole("switch", { name: "github Search" }),
      );
      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.items.put"),
        ).toHaveLength(1);
      });
      page.unmount();
      answer.resolve(result);

      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
      expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
        "Couldn't save these settings.",
      );
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    },
  );

  it("drops queued tool edits on a lost answer, rereads storage, and never retries", async () => {
    negotiateMethods(ALL_METHODS);
    let stored = {
      key: "github",
      revision: 4,
      toolToggles: {} as Record<string, Record<string, boolean>>,
      offFor: [] as string[],
    };
    const lost = Promise.withResolvers<{
      outcome: "saved";
      revision: number;
    }>();
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: stored,
          }),
        ],
        hostServers: [hostMcpServer("github", ["search", "open"])],
      }),
      "environment.configuration.items.put": () => lost.promise,
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", { name: "github Search" });
    await setupConnectorUser().click(search);
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1);
    });
    await setupConnectorUser().click(
      screen.getByRole("switch", { name: "github Open" }),
    );
    stored = {
      ...stored,
      revision: 5,
      toolToggles: { codex: { open: false } },
    };
    lost.reject(new Error("The transport did not answer."));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(
        screen
          .getByRole("switch", { name: "github Search" })
          .getAttribute("aria-checked"),
      ).toBe("true");
      expect(
        screen
          .getByRole("switch", { name: "github Open" })
          .getAttribute("aria-checked"),
      ).toBe("false");
    });
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(1);
    expect(toast.error).toHaveBeenCalledWith("Couldn't save these settings.");
  });

  it("turns a mixed tool off for the provider that had it on when Disable all saves", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: {
              key: "github",
              revision: 4,
              toolToggles: {
                [providerIdToGuiHarnessId("claude-code")]: { search: false },
              },
              offFor: [],
            },
          }),
        ],
        hostServers: [],
        hostServersByProvider: {
          codex: [hostMcpServer("github", ["search", "open"])],
          "claude-code": [hostMcpServer("github", ["search", "open"])],
        },
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", {
      name: "github Search",
    });
    expect(search.getAttribute("aria-checked")).toBe("false");
    expect(
      screen
        .getByRole("switch", { name: "github Open" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Disable all" }),
    );

    expect(screen.getByText("0 of 2")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Enable all" }),
    );
    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toHaveProperty("value.toolToggles", {
        [providerIdToGuiHarnessId("claude-code")]: {
          search: false,
          open: false,
        },
        [providerIdToGuiHarnessId("codex")]: { search: false, open: false },
      });
    });
  });

  it("enables Disable all for a mixed tool that is the only one on anywhere, and saves that provider off", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: {
              key: "github",
              revision: 4,
              toolToggles: {
                [providerIdToGuiHarnessId("claude-code")]: { search: false },
              },
              offFor: [],
            },
          }),
        ],
        hostServers: [],
        hostServersByProvider: {
          codex: [hostMcpServer("github", ["search"])],
          "claude-code": [hostMcpServer("github", ["search"])],
        },
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", {
      name: "github Search",
    });
    expect(search.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("button", { name: "Disable all" })).toHaveProperty(
      "disabled",
      false,
    );

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Disable all" }),
    );

    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toHaveProperty("value.toolToggles", {
        [providerIdToGuiHarnessId("claude-code")]: { search: false },
        [providerIdToGuiHarnessId("codex")]: { search: false },
      });
    });
  });

  it("leaves a mixed tool's providers as stored when another tool is the one saved", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: {
              key: "github",
              revision: 4,
              toolToggles: {
                [providerIdToGuiHarnessId("codex")]: { search: true },
                [providerIdToGuiHarnessId("claude-code")]: { search: false },
              },
              offFor: [],
            },
          }),
        ],
        hostServers: [],
        hostServersByProvider: {
          codex: [hostMcpServer("github", ["search", "open"])],
          "claude-code": [hostMcpServer("github", ["search", "open"])],
        },
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    expect(
      (
        await screen.findByRole("switch", { name: "github Search" })
      ).getAttribute("aria-checked"),
    ).toBe("false");
    const open = screen.getByRole("switch", { name: "github Open" });
    expect(open.getAttribute("aria-checked")).toBe("true");

    await setupConnectorUser().click(open);
    expect(
      screen
        .getByRole("switch", { name: "github Search" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toHaveProperty("value.toolToggles", {
        [providerIdToGuiHarnessId("codex")]: { search: true, open: false },
        [providerIdToGuiHarnessId("claude-code")]: {
          search: false,
          open: false,
        },
      });
    });
  });

  it("writes a shared tool setting only to providers that listed it", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            item: {
              key: "github",
              revision: 4,
              toolToggles: {
                claude: { search: false },
                opencode: { open: false },
              },
              offFor: ["claude"],
            },
          }),
        ],
        hostServers: [],
        hostServersByProvider: {
          codex: [hostMcpServer("github", ["search"])],
        },
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

    await press("github", "Tools");
    const search = await screen.findByRole("switch", { name: "github Search" });
    expect(search.getAttribute("aria-checked")).toBe("true");
    expect(
      screen.queryByRole("switch", { name: "github Codex Search" }),
    ).toBeNull();
    expect(screen.queryByText("Claude Code · Not listed")).toBeNull();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);

    await setupConnectorUser().click(search);
    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({
        environmentId: "env-a",
        kind: "mcp_server",
        key: "github",
        revision: 4,
      });
      expect(writes[0]).toHaveProperty("value.mcpServerId", "srv-1");
      expect(writes[0]).toHaveProperty("value.offFor", ["claude"]);
      expect(writes[0]).toHaveProperty("value.toolToggles", {
        codex: { search: false },
        claude: { search: false },
        opencode: { open: false },
      });
    });
  });

  describe("a server's Tools that cannot be shown", () => {
    /** One server only Claude Code serves, so its Tools section is one provider's. */
    function claudeOnly(): EnvironmentMcpServerDeclaration {
      return declaredServer({
        serverId: "srv-1",
        name: "github",
        item: {
          key: "github",
          revision: 4,
          toolToggles: {},
          offFor: offFor(CAPABLE.filter((id) => id !== "claude-code")),
        },
      });
    }

    it("says the provider's tools could not be read when the read fails, and Retry shows them", async () => {
      negotiateMethods(ALL_METHODS);
      let failing = true;
      const base = handlers({
        servers: () => [claudeOnly()],
        hostServers: [hostMcpServer("github", ["search"])],
      });
      const providersList = base["providers.list"];
      if (providersList === undefined)
        throw new Error("The harness serves providers.list.");
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...base,
        "providers.list": (request) => {
          if (failing && request.native !== null) {
            throw new Error("host unavailable");
          }
          return providersList(request);
        },
      });
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

      await press("github", "Tools");

      expect(await screen.findByText("Couldn't read the tools")).toBeTruthy();

      failing = false;
      await setupConnectorUser().click(
        screen.getByRole("button", { name: "Try again" }),
      );

      expect(
        await screen.findByRole("switch", {
          name: "github Search",
        }),
      ).toBeTruthy();
    });

    it("redials the computer the tools read went to when that read never reached it", async () => {
      negotiateMethods(ALL_METHODS);
      const base = handlers({
        servers: () => [claudeOnly()],
        hostServers: [hostMcpServer("github", ["search"])],
      });
      const providersList = base["providers.list"];
      if (providersList === undefined)
        throw new Error("The harness serves providers.list.");
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...base,
        "providers.list": (request) => {
          if (request.native !== null) {
            return Promise.reject(
              new RetryableTransportError({
                replaySafetyFromKey: false,
                code: "RPC_ERROR",
                message: "The relay did not answer.",
                requestId: "req-tools",
                method: "providers.list",
                fatalDetails: null,
              }),
            );
          }
          return providersList(request);
        },
      });
      const hostId = mockLocalHostEntry.hostId;
      mountTestSelectionAuthority({
        hosts: [
          { hostId, kind: "local", teamOwned: false, route: "relay" as const },
        ],
        localHostId: hostId,
        readyComputers: [hostId],
        pool: "disabled",
      });
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

      await press("github", "Tools");
      expect(await screen.findByText("Couldn't read the tools")).toBeTruthy();

      await setupConnectorUser().click(
        screen.getByRole("button", { name: "Try again" }),
      );

      expect(redialRemoteSessionsFor.mock.calls).toEqual([
        [mockLocalHostEntry.hostId, "user-retry"],
      ]);
    });

    it("says the server is not connected when the current read omits it", async () => {
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => [claudeOnly()],
          hostServers: [hostMcpServer("other", ["search"])],
        }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

      await press("github", "Tools");

      expect(await screen.findByText("Not connected")).toBeTruthy();
      expect(screen.queryByText("No tools listed yet")).toBeNull();
    });
  });
});
