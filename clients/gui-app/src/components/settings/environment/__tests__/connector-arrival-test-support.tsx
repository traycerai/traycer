import * as intervals from "@/lib/dom/visible-interval";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import { act, render, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import { withRouter } from "@/__tests__/connector-router";
import { providersNativeQueryKeys } from "@/lib/query-keys/providers-native-query-keys";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
  WINDOW_HOST_ID,
} from "./mcp-skills-test-support";
import {
  type TeamPageHarness,
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";
import { press, settled } from "./environment-connectors-plain-row-support";
import { EnvironmentMcpServersPage } from "../environment-mcp-servers";

export const methods = {
  ...ALL_METHODS,
  "providers.list": { major: 10, minor: 25 },
};

export const servers = () => [
  declaredServer({ serverId: "srv-a", name: "docs" }),
  declaredServer({ serverId: "srv-b", name: "disabled", item: null }),
];

export function capturePolls() {
  const ticks = new Set<() => void>();
  const original = intervals.startVisibleInterval;
  vi.spyOn(intervals, "startVisibleInterval").mockImplementation((options) => {
    if (options.intervalMs !== 800) return original(options);
    // Drive ticks explicitly, keeping the real catch-up on show.
    const stop = original({ ...options, intervalMs: 60_000 });
    ticks.add(options.tick);
    return () => {
      stop();
      ticks.delete(options.tick);
    };
  });
  return ticks;
}

export async function pollTools(
  ticks: ReadonlySet<() => void>,
  harness: TeamPageHarness,
) {
  await waitFor(() => expect(ticks.size).toBeGreaterThan(0));
  act(() => {
    for (const tick of [...ticks]) tick();
  });
  await settled(harness);
}

export function coldCommand() {
  const command = declaredServer({
    name: "docs",
    serverId: "770e8400-e29b-41d4-a716-446655440200",
    transport: "stdio",
    url: null,
    command: "docs-cli",
  });
  const cold: ProviderMcpServer = {
    ...hostMcpServer("docs", []),
    status: "config_only",
    configOnly: true,
    transport: { type: "stdio", command: "docs-cli", env: null },
  };
  const ready = {
    ...hostMcpServer("docs", ["fetch"]),
    transport: cold.transport,
  };
  return { command, cold, ready };
}

export async function openColdCommand(start: "cold" | "failed" | "running") {
  negotiateMethods(methods);
  const { command, cold: initial, ready: answer } = coldCommand();
  const cold = { ...initial, discoveryId: "command" };
  const ready = { ...answer, discoveryId: cold.discoveryId };
  const pending = Promise.withResolvers<ProviderMcpServer>();
  const discoverServer = vi.fn(() => pending.promise);
  const hostServers: ProviderMcpServer[] = [
    { ...cold, discoveryPending: start === "running" },
  ];
  if (start === "failed") {
    const failure = {
      ...cold,
      status: "error" as const,
      statusDetail: "HTTP 503",
    };
    discoverServer.mockImplementationOnce(() => {
      hostServers[0] = failure;
      return Promise.resolve(failure);
    });
  }
  const recovery = { failures: 0, reads: 0 };
  const requests = handlers({
    servers: () => [command],
    providers: ["codex"],
    hostServers,
    discoverServer,
  });
  const list = requests["providers.list"];
  if (!list) throw new Error("missing list");
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...requests,
    "providers.list": (request) => {
      if (request.native?.kind === "mcp" && discoverServer.mock.calls.length) {
        recovery.reads++;
        if (recovery.failures > 0) {
          recovery.failures--;
          throw new Error("snapshot unavailable");
        }
      }
      return list(request);
    },
  });
  const rendered = render(<EnvironmentMcpServersPage />, {
    wrapper: withRouter(harness),
  });
  await waitFor(() => expect(discoverServer).toHaveBeenCalledOnce());
  await press("docs", "Tools");
  return {
    rendered,
    cold,
    ready,
    pending,
    hostServers,
    discoverServer,
    harness,
    recovery,
  };
}

export const remoteTimeout =
  "Remote unary 'providers.list' timed out awaiting a response";

export async function watchTimedOutCommand(start: "running" | "cold") {
  const ticks = capturePolls();
  const rig = await openColdCommand(start);
  const { cold, hostServers, harness, pending } = rig;
  const arrival = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(arrival + 30_000);
  hostServers[0] = { ...cold, discoveryPending: true };
  act(() => pending.reject(new Error(remoteTimeout)));
  await settled(harness);
  await waitFor(() => expect(ticks.size).toBeGreaterThan(0));
  async function pollAt(seconds: number) {
    clock.mockReturnValue(arrival + seconds * 1000);
    await pollTools(ticks, harness);
  }
  return { ...rig, ticks, pollAt, clock, arrival };
}

export const codexSnapshot = providersNativeQueryKeys.mcpList(WINDOW_HOST_ID, {
  providerId: "codex",
  scope: "global",
  workspaceRoot: null,
  account: "environment",
});
