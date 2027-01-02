import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { clearHostKeyPinStore } from "../../../../shared/host-client/host-key-pin";
import {
  pqKeyWire,
  staticKeyHex,
} from "../../../../shared/test-fixtures/pq-public-keys";
import { CLI_ERROR_CODES } from "../../runner/errors";
import { readyTaskSandbox } from "../task-sandbox";
import { callHostRpcAtResolvedEndpoint, PLAIN_DISPATCH } from "../host-rpc";
import {
  openTaskPlacement,
  readTaskHosts,
  selectTaskHost,
} from "../task-placement";
import {
  hostRow,
  summary,
  taskCloud,
  TASK_CLOUD_EMAIL,
} from "./task-cloud-test-support";

vi.mock("../host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../host-rpc")>()),
  resolveEndpoint: async () => ({
    hostId: "work",
    websocketUrl: "ws://127.0.0.1:9/rpc",
  }),
  callHostRpcAtResolvedEndpoint: vi.fn(async () => ({})),
}));

afterEach(() => {
  clearHostKeyPinStore();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const original = { revision: "1", staticKey: "one", pqKey: "one" };
const advanced = { ...original, revision: "2" };
const rotated = { ...advanced, staticKey: "two" };
const legacy = { ...original, pqKey: null };
const pending = { ...rotated, pqKey: null };
it.each([
  { change: "static key", sequence: [original, rotated] },
  { change: "PQ key", sequence: [original, { ...advanced, pqKey: "two" }] },
  { change: "revision alone", sequence: [original, advanced] },
  { change: "first PQ key", sequence: [legacy, original] },
  {
    change: "missing then supplied PQ key",
    sequence: [original, pending, rotated],
  },
])(
  "dispatches only the current selection after a change of $change",
  async ({ sequence }) => {
    const source = taskCloud(TASK_CLOUD_EMAIL);
    const reads: string[] = [];
    const answers = [...sequence, sequence[0]];
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      reads.push(
        `${req.method} ${url.pathname} ${url.searchParams.get("include")}`,
      );
      const { revision, staticKey, pqKey } =
        answers[reads.length - 1] ?? original;
      const row = hostRow("work", "office", {
        publicKey: staticKeyHex(staticKey),
        pqPublicKey: pqKey === null ? null : pqKeyWire(pqKey),
        ...(url.searchParams
          .get("include")
          ?.split(",")
          .includes("registrationRevision")
          ? { registrationRevision: revision }
          : {}),
        owner: { kind: "user", id: source.user.user.id },
      });
      res.end(JSON.stringify({ hosts: [row] }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Expected TCP");
      const cloud = {
        ...source,
        authnBaseUrl: `http://127.0.0.1:${address.port}`,
      };
      const open = async () =>
        openTaskPlacement(
          cloud,
          selectTaskHost(await readTaskHosts(cloud), "office"),
        );
      const old = await open();
      if (sequence.includes(pending))
        await expect(open()).rejects.toThrow(
          "the requested computer isn't in your computer list",
        );
      const current = await open();
      // A stale retry must neither earn a selection nor rewind the winner.
      await expect(open()).rejects.toThrow(
        "the requested computer isn't in your computer list",
      );
      const args = {
        epicId: null,
        senderAgentId: null,
        harnessId: "codex",
      } as const;
      try {
        await old
          .request("agent.listHarnessModels", args, PLAIN_DISPATCH)
          .catch(() => undefined);
        expect(callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
        await current.request("agent.listHarnessModels", args, PLAIN_DISPATCH);
        expect(callHostRpcAtResolvedEndpoint).toHaveBeenCalledOnce();
        expect(reads).toEqual(
          Array(answers.length).fill(
            "GET /api/v3/hosts sandboxState,owner,pqKey,registrationRevision",
          ),
        );
      } finally {
        old.close();
        current.close();
      }
    } finally {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    }
  },
);

it.each([null, "7"])(
  "uses the first PQ key learned while waiting for a named sandbox at revision %s",
  async (revision) => {
    const cloud = taskCloud(TASK_CLOUD_EMAIL);
    const sandbox = summary({});
    const row = hostRow(sandbox.hostId, "build-box", {
      kind: "sandbox",
      sandboxState: "awake",
      ...(revision === null ? {} : { registrationRevision: revision }),
    });
    const key = pqKeyWire("build-box");
    let first = true;
    vi.stubGlobal("fetch", async (input: string | URL) => {
      if (new URL(input).pathname === "/api/sandboxes")
        return Response.json({ sandboxes: [sandbox] });
      const pqPublicKey = first ? null : key;
      first = false;
      return Response.json({ hosts: [{ ...row, pqPublicKey }] });
    });
    const named = selectTaskHost(await readTaskHosts(cloud), "build-box");
    const ready = await readyTaskSandbox(cloud, named, null, null);
    expect(ready.row.pqPublicKey).toBe(key);
    expect(ready.status()).toBe("current");
    await expect(openTaskPlacement(cloud, named)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNREACHABLE,
    });
  },
);

it("reports the admitted IDs for an ambiguous name even with an unnamed withheld computer", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      hosts: [
        hostRow("B", "box", {}),
        hostRow("A", "box", {}),
        hostRow("X", null, { pqPublicKey: "invalid" }),
      ],
    }),
  );
  const hosts = await readTaskHosts(taskCloud(TASK_CLOUD_EMAIL));
  expect(hosts.lookup("X").kind).toBe("withheld");
  expect(() => selectTaskHost(hosts, "box")).toThrow(
    expect.objectContaining({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        'traycer: more than one computer has that name. Pass one of these IDs to --host: "A", "B".',
      details: { hostIds: ["A", "B"] },
    }),
  );
});
