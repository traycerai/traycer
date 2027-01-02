import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { scopedBytes } from "@traycer/protocol/environment/__tests__/environment-operations-fixtures";
import {
  taskCreateSchema,
  spendSummarySchema,
} from "@traycer/protocol/environment/operation-codecs";
import {
  directoryEntrySchema,
  targetedOperationSchema,
} from "@traycer/protocol/environment/multi-environment";
import type { EnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import { HostMethodVersionUnsatisfiedError } from "../../../../shared/host-transport/host-messenger";
import { buildTaskCreateCommand } from "../task-create";
import { makeCtx } from "./command-test-helpers";
import * as directory from "../../internal/environment-directory";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const mocks = vi.hoisted(() => ({
  transport: vi.fn<EnvironmentTransport>(),
  rpc: vi.fn(),
  auth: vi.fn(),
  inventory: vi.fn(),
  placement: vi.fn(),
}));
vi.mock("../../internal/host-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/host-auth")>()),
  resolveHostAuth: mocks.auth,
}));
vi.mock("../../internal/task-placement", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/task-placement")>()),
  readTaskCloud: vi.fn(async () => ({})),
  readTaskHosts: mocks.inventory,
  openTaskPlacement: mocks.placement,
}));

const example = taskCreateSchema.parse(JSON.parse(scopedBytes.create));
if (!example.execution)
  throw new Error("The task fixture must include a computer");
const execution = {
  ...example.execution,
  hostId: "20935eab-5720-4289-adf0-9e70f7d04f97",
  registrationGen: 0,
};
const { target, actor } = example.operation;
const payerId = "pyr_y2RZ7cyq-r9maB9j0c";
const entry = directoryEntrySchema.parse({
  ...target,
  name: "Production",
  role: "editor",
  capabilities: ["read", "createWork", "useComputer"],
  isDefault: false,
  audience: "chosen",
  orderKey: "b",
});
const totals = spendSummarySchema.parse(JSON.parse(scopedBytes.billing)).spend;
const previewRequest = z.strictObject({
  operation: targetedOperationSchema,
  hostId: z.literal(execution.hostId),
  sandboxShape: z.null(),
});
const options = {
  environmentSelector: target.environmentId,
  host: execution.hostId,
  team: null,
  sandbox: false,
  message: "Check payments",
  harness: "codex",
  model: "model",
  profile: "profile",
  title: null,
  workspaces: [],
  repos: [],
  permissionMode: null,
  reasoningEffort: null,
  idempotencyKey: null,
};
const run = buildTaskCreateCommand(options);
function advertise(value: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(null, {
          status: 204,
          headers: { "x-traycer-scoped-methods": value },
        }),
    ),
  );
}
function sendPreview(overrides: Record<string, unknown>) {
  mocks.transport.mockImplementationOnce(async ({ body }) => {
    const { operation } = previewRequest.parse(body);
    const reply = {
      operation,
      selected: target,
      implied: target,
      execution,
      hostName: "Acme Linux",
      location: "Acme",
      audience: entry.audience,
      readerCount: 5,
      readers: "5 readers",
      payerId,
      payerName: "Acme",
      quote: null,
      totals: { ...totals, limit: null },
      remaining: null,
      expiresAtMs: Date.now() + 60_000,
      confirmationRef: "confirmation",
      ...overrides,
    };
    return { status: 200, text: JSON.stringify(reply) };
  });
}
beforeEach(() => {
  vi.stubEnv("TRAYCER_AGENT_ID", "");
  vi.stubEnv("TRAYCER_EPIC_ID", "");
  const cloud = {
    authnBaseUrl: "https://authn.example.test",
    onOriginSignIn: () => true,
    bearer: { kind: "cloud" as const, getBearerToken: () => "test-token" },
    transport: mocks.transport,
  };
  vi.spyOn(directory, "openDirectory").mockResolvedValue({
    cloud,
    personId: actor.personId,
    actingAs: actor.actingAs,
    teams: new Map([["team", "Acme"]]),
    owners: [
      {
        owner: target.owner,
        directoryRevision: target.directoryRevision,
        seatId: actor.seatId,
        total: 1,
        capabilities: [],
      },
    ],
    rows: [
      {
        entry,
        label: "Acme / Production",
        name: entry.name,
        owner: entry.owner,
        environmentId: entry.environmentId,
        capabilities: entry.capabilities,
        discovery: null,
      },
    ],
    methods: new Map([
      ["scoped.host.directory", { major: 1, minor: 0 }],
      ["scoped.work.createTarget", { major: 1, minor: 0 }],
    ]),
  });
  advertise("scoped.work.createTarget@1.0, scoped.epic.create@1.0");
  mocks.auth.mockResolvedValue({
    userId: actor.personId,
    token: "test-token",
    authnBaseUrl: cloud.authnBaseUrl,
  });
  mocks.inventory.mockResolvedValue([
    {
      hostId: execution.hostId,
      kind: "personal",
      displayName: "Acme Linux",
      owner: { kind: "team", id: "team", name: "Acme" },
    },
  ]);
  mocks.transport.mockResolvedValueOnce({
    status: 200,
    text: JSON.stringify({ bindings: [execution] }),
  });
  mocks.placement.mockResolvedValue({
    hostId: execution.hostId,
    teamId: "team",
    createdBy: "Meera",
    sentFromHostId: null,
    request: mocks.rpc,
    close: vi.fn(),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("requires send-preview support from the task server even if authn advertises it", async () => {
  advertise("scoped.epic.list@1.0");
  await expect(run(makeCtx())).rejects.toMatchObject({
    details: {
      kind: "upgradeRequired",
      capability: "scoped.work.createTarget",
    },
  });
  expect(mocks.transport).toHaveBeenCalledTimes(1);
  expect(mocks.placement).not.toHaveBeenCalled();
});

it("will not ask for a preview without the scoped creation method", async () => {
  advertise("scoped.work.createTarget@1.0");
  await expect(run(makeCtx())).rejects.toMatchObject({
    details: { kind: "upgradeRequired", capability: "scoped.epic.create" },
  });
  expect(mocks.transport).toHaveBeenCalledTimes(1);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("reports a plain upgrade message when the computer only offers epic.create 1.7", async () => {
  sendPreview({});
  mocks.rpc.mockRejectedValueOnce(
    new HostMethodVersionUnsatisfiedError({
      requirement: { method: "epic.create", version: { major: 1, minor: 8 } },
      negotiated: { major: 1, minor: 7 },
      requestId: "req-1",
      method: "epic.create",
      hostId: execution.hostId,
    }),
  );
  await expect(run(makeCtx())).rejects.toMatchObject({
    code: "E_HOST_UNSUPPORTED",
    message: "Update Traycer and try again.",
    exitCode: 1,
    details: {
      kind: "upgradeRequired",
      capability: "epic.create",
      minimumVersion: "1.8",
    },
  });
});

it("stops before the host receives the message when the quoted placement changes", async () => {
  sendPreview({ execution: { ...execution, registrationGen: 2 } });
  await expect(run(makeCtx())).rejects.toMatchObject({
    code: "E_INVALID_ARGUMENT",
  });
  expect(mocks.placement).not.toHaveBeenCalled();
});

it("sends the reviewed operation to epic.create at 1.8 and checks the returned task home", async () => {
  sendPreview({});
  mocks.rpc.mockImplementationOnce(
    async (_method: string, body: { epic: { id: string } }) => ({
      roomInfo: null,
      task: null,
      initialTurnStarted: false,
      home: {
        taskId: body.epic.id,
        homeEnvironmentId: entry.environmentId,
        homeRevision: "1",
      },
    }),
  );
  const result = await buildTaskCreateCommand({
    ...options,
    environmentSelector: "Acme / Production",
    host: "Acme Linux",
  })(makeCtx());
  const sent = mocks.transport.mock.calls[1][0];
  const { operation } = previewRequest.parse(sent.body);
  expect(sent.url).toMatch(
    new RegExp("/api/environments/" + target.environmentId + "/send-preview$"),
  );
  expect(mocks.rpc).toHaveBeenCalledWith(
    "epic.create",
    expect.objectContaining({
      target: expect.objectContaining({
        operation,
        execution,
        confirmationRef: "confirmation",
        creationId: operation.operationId,
        receiverNamespace: null,
        restoreEpoch: null,
        payerId,
      }),
    }),
    expect.objectContaining({
      requiredHostMethodVersion: {
        method: "epic.create",
        version: { major: 1, minor: 8 },
      },
    }),
  );
  const request = z
    .object({
      target: taskCreateSchema,
      epic: z.object({ id: z.string() }),
      chat: z.object({ chatId: z.string() }),
    })
    .parse(mocks.rpc.mock.calls[0][1]);
  expect(request.target.taskId).toBe(request.epic.id);
  expect(request.target.creationId).not.toBe(request.epic.id);
  expect(result.human).toBe(
    request.epic.id +
      " " +
      request.chat.chatId +
      "\nAcme / Production · 5 readers · Acme pays",
  );
  expect(result.data).toEqual({
    taskId: request.epic.id,
    agentId: request.chat.chatId,
    alreadyCreated: false,
    operationId: operation.operationId,
    hostId: execution.hostId,
    environmentId: entry.environmentId,
    payerName: "Acme",
    readerCount: 5,
  });
});

function respond(body: unknown) {
  mocks.transport.mockResolvedValueOnce({
    status: 200,
    text: JSON.stringify(body),
  });
}

function accepted(_method: string, body: { epic: { id: string } }) {
  return Promise.resolve({
    roomInfo: null,
    task: null,
    initialTurnStarted: false,
    home: {
      taskId: body.epic.id,
      homeEnvironmentId: entry.environmentId,
      homeRevision: "1",
    },
  });
}

it("retries the exact opening after a lost reply without requesting a new confirmation", async () => {
  const retry = buildTaskCreateCommand({
    ...options,
    idempotencyKey: "lost-reply",
  });
  sendPreview({ confirmationRef: "first-confirmation" });
  mocks.rpc
    .mockRejectedValueOnce(new Error("lost response"))
    .mockImplementationOnce(accepted);
  await expect(retry(makeCtx())).rejects.toMatchObject({
    code: "E_HOST_REQUEST_OUTCOME_UNKNOWN",
  });
  respond({ bindings: [execution] });
  const output = await retry(makeCtx());
  const { target: first } = z
    .object({ target: taskCreateSchema })
    .parse(mocks.rpc.mock.calls[0][1]);
  expect(first).toMatchObject({
    payerId,
    confirmationRef: "first-confirmation",
  });
  expect(mocks.rpc.mock.calls[1][1]).toEqual(mocks.rpc.mock.calls[0][1]);
  expect(mocks.rpc.mock.calls[1][2]).toMatchObject({
    idempotencyKey: first.taskId,
  });
  expect(output.data).toMatchObject({
    taskId: first.taskId,
    operationId: first.operation.operationId,
    payerName: "Acme",
  });
  expect(JSON.stringify(output)).not.toContain(payerId);
  expect(
    mocks.transport.mock.calls.filter(([call]) =>
      call.url.endsWith("/send-preview"),
    ),
  ).toHaveLength(1);
});

it("will not send a saved confirmation to a new registration of the same host", async () => {
  const retry = buildTaskCreateCommand({
    ...options,
    idempotencyKey: "changed-receiver",
  });
  sendPreview({});
  mocks.rpc.mockRejectedValueOnce(new Error("lost response"));
  await expect(retry(makeCtx())).rejects.toMatchObject({
    code: "E_HOST_REQUEST_OUTCOME_UNKNOWN",
  });
  respond({ bindings: [{ ...execution, registrationGen: 1 }] });
  await expect(retry(makeCtx())).rejects.toMatchObject({
    details: { kind: "stalePreview" },
  });
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  expect(mocks.transport).toHaveBeenCalledTimes(3);
});

it("checks a completed key against later pages of the scoped task list without another send", async () => {
  const replay = buildTaskCreateCommand({
    ...options,
    idempotencyKey: "completed",
  });
  sendPreview({});
  mocks.rpc.mockImplementationOnce(accepted);
  await replay(makeCtx());
  const {
    target: { taskId },
  } = z.object({ target: taskCreateSchema }).parse(mocks.rpc.mock.calls[0][1]);
  advertise("scoped.epic.list@1.0");
  respond({ bindings: [execution] });
  respond({ rows: [], count: 1, facets: {}, nextCursor: "more/+?" });
  respond({
    rows: [
      {
        home: {
          taskId,
          homeEnvironmentId: entry.environmentId,
          homeRevision: "1",
        },
        origin: "environment",
        owner: entry.owner,
        name: "Production",
        title: "Payments",
        snippet: null,
        chatId: null,
        botId: null,
        pinned: false,
        activityAtMs: 123,
      },
    ],
    count: 1,
    facets: {},
    nextCursor: null,
  });
  const output = await replay(makeCtx());
  expect(output.data).toMatchObject({ taskId, alreadyCreated: true });
  expect(mocks.transport.mock.calls[4][0]).toMatchObject({
    method: "POST",
    url: expect.stringMatching(/\/api\/tasks\/scoped\/list$/u),
    body: { environmentId: entry.environmentId, cursor: "more/+?", limit: 100 },
  });
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
});

it("rejects the wrong returned home instead of recording successful delivery", async () => {
  const create = buildTaskCreateCommand({
    ...options,
    idempotencyKey: "wrong-home",
  });
  sendPreview({});
  mocks.rpc.mockImplementationOnce(
    async (method: string, body: { epic: { id: string } }) => {
      const answer = await accepted(method, body);
      return {
        ...answer,
        home: {
          ...answer.home,
          homeEnvironmentId: "env_00000000000000000000000001",
        },
      };
    },
  );
  await expect(create(makeCtx())).rejects.toMatchObject({
    code: "E_HOST_REQUEST_OUTCOME_UNKNOWN",
  });
});

it("keeps a spend refusal from send-preview and never starts the agent", async () => {
  mocks.transport.mockImplementationOnce(async ({ body }) => {
    const { operation } = previewRequest.parse(body);
    return {
      status: 200,
      text: JSON.stringify({
        kind: "spendLimit",
        operationId: operation.operationId,
        totals,
        contacts: [],
        remaining: "0",
        overshoot: "0",
      }),
    };
  });
  await expect(run(makeCtx())).rejects.toMatchObject({
    details: { kind: "spendLimit", remaining: "0" },
  });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("refuses an explicit target with no createWork right", async () => {
  const session = await directory.openDirectory();
  session.rows[0] = {
    ...session.rows[0],
    capabilities: ["read", "useComputer"],
  };
  await expect(run(makeCtx())).rejects.toMatchObject({ code: "E_FORBIDDEN" });
  expect(mocks.transport).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("rejects a stale preview before opening a chat", async () => {
  sendPreview({ expiresAtMs: Date.now() - 1 });
  await expect(run(makeCtx())).rejects.toMatchObject({
    details: { kind: "stalePreview" },
  });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("never starts a new task when a lost opening expires and the original home is absent", async () => {
  const retry = buildTaskCreateCommand({
    ...options,
    idempotencyKey: "expired-opening",
  });
  const clock = vi.spyOn(Date, "now");
  const now = Date.now();
  sendPreview({ expiresAtMs: now + 120000 });
  mocks.rpc.mockRejectedValueOnce(new Error("lost response"));
  await expect(retry(makeCtx())).rejects.toMatchObject({
    code: "E_HOST_REQUEST_OUTCOME_UNKNOWN",
  });
  clock.mockReturnValue(now + 130000);
  advertise("scoped.epic.create@1.0, scoped.epic.list@1.0");
  respond({ bindings: [execution] });
  respond({ rows: [], count: 0, facets: {}, nextCursor: null });
  await expect(retry(makeCtx())).rejects.toMatchObject({ code: "E_NOT_FOUND" });
  expect(mocks.transport.mock.calls[3][0].url).toMatch(
    /\/api\/tasks\/scoped\/list$/u,
  );
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
});

it("stops before a quote when the host registry and placement name different owners", async () => {
  mocks.inventory.mockResolvedValueOnce([
    {
      hostId: execution.hostId,
      kind: "personal",
      displayName: "Acme Linux",
      owner: { kind: "user", id: actor.personId },
    },
  ]);
  await expect(run(makeCtx())).rejects.toMatchObject({ code: "E_FORBIDDEN" });
  expect(mocks.transport).toHaveBeenCalledTimes(1);
  expect(mocks.placement).not.toHaveBeenCalled();
});
