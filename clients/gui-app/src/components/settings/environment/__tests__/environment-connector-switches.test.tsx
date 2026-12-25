import {
  ALL_METHODS,
  handlers,
  serverRow,
} from "./environment-mcp-servers-test-support";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import { answersShown } from "@/lib/query/answers-shown";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import {
  CONNECTOR_SERVICES_PATH,
  SELECTED_TOOLS_SERVER_ID,
  TOOLS_ACTION_SNAPSHOT,
} from "./environment-connectors-support";
import {
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";

/** How often the row of each name was drawn: a row draws one mark. */
const rowDraws = vi.hoisted(() => new Map<string, number>());

vi.mock(
  "@/components/settings/environment/connector-mark",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/environment/connector-mark")
      >();
    const drawMark = actual.ConnectorMark;
    return {
      ...actual,
      ConnectorMark: (props: Parameters<typeof drawMark>[0]) => {
        rowDraws.set(props.name, (rowDraws.get(props.name) ?? 0) + 1);
        return drawMark(props);
      },
    };
  },
);

const ITEM_WRITE = "/api/v3/environments/env-a/items/mcp_server";

interface Connector {
  /** What its row and its switch are called. */
  readonly label: string;
  readonly key: string;
  readonly serverId: string;
  readonly url: string;
}

/** What the service holds of the connector. */
interface ConnectorService {
  on: boolean;
  written: boolean;
  /** When the row's snapshot is from: a write moves it. */
  updatedAt: string;
  /** Holds the answer to a switch-off. */
  offGate: Promise<void>;
  /** Holds the connected services' next answers. */
  servicesGate: Promise<void>;
}

const PLAIN: Connector = {
  label: "github",
  key: "github",
  serverId: "srv-1",
  url: "https://mcp.example.com/github",
};

/** Listed beside the connector under test, and never pressed. */
const NEIGHBOUR = declaredServer({
  serverId: "srv-neighbour",
  name: "neighbour",
  url: "https://mcp.example.com/neighbour",
  credential: {
    kind: "secret",
    secretId: "sec-2",
    secretName: "Neighbour token",
    owned: true,
  },
  item: { key: "neighbour", revision: 1, toolToggles: {}, offFor: [] },
});

/** A catalogue service under a name of its own: switching it off sends the snapshot its row was drawn from. */
function guarded(): Connector {
  const entry = CONNECTOR_CATALOGUE.find(({ id }) => id === "linear");
  if (entry === undefined)
    throw new Error("Linear is missing from the catalogue.");
  return {
    label: "team-linear",
    key: "team-linear",
    serverId: SELECTED_TOOLS_SERVER_ID,
    url: entry.url,
  };
}

/** The page over a connector and its neighbour, on a service that holds each read after a write. */
function mountConnector(connector: Connector, startsOn: boolean) {
  negotiateMethods(ALL_METHODS);
  const reread = Promise.withResolvers<void>();
  const service: ConnectorService = {
    on: startsOn,
    written: false,
    updatedAt: TOOLS_ACTION_SNAPSHOT.tools.updatedAt,
    offGate: Promise.resolve(),
    servicesGate: Promise.resolve(),
  };
  const save = (on: boolean) => {
    service.on = on;
    service.written = true;
  };
  const declared = () =>
    declaredServer({
      serverId: connector.serverId,
      name: connector.key,
      url: connector.url,
      credential: {
        kind: "secret",
        secretId: "sec-1",
        secretName: "Token",
        owned: true,
      },
      item: service.on
        ? { key: connector.key, revision: 4, toolToggles: {}, offFor: [] }
        : null,
    });
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...handlers({ servers: () => [declared(), NEIGHBOUR], hostServers: [] }),
    "environment.configuration.mcpServers.list": async () => {
      if (service.written) await reread.promise;
      return { servers: [declared(), NEIGHBOUR] };
    },
    "environment.configuration.items.put": () => {
      save(true);
      return { outcome: "saved", revision: 5 };
    },
    "environment.configuration.items.delete": async () => {
      await service.offGate;
      save(false);
      return { outcome: "saved", revision: null };
    },
  });
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, async () => {
    await service.servicesGate;
    const { tools } = TOOLS_ACTION_SNAPSHOT;
    return {
      status: 200,
      text: JSON.stringify({
        connectors:
          connector === PLAIN
            ? []
            : [
                {
                  catalogueId: "linear",
                  tools: { status: "connected", serverId: connector.serverId },
                  events: null,
                  actionSnapshot: {
                    ...TOOLS_ACTION_SNAPSHOT,
                    tools: { ...tools, updatedAt: service.updatedAt },
                  },
                },
              ],
      }),
    };
  });
  harness.cloudResponses.set(
    `PATCH /api/v3/environments/env-a/mcp-servers/${connector.serverId}`,
    () => ({
      status: 200,
      text: JSON.stringify({ server: authnMcpServer(declared()) }),
    }),
  );
  return { harness, service, answerReread: () => reread.resolve() };
}

function connectorSwitch(connector: Connector): HTMLElement {
  return within(serverRow(connector.label)).getByRole("switch");
}

/** Each value the connector's switch draws from now on, one entry per change. */
function drawnFromNow(connector: Connector): (string | null)[] {
  const read = () => connectorSwitch(connector).getAttribute("aria-checked");
  const drawn = [read()];
  const page = new MutationObserver(() => {
    const now = read();
    if (drawn.at(-1) !== now) drawn.push(now);
  });
  page.observe(document.body, {
    attributes: true,
    childList: true,
    subtree: true,
  });
  onTestFinished(() => page.disconnect());
  return drawn;
}

function itemWrites(harness: TeamPageHarness): number {
  return harness.cloudRequests.filter(
    (request) =>
      request.method !== "GET" && new URL(request.url).pathname === ITEM_WRITE,
  ).length;
}

/** The snapshots the writes sent so far carried, oldest first. */
function sentSnapshotTimes(harness: TeamPageHarness): string[] {
  return harness.cloudRequests.flatMap(({ body }) =>
    [...JSON.stringify(body ?? null).matchAll(/"updatedAt":"([^"]+)"/g)].map(
      ([, updatedAt]) => updatedAt,
    ),
  );
}

describe("a connector's switch", () => {
  it.each([
    { kind: "plain", connector: PLAIN, startsOn: true },
    { kind: "plain", connector: PLAIN, startsOn: false },
    { kind: "guarded", connector: guarded(), startsOn: true },
    { kind: "guarded", connector: guarded(), startsOn: false },
  ])(
    "moves a $kind connector once, from on: $startsOn",
    async ({ connector, startsOn }) => {
      const { harness, answerReread } = mountConnector(connector, startsOn);
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitFor(() => {
        expect(connectorSwitch(connector)).toHaveProperty("disabled", false);
      });
      const drawn = drawnFromNow(connector);

      await userEvent.click(connectorSwitch(connector));
      await waitFor(() => {
        expect(itemWrites(harness)).toBe(1);
        expect(harness.queryClient.isMutating()).toBe(0);
      });
      expect(connectorSwitch(connector)).toHaveProperty("disabled", true);
      expect(
        JSON.stringify(harness.cloudRequests).includes('"actionSnapshot"'),
      ).toBe(connector !== PLAIN && startsOn);
      answerReread();
      await waitFor(() => {
        expect(connectorSwitch(connector)).toHaveProperty("disabled", false);
      });
      await waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });

      expect(drawn).toEqual([`${startsOn}`, `${!startsOn}`]);
    },
  );

  it("draws the other rows once, with the list that has the save", async () => {
    const { harness, service, answerReread } = mountConnector(PLAIN, true);
    const off = Promise.withResolvers<void>();
    service.offGate = off.promise;
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() => {
      expect(connectorSwitch(PLAIN)).toHaveProperty("disabled", false);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    rowDraws.clear();

    await userEvent.click(connectorSwitch(PLAIN));
    await waitFor(() => {
      expect(itemWrites(harness)).toBe(1);
    });
    expect(connectorSwitch(PLAIN).getAttribute("aria-checked")).toBe("false");
    expect(rowDraws.has(PLAIN.label)).toBe(true);
    expect(rowDraws.has(NEIGHBOUR.name)).toBe(false);
    off.resolve();
    await waitFor(() => {
      expect(
        harness.queryClient.isFetching({
          predicate: ({ queryKey }) =>
            queryKey.includes("environment.configuration.mcpServers.list"),
        }),
      ).toBe(1);
    });
    await answersShown();
    expect(rowDraws.has(NEIGHBOUR.name)).toBe(false);
    answerReread();
    await waitFor(() => {
      expect(connectorSwitch(PLAIN)).toHaveProperty("disabled", false);
      expect(harness.queryClient.isFetching()).toBe(0);
    });

    expect(rowDraws.get(NEIGHBOUR.name)).toBe(1);
  });

  it.each([
    { answer: "refuses", connector: PLAIN },
    { answer: "loses", connector: PLAIN },
    { answer: "refuses", connector: guarded() },
    { answer: "loses", connector: guarded() },
  ])(
    "goes back once and says so when the service $answer $connector.label's save",
    async ({ answer, connector }) => {
      const { harness } = mountConnector(connector, true);
      harness.cloudResponses.set(`DELETE ${ITEM_WRITE}`, () => {
        if (answer === "loses")
          throw new Error("The transport did not answer.");
        return { status: 503, text: "{}" };
      });
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitFor(() => {
        expect(connectorSwitch(connector)).toHaveProperty("disabled", false);
      });
      const drawn = drawnFromNow(connector);

      await userEvent.click(connectorSwitch(connector));
      const message = `Couldn't turn ${connector.label} off. Try again.`;
      await waitFor(() => {
        if (answer === "loses")
          expect(JSON.stringify(vi.mocked(toast.error).mock.calls)).toContain(
            message,
          );
        else expect(screen.getByText(message)).toBeTruthy();
      });
      await waitFor(() => {
        expect(connectorSwitch(connector)).toHaveProperty("disabled", false);
        expect(harness.queryClient.isFetching()).toBe(0);
      });

      expect(drawn).toEqual(["true", "false", "true"]);
    },
  );

  it("stays locked until the row has the snapshot its next press sends", async () => {
    const connector = guarded();
    const { harness, service, answerReread } = mountConnector(connector, true);
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() => {
      expect(connectorSwitch(connector)).toHaveProperty("disabled", false);
    });
    const services = Promise.withResolvers<void>();
    service.servicesGate = services.promise;
    service.updatedAt = "2026-12-24T10:00:00.000Z";
    answerReread();

    await userEvent.click(connectorSwitch(connector));
    await screen.findByText("http · disabled · no provider uses it");
    await waitFor(() => {
      expect(itemWrites(harness)).toBe(1);
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(connectorSwitch(connector)).toHaveProperty("disabled", true);
    services.resolve();
    await waitFor(() => {
      expect(connectorSwitch(connector)).toHaveProperty("disabled", false);
    });
    await userEvent.click(connectorSwitch(connector));
    await waitFor(() => {
      expect(itemWrites(harness)).toBe(2);
      expect(connectorSwitch(connector)).toHaveProperty("disabled", false);
    });
    await userEvent.click(connectorSwitch(connector));
    await waitFor(() => {
      expect(itemWrites(harness)).toBe(3);
    });

    expect(sentSnapshotTimes(harness)).toEqual([
      TOOLS_ACTION_SNAPSHOT.tools.updatedAt,
      "2026-12-24T10:00:00.000Z",
    ]);
  });
});
