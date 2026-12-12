import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  setConfigurationMcpServerEnabled,
  type RenderedMcpServerFence,
} from "../configuration-settings";
import type {
  EnvironmentTransport,
  EnvironmentTransportRequest,
} from "../environment-cloud";
import {
  createEnvironmentCloud,
  MCP_SERVER_BODY,
} from "./environment-cloud-test-support";

const ENVIRONMENT_ID = "env-1";
const SERVER_ID = MCP_SERVER_BODY.server.id;
const ITEM_KEY = MCP_SERVER_BODY.server.name;
const ITEMS_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/items`;
const SERVER_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/mcp-servers/${SERVER_ID}`;

interface ItemRow {
  kind: string;
  key: string;
  os: null;
  value: {
    mcpServerId: string;
    toolToggles: Record<string, Record<string, boolean>>;
    offFor: string[];
  };
  revision: number;
  updatedAt: number;
  writtenBy: { source: string; hostId: null; hostName: null };
}

const deleteBodySchema = z.object({ key: z.string(), revision: z.number() });

function mcpServerRow(revision: number): ItemRow {
  return {
    kind: "mcp_server",
    key: ITEM_KEY,
    os: null,
    value: {
      mcpServerId: SERVER_ID,
      toolToggles: { claude: { search: true } },
      offFor: ["codex"],
    },
    revision,
    updatedAt: 1_000,
    writtenBy: { source: "test", hostId: null, hostName: null },
  };
}

/**
 * A small in-memory authn: the `mcp_server` rows, a PATCH that applies
 * `onPatch` to them, and an item DELETE that checks the sent revision. With
 * `itemsReadFailsAfterPatch`, the item list answers 500 once the PATCH has landed.
 */
function authnHolding(
  initial: ItemRow,
  onPatch: (row: ItemRow) => void,
  itemsReadFailsAfterPatch: boolean,
): {
  readonly transport: EnvironmentTransport;
  readonly rows: Map<string, ItemRow>;
} {
  const rows = new Map<string, ItemRow>([[initial.key, initial]]);
  let patched = false;
  const answer = (status: number, body: unknown) => ({
    status,
    text: JSON.stringify(body),
  });
  const transport = async (request: EnvironmentTransportRequest) => {
    const url = new URL(request.url);
    if (
      request.method === "GET" &&
      url.pathname === ITEMS_PATH &&
      url.searchParams.get("kind") === "mcp_server"
    ) {
      if (patched && itemsReadFailsAfterPatch) {
        return answer(500, { code: "internal_error" });
      }
      return answer(200, { items: [...rows.values()] });
    }
    if (request.method === "PATCH" && url.pathname === SERVER_PATH) {
      patched = true;
      for (const row of rows.values()) onPatch(row);
      return answer(200, MCP_SERVER_BODY);
    }
    if (
      request.method === "DELETE" &&
      url.pathname === `${ITEMS_PATH}/mcp_server`
    ) {
      const sent = deleteBodySchema.parse(request.body);
      const row = rows.get(sent.key);
      if (row === undefined) {
        return answer(409, { code: "revision_conflict", current: null });
      }
      if (row.revision !== sent.revision) {
        return answer(409, { code: "revision_conflict", current: row });
      }
      rows.delete(sent.key);
      return answer(200, {
        item: null,
        replayed: false,
        revision: row.revision + 1,
      });
    }
    return answer(404, { code: "not_found" });
  };
  return { transport, rows };
}

async function switchOff(
  transport: EnvironmentTransport,
  fence: RenderedMcpServerFence | null,
) {
  return setConfigurationMcpServerEnabled(
    { ...createEnvironmentCloud("bearer"), transport },
    { environmentId: ENVIRONMENT_ID, serverId: SERVER_ID, enabled: false },
    fence,
  );
}

function fencedTransport(
  onPatch: () => {
    readonly status: number;
    readonly body: unknown;
  },
): {
  readonly transport: EnvironmentTransport;
  readonly requests: {
    readonly method: string;
    readonly path: string;
    readonly body: unknown;
  }[];
} {
  const requests: { method: string; path: string; body: unknown }[] = [];
  const answer = (status: number, body: unknown) => ({
    status,
    text: JSON.stringify(body),
  });
  const transport: EnvironmentTransport = async (request) => {
    const url = new URL(request.url);
    requests.push({
      method: request.method,
      path: url.pathname,
      body: request.body,
    });
    if (
      request.method === "GET" &&
      url.pathname === ITEMS_PATH &&
      url.searchParams.get("kind") === "mcp_server"
    ) {
      return answer(200, { items: [mcpServerRow(3)] });
    }
    if (request.method === "PATCH" && url.pathname === SERVER_PATH) {
      const patched = onPatch();
      return answer(patched.status, patched.body);
    }
    if (
      request.method === "DELETE" &&
      url.pathname === `${ITEMS_PATH}/mcp_server`
    ) {
      return answer(200, { item: null, replayed: false, revision: 4 });
    }
    return answer(404, { code: "not_found" });
  };
  return { transport, requests };
}

describe("setConfigurationMcpServerEnabled switching off", () => {
  it("removes the item when the PATCH marked it at a later revision", async () => {
    const { transport, rows } = authnHolding(
      mcpServerRow(3),
      (row) => {
        row.revision += 1;
      },
      false,
    );

    expect(await switchOff(transport, null)).toEqual({
      outcome: "saved",
      reason: null,
    });
    expect(rows.size).toBe(0);
  });

  it("refuses and keeps the item when the PATCH also changed its value", async () => {
    const { transport, rows } = authnHolding(
      mcpServerRow(3),
      (row) => {
        row.value.toolToggles = { claude: { search: false } };
        row.revision += 1;
      },
      false,
    );

    expect(await switchOff(transport, null)).toEqual({
      outcome: "refused",
      reason: "revision_conflict",
    });
    expect(rows.get(ITEM_KEY)?.revision).toBe(4);
  });

  it("removes the item when the PATCH left it alone", async () => {
    const { transport, rows } = authnHolding(
      mcpServerRow(3),
      () => undefined,
      false,
    );

    expect(await switchOff(transport, null)).toEqual({
      outcome: "saved",
      reason: null,
    });
    expect(rows.size).toBe(0);
  });

  it("removes the item with the held revision when the re-read after the PATCH fails", async () => {
    const { transport, rows } = authnHolding(
      mcpServerRow(3),
      () => undefined,
      true,
    );

    expect(await switchOff(transport, null)).toEqual({
      outcome: "saved",
      reason: null,
    });
    expect(rows.size).toBe(0);
  });
});

describe("setConfigurationMcpServerEnabled switching off with a fence", () => {
  const FENCE: RenderedMcpServerFence = {
    catalogueId: "github",
    actionSnapshot: { tools: null, install: null },
  };

  it("sends the catalogue and rendered snapshot on the fenced server PATCH", async () => {
    const { transport, requests } = fencedTransport(() => ({
      status: 200,
      body: MCP_SERVER_BODY,
    }));

    const result = await switchOff(transport, FENCE);

    expect(result).toEqual({ outcome: "saved", reason: null });
    const patch = requests.find((row) => row.method === "PATCH");
    expect(patch?.body).toEqual({
      toolToggles: { claude: { search: true } },
      catalogueId: FENCE.catalogueId,
      actionSnapshot: FENCE.actionSnapshot,
    });
    expect(requests.some((row) => row.method === "DELETE")).toBe(true);
  });

  it("does not send the item DELETE when the fenced PATCH answers revision_conflict", async () => {
    const { transport, requests } = fencedTransport(() => ({
      status: 409,
      body: { code: "revision_conflict" },
    }));

    const result = await switchOff(transport, FENCE);

    expect(result).toEqual({ outcome: "refused", reason: "revision_conflict" });
    expect(requests.some((row) => row.method === "DELETE")).toBe(false);
  });

  it("sends exactly the toolToggles body, byte for byte, when switched off without a fence", async () => {
    const { transport, requests } = fencedTransport(() => ({
      status: 200,
      body: MCP_SERVER_BODY,
    }));

    await switchOff(transport, null);

    const patch = requests.find((row) => row.method === "PATCH");
    expect(JSON.stringify(patch?.body)).toBe(
      '{"toolToggles":{"claude":{"search":true}}}',
    );
  });
});
