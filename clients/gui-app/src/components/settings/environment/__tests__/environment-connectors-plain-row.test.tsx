import "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ConfigurationSourceBoundary } from "@/components/settings/environment/configuration-source-boundary";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
  EMPTY_ACTION_SNAPSHOT,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  TOOLS_ACTION_SNAPSHOT,
} from "./environment-connectors-support";
import { hostMcpServer, reachableHost } from "./mcp-skills-test-support";
import { windowHostBoundary } from "./team-configuration-test-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  mountConnectorReturns,
  wireEnvelope,
  type WireCall,
} from "./connector-return-runtime-test-support";
import {
  REVISION_POLL_MS,
  catalogueEntryById,
  defaultSlackDisconnectedService,
  defaultSlackStartEntry,
  expectWaitingRow,
  mountEnvPage,
  serverDeclaration,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  connectorsNamed,
  choose,
  connectorNamed,
  expectTile,
  isTile,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";

function pressConnectOn(label: string): void {
  const row = connectorNamed(label);
  choose(row, "Connect");
}

function pressCancelOn(label: string): void {
  const row = connectorNamed(label);
  fireEvent.click(within(row).getByRole("button", { name: "Cancel" }));
}

function serviceOrderNames(names: readonly string[]): string[] {
  const set = new Set(names);
  return screen.getAllByRole("listitem").flatMap((item) => {
    const match = names.find(
      (name) => within(item).queryByText(name, { exact: true }) !== null,
    );
    return match !== undefined && set.has(match) ? [match] : [];
  });
}

describe("One plain row during start and refresh", () => {
  it("shows only the waiting Slack row with Cancel when the disabled entry refreshes before the service list catches up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);

    let slackEntryCreated = false;
    let revision = "1";
    let revisionReads = 0;
    let mcpServerReads = 0;
    const slackEntry = defaultSlackStartEntry();
    const justStartedEntry = startedOAuthAuthnServer(slackEntry);
    const harness = mountEnvPage({
      servers: () => (slackEntryCreated ? [slackEntry] : []),
      hostServers: [],
      revision: () => {
        revisionReads += 1;
        return revision;
      },
      mcpServers: () => {
        mcpServerReads += 1;
        return { servers: slackEntryCreated ? [justStartedEntry] : [] };
      },
      services: () => ({ connectors: [defaultSlackDisconnectedService()] }),
    });

    const { wire, runtime } = await mountConnectorReturns(harness, {
      start: () => {
        slackEntryCreated = true;
        revision = "2";
        return null;
      },
    });

    render(
      <ConfigurationSourceBoundary
        target={{ kind: "team", environmentId: "env-a" }}
        section="mcp-servers"
      >
        <EnvironmentMcpServersPage />
      </ConfigurationSourceBoundary>,
      { wrapper: harness.Wrapper },
    );

    await screen.findByText("Slack", { exact: true });
    await waitFor(() => expect(revisionReads).toBeGreaterThan(0));
    pressConnectOn("Slack");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    const readsBeforePoll = mcpServerReads;
    expectWaitingRow(connectorNamed("Slack"), "Slack");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REVISION_POLL_MS);
    });
    await waitFor(() =>
      expect(mcpServerReads).toBeGreaterThan(readsBeforePoll),
    );

    expectWaitingRow(connectorNamed("Slack"), "Slack");

    pressCancelOn("Slack");
    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toHaveLength(1),
    );
    await waitForOffer(() => {
      expect(isTile(connectorNamed("Slack"))).toBe(true);
    });
  });

  it("keeps the single waiting Slack row and working Cancel while the service read stays held open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);

    let slackEntryCreated = false;
    let holdServices = false;
    let revision = "1";
    let revisionReads = 0;
    let mcpServerReads = 0;
    const heldServices = Promise.withResolvers<unknown>();
    onTestFinished(() =>
      heldServices.resolve({ connectors: [defaultSlackDisconnectedService()] }),
    );
    const slackEntry = defaultSlackStartEntry();
    const justStartedEntry = startedOAuthAuthnServer(slackEntry);
    const harness = mountEnvPage({
      servers: () => (slackEntryCreated ? [slackEntry] : []),
      hostServers: [],
      revision: () => {
        revisionReads += 1;
        return revision;
      },
      mcpServers: () => {
        mcpServerReads += 1;
        return { servers: slackEntryCreated ? [justStartedEntry] : [] };
      },
      services: () =>
        holdServices
          ? heldServices.promise
          : { connectors: [defaultSlackDisconnectedService()] },
    });

    const { wire, runtime } = await mountConnectorReturns(harness, {
      start: () => {
        slackEntryCreated = true;
        revision = "2";
        holdServices = true;
        return null;
      },
    });

    render(
      <ConfigurationSourceBoundary
        target={{ kind: "team", environmentId: "env-a" }}
        section="mcp-servers"
      >
        <EnvironmentMcpServersPage />
      </ConfigurationSourceBoundary>,
      { wrapper: harness.Wrapper },
    );

    await screen.findByText("Slack", { exact: true });
    await waitFor(() => expect(revisionReads).toBeGreaterThan(0));
    pressConnectOn("Slack");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    const readsBeforePoll = mcpServerReads;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REVISION_POLL_MS);
    });
    await waitFor(() =>
      expect(mcpServerReads).toBeGreaterThan(readsBeforePoll),
    );

    expectWaitingRow(connectorNamed("Slack"), "Slack");
    pressCancelOn("Slack");
    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toHaveLength(1),
    );
    await waitForOffer(() => {
      expect(isTile(connectorNamed("Slack"))).toBe(true);
    });
    heldServices.resolve({ connectors: [defaultSlackDisconnectedService()] });
  });

  it("requests both entry and service lists again right after start without focus or poll", async () => {
    let slackEntryCreated = false;
    let mcpServerReads = 0;
    let serviceReads = 0;
    let serversAtStart = -1;
    let servicesAtStart = -1;
    const slackEntry = defaultSlackStartEntry();
    const justStartedEntry = startedOAuthAuthnServer(slackEntry);
    const harness = mountEnvPage({
      servers: () => (slackEntryCreated ? [slackEntry] : []),
      hostServers: [],
      revision: () => "1",
      mcpServers: () => {
        mcpServerReads += 1;
        return { servers: slackEntryCreated ? [justStartedEntry] : [] };
      },
      services: () => {
        serviceReads += 1;
        return {
          connectors: [
            slackEntryCreated
              ? slackServiceRow(SELECTED_TOOLS_SERVER_ID, false)
              : defaultSlackDisconnectedService(),
          ],
        };
      },
    });
    const { runtime } = await mountConnectorReturns(harness, {
      start: () => {
        serversAtStart = mcpServerReads;
        servicesAtStart = serviceReads;
        slackEntryCreated = true;
        return null;
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByText("Slack", { exact: true });
    await waitFor(() => {
      expect(mcpServerReads).toBeGreaterThan(0);
      expect(serviceReads).toBeGreaterThan(0);
    });

    pressConnectOn("Slack");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    await waitFor(() => {
      expect(mcpServerReads).toBe(serversAtStart + 1);
      expect(serviceReads).toBe(servicesAtStart + 1);
    });
    expectWaitingRow(connectorNamed("Slack"), "Slack");
  });

  it("opens the browser while both refreshes, already requested, are still pending", async () => {
    let slackEntryCreated = false;
    let holdRefreshes = false;
    let mcpServerReads = 0;
    let serviceReads = 0;
    let serversAtStart = -1;
    let servicesAtStart = -1;
    let settledServers = false;
    let settledServices = false;
    const heldServers = Promise.withResolvers<unknown>();
    const heldServices = Promise.withResolvers<unknown>();
    const slackEntry = defaultSlackStartEntry();
    const justStartedEntry = startedOAuthAuthnServer(slackEntry);
    onTestFinished(() => {
      heldServers.resolve({ servers: [justStartedEntry] });
      heldServices.resolve({
        connectors: [slackServiceRow(SELECTED_TOOLS_SERVER_ID, false)],
      });
    });

    const harness = mountEnvPage({
      servers: () => (slackEntryCreated ? [slackEntry] : []),
      hostServers: [],
      revision: () => "1",
      mcpServers: () => {
        mcpServerReads += 1;
        if (!holdRefreshes) return { servers: [] };
        return heldServers.promise.then((value) => {
          settledServers = true;
          return value;
        });
      },
      services: () => {
        serviceReads += 1;
        if (!holdRefreshes) {
          return { connectors: [defaultSlackDisconnectedService()] };
        }
        return heldServices.promise.then((value) => {
          settledServices = true;
          return value;
        });
      },
    });
    const { runtime } = await mountConnectorReturns(harness, {
      start: () => {
        serversAtStart = mcpServerReads;
        servicesAtStart = serviceReads;
        slackEntryCreated = true;
        holdRefreshes = true;
        return null;
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByText("Slack", { exact: true });
    await waitFor(() => {
      expect(mcpServerReads).toBeGreaterThan(0);
      expect(serviceReads).toBeGreaterThan(0);
    });

    pressConnectOn("Slack");
    await waitFor(() => {
      expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]);
      expect(mcpServerReads).toBe(serversAtStart + 1);
      expect(serviceReads).toBe(servicesAtStart + 1);
    });
    expect(settledServers).toBe(false);
    expect(settledServices).toBe(false);
    const row = connectorNamed("Slack");
    expectWaitingRow(row, "Slack");
    fireEvent.keyDown(
      within(row).getByRole("button", { name: "Having trouble?" }),
      { key: "Enter" },
    );
    const copyLink = screen.getByRole("menuitem", { name: "Copy link" });
    expect(copyLink.getAttribute("aria-disabled")).toBeNull();
    fireEvent.keyDown(copyLink, { key: "Escape" });

    heldServers.resolve({ servers: [justStartedEntry] });
    heldServices.resolve({
      connectors: [slackServiceRow(SELECTED_TOOLS_SERVER_ID, false)],
    });
    await waitFor(() => {
      expect(settledServers).toBe(true);
      expect(settledServices).toBe(true);
    });
    expectWaitingRow(connectorNamed("Slack"), "Slack");
  });

  it.each(["start", "launch"] as const)(
    "refreshes only once from Cancel when cancelled during %s",
    async (stage) => {
      let mcpServerReads = 0;
      let serviceReads = 0;
      let serversAtStart = 0;
      let servicesAtStart = 0;
      const heldStart = Promise.withResolvers<EnvironmentTransportAnswer>();
      const startEntered = Promise.withResolvers<void>();
      const heldLaunch = Promise.withResolvers<void>();
      const launchEntered = Promise.withResolvers<void>();
      const startCalls: WireCall[] = [];
      const authorizeResult = {
        kind: "authorize",
        url: "https://slack.com/oauth/authorize?state=wire-launch",
        launchNonce: WIRE_LAUNCH_NONCE,
      };
      onTestFinished(() => {
        const recorded = startCalls.at(0);
        if (recorded !== undefined) {
          heldStart.resolve(
            wireEnvelope(recorded, authorizeResult, WIRE_PHASE_ID),
          );
        }
        heldLaunch.resolve();
      });

      const harness = mountEnvPage({
        servers: () => [],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => {
          mcpServerReads += 1;
          return { servers: [] };
        },
        services: () => {
          serviceReads += 1;
          return { connectors: [defaultSlackDisconnectedService()] };
        },
      });
      const { wire, runtime } = await mountConnectorReturns(harness, {
        start: (call) => {
          serversAtStart = mcpServerReads;
          servicesAtStart = serviceReads;
          startCalls.push(call);
          startEntered.resolve();
          return stage === "start" ? heldStart.promise : null;
        },
        launch:
          stage === "launch"
            ? async () => {
                launchEntered.resolve();
                await heldLaunch.promise;
              }
            : "opens",
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await screen.findByText("Slack", { exact: true });
      await waitFor(() => {
        expect(mcpServerReads).toBeGreaterThan(0);
        expect(serviceReads).toBeGreaterThan(0);
      });

      pressConnectOn("Slack");
      if (stage === "start") {
        await startEntered.promise;
      } else {
        await launchEntered.promise;
      }
      expect(mcpServerReads).toBe(serversAtStart);
      expect(serviceReads).toBe(servicesAtStart);

      pressCancelOn("Slack");
      await waitFor(() =>
        expect(
          wire.attemptCalls().filter((call) => call.operation === "cancel"),
        ).toHaveLength(1),
      );
      await waitFor(() => {
        expect(mcpServerReads).toBe(serversAtStart + 1);
        expect(serviceReads).toBe(servicesAtStart + 1);
      });

      if (stage === "start") {
        const recorded = startCalls.at(0);
        if (recorded === undefined) throw new Error("start was never entered.");
        heldStart.resolve(
          wireEnvelope(recorded, authorizeResult, WIRE_PHASE_ID),
        );
      } else {
        heldLaunch.resolve();
      }
      await act(async () => {});
      expect(mcpServerReads).toBe(serversAtStart + 1);
      expect(serviceReads).toBe(servicesAtStart + 1);
      if (stage === "start") expect(runtime.opened).toEqual([]);
    },
  );

  it("asks for no refresh from start when Cancel is pressed while browser launch and cancel are both unsettled", async () => {
    let mcpServerReads = 0;
    let serviceReads = 0;
    let serversAtStart = 0;
    let servicesAtStart = 0;
    const heldLaunch = Promise.withResolvers<void>();
    const launchEntered = Promise.withResolvers<void>();
    const heldCancel = Promise.withResolvers<EnvironmentTransportAnswer>();
    const cancelEntered = Promise.withResolvers<void>();
    const cancelCalls: WireCall[] = [];
    onTestFinished(() => {
      heldLaunch.resolve();
      const recorded = cancelCalls.at(0);
      if (recorded !== undefined) {
        heldCancel.resolve(
          wireEnvelope(recorded, { kind: "cancelled" }, WIRE_PHASE_ID),
        );
      }
    });

    const harness = mountEnvPage({
      servers: () => [],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => {
        mcpServerReads += 1;
        return { servers: [] };
      },
      services: () => {
        serviceReads += 1;
        return { connectors: [defaultSlackDisconnectedService()] };
      },
    });
    await mountConnectorReturns(harness, {
      start: () => {
        serversAtStart = mcpServerReads;
        servicesAtStart = serviceReads;
        return null;
      },
      attempt: (call, operation) => {
        if (operation !== "cancel") return null;
        cancelCalls.push(call);
        cancelEntered.resolve();
        return heldCancel.promise;
      },
      launch: async () => {
        launchEntered.resolve();
        await heldLaunch.promise;
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByText("Slack", { exact: true });
    await waitFor(() => {
      expect(mcpServerReads).toBeGreaterThan(0);
      expect(serviceReads).toBeGreaterThan(0);
    });

    pressConnectOn("Slack");
    await launchEntered.promise;
    expect(mcpServerReads).toBe(serversAtStart);
    expect(serviceReads).toBe(servicesAtStart);

    pressCancelOn("Slack");
    await cancelEntered.promise;
    const connectorMutations = {
      mutationKey: environmentMutationKeys.connectorReturn(),
    };
    expect(harness.queryClient.isMutating(connectorMutations)).toBe(2);

    heldLaunch.resolve();
    await heldLaunch.promise;
    await waitFor(() =>
      expect(harness.queryClient.isMutating(connectorMutations)).toBe(1),
    );
    expect(mcpServerReads).toBe(serversAtStart);
    expect(serviceReads).toBe(servicesAtStart);

    const recordedCancel = cancelCalls.at(0);
    if (recordedCancel === undefined) {
      throw new Error("cancel was never entered.");
    }
    heldCancel.resolve(
      wireEnvelope(recordedCancel, { kind: "cancelled" }, WIRE_PHASE_ID),
    );
    await waitFor(() =>
      expect(harness.queryClient.isMutating(connectorMutations)).toBe(0),
    );
    expect(mcpServerReads).toBe(serversAtStart + 1);
    expect(serviceReads).toBe(servicesAtStart + 1);
  });

  it("refreshes once when the start answer is lost while live, and not again on focus", async () => {
    let slackEntryCreated = false;
    let mcpServerReads = 0;
    let serviceReads = 0;
    let serversAtStart = -1;
    let servicesAtStart = -1;
    const startEntered = Promise.withResolvers<void>();
    const slackEntry = defaultSlackStartEntry();
    const justStartedEntry = startedOAuthAuthnServer(slackEntry);
    const harness = mountEnvPage({
      servers: () => (slackEntryCreated ? [slackEntry] : []),
      hostServers: [],
      revision: () => "1",
      mcpServers: () => {
        mcpServerReads += 1;
        return { servers: slackEntryCreated ? [justStartedEntry] : [] };
      },
      services: () => {
        serviceReads += 1;
        return { connectors: [defaultSlackDisconnectedService()] };
      },
    });
    const { wire } = await mountConnectorReturns(harness, {
      start: () => {
        serversAtStart = mcpServerReads;
        servicesAtStart = serviceReads;
        slackEntryCreated = true;
        startEntered.resolve();
        return Promise.reject(new Error("The transport did not answer."));
      },
      attempt: (call, operation) =>
        operation === "status"
          ? wireEnvelope(call, { kind: "pending" }, WIRE_PHASE_ID)
          : null,
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByText("Slack", { exact: true });
    await waitFor(() => {
      expect(mcpServerReads).toBeGreaterThan(0);
      expect(serviceReads).toBeGreaterThan(0);
    });

    pressConnectOn("Slack");
    await startEntered.promise;
    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "status"),
      ).toHaveLength(1),
    );
    await waitFor(() => {
      expect(mcpServerReads).toBe(serversAtStart + 1);
      expect(serviceReads).toBe(servicesAtStart + 1);
    });
    expect(standingOf(connectorNamed("Slack"))).toBe("Checking Slack");

    act(() => {
      refreshConnectorReturns();
    });
    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "status"),
      ).toHaveLength(2),
    );
    expect(mcpServerReads).toBe(serversAtStart + 1);
    expect(serviceReads).toBe(servicesAtStart + 1);
  });

  it("shows a plain enabled row in original order and keeps the empty host line after Cancel and reopening", async () => {
    windowHostBoundary.hostId = reachableHost.hostId;
    let slackEntryCreated = false;
    const slackEntry = defaultSlackStartEntry();
    const justStartedEntry = startedOAuthAuthnServer(slackEntry);
    const harness = mountEnvPage({
      servers: () => (slackEntryCreated ? [slackEntry] : []),
      hostServers: [hostMcpServer("local-only", [])],
      revision: () => "1",
      mcpServers: () => ({
        servers: slackEntryCreated ? [justStartedEntry] : [],
      }),
      services: () => ({
        connectors: [
          {
            catalogueId: "linear",
            tools: { status: "disconnected", serverId: null },
            events: { status: "disconnected", installs: [] },
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
          slackEntryCreated
            ? slackServiceRow(SELECTED_TOOLS_SERVER_ID, false)
            : defaultSlackDisconnectedService(),
          {
            catalogueId: "sentry",
            tools: { status: "disconnected", serverId: null },
            events: { status: "disconnected", installs: [] },
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    });

    const { wire, runtime } = await mountConnectorReturns(harness, {
      start: () => {
        slackEntryCreated = true;
        return null;
      },
    });

    const first = render(<EnvironmentMcpServersPage />, {
      wrapper: harness.Wrapper,
    });
    await screen.findByText("Slack", { exact: true });
    expect(
      await screen.findByText(
        (_content, element) =>
          element?.textContent ===
          "1 server on this computer only, not in Acme · See it on Codex ▸ MCP",
      ),
    ).toBeTruthy();
    expect(serviceOrderNames(["Linear", "Slack", "Sentry"])).toEqual([
      "Linear",
      "Slack",
      "Sentry",
    ]);

    pressConnectOn("Slack");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    pressCancelOn("Slack");
    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toHaveLength(1),
    );
    await waitForOffer(() => {
      expectTile("Slack");
    });

    first.unmount();
    harness.queryClient.clear();
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await screen.findByText("Slack", { exact: true });
    expect(
      await screen.findByText(
        (_content, element) =>
          element?.textContent ===
          "1 server on this computer only, not in Acme · See it on Codex ▸ MCP",
      ),
    ).toBeTruthy();
    expect(serviceOrderNames(["Linear", "Slack", "Sentry"])).toEqual([
      "Linear",
      "Slack",
      "Sentry",
    ]);
    expectTile("Slack");
  });

  it("reuses the existing entry without a second create when Connect is pressed again on the plain row after Cancel", async () => {
    const linear = catalogueEntryById("linear");
    const linearEntry = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "linear",
      linear.url,
      null,
    );
    const justStartedLinear = startedOAuthAuthnServer(linearEntry);
    let created = false;
    let createPosts = 0;

    const harness = mountEnvPage({
      servers: () => (created ? [linearEntry] : []),
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: created ? [justStartedLinear] : [] }),
      services: () => ({
        connectors: [
          {
            catalogueId: "linear",
            tools: {
              status: "disconnected",
              serverId: created ? SELECTED_TOOLS_SERVER_ID : null,
            },
            events: null,
            actionSnapshot: created
              ? TOOLS_ACTION_SNAPSHOT
              : EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    });
    harness.cloudResponses.set(`POST ${MCP_SERVERS_PATH}`, () => {
      createPosts += 1;
      created = true;
      return {
        status: 201,
        text: JSON.stringify({ server: justStartedLinear }),
      };
    });

    const { wire, runtime } = await mountConnectorReturns(harness, {});

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByText("Linear", { exact: true });

    pressConnectOn("Linear");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(createPosts).toBe(1);
    expect(wire.prepares().at(0)?.body).toMatchObject({
      selection: { serverId: SELECTED_TOOLS_SERVER_ID },
    });

    pressCancelOn("Linear");
    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toHaveLength(1),
    );
    await waitForOffer(() => {
      expectTile("Linear");
    });

    pressConnectOn("Linear");
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
    expect(createPosts).toBe(1);
    expect(wire.prepares()).toHaveLength(2);
    expect(wire.prepares().at(1)?.body).toMatchObject({
      selection: {
        catalogueId: "linear",
        part: "tools",
        serverId: SELECTED_TOOLS_SERVER_ID,
      },
    });
    expectWaitingRow(connectorNamed("Linear"), "Linear");
    expect(connectorsNamed("Linear")).toHaveLength(1);
  });
});
