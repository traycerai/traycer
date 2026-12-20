import {
  QueryClient,
  QueryObserver,
  queryOptions,
} from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  invalidateBotConnectorSettings,
  readHandoffReturn,
  type ConnectorHandoff,
} from "../use-direct-connector-action";

const ENVIRONMENT_ID = "env-handoff";
const TOOLS_SERVER_ID = "11111111-1111-4111-8111-111111111111";
const SERVICES_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/connector-services`;

/** A cloud that answers the combined read with `connectors`, and records its reads. */
function cloudServing(connectors: unknown, reads: string[]): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "steady" },
    onOriginSignIn: () => true,
    transport: (request: EnvironmentTransportRequest) => {
      const path = new URL(request.url).pathname;
      reads.push(`${request.method} ${path}`);
      if (path !== SERVICES_PATH) {
        return Promise.resolve({ status: 500, text: "{}" });
      }
      return Promise.resolve({
        status: 200,
        text: JSON.stringify({ connectors }),
      });
    },
  };
}

function linearHandoff(part: "tools" | "events"): ConnectorHandoff {
  return {
    catalogueId: "linear",
    part,
    serverId: part === "tools" ? TOOLS_SERVER_ID : null,
    owed:
      part === "tools" ? { kind: "direct-start", provider: "linear" } : null,
    lifetime: () => true,
  };
}

const LINEAR_INSTALL_ID = "33333333-3333-4333-8333-333333333333";

/** Linear's row: its tools server, and its events install once connected. */
function linearRow(input: {
  readonly tools: "connected" | "disconnected";
  readonly events: "connected" | "disconnected";
  readonly toolsServerId: string;
}): unknown {
  const eventsConnected = input.events === "connected";
  return {
    catalogueId: "linear",
    tools: { status: input.tools, serverId: input.toolsServerId },
    events: {
      status: input.events,
      installs: eventsConnected
        ? [
            {
              id: LINEAR_INSTALL_ID,
              environmentId: ENVIRONMENT_ID,
              provider: "linear",
              vendorAccountId: null,
              vendorAccountLabel: null,
              botAddress: null,
              status: "connected",
              statusReason: null,
            },
          ]
        : [],
    },
    actionSnapshot: {
      tools: {
        serverId: input.toolsServerId,
        updatedAt: "2026-12-12T09:00:00.000Z",
      },
      install: eventsConnected
        ? {
            installKey: LINEAR_INSTALL_ID,
            ownershipGeneration: "44444444-4444-4444-8444-444444444444",
            credentialRevision: 1,
          }
        : null,
    },
  };
}

describe("readHandoffReturn", () => {
  it("answers the fresh row when the tools part connected and the service still owes its events", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        linearRow({
          tools: "connected",
          events: "disconnected",
          toolsServerId: TOOLS_SERVER_ID,
        }),
      ],
      reads,
    );

    const answer = await readHandoffReturn(
      cloud,
      ENVIRONMENT_ID,
      linearHandoff("tools"),
      () => true,
    );

    // The whole service is not connected here: a step it still owes is
    // started from this row's own snapshot.
    expect(answer).toMatchObject({
      kind: "connected",
      row: {
        catalogueId: "linear",
        tools: { serverId: TOOLS_SERVER_ID },
        actionSnapshot: { tools: { updatedAt: "2026-12-12T09:00:00.000Z" } },
      },
    });
    expect(reads).toEqual([`GET ${SERVICES_PATH}`]);
  });

  it("reports the selection moved when the fresh row names a different tools server", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        linearRow({
          tools: "connected",
          events: "disconnected",
          toolsServerId: "22222222-2222-4222-8222-222222222222",
        }),
      ],
      reads,
    );

    // Apart from an early return: this write can no longer be the one that
    // connects the part, so the watch that placed it is finished.
    await expect(
      readHandoffReturn(
        cloud,
        ENVIRONMENT_ID,
        linearHandoff("tools"),
        () => true,
      ),
    ).resolves.toEqual({ kind: "moved" });
  });

  it("holds the hand-off open while its own tools server is still disconnected", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        linearRow({
          tools: "disconnected",
          events: "disconnected",
          toolsServerId: TOOLS_SERVER_ID,
        }),
      ],
      reads,
    );

    await expect(
      readHandoffReturn(
        cloud,
        ENVIRONMENT_ID,
        linearHandoff("tools"),
        () => true,
      ),
    ).resolves.toEqual({ kind: "pending" });
  });

  it("answers nothing while the part the hand-off wrote still reads disconnected", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        linearRow({
          tools: "connected",
          events: "disconnected",
          toolsServerId: TOOLS_SERVER_ID,
        }),
      ],
      reads,
    );

    await expect(
      readHandoffReturn(
        cloud,
        ENVIRONMENT_ID,
        linearHandoff("events"),
        () => true,
      ),
    ).resolves.toEqual({ kind: "pending" });
  });

  it("answers the row once the events part reads connected, with its tools still disconnected", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        linearRow({
          tools: "disconnected",
          events: "connected",
          toolsServerId: TOOLS_SERVER_ID,
        }),
      ],
      reads,
    );

    const answer = await readHandoffReturn(
      cloud,
      ENVIRONMENT_ID,
      linearHandoff("events"),
      () => true,
    );

    expect(answer).toMatchObject({
      kind: "connected",
      row: { events: { status: "connected" } },
    });
  });

  it("reads nothing once the lifetime that placed the watch has ended", async () => {
    const reads: string[] = [];
    const cloud = cloudServing([], reads);

    await expect(
      readHandoffReturn(
        cloud,
        ENVIRONMENT_ID,
        linearHandoff("tools"),
        () => false,
      ),
    ).resolves.toEqual({ kind: "pending" });
    expect(reads).toEqual([]);
  });
});

describe("invalidateBotConnectorSettings", () => {
  it("cancels an in-flight bot read and fetches that prefix again", async () => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, networkMode: "always" },
      },
    });
    const botKey = ["bot-connector-settings", "bot-1"] as const;
    const otherKey = ["environment", "mcp-servers"] as const;
    let botFetches = 0;
    let otherFetches = 0;
    await client.prefetchQuery(
      queryOptions({
        queryKey: otherKey,
        queryFn: () => {
          otherFetches += 1;
          return otherFetches;
        },
      }),
    );
    let started: () => void = () => {
      throw new Error("the bot read was not armed");
    };
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const observer = new QueryObserver(client, {
      queryKey: botKey,
      networkMode: "always",
      queryFn: ({ signal }) => {
        botFetches += 1;
        if (botFetches === 1) {
          started();
          return new Promise<number>((_resolve, reject) => {
            const abort = (): void => {
              reject(
                new DOMException("The bot read was cancelled.", "AbortError"),
              );
            };
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
          });
        }
        return botFetches;
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await firstStarted;
    await invalidateBotConnectorSettings(client);
    expect(botFetches).toBe(2);
    expect(observer.getCurrentResult().data).toBe(2);
    expect(otherFetches).toBe(1);
    expect(client.getQueryData(otherKey)).toBe(1);
    unsubscribe();
    observer.destroy();
  });
});
