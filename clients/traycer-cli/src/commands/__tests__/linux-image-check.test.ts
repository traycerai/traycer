import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxCreateRequest,
} from "@traycer/protocol/host/sandbox-control";
import { config } from "../../config";
import { makeCtx } from "./command-test-helpers";
import { buildLinuxImageCheck } from "../linux-image-check";

const fake = vi.hoisted(() => ({
  prompt: vi.fn(),
  report: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
  list: vi.fn(),
  read: vi.fn(),
  hosts: vi.fn(),
  bill: vi.fn(),
  offer: vi.fn(),
  proxy: vi.fn(),
  receipt: vi.fn(),
  cloud: vi.fn(),
  sleep: vi.fn(),
}));
vi.mock("../../config", () => ({
  config: {
    environment: "staging",
    serverBaseUrl: "https://server.dev.traycer.ai",
    authnBaseUrl: "https://authn.dev.traycer.ai",
  },
}));
vi.mock("../../internal/host-auth", () => ({
  resolveHostAuth: () => ({ authnBaseUrl: config.authnBaseUrl }),
}));
vi.mock("../../internal/iap-proxy-token", () => ({
  cliIapProxyToken: fake.proxy,
}));
vi.mock("../../internal/task-placement", () => ({
  readTaskCloud: fake.cloud,
  checkedTaskBearer: () => "test-bearer",
  readTaskHosts: fake.hosts,
}));
vi.mock("@traycer-clients/shared/host-client/sandbox-control", () => ({
  listSandboxesViaHttp: fake.list,
  fetchSandboxViaHttp: fake.read,
  fetchSandboxCatalogueViaHttp: fake.offer,
  createStagingLinuxCandidateViaHttp: fake.create,
  destroySandboxViaHttp: fake.remove,
  fetchSandboxCostViaHttp: fake.bill,
}));
vi.mock("../host-join-token", () => ({ readHiddenLine: fake.prompt }));
vi.mock("../../runner/std-write", () => ({ writeStderr: fake.report }));
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  readFile: fake.receipt,
}));
vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: fake.sleep,
}));

const task = "58a90a84-5655-4b6d-9737-9b63d144c7d6";
const buildId = "2b710c2d-61b0-4e3a-bc6c-7f7d7ee0bf22";
const version = "2.0.0-staging.123.gaaaaaaa";
const purpose = "sandbox-candidate-create-v1";
const names = ["rootfs", "manifest.json", "metafile", "rootfs.header"];
const server = "a".repeat(40);
const files = Object.fromEntries(
  names.map((name, i) => [name, { sha256: String(i).repeat(64) }]),
);
const owner = {
  user: { id: "person" },
  environments: { personal: "personal" },
  actingAs: null,
};
const ctx = makeCtx();
const receipt = Buffer.from(
  JSON.stringify({ hostVersion: version, buildId, server, files }),
);
const receiptSha256 = createHash("sha256").update(receipt).digest("hex");
const run = buildLinuxImageCheck({
  task,
  receipt: "receipt.json",
  receiptSha256,
});
const row = {
  id: "created",
  hostId: "target",
  kind: "agent",
  provider: "firecracker",
  state: "awake",
  phase: "ready",
  guestConfigured: true,
  createdAt: 1234,
};
const charge = {
  sandboxId: row.id,
  state: "destroyed",
  pendingMillicredits: 0,
  charged: {
    sinceCreatedAt: row.createdAt,
    computeMillicredits: 12,
    storageMillicredits: 2,
  },
};
const host = {
  hostId: row.hostId,
  kind: "sandbox",
  status: { appVersion: version, connectivity: "connectable" },
};
const tty = [process.stdin, process.stderr].map((stream) => ({
  stream,
  original: Object.getOwnPropertyDescriptor(stream, "isTTY"),
}));
let request: SandboxCreateRequest | undefined;
let destroyed = false;
let elapsed = 0;
function selected() {
  return { ...request, ...row, state: destroyed ? "destroyed" : "awake" };
}
function approval(overrides: Record<string, unknown>) {
  const requestId = fake.report.mock.calls[0][0].split("Request ID ")[1].trim();
  const now = Date.now();
  const payload = {
    purpose,
    provider: "firecracker",
    requestId,
    buildId,
    binding: createHash("sha256")
      .update(JSON.stringify([purpose, requestId, "person", "personal", task]))
      .digest("hex"),
    sourceCreatedAt: now - 60_000,
    issuedAt: now,
    expiresAt: now + 600_000,
    destroyAt: now + 3_600_000,
    objects: Object.fromEntries(
      names.map((name) => [
        name,
        { digest: files[name].sha256, generation: "1" },
      ]),
    ),
    ...overrides,
  };
  return [
    Buffer.from(JSON.stringify(payload)).toString("base64url"),
    "A".repeat(86),
    "A".repeat(4412),
  ].join(".");
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const { stream } of tty)
    Object.defineProperty(stream, "isTTY", { value: true, configurable: true });
  request = undefined;
  destroyed = false;
  elapsed = 0;
  vi.spyOn(performance, "now").mockImplementation(() => elapsed);
  fake.sleep.mockImplementation((ms: number) => {
    elapsed += ms;
  });
  fake.proxy.mockResolvedValue("proxy");
  fake.receipt.mockResolvedValue(receipt);
  fake.cloud.mockResolvedValue({
    authnBaseUrl: config.authnBaseUrl,
    user: owner,
  });
  fake.prompt.mockImplementation(async () =>
    fake.prompt.mock.calls.length === 1
      ? approval({})
      : fake.prompt.mock.calls.length === 2
        ? "CREATE " + task.slice(-6)
        : "OPEN",
  );
  fake.offer.mockResolvedValue({
    kind: "ok",
    catalogue: {
      providers: [
        {
          creatable: true,
          provider: "firecracker",
          os: ["linux"],
          regions: [
            {
              id: "us-west1",
              shapePrices: [
                {
                  cpus: 2,
                  memoryMb: 4096,
                  diskMb: 51200,
                  priceMcPerHour: {
                    offer: { startAwakeMc: 135, ceilingAwakeMc: 1444 },
                  },
                },
              ],
            },
          ],
        },
      ],
    },
  });
  fake.list.mockImplementation(() => ({
    kind: "ok",
    response: { sandboxes: request && !destroyed ? [selected()] : [] },
  }));
  fake.create.mockImplementation(
    (
      _url: string,
      _bearer: string,
      _proxy: string,
      body: SandboxCreateRequest,
    ) => {
      request = body;
      return {
        kind: "ok",
        accepted: {
          sandboxId: row.id,
          hostId: row.hostId,
          sandbox: selected(),
        },
      };
    },
  );
  fake.read.mockImplementation(() => ({ kind: "ok", sandbox: selected() }));
  fake.remove.mockImplementation(() => {
    destroyed = true;
    return { kind: "ok", settled: false };
  });
  fake.bill.mockResolvedValue({ kind: "ok", cost: charge });
  fake.hosts.mockResolvedValue({
    lookup: () => ({ kind: "present", row: host }),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const { stream, original } of tty) {
    if (original) Object.defineProperty(stream, "isTTY", original);
    else Reflect.deleteProperty(stream, "isTTY");
  }
});

describe("staging Linux image verification", () => {
  it("binds a single creation to the displayed request, checks the boot and reads back destruction and cost", async () => {
    const result = await run(ctx);
    expect(result.exitCode).toBe(0);
    expect(fake.create).toHaveBeenCalledTimes(1);
    expect(request).toMatchObject({
      burst: true,
      createdByTaskId: task,
      environmentId: "personal",
      os: "linux",
      clientRequestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(fake.report.mock.calls[0][0]).toContain(request?.clientRequestId);
    expect(fake.remove).toHaveBeenCalledExactlyOnceWith(
      config.serverBaseUrl,
      "test-bearer",
      "proxy",
      row.id,
      false,
    );
    expect(fake.bill).toHaveBeenCalledAfter(fake.remove);
    expect(fake.report).toHaveBeenCalledWith(
      expect.stringContaining("14 millicredits"),
    );
    expect(JSON.stringify([fake.report.mock.calls, result])).not.toContain(
      "A".repeat(86),
    );
  });
  it.each([
    { binding: "0".repeat(64) },
    { requestId: task },
    { buildId: task },
    { expiresAt: 1 },
    { objects: {} },
    { destroyAt: 1 },
    { provider: "gce-windows" },
  ])("refuses a mismatched approval %#", async (change) => {
    fake.prompt.mockImplementationOnce(() => approval(change));
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.create).not.toHaveBeenCalled();
    expect(fake.remove).not.toHaveBeenCalled();
  });
  it("requires the personal staging client, interactive input and explicit paid confirmation", async () => {
    expect(
      (await run({ ...ctx, runtime: { ...ctx.runtime, json: true } })).exitCode,
    ).toBe(1);
    fake.cloud.mockResolvedValueOnce({
      authnBaseUrl: config.authnBaseUrl,
      user: { ...owner, actingAs: { environmentId: "team" } },
    });
    expect((await run(ctx)).exitCode).toBe(1);
    fake.proxy.mockResolvedValueOnce(null);
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.prompt).not.toHaveBeenCalled();
    fake.prompt
      .mockImplementationOnce(() => approval({}))
      .mockResolvedValueOnce("");
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.create).not.toHaveBeenCalled();
  });
  it("stops when a different sandbox appeared during confirmation", async () => {
    fake.list
      .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [] } })
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [{ createdByTaskId: task }] },
      });
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.create).not.toHaveBeenCalled();
    expect(fake.remove).not.toHaveBeenCalled();
  });
  it("cleans up even when an unrelated host has the expected version", async () => {
    fake.hosts.mockResolvedValue({
      lookup: () => ({
        kind: "present",
        row: { ...host, status: { ...host.status, appVersion: "wrong" } },
      }),
    });
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.remove).toHaveBeenCalledTimes(1);
    expect(fake.bill).toHaveBeenCalledTimes(1);
  });
  it("leaves an ambiguous POST to the operator without repeating or deleting by label", async () => {
    fake.create.mockImplementationOnce(
      (
        _url: string,
        _bearer: string,
        _proxy: string,
        body: SandboxCreateRequest,
      ) => {
        request = body;
        return { kind: "network-error", detail: "sensitive test failure" };
      },
    );
    const result = await run(ctx);
    expect(result.exitCode).toBe(1);
    expect(fake.create).toHaveBeenCalledTimes(1);
    expect(fake.remove).not.toHaveBeenCalled();
    expect(result.human).toContain("uncertain");
    expect(result.human).not.toContain("sensitive");
  });
  it("never deletes a different guest after a conflicting read", async () => {
    fake.read.mockImplementation(() => ({
      kind: "ok",
      sandbox: { ...selected(), hostId: "other" },
    }));
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.remove).not.toHaveBeenCalled();
  });
  it("bounds a disconnected boot and still verifies cleanup", async () => {
    fake.hosts.mockResolvedValue({ lookup: () => ({ kind: "absent" }) });
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.remove).toHaveBeenCalledTimes(1);
    expect(fake.bill).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(30 * 60_000);
  });
  it("refuses changed receipt bytes before requesting approval", async () => {
    fake.receipt.mockResolvedValue(Buffer.concat([receipt, Buffer.from(" ")]));
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.prompt).not.toHaveBeenCalled();
    expect(fake.create).not.toHaveBeenCalled();
  });
  it("does not take ownership of a replay", async () => {
    fake.create.mockResolvedValue({ kind: "replayed" });
    expect((await run(ctx)).human).toContain("Existing request");
    expect(fake.remove).not.toHaveBeenCalled();
    expect(fake.read).not.toHaveBeenCalled();
  });
  it("warns about a possible paid allocation on a 409 without deleting or resending", async () => {
    fake.create.mockResolvedValue({
      kind: "refused",
      code: SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
      status: 409,
      createdSandbox: { sandboxId: row.id, hostId: row.hostId },
    });
    const result = await run(ctx);
    expect(result.exitCode).toBe(1);
    expect(result.human).toContain("uncertain. Check Linux check ");
    expect(result.human).toContain(
      "(guest " + row.id + ") in staging and Usage immediately",
    );
    expect(fake.create).toHaveBeenCalledTimes(1);
    expect(fake.remove).not.toHaveBeenCalled();
  });
  it("reconciles the authoritative allocation on provider failure even after a transient observation failure", async () => {
    fake.create.mockImplementation(
      (
        _url: string,
        _bearer: string,
        _proxy: string,
        body: SandboxCreateRequest,
      ) => {
        request = body;
        return {
          kind: "refused",
          code: "provider_failed",
          status: 502,
          createdSandbox: { sandboxId: row.id, hostId: row.hostId },
        };
      },
    );
    fake.read.mockResolvedValueOnce({ kind: "network-error" });
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.create).toHaveBeenCalledTimes(1);
    expect(fake.remove).toHaveBeenCalledExactlyOnceWith(
      config.serverBaseUrl,
      "test-bearer",
      "proxy",
      row.id,
      false,
    );
    expect(fake.bill).toHaveBeenCalledTimes(1);
  });
  it("fails and removes a new ordinary allocation if the candidate was lost in transit", async () => {
    fake.create.mockImplementation(
      (
        _url: string,
        _bearer: string,
        _proxy: string,
        body: SandboxCreateRequest,
      ) => {
        request = { ...body, burst: false };
        return {
          kind: "ok",
          accepted: {
            sandboxId: row.id,
            hostId: row.hostId,
            sandbox: selected(),
          },
        };
      },
    );
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.hosts).not.toHaveBeenCalled();
    expect(fake.remove).toHaveBeenCalledTimes(1);
  });
  it("requests immediate operator intervention after a refused removal", async () => {
    fake.remove.mockResolvedValue({ kind: "refused", status: 409 });
    const result = await run(ctx);
    expect(result.exitCode).toBe(1);
    expect(result.human).toContain(row.id);
    expect(fake.remove).toHaveBeenCalledTimes(1);
    expect(fake.sleep).not.toHaveBeenCalled();
  });
  it("cannot count a directory entry as operator access", async () => {
    fake.prompt
      .mockImplementationOnce(() => approval({}))
      .mockResolvedValueOnce("CREATE " + task.slice(-6))
      .mockResolvedValueOnce("");
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.remove).toHaveBeenCalledTimes(1);
  });
  it("cannot pass on an unsettled charge", async () => {
    fake.bill.mockResolvedValue({
      kind: "ok",
      cost: { ...charge, pendingMillicredits: 1 },
    });
    expect((await run(ctx)).exitCode).toBe(1);
    expect(fake.remove).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(30 * 60_000);
  });
});
