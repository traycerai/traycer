import { describe, expect, it } from "vitest";
import type {
  EnvironmentTransport,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "../../environment/environment-cloud";
import type {
  ChatService,
  ChatServiceWrite,
} from "@traycer/protocol/environment/connector-chat-services";
import {
  CONNECTOR_PLACE_REFUSED,
  type ConnectorPlaceRow,
  type ConnectorPlacesQuery,
  type ConnectorPlaceWrite,
} from "@traycer/protocol/environment/connector-places";
import { CONNECTOR_BOT_SETTINGS_STALE } from "@traycer/protocol/environment/connector-bot-settings";
import {
  botConnectorSettingsViaHttp,
  type BotConnectorSettingsRequest,
} from "../bot-connector-settings";

const BOT = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-1",
};

const SERVICE: ChatService = {
  provider: "slack",
  account: "Acme",
  reconnect: false,
  whoCanConnect: null,
  organisationWide: false,
  waiting: null,
  permissions: null,
  pausedSince: null,
  removed: false,
  requestText: null,
  channels: 1,
  threads: 0,
  everything: [],
};
const OTHER_SERVICE: ChatService = { ...SERVICE, account: "Globex" };
const SERVICES_OF_TWO_BOTS = {
  bots: [
    { botOwnerKey: "owner-2", botChatId: "chat-2", services: [OTHER_SERVICE] },
    {
      botOwnerKey: "owner-1",
      botChatId: "chat-1",
      services: [SERVICE],
      failed: ["linear"],
    },
  ],
};

const ROW: ConnectorPlaceRow = {
  place: "C1",
  thread: null,
  name: "#eng",
  kind: "public",
  inPlace: null,
  level: "everything",
  receiverChatId: null,
  posts: null,
  setBy: null,
  updatedAt: "2026-12-01T10:00:00.000Z",
};
const PAGE = {
  places: [ROW],
  threads: [],
  counts: { places: 1, threads: 0 },
  levels: { place: ["mentions", "everything"], thread: ["replies"] },
  nextCursor: null,
};
const QUERY: ConnectorPlacesQuery = {
  ...BOT,
  provider: "slack",
  view: "all",
};

const SERVICE_WRITE: ChatServiceWrite = {
  ...BOT,
  provider: "slack",
  action: "permissions",
};
const PLACE_WRITE: ConnectorPlaceWrite = {
  ...BOT,
  provider: "slack",
  place: "C1",
  thread: null,
  level: "everything",
  updatedAt: "2026-12-01T09:00:00.000Z",
};
const PLACE_UPDATE = { op: "places.update", write: PLACE_WRITE } as const;

interface Sent {
  readonly url: URL;
  readonly request: EnvironmentTransportRequest;
}

async function call(
  status: number,
  body: unknown,
  request: BotConnectorSettingsRequest,
) {
  const sent: Sent[] = [];
  const answer: EnvironmentTransportAnswer = {
    status,
    text: JSON.stringify(body),
  };
  const transport: EnvironmentTransport = (outgoing) => {
    sent.push({ url: new URL(outgoing.url), request: outgoing });
    return Promise.resolve(answer);
  };
  const result = await botConnectorSettingsViaHttp(
    "https://server.example.test",
    "user-jwt",
    null,
    transport,
    request,
  );
  return { result, sent };
}

function queryOf(sent: readonly Sent[]) {
  return Object.fromEntries(sent[0].url.searchParams);
}

describe("chat services through botConnectorSettingsViaHttp", () => {
  it("asks with the bot's key and answers with that bot's services", async () => {
    const { result, sent } = await call(200, SERVICES_OF_TWO_BOTS, {
      op: "chat-services.list",
      bot: BOT,
    });

    expect(sent[0].request.method).toBe("GET");
    expect(sent[0].url.pathname).toBe("/api/connector-bindings/chat-services");
    expect(queryOf(sent)).toEqual(BOT);
    expect(sent[0].request.headers["x-traycer-host-capabilities"]).toBe(
      "connector-failed-services",
    );
    expect(result).toEqual({
      kind: "ok",
      answer: {
        op: "chat-services.list",
        services: [SERVICE],
        failed: ["linear"],
      },
    });
  });

  it("asks with the task alone and answers with every bot", async () => {
    const { result, sent } = await call(200, SERVICES_OF_TWO_BOTS, {
      op: "chat-services.task",
      taskId: BOT.taskId,
    });

    expect(sent[0].url.pathname).toBe("/api/connector-bindings/chat-services");
    expect(queryOf(sent)).toEqual({ taskId: BOT.taskId });
    expect(sent[0].request.headers["x-traycer-host-capabilities"]).toBe(
      "connector-failed-services",
    );
    expect(result).toEqual({
      kind: "ok",
      answer: { op: "chat-services.task", ...SERVICES_OF_TWO_BOTS },
    });
  });

  it("asks with the environment alone for the bots that wait", async () => {
    const waiting = {
      ...BOT,
      provider: "slack",
      title: "Reviewer",
      for: "workspace",
      canEdit: true,
    };
    const { result, sent } = await call(
      200,
      { bots: [waiting] },
      { op: "chat-services.waiting", environmentId: "env-1" },
    );

    expect(sent[0].request.method).toBe("GET");
    expect(sent[0].url.pathname).toBe("/api/connector-bindings/chat-services");
    expect(queryOf(sent)).toEqual({ environmentId: "env-1" });
    expect(
      sent[0].request.headers["x-traycer-host-capabilities"],
    ).toBeUndefined();
    expect(result).toEqual({
      kind: "ok",
      answer: { op: "chat-services.waiting", bots: [waiting] },
    });
  });

  it("puts the press and answers with the service after it", async () => {
    const openUrl = "https://slack.com/permissions";
    const { result, sent } = await call(
      200,
      { service: SERVICE, openUrl },
      { op: "chat-services.update", write: SERVICE_WRITE },
    );

    expect(sent[0].request.method).toBe("PUT");
    expect(sent[0].url.pathname).toBe("/api/connector-bindings/chat-services");
    expect(sent[0].request.body).toEqual(SERVICE_WRITE);
    expect(
      sent[0].request.headers["x-traycer-host-capabilities"],
    ).toBeUndefined();
    expect(result).toEqual({
      kind: "ok",
      answer: { op: "chat-services.update", service: SERVICE, openUrl },
    });
  });

  it("fails on an answer about another service", async () => {
    const { result } = await call(
      200,
      { service: { ...SERVICE, provider: "teams" }, openUrl: null },
      { op: "chat-services.update", write: SERVICE_WRITE },
    );

    expect(result).toEqual({ kind: "unavailable" });
  });
});

describe("places through botConnectorSettingsViaHttp", () => {
  it.each([
    { cursor: undefined, sentQuery: QUERY },
    { cursor: "page-2", sentQuery: { ...QUERY, cursor: "page-2" } },
  ])("sends the cursor $cursor", async ({ cursor, sentQuery }) => {
    const { result, sent } = await call(200, PAGE, {
      op: "places.list",
      query: { ...QUERY, cursor },
    });

    expect(sent[0].url.pathname).toBe("/api/connector-bindings/places");
    expect(queryOf(sent)).toEqual(sentQuery);
    expect(result).toEqual({
      kind: "ok",
      answer: { op: "places.list", page: PAGE },
    });
  });

  it("keeps a Discord channel with a null default level as mentions in the full list", async () => {
    const { result } = await call(
      200,
      { ...PAGE, places: [{ ...ROW, level: null, updatedAt: null }] },
      { op: "places.list", query: { ...QUERY, provider: "discord" } },
    );
    expect(result).toMatchObject({
      kind: "ok",
      answer: {
        op: "places.list",
        page: { places: [{ name: ROW.name, level: "mentions" }] },
      },
    });
  });

  it("puts the level and answers with the row", async () => {
    const { result, sent } = await call(200, { place: ROW }, PLACE_UPDATE);

    expect(sent[0].request.method).toBe("PUT");
    expect(sent[0].url.pathname).toBe("/api/connector-bindings/places");
    expect(sent[0].request.body).toEqual(PLACE_WRITE);
    expect(result).toEqual({
      kind: "ok",
      answer: { op: "places.update", place: ROW },
    });
  });

  it.each([
    { another: "place", row: { ...ROW, place: "C2" } },
    { another: "thread", row: { ...ROW, thread: "1700.1" } },
    { another: "level", row: { ...ROW, level: "mentions" } },
  ])("fails on an answer about another $another", async ({ row }) => {
    const { result } = await call(200, { place: row }, PLACE_UPDATE);

    expect(result).toEqual({ kind: "unavailable" });
  });

  it("gives the server's sentence when the level is refused", async () => {
    const message = "Update Traycer on this computer first.";
    const { result } = await call(
      409,
      { code: CONNECTOR_PLACE_REFUSED, message },
      PLACE_UPDATE,
    );

    expect(result).toEqual({ kind: "place_refused", message });
  });

  it("is stale when somebody else changed the row", async () => {
    const { result } = await call(
      409,
      { code: CONNECTOR_BOT_SETTINGS_STALE },
      PLACE_UPDATE,
    );

    expect(result).toEqual({ kind: "stale" });
  });
});

describe("a server without these routes", () => {
  it.each([
    {
      request: { op: "chat-services.list", bot: BOT } as const,
      answer: { op: "chat-services.list", services: null },
    },
    {
      request: { op: "chat-services.task", taskId: BOT.taskId } as const,
      answer: { op: "chat-services.task", bots: null },
    },
    {
      request: {
        op: "chat-services.waiting",
        environmentId: "env-1",
      } as const,
      answer: { op: "chat-services.waiting", bots: null },
    },
    {
      request: { op: "places.list", query: QUERY } as const,
      answer: { op: "places.list", page: null },
    },
  ])("answers $request.op with null", async ({ request, answer }) => {
    const { result } = await call(404, {}, request);

    expect(result).toEqual({ kind: "ok", answer });
  });

  // A server that has the route refuses the query it doesn't know.
  it("answers chat-services.waiting with null when the query is refused", async () => {
    const { result } = await call(
      400,
      {},
      {
        op: "chat-services.waiting",
        environmentId: "env-1",
      },
    );

    expect(result).toEqual({
      kind: "ok",
      answer: { op: "chat-services.waiting", bots: null },
    });
  });

  it("fails a level change", async () => {
    const { result } = await call(404, {}, PLACE_UPDATE);

    expect(result).toEqual({ kind: "not_found" });
  });
});
