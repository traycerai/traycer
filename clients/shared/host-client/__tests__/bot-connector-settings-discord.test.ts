import { describe, expect, it } from "vitest";
import type {
  EnvironmentTransport,
  EnvironmentTransportRequest,
} from "../../environment/environment-cloud";
import {
  botConnectorSettingsViaHttp,
  type BotConnectorSettingsRequest,
} from "../bot-connector-settings";

const BOT = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-1",
};
const ROW_ID = "33333333-3333-4333-8333-333333333333";
const SERVERS = {
  environmentId: "env-1",
  servers: [],
  waiting: [],
  readsAllMessages: true,
};
const INSTALL = {
  installKey: "11111111-1111-4111-8111-111111111111",
  ownershipGeneration: "22222222-2222-4222-8222-222222222222",
  credentialRevision: 1,
};
const ADD = { ...BOT, serverId: "1", waitingId: null, name: "Sorter" };
const NEEDS_INSTALL = {
  kind: "install_needed",
  waitingId: ROW_ID,
  install: null,
} as const;
const REMOVE = { ...BOT, id: ROW_ID };
const DISCONNECT = { environmentId: "env-1", installs: [INSTALL] };

async function call(
  status: number,
  body: unknown,
  request: BotConnectorSettingsRequest,
) {
  const sent: EnvironmentTransportRequest[] = [];
  const transport: EnvironmentTransport = (outgoing) => {
    sent.push(outgoing);
    return Promise.resolve({ status, text: JSON.stringify(body) });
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

describe("Discord servers through botConnectorSettingsViaHttp", () => {
  it.each([
    { asked: "a bot", query: BOT },
    { asked: "an environment", query: { environmentId: "env-1" } },
  ])("reads the servers of $asked", async ({ query }) => {
    const { result, sent } = await call(200, SERVERS, {
      op: "discord.servers",
      query,
    });

    const url = new URL(sent[0].url);
    expect(sent[0].method).toBe("GET");
    expect(url.pathname).toBe(
      "/api/connector-bindings/channels/discord/servers",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual(query);
    expect(result).toEqual({
      kind: "ok",
      answer: { op: "discord.servers", discord: SERVERS },
    });
  });

  it.each([
    {
      request: { op: "discord.add", write: ADD },
      body: NEEDS_INSTALL,
      answer: { op: "discord.add", added: NEEDS_INSTALL },
    },
    {
      request: { op: "discord.remove", write: REMOVE },
      body: { state: "ended" },
      answer: { op: "discord.remove", state: "ended" },
    },
    {
      request: { op: "discord.disconnect", write: DISCONNECT },
      body: { state: "ending" },
      answer: { op: "discord.disconnect", state: "ending" },
    },
  ] satisfies ReadonlyArray<{
    request: Extract<
      BotConnectorSettingsRequest,
      { op: "discord.add" | "discord.remove" | "discord.disconnect" }
    >;
    body: object;
    answer: object;
  }>)("posts $request.op", async ({ request, body, answer }) => {
    const { result, sent } = await call(200, body, request);

    expect(sent[0].method).toBe("POST");
    expect(new URL(sent[0].url).pathname).toBe(
      `/api/connector-bindings/channels/discord/${request.op.split(".")[1]}`,
    );
    expect(sent[0].body).toEqual(request.write);
    expect(result).toEqual({ kind: "ok", answer });
  });

  it("reads a server without the route as having no Discord servers", async () => {
    const { result } = await call(
      404,
      {},
      { op: "discord.servers", query: BOT },
    );

    expect(result).toEqual({
      kind: "ok",
      answer: { op: "discord.servers", discord: null },
    });
  });
});
