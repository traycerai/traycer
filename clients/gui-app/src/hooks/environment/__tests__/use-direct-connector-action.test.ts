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
import type { ConnectorAttemptSubject } from "@/hooks/environment/connector-attempt-owner";
import {
  invalidateBotConnectorSettings,
  readAttemptReturn,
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

function githubHandoff(part: "tools" | "events"): ConnectorAttemptSubject {
  return {
    environmentId: ENVIRONMENT_ID,
    catalogueId: "github",
    part,
    serverId: part === "tools" ? TOOLS_SERVER_ID : null,
    owed: part === "tools" ? { kind: "github-team" } : null,
    lifetime: () => true,
  };
}

/** GitHub's row: its tools server, and its events finished in GitHub. */
function githubRow(input: {
  readonly tools: "connected" | "disconnected";
  readonly events: "connected" | "disconnected";
  readonly toolsServerId: string;
}): unknown {
  return {
    catalogueId: "github",
    tools: { status: input.tools, serverId: input.toolsServerId },
    events: { kind: "managed_elsewhere", status: input.events, installs: [] },
    actionSnapshot: {
      tools: {
        serverId: input.toolsServerId,
        updatedAt: "2026-12-12T09:00:00.000Z",
      },
      install: null,
    },
  };
}

describe("readAttemptReturn", () => {
  it("answers the fresh row when the tools part connected and the service still owes its events", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        githubRow({
          tools: "connected",
          events: "disconnected",
          toolsServerId: TOOLS_SERVER_ID,
        }),
      ],
      reads,
    );

    const answer = await readAttemptReturn(
      cloud,
      githubHandoff("tools"),
      () => true,
    );

    // The whole service is not connected here: a step it still owes is
    // started from this row's own snapshot.
    expect(answer).toMatchObject({
      kind: "connected",
      row: {
        catalogueId: "github",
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
        githubRow({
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
      readAttemptReturn(cloud, githubHandoff("tools"), () => true),
    ).resolves.toEqual({ kind: "moved" });
  });

  it("ends the hand-off when the fresh list no longer contains the service", async () => {
    const reads: string[] = [];
    const cloud = cloudServing([], reads);

    await expect(
      readAttemptReturn(cloud, githubHandoff("tools"), () => true),
    ).resolves.toEqual({ kind: "moved" });
    expect(reads).toEqual([`GET ${SERVICES_PATH}`]);
  });

  it("ends the hand-off when the fresh row offers no tools part", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        {
          catalogueId: "github",
          tools: null,
          events: {
            kind: "managed_elsewhere",
            status: "disconnected",
            installs: [],
          },
          actionSnapshot: { tools: null, install: null },
        },
      ],
      reads,
    );

    await expect(
      readAttemptReturn(cloud, githubHandoff("tools"), () => true),
    ).resolves.toEqual({ kind: "moved" });
    expect(reads).toEqual([`GET ${SERVICES_PATH}`]);
  });

  it("ends the hand-off when the fresh row selects no tools server", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        {
          catalogueId: "github",
          tools: { status: "disconnected", serverId: null },
          events: {
            kind: "managed_elsewhere",
            status: "disconnected",
            installs: [],
          },
          actionSnapshot: { tools: null, install: null },
        },
      ],
      reads,
    );

    await expect(
      readAttemptReturn(cloud, githubHandoff("tools"), () => true),
    ).resolves.toEqual({ kind: "moved" });
    expect(reads).toEqual([`GET ${SERVICES_PATH}`]);
  });

  it("holds the hand-off open while its own tools server is still disconnected", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        githubRow({
          tools: "disconnected",
          events: "disconnected",
          toolsServerId: TOOLS_SERVER_ID,
        }),
      ],
      reads,
    );

    await expect(
      readAttemptReturn(cloud, githubHandoff("tools"), () => true),
    ).resolves.toEqual({ kind: "pending" });
  });

  it("answers nothing while the part the hand-off wrote still reads disconnected", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        githubRow({
          tools: "connected",
          events: "disconnected",
          toolsServerId: TOOLS_SERVER_ID,
        }),
      ],
      reads,
    );

    await expect(
      readAttemptReturn(cloud, githubHandoff("events"), () => true),
    ).resolves.toEqual({ kind: "pending" });
  });

  it("answers the row once the events part reads connected, with its tools still disconnected", async () => {
    const reads: string[] = [];
    const cloud = cloudServing(
      [
        githubRow({
          tools: "disconnected",
          events: "connected",
          toolsServerId: TOOLS_SERVER_ID,
        }),
      ],
      reads,
    );

    const answer = await readAttemptReturn(
      cloud,
      githubHandoff("events"),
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
      readAttemptReturn(cloud, githubHandoff("tools"), () => false),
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
