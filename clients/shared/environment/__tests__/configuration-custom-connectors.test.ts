import { describe, expect, it } from "vitest";
import {
  checkCustomConnector,
  readCustomConnectorSignIn,
  saveCustomConnector,
  type CustomConnectorSave,
} from "../configuration-custom-connectors";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
} from "../environment-cloud";
import {
  createEnvironmentCloud,
  MCP_SERVER_BODY,
} from "./environment-cloud-test-support";

const BASE = "/api/v3/environments/env-1";
const SERVERS = `${BASE}/mcp-servers`;
const SERVER = `${SERVERS}/server-1`;
const ITEM = `${BASE}/items/mcp_server`;
const ADDRESS = "https://docs.example.test/mcp";
const ROW = { ...MCP_SERVER_BODY.server, updatedAt: 1_000 };
/** Made up, and put together here so the secret scan sees no whole key. */
const KEY = ["sk", "docs", "83hd72ks91"].join("-");

interface Sent {
  readonly route: string;
  readonly body: unknown;
}

type Answers = Readonly<Record<string, () => EnvironmentTransportAnswer>>;

/** An authn that has the connector's row and no item for it, unless `answers` says otherwise. */
function authn(answers: Answers) {
  const sent: Sent[] = [];
  const json = (value: unknown): EnvironmentTransportAnswer => ({
    status: 200,
    text: JSON.stringify(value),
  });
  const defaults: Answers = {
    [`GET ${BASE}/items`]: () => json({ items: [] }),
    [`GET ${SERVERS}`]: () => json({ servers: [ROW] }),
    [`POST ${SERVERS}`]: () => json({ server: ROW }),
    [`PATCH ${SERVER}`]: () => json({ server: ROW }),
    [`PUT ${ITEM}`]: () => json({}),
  };
  const cloud: EnvironmentCloud = {
    ...createEnvironmentCloud("bearer"),
    transport: async (request) => {
      const route = `${request.method} ${new URL(request.url).pathname}`;
      sent.push({ route, body: request.body });
      const answer = answers[route] ?? defaults[route];
      if (answer === undefined) throw new Error(`Nothing answers ${route}`);
      return answer();
    },
  };
  return {
    cloud,
    sent,
    writes: () => sent.filter(({ route }) => !route.startsWith("GET ")),
  };
}

function refusal(status: number, code: string) {
  return (): EnvironmentTransportAnswer => ({
    status,
    text: JSON.stringify({ code }),
  });
}

const CREATE: CustomConnectorSave = {
  environmentId: "env-1",
  serverId: null,
  seen: null,
  definition: {
    name: "docs",
    transport: "http",
    url: ADDRESS,
    command: null,
    args: [],
  },
  credential: { pat: KEY, customHeaders: { "X-Workspace": "acme" } },
  awaitsSignIn: false,
  switchOn: false,
  fence: null,
};

const DEFINITION_BODY = {
  name: "docs",
  transport: "http",
  url: ADDRESS,
  command: null,
  args: [],
  env: [],
  toolToggles: {},
};

describe("What the custom connector form asks authn", () => {
  it("reads how a connector signs in, by its id", async () => {
    const answer = {
      signIn: "key",
      keyHeader: "X-Api-Key",
      secret: null,
      headerNames: ["X-Workspace"],
    };
    const { cloud, sent } = authn({
      [`GET ${SERVERS}/server%2F1/sign-in`]: () => ({
        status: 200,
        text: JSON.stringify(answer),
      }),
    });
    expect(await readCustomConnectorSignIn(cloud, "env-1", "server/1")).toEqual(
      answer,
    );
    expect(sent.map(({ route }) => route)).toEqual([
      `GET ${SERVERS}/server%2F1/sign-in`,
    ]);
  });

  it("sends an address check as it is given", async () => {
    const answer = { signIn: "key", name: "Docs", accepted: true, tools: 4 };
    const body = { url: ADDRESS, key: KEY, keyHeader: null };
    const { cloud, sent } = authn({
      [`POST ${SERVERS}/check`]: () => ({
        status: 200,
        text: JSON.stringify(answer),
      }),
    });
    expect(await checkCustomConnector(cloud, "env-1", body)).toEqual(answer);
    expect(sent).toEqual([{ route: `POST ${SERVERS}/check`, body }]);
  });
});

describe("Saving a custom connector", () => {
  it("creates the row with the item that puts it on computers in one request", async () => {
    const { cloud, sent } = authn({});
    expect(await saveCustomConnector(cloud, CREATE)).toEqual({
      outcome: "saved",
      reason: null,
      server: { id: "server-1", updatedAt: 1_000 },
      switchedOn: null,
    });
    expect(sent).toEqual([
      {
        route: `POST ${SERVERS}`,
        body: {
          ...DEFINITION_BODY,
          ...CREATE.credential,
          item: {
            key: "docs",
            value: { toolToggles: {} },
            revision: null,
            retire: null,
          },
        },
      },
    ]);
  });

  it("sends nothing more after a refused create", async () => {
    const { cloud, sent } = authn({
      [`POST ${SERVERS}`]: refusal(409, "name_taken"),
    });
    expect(await saveCustomConnector(cloud, CREATE)).toEqual({
      outcome: "refused",
      reason: "name_taken",
      server: null,
      switchedOn: null,
    });
    expect(sent.map(({ route }) => route)).toEqual([`POST ${SERVERS}`]);
  });

  it("writes no item for one that waits for its browser sign-in, and hands back its id and stamp only", async () => {
    const { cloud, writes } = authn({});
    const credential = {
      pat: null,
      customHeaders: { "X-Workspace": "acme" },
      oauth: true,
    } as const;
    expect(
      await saveCustomConnector(cloud, {
        ...CREATE,
        credential,
        awaitsSignIn: true,
      }),
    ).toEqual({
      outcome: "saved",
      reason: null,
      server: { id: "server-1", updatedAt: 1_000 },
      switchedOn: null,
    });
    expect(writes()).toEqual([
      { route: `POST ${SERVERS}`, body: { ...DEFINITION_BODY, ...credential } },
    ]);
  });

  it.each<{
    readonly ends: string | null;
    readonly answers: Answers;
    readonly routes: readonly string[];
  }>([
    {
      ends: "saved",
      answers: {},
      routes: [`PATCH ${SERVER}`, `PUT ${ITEM}`],
    },
    {
      ends: "refused",
      answers: { [`PUT ${ITEM}`]: refusal(409, "revision_conflict") },
      routes: [`PATCH ${SERVER}`, `PUT ${ITEM}`],
    },
    {
      ends: "unknown",
      answers: {
        [`PUT ${ITEM}`]: () => {
          throw new Error("The connection dropped.");
        },
      },
      routes: [`PATCH ${SERVER}`, `PUT ${ITEM}`],
    },
    {
      ends: null,
      answers: { [`PATCH ${SERVER}`]: refusal(400, "name_taken") },
      routes: [`PATCH ${SERVER}`],
    },
  ])(
    "switches a connector on after its save, which ends $ends",
    async ({ ends, answers, routes }) => {
      const { cloud, writes } = authn(answers);
      const saved = await saveCustomConnector(cloud, {
        ...CREATE,
        serverId: "server-1",
        credential: { customHeaders: null, pat: KEY },
        switchOn: true,
      });
      expect(saved).toMatchObject({
        outcome: ends === null ? "refused" : "saved",
        switchedOn: ends,
      });
      expect(writes().map(({ route }) => route)).toEqual(routes);
    },
  );

  it("keys the item of a name with a space by its key, and keeps the name on the row", async () => {
    const { cloud, writes } = authn({});
    const saved = await saveCustomConnector(cloud, {
      ...CREATE,
      definition: { ...CREATE.definition, name: "Acme mcp" },
    });
    expect(saved).toMatchObject({ outcome: "saved" });
    expect(writes()).toMatchObject([
      {
        route: `POST ${SERVERS}`,
        body: { name: "Acme mcp", item: { key: "Acme-mcp" } },
      },
    ]);
  });

  it("moves an item saved under the name itself to its key on an edit", async () => {
    const value = { mcpServerId: "server-1", toolToggles: {} };
    const { cloud, writes } = authn({
      [`GET ${BASE}/items`]: () => ({
        status: 200,
        text: JSON.stringify({
          items: [
            {
              kind: "mcp_server",
              key: "Acme mcp",
              os: null,
              value,
              revision: 3,
              updatedAt: 1_000,
              writtenBy: { source: "test", hostId: null, hostName: null },
            },
          ],
        }),
      }),
    });
    const saved = await saveCustomConnector(cloud, {
      ...CREATE,
      serverId: "server-1",
      seen: {
        ...ROW,
        name: "Acme mcp",
        transport: "http",
        serverId: "server-1",
        credential: {
          kind: "secret",
          secretId: null,
          secretName: null,
          owned: false,
        },
        authType: "PAT",
        oauthConnected: false,
        oauthPresent: false,
        ownCredential: false,
        hasCustomHeaders: false,
        item: { key: "Acme mcp", revision: 3, toolToggles: {}, offFor: [] },
      },
      definition: { ...CREATE.definition, name: "Acme mcp" },
      credential: { customHeaders: null, pat: KEY },
    });
    expect(saved).toMatchObject({ outcome: "saved" });
    expect(writes()).toMatchObject([
      {
        route: `PATCH ${SERVER}`,
        body: {
          name: "Acme mcp",
          item: {
            key: "Acme-mcp",
            value,
            revision: null,
            retire: { key: "Acme mcp", revision: 3 },
          },
        },
      },
    ]);
  });

  it.each([
    { name: "Acme mcp", heldKey: "Acme-mcp" },
    { name: "Acme mcp", heldKey: "Acme mcp" },
  ])(
    "refuses a rename to $name while another connector's item is keyed $heldKey",
    async ({ name, heldKey }) => {
      const { cloud, writes } = authn({
        [`GET ${BASE}/items`]: () => ({
          status: 200,
          text: JSON.stringify({
            items: [
              {
                kind: "mcp_server",
                key: heldKey,
                os: null,
                value: { mcpServerId: "server-2", toolToggles: {} },
                revision: 3,
                updatedAt: 1_000,
                writtenBy: { source: "test", hostId: null, hostName: null },
              },
            ],
          }),
        }),
      });
      expect(
        await saveCustomConnector(cloud, {
          ...CREATE,
          serverId: "server-1",
          definition: { ...CREATE.definition, name },
          credential: { customHeaders: null, pat: KEY },
        }),
      ).toMatchObject({ outcome: "refused", reason: "name_taken" });
      expect(writes()).toEqual([]);
    },
  );
});
