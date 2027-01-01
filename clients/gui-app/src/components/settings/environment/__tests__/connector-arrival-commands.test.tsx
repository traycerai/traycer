import { rereadMountedQueries } from "@/lib/host/reread-mounted-queries";
import { responseTimeoutMessage } from "@traycer-clients/shared/host-transport/transport-config";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { configurationMcpServersKey } from "@/hooks/environment/team/use-mcp-servers";
import { withRouter } from "@/__tests__/connector-router";
import { handlers } from "./environment-mcp-servers-test-support";
import { hostMcpServer, negotiateMethods } from "./mcp-skills-test-support";
import {
  TEAM_TEST_VIEWER,
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";
import { press, settled } from "./environment-connectors-plain-row-support";
import { EnvironmentMcpServersPage } from "../environment-mcp-servers";
import {
  methods,
  servers,
  capturePolls,
  pollTools,
  coldCommand,
  openColdCommand,
  remoteTimeout,
  codexSnapshot,
} from "./connector-arrival-support";

const localTimeout = responseTimeoutMessage(30_000);
it.each([
  ["arrival", localTimeout, 0],
  ["Retry", localTimeout, 0],
  ["arrival", remoteTimeout, 0],
  ["Retry", remoteTimeout, 0],
  ["arrival", localTimeout, 1],
  ["Retry", remoteTimeout, 1],
] as const)(
  "observes cold completion after %s (%s, %i failed snapshots) without another force",
  async (step, timeout, failures) => {
    const ticks = capturePolls();
    const {
      cold,
      ready,
      pending,
      hostServers,
      discoverServer,
      harness,
      recovery,
    } = await openColdCommand(step === "Retry" ? "failed" : "cold");
    if (step === "Retry") {
      await settled(harness);
      await setupConnectorUser().click(
        await screen.findByRole("button", { name: "Retry" }),
      );
      await waitFor(() => expect(discoverServer).toHaveBeenCalledTimes(2));
    }
    hostServers[0] = { ...cold, discoveryPending: true };
    recovery.failures = failures;
    act(() => pending.reject(new Error(timeout)));
    await settled(harness);
    if (failures) await pollTools(ticks, harness);
    hostServers[0] = ready;
    await pollTools(ticks, harness);
    expect(await screen.findByText("Fetch")).toBeTruthy();
    expect(discoverServer).toHaveBeenCalledTimes(step === "Retry" ? 2 : 1);
  },
);

it.each([true, false])(
  "discovers the same command again after turning it off and back on (IDs %s)",
  async (identified) => {
    negotiateMethods(methods);
    const { command, cold, ready } = coldCommand();
    let enabled = true;
    const hostServers: ProviderMcpServer[] = [
      identified ? { ...cold, discoveryId: "first" } : cold,
    ];
    const discoverServer = vi.fn(() => {
      hostServers[0] = { ...ready, discoveryId: hostServers[0].discoveryId };
      return hostServers[0];
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [enabled ? command : { ...command, item: null }],
        providers: ["codex"],
        hostServers,
        discoverServer,
      }),
    );
    const path = "/api/v3/environments/env-a";
    harness.cloudResponses.set(
      `PATCH ${path}/mcp-servers/${command.serverId}`,
      () => ({ status: 200, text: "{}" }),
    );
    harness.cloudResponses.set(`DELETE ${path}/items/mcp_server`, () => {
      enabled = false;
      hostServers.length = 0;
      return { status: 204, text: "" };
    });
    harness.cloudResponses.set(`PUT ${path}/items/mcp_server`, () => {
      enabled = true;
      hostServers.push(identified ? { ...cold, discoveryId: "second" } : cold);
      return {
        status: 200,
        text: JSON.stringify({ item: null, replayed: false, revision: 4 }),
      };
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitFor(() => expect(discoverServer).toHaveBeenCalledOnce());
    await settled(harness);
    await press("docs", "Turn off");
    await screen.findByRole("button", { name: "Turn on docs" });
    await settled(harness);
    await press("docs", "Turn on");
    await waitFor(() => expect(enabled).toBe(true));
    await settled(harness);
    await press("docs", "Tools");
    expect(await screen.findByText("Fetch")).toBeTruthy();
    expect(discoverServer).toHaveBeenCalledTimes(2);
  },
);

it("shows Connecting and disables Retry until a cold command settles", async () => {
  const { pending, ready, hostServers, discoverServer } =
    await openColdCommand("cold");
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(retry.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("Connecting…")).toBeTruthy();
  hostServers[0] = ready;
  act(() => pending.resolve(ready));
  expect(await screen.findByText("Fetch")).toBeTruthy();
  expect(discoverServer).toHaveBeenCalledOnce();
});

it.each(["command", "arguments"])(
  "confirms replacement %s while its provider list is still mounted",
  async (change) => {
    negotiateMethods(methods);
    const { command, cold, ready } = coldCommand();
    let current = command;
    const hostServers = [cold];
    const reads: string[] = [];
    const requests = handlers({
      servers: () => [current],
      providers: ["codex"],
      hostServers,
      discoverServer: () => {
        hostServers[0] = { ...ready, transport: hostServers[0].transport };
        return hostServers[0];
      },
    });
    const list = requests["providers.list"];
    if (!list) throw new Error("missing list");
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...requests,
      "providers.list": (request) => {
        if (request.native) reads.push(request.native.kind);
        return list(request);
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await waitFor(() => expect(reads).toHaveLength(3));
    await settled(harness);
    reads.length = 0;
    current =
      change === "command"
        ? { ...command, command: "docs-replacement" }
        : { ...command, args: ["--new"] };
    hostServers[0] = {
      ...cold,
      transport: { type: "stdio", command: current.command ?? "", env: null },
    };
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: configurationMcpServersKey("env-a", TEAM_TEST_VIEWER),
      }),
    );
    await waitFor(() => expect(reads).toContain("mcpDiscover"));
    await settled(harness);
    // Host discovery checks the last listed definition, including arguments
    // that are absent from the reported transport.
    expect(reads).toEqual(["mcp", "mcpDiscover", "mcp"]);
    await press("docs", "Tools");
    expect(await screen.findByText("Fetch")).toBeTruthy();
  },
);

it.each(["arguments", "command"])(
  "forces each applied listing once when %s change",
  async (change) => {
    for (const hostFirst of [false, true]) {
      negotiateMethods(methods);
      const { command, cold, ready } = coldCommand();
      let current = command;
      const replacement =
        change === "command"
          ? { ...command, command: "another" }
          : { ...command, args: ["--new"] };
      const hostServers = [{ ...cold, discoveryId: "old" }];
      const calls: string[] = [];
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => [current],
          providers: ["codex"],
          hostServers,
          discoverServer: () => {
            const row = hostServers[0];
            calls.push(row.discoveryId);
            hostServers[0] = {
              ...ready,
              transport: row.transport,
              discoveryId: row.discoveryId,
            };
            return hostServers[0];
          },
        }),
      );
      const page = render(<EnvironmentMcpServersPage />, {
        wrapper: withRouter(harness),
      });
      await waitFor(() => expect(calls).toEqual(["old"]));
      await settled(harness);
      const apply = async () => {
        hostServers[0] = {
          ...cold,
          transport: {
            type: "stdio",
            command: replacement.command ?? "",
            env: null,
          },
          discoveryId: "new",
        };
        await act(() =>
          rereadMountedQueries(harness.queryClient, codexSnapshot),
        );
      };
      const edit = async () => {
        current = replacement;
        const snapshots = () =>
          harness.queryClient.getQueryState(codexSnapshot)?.dataUpdateCount ??
          0;
        const previous = snapshots();
        await act(() =>
          harness.queryClient.invalidateQueries({
            queryKey: configurationMcpServersKey("env-a", TEAM_TEST_VIEWER),
          }),
        );
        if (!hostFirst)
          await waitFor(() => expect(snapshots()).toBeGreaterThan(previous));
        await settled(harness);
      };
      if (hostFirst) {
        await apply();
        await edit();
      } else {
        await edit();
        await apply();
      }
      await waitFor(() => expect(calls).toEqual(["old", "new"]));
      await settled(harness);
      await press("docs", "Tools");
      expect(await screen.findByText("Fetch")).toBeTruthy();
      expect(calls).toEqual(["old", "new"]);
      page.unmount();
    }
  },
);

it("discovers on credential readiness even before a background slot opens", async () => {
  negotiateMethods(methods);
  const waiting = {
    ...hostMcpServer("docs", []),
    status: "config_only" as const,
    configOnly: true,
  };
  const hostServers: ProviderMcpServer[] = [{ ...waiting, discoveryId: null }];
  let available = false;
  const started = vi.fn(() => ({
    ...hostMcpServer("docs", ["fetch"]),
    discoveryId: "ready",
  }));
  const requests = handlers({
    servers,
    providers: ["codex"],
    hostServers,
    discoverServer: () => {
      if (available) hostServers[0] = started();
      return hostServers[0];
    },
  });
  const harness = mountSignedInTeamPage(poolSource("editor"), requests);
  render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
  await press("docs", "Tools");
  await screen.findByText("Not checked yet");
  await settled(harness);
  available = true;
  hostServers[0] = { ...waiting, discoveryId: "ready" };
  await act(() => rereadMountedQueries(harness.queryClient, codexSnapshot));
  expect(await screen.findByText("Fetch")).toBeTruthy();
  expect(started).toHaveBeenCalledOnce();
});

it("uses a new snapshot after a stale-target refusal between list and force", async () => {
  negotiateMethods(methods);
  const { command, cold, ready } = coldCommand();
  const hostServers = [{ ...cold, discoveryId: "first" }];
  const forced: string[] = [];
  const requests = handlers({
    servers: () => [command],
    hostServers,
    providers: ["codex"],
  });
  const list = requests["providers.list"];
  if (!list) throw new Error("missing list");
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...requests,
    "providers.list": (request) => {
      if (request.native?.kind === "mcpDiscover") {
        forced.push(hostServers[0].discoveryId);
        if (forced.length === 1) {
          hostServers[0] = { ...cold, discoveryId: "new" };
          return {
            providers: [],
            native: {
              ok: false as const,
              code: "unsupported_action" as const,
              detail: "This changed. Open the list again.",
            },
          };
        }
        hostServers[0] = { ...ready, discoveryId: "new" };
      }
      return list(request);
    },
  });
  render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
  await press("docs", "Tools");
  expect(await screen.findByText("Fetch")).toBeTruthy();
  await settled(harness);
  expect(forced).toEqual(["first", "new"]);
});
