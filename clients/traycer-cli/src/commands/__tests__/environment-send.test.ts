import * as ownership from "@traycer-clients/shared/host-client/host-ownership";
import * as signIn from "../../internal/sign-in-environments";
import * as hostRpc from "../../internal/host-rpc";
import * as survey from "../../host/chat-store-survey-roots";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildHostUseCommand, previewInstalledMove } from "../host-use";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { scopedBytes } from "@traycer/protocol/environment/__tests__/environment-operations-fixtures";
import {
  taskCreateSchema,
  taskHomeSchema,
  taskMoveSchema,
  spendSummarySchema,
} from "@traycer/protocol/environment/operation-codecs";
import {
  directoryEntrySchema,
  bindingSchema,
  targetedOperationSchema,
} from "@traycer/protocol/environment/multi-environment";
import type { EnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import { HostMethodVersionUnsatisfiedError } from "../../../../shared/host-transport/host-messenger";
import { buildEnvironmentCommand } from "../environment";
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

it.each([
  {
    json: false,
    contacts: ["Meera", "Ravi"],
    suffix: " Meera, Ravi can raise it.",
  },
  { json: false, contacts: [], suffix: "" },
  { json: true, contacts: ["Meera", "Ravi"], suffix: null },
])("spend refusal (json=$json, contacts=$contacts)", async (mode) => {
  const { json, contacts, suffix } = mode;
  mocks.transport.mockImplementationOnce(async ({ body }) => {
    const { operation } = previewRequest.parse(body);
    return {
      status: 200,
      text: JSON.stringify({
        kind: "spendLimit",
        operationId: operation.operationId,
        totals: {
          ...totals,
          limit: "0",
          total: "0",
          sandboxes: "0",
          models: "0",
        },
        contacts,
        remaining: "0",
        overshoot: "0",
      }),
    };
  });
  const ctx = makeCtx();
  const creditsLine = "0 of 0 credits used · 0 left";
  await expect(
    run({ ...ctx, runtime: { ...ctx.runtime, json } }),
  ).rejects.toMatchObject({
    code: "E_FORBIDDEN",
    exitCode: 1,
    message:
      suffix === null
        ? `January 2027 UTC\n${creditsLine}\nSandboxes 0 · Models 0 · Storage 0`
        : `Production has reached its spending limit for this month.${suffix}\n${creditsLine}`,
    details: { kind: "spendLimit", remaining: "0", contacts },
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

function computerPlan(input: {
  direction: "team_to_team" | "local_to_team" | "local_to_personal";
  targetEnvironmentId: string;
  targetTeamId: string | null;
  sharingGeneration: number;
  sourceSnapshotHash: string;
}) {
  return {
    planId: "11111111-1111-4111-8111-111111111111",
    planHash: "b".repeat(64),
    direction: input.direction,
    targetEnvironmentId: input.targetEnvironmentId,
    targetTeamId: input.targetTeamId,
    firstMoveToPersonal: false,
    rows: [],
    summary: {
      replacedCount: 0,
      gainCount: 0,
      stayCount: 0,
      moveCount: 0,
      keepCount: 0,
      departCount: 0,
      sameCount: 0,
      hasRemoteAccessChange: false,
      offlineWipePending: false,
      requiresExecutableWrite: true,
      footerNote: "Files stay on this computer.",
    },
    destRevision: "5",
    overrideRevision: "3",
    sharingGeneration: input.sharingGeneration,
    sourceSnapshotHash: input.sourceSnapshotHash,
  };
}

async function localComputer(personal: boolean) {
  const session = await directory.openDirectory();
  const { hostId, sharingGeneration } = execution;
  const teamId = "44444444-4444-4444-8444-444444444444";
  const owner = personal
    ? { kind: "personal" as const, userId: session.personId }
    : { kind: "team" as const, teamId };
  const original = directoryEntrySchema.parse({
    ...entry,
    ...taskMoveSchema.parse(JSON.parse(scopedBytes.move)).source,
    owner: { kind: "personal", userId: session.personId },
    audience: "personal",
    name: "Default",
    isDefault: true,
    capabilities: ["read", "useComputer", "moveComputerOut"],
  });
  const destination = directoryEntrySchema.parse({
    ...entry,
    owner,
    audience: personal ? "personal" : entry.audience,
    capabilities: ["read", "moveComputerIn"],
  });
  session.rows = [original, destination].map((row) => ({
    ...row,
    label: (row.isDefault || personal ? "Personal" : "Acme") + " / " + row.name,
    entry: row,
    discovery: null,
  }));
  session.owners = session.owners.map((record) => ({
    ...record,
    owner,
    seatId: personal ? null : record.seatId,
  }));
  const methods = new Map(session.methods);
  for (const method of ["plan", "accept", "settle"])
    methods.set("scoped.host." + method, { major: 1, minor: 0 });
  session.methods = methods;
  vi.spyOn(signIn, "readSignInEnvironments").mockResolvedValue({
    userId: session.personId,
    environments: [
      {
        ownerId: teamId,
        ownerKind: "organization",
        label: "Acme / Production",
        named: true,
        environmentId: destination.environmentId,
      },
    ],
  });
  vi.spyOn(hostRpc, "resolveEndpoint").mockResolvedValue({
    hostId,
    websocketUrl: null,
  });
  vi.spyOn(ownership, "readHostOwnershipViaHttp").mockResolvedValue({
    kind: "ok",
    host: {
      hostId,
      sharingGeneration,
      kind: "personal",
      owner: { kind: "user", id: session.personId },
      environmentId: null,
    },
  });
  mocks.transport.mockReset();
  const placements = {
    bindings: [
      {
        ...execution,
        owner: original.owner,
        mode: "local",
        boundEnvironmentId: null,
        environmentId: original.environmentId,
        generation: original.generation,
      },
    ],
  };
  const sourceSnapshotHash = "a".repeat(64);
  mocks.inventory.mockResolvedValue([
    {
      hostId,
      displayName: "Acme Linux",
      kind: "personal",
      status: { appVersion: null },
    },
  ]);
  mocks.placement.mockResolvedValue({
    hostId,
    sentFromHostId: hostId,
    request: mocks.rpc,
    close: vi.fn(),
  });
  const snapshot = {
    hostId,
    bindingKind: "local",
    environmentId: null,
    sharingGeneration,
    snapshotHash: sourceSnapshotHash,
  };
  return {
    session,
    hostId,
    sharingGeneration,
    sourceSnapshotHash,
    teamId,
    destination,
    placements,
    snapshot,
  };
}

it("host use by Production ID previews this Local computer without accepting the move", async () => {
  const {
    hostId,
    sharingGeneration,
    sourceSnapshotHash,
    teamId,
    destination,
    placements,
    snapshot,
  } = await localComputer(false);
  respond(placements);
  mocks.rpc
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce({ activeTurns: 0, terminals: 0 });
  const target = {
    direction: "local_to_team" as const,
    targetEnvironmentId: destination.environmentId,
    targetTeamId: teamId,
  };
  respond({
    ...computerPlan({ ...target, sharingGeneration, sourceSnapshotHash }),
    disclosure: { additionalReaderCount: 0, stoppedChatCount: 0 },
  });
  const result = await buildHostUseCommand(destination.environmentId)(
    makeCtx(),
  );
  expect(mocks.transport.mock.calls[1][0]).toMatchObject({
    method: "POST",
    url: "https://authn.example.test/api/v3/hosts/" + hostId + "/move-plan",
    body: { ...target, activeTurns: 0, isThisHost: true },
  });
  expect(result.human).toContain("Acme Linux · Local → Acme / Production.");
  expect(result.human).toContain("Confirm with traycer host move --confirm ");
  expect(mocks.transport).toHaveBeenCalledTimes(2);
  expect(mocks.rpc.mock.calls.map(([method]) => method)).toEqual([
    "host.effectiveSettings.read",
    "environment.previewLocalFacts",
  ]);
});

async function freshPersonal() {
  const {
    session,
    sharingGeneration,
    sourceSnapshotHash,
    destination,
    placements,
    snapshot,
  } = await localComputer(true);
  const plan = computerPlan({
    direction: "local_to_personal",
    targetEnvironmentId: destination.environmentId,
    targetTeamId: null,
    sharingGeneration,
    sourceSnapshotHash,
  });
  const safe = {
    ...plan,
    summary: { ...plan.summary, requiresExecutableWrite: false },
    disclosure: { additionalReaderCount: 0, stoppedChatCount: 0 },
  };
  const facts = { activeTurns: 0, terminals: 0 };
  respond(placements);
  respond(safe);
  mocks.rpc.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(facts);
  const start = () =>
    previewInstalledMove(session, destination.environmentId, "production");
  return { placements, snapshot, facts, plan: safe, start };
}

it("checks two empty surveys and accepts the latest identical plan using live host status before inventory catches up", async () => {
  const { placements, snapshot, facts, plan, start } = await freshPersonal();
  const roots = vi.spyOn(survey, "resolveChatStoreSurveyRoots");
  const planId = "66666666-6666-4666-8666-666666666666";
  const acceptanceId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  respond(placements);
  respond({ ...plan, planId });
  respond({
    acceptanceId,
    expiresAt: "2027-01-02T22:00:00.000Z",
    planHash: plan.planHash,
    requiresExecutableWrite: false,
    commit: null,
  });
  respond({
    state: "consumed",
    acceptanceId,
    result: {
      targetKind: "one_plan",
      commit: {
        acceptanceId,
        direction: plan.direction,
        sharingGeneration: plan.sharingGeneration + 1,
        environmentId: plan.targetEnvironmentId,
        targetEnvironmentId: plan.targetEnvironmentId,
      },
    },
  });
  mocks.rpc
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce(facts)
    .mockResolvedValueOnce({ hostVersion: "1.2.3" })
    .mockRejectedValueOnce(new Error("lost reply"));
  const result = await start();
  expect(result.data).toMatchObject({
    status: "committed",
    to: { environmentId: plan.targetEnvironmentId },
  });
  expect(roots).toHaveBeenCalledTimes(2);
  expect(mocks.transport.mock.calls[4][0].body).toMatchObject({
    hostVersion: "1.2.3",
    expectedPlanHash: plan.planHash,
  });
  expect(mocks.rpc).toHaveBeenLastCalledWith(
    "environment.move.execute",
    expect.objectContaining({ acceptanceId, planId }),
    expect.anything(),
  );
});

it.each([
  "terminal",
  "unknown terminal",
  "active turn",
  "new reader",
  "executable",
  "displacement",
  "unknown row",
  "choice",
  "changed revision",
  "missing version",
  "unreadable survey",
])("keeps a manual review if the second check finds %s", async (reason) => {
  const { placements, snapshot, facts, plan, start } = await freshPersonal();
  if (reason === "unreadable survey") {
    const roots = await survey.resolveChatStoreSurveyRoots("production");
    vi.spyOn(survey, "resolveChatStoreSurveyRoots")
      .mockResolvedValueOnce(roots)
      .mockResolvedValueOnce({ ...roots, enumerationFailed: true });
  }
  const activeTurns = reason === "active turn" ? 1 : 0;
  respond(placements);
  respond({
    ...plan,
    overrideRevision:
      reason === "changed revision" ? "4" : plan.overrideRevision,
    disclosure: {
      additionalReaderCount: reason === "new reader" ? 1 : 0,
      stoppedChatCount: activeTurns,
    },
    summary: {
      ...plan.summary,
      requiresExecutableWrite: reason === "executable",
      replacedCount: reason === "displacement" ? 1 : 0,
      gainCount: reason === "unknown row" ? 1 : 0,
    },
    rows: reason === "unknown row" ? [{ settingKind: "future-setting" }] : [],
    choosableRowIds: reason === "choice" ? ["key"] : undefined,
  });
  mocks.rpc
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce({
      ...facts,
      activeTurns,
      terminals:
        reason === "terminal" ? 1 : reason === "unknown terminal" ? null : 0,
    })
    .mockResolvedValueOnce({
      hostVersion: reason === "missing version" ? "" : "1.2.3",
    });
  const result = await start();
  expect(result.human).toContain("Confirm with traycer host move --confirm ");
  expect(mocks.transport).toHaveBeenCalledTimes(4);
});

it("checks other identity roots for existing disconnected chats before automatic placement", async () => {
  const { start } = await freshPersonal();
  const root = await mkdtemp(join(tmpdir(), "install-chats-"));
  try {
    const chat = join(root, "epic-state", "old-task", "chat");
    await mkdir(chat, { recursive: true });
    await writeFile(join(chat, "chat.db"), "");
    vi.spyOn(survey, "resolveChatStoreSurveyRoots").mockResolvedValue({
      roots: [
        { label: "new", path: join(root, "empty") },
        { label: "old", path: root },
      ],
      enumerationFailed: false,
    });
    expect((await start()).human).toContain(
      "Confirm with traycer host move --confirm ",
    );
    expect(mocks.transport).toHaveBeenCalledTimes(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rechecks the computer Move disclosure before recording acceptance", async () => {
  const session = await directory.openDirectory();
  const fixture = taskMoveSchema.parse(JSON.parse(scopedBytes.move));
  const owner = {
    kind: "team" as const,
    teamId: "44444444-4444-4444-8444-444444444444",
  };
  const origin = directoryEntrySchema.parse({
    ...entry,
    owner,
    capabilities: ["read", "useComputer"],
  });
  const destination = directoryEntrySchema.parse({
    ...entry,
    ...fixture.source,
    owner,
    name: "Default",
    isDefault: true,
    capabilities: ["read", "moveComputerIn"],
  });
  session.rows = [origin, destination].map((row) => ({
    ...row,
    label: "Acme / " + row.name,
    entry: row,
    discovery: null,
  }));
  session.owners = session.owners.map((record) => ({ ...record, owner }));
  session.teams = new Map([[owner.teamId, "Acme"]]);
  const methods = new Map(session.methods);
  for (const method of ["plan", "accept", "settle"])
    methods.set("scoped.host." + method, { major: 1, minor: 0 });
  session.methods = methods;
  const binding = { ...execution, owner };
  const { hostId, sharingGeneration } = binding;
  mocks.transport.mockReset();
  mocks.inventory.mockResolvedValue([
    {
      hostId,
      displayName: "Acme Linux",
      kind: "personal",
      status: { appVersion: "1.0.0" },
    },
  ]);
  const sourceSnapshotHash = "a".repeat(64);
  const turns = [null, 2, 2, 0, 0, 0, 0];
  const acceptanceId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  mocks.rpc.mockImplementation((method: string) => {
    if (method === "environment.previewLocalFacts")
      return Promise.resolve({ activeTurns: turns.shift(), terminals: null });
    if (method === "environment.move.execute")
      return Promise.resolve({
        outcome: "completed",
        newEnvironmentId: destination.environmentId,
        newSharingGeneration: sharingGeneration + 1,
      });
    return Promise.resolve({
      hostId,
      bindingKind: binding.mode,
      environmentId: origin.environmentId,
      sharingGeneration,
      snapshotHash: sourceSnapshotHash,
    });
  });
  const plan = computerPlan({
    direction: "team_to_team",
    targetEnvironmentId: destination.environmentId,
    targetTeamId: owner.teamId,
    sharingGeneration,
    sourceSnapshotHash,
  });
  const prepare = buildEnvironmentCommand({
    kind: "move",
    resource: "host",
    host: null,
    id: hostId,
    from: origin.environmentId,
    to: destination.environmentId,
  });
  respond({ bindings: [binding] });
  await expect(prepare(makeCtx())).rejects.toMatchObject({
    details: { kind: "unavailable" },
  });
  respond({ bindings: [binding] });
  const setting = {
    id: "setting",
    category: "replaced",
    settingKind: "variable",
    key: "BUILD_MODE",
    keys: ["BUILD_MODE"],
    harnessId: null,
    os: null,
    label: "BUILD_MODE",
    before: "release",
    after: "test",
    beforeDetail: null,
    afterDetail: null,
  };
  respond({
    ...plan,
    rows: [setting],
    disclosure: { additionalReaderCount: 1, stoppedChatCount: 2 },
  });
  const busy = await prepare(makeCtx());
  expect(busy.human).toContain("1 more person can use it. 2 chats stop.");
  expect(busy.human).toContain("BUILD_MODE · release → test");
  expect(busy.data).toMatchObject({ rows: [setting], stoppedChatCount: 2 });
  respond({ bindings: [binding] });
  await expect(
    buildEnvironmentCommand({
      kind: "confirmMove",
      resource: "host",
      operationId: z.object({ operationId: z.string() }).parse(busy.data)
        .operationId,
    })(makeCtx()),
  ).rejects.toMatchObject({
    details: { kind: "still_working" },
  });
  respond({ bindings: [binding] });
  respond(plan);
  await expect(prepare(makeCtx())).rejects.toMatchObject({
    details: { kind: "unavailable" },
  });
  respond({ bindings: [binding] });
  respond({
    ...plan,
    disclosure: { additionalReaderCount: 15, stoppedChatCount: 0 },
  });
  const review = await prepare(makeCtx());
  const { operationId } = z
    .object({ operationId: z.string() })
    .parse(review.data);
  expect(review.human).toBe(
    [
      "Acme Linux · Acme / Production → Acme / Default. Files stay on this computer.",
      "15 more people can use it. 0 chats stop. Acme / Default’s settings replace Acme / Production’s.",
      "Confirm with traycer host move --confirm " + operationId,
    ].join("\n"),
  );
  respond({ bindings: [binding] });
  respond({
    ...plan,
    disclosure: { additionalReaderCount: 16, stoppedChatCount: 0 },
  });
  await expect(
    buildEnvironmentCommand({
      kind: "confirmMove",
      resource: "host",
      operationId,
    })(makeCtx()),
  ).rejects.toMatchObject({ details: { kind: "stalePreview" } });
  expect(
    mocks.transport.mock.calls
      .filter(([request]) => request.method === "POST")
      .map(([request]) => new URL(request.url).pathname),
  ).toEqual(Array(4).fill("/api/v3/hosts/" + hostId + "/move-plan"));
  const plans = mocks.transport.mock.calls.filter(
    ([request]) => request.method === "POST",
  );
  expect(plans[0][0].body).toMatchObject({ activeTurns: 2 });
  expect(plans[1][0].body).toMatchObject({ activeTurns: 0 });
  expect(plans[2][0].body).toMatchObject({ activeTurns: 0 });
  expect(mocks.rpc).toHaveBeenCalledWith(
    "environment.previewLocalFacts",
    { environmentId: origin.environmentId, subject: { kind: "computer" } },
    expect.objectContaining({
      requiredHostMethodVersion: {
        method: "environment.previewLocalFacts",
        version: { major: 1, minor: 0 },
      },
    }),
  );
  expect(mocks.rpc).toHaveBeenCalledWith(
    "host.effectiveSettings.read",
    {},
    expect.objectContaining({
      requiredHostMethodVersion: {
        method: "environment.move.execute",
        version: { major: 1, minor: 1 },
      },
    }),
  );
  expect(mocks.rpc.mock.calls.map(([method]) => method)).toEqual(
    Array(6)
      .fill(["host.effectiveSettings.read", "environment.previewLocalFacts"])
      .flat(),
  );

  respond({ bindings: [binding] });
  respond({
    ...plan,
    disclosure: { additionalReaderCount: 15, stoppedChatCount: 0 },
  });
  respond({
    acceptanceId,
    expiresAt: "2027-01-02T22:00:00.000Z",
    planHash: plan.planHash,
    requiresExecutableWrite: true,
    commit: null,
  });
  respond({
    state: "consumed",
    acceptanceId,
    result: {
      targetKind: "one_plan",
      commit: {
        acceptanceId,
        direction: plan.direction,
        sharingGeneration: sharingGeneration + 1,
        environmentId: destination.environmentId,
        targetEnvironmentId: destination.environmentId,
      },
    },
  });
  const committed = await buildEnvironmentCommand({
    kind: "confirmMove",
    resource: "host",
    operationId,
  })(makeCtx());
  expect(committed.data).toMatchObject({ status: "committed", operationId });
  const accepted = mocks.transport.mock.calls.find(([request]) =>
    new URL(request.url).pathname.endsWith("/move-acceptances"),
  );
  expect(accepted?.[0].body).toMatchObject({
    activeTurns: 0,
    expectedPlanHash: plan.planHash,
    attemptId: operationId,
    targetEnvironmentId: destination.environmentId,
  });
  expect(mocks.rpc).toHaveBeenCalledWith(
    "environment.move.execute",
    expect.objectContaining({
      activeTurns: 0,
      acceptanceId,
      planHash: plan.planHash,
      targetEnvironmentId: destination.environmentId,
    }),
    expect.objectContaining({
      idempotencyKey: operationId,
      requiredHostMethodVersion: {
        method: "environment.move.execute",
        version: { major: 1, minor: 1 },
      },
    }),
  );
});

it("will not mint for a signed-out receiver that does not advertise redemption", async () => {
  const row = await installSession();
  advertise("scoped.host.install@1.0");
  const { installTarget } = await import("../environment-hosts");
  await expect(
    installTarget(row.environmentId, "production"),
  ).rejects.toMatchObject({
    details: { kind: "upgradeRequired", capability: "scoped.host.redeem" },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    new URL("https://authn.example.test/api/v3/hosts/team-install"),
    expect.objectContaining({ method: "GET", redirect: "manual" }),
  );
});

async function installSession() {
  const session = await directory.openDirectory();
  const row = session.rows[0];
  session.rows = [{ ...row, capabilities: ["read", "installComputer"] }];
  const methods = new Map(session.methods);
  for (const method of ["install", "redeem"])
    methods.set("scoped.host." + method, { major: 1, minor: 0 });
  session.methods = methods;
  return row;
}

it("uses the exact team environment and refuses a different installation target", async () => {
  const row = await installSession();
  const fetchInstall = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(null, {
        status: 204,
        headers: { "x-traycer-scoped-methods": "scoped.host.redeem@1.0" },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        token: "install-example",
        environmentId: row.environmentId,
        expiresAt: Date.now() + 60000,
      }),
    )
    .mockResolvedValueOnce(
      new Response(null, {
        status: 204,
        headers: { "x-traycer-scoped-methods": "scoped.host.redeem@1.0" },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        token: "wrong-environment",
        environmentId: "other",
        expiresAt: Date.now() + 60000,
      }),
    );
  vi.stubGlobal("fetch", fetchInstall);
  const { installTarget } = await import("../environment-hosts");
  await expect(installTarget(row.label, "production")).resolves.toEqual({
    label: row.label,
    environmentId: row.environmentId,
    token: "install-example",
  });
  expect(fetchInstall).toHaveBeenNthCalledWith(
    2,
    "https://authn.example.test/api/v3/hosts/team-install-tokens",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ environmentId: row.environmentId }),
    }),
  );
  await expect(
    installTarget(row.environmentId, "production"),
  ).rejects.toMatchObject({
    details: { kind: "unavailable" },
  });
});

function personalDestination(personId: string) {
  return directoryEntrySchema.parse({
    ...entry,
    ...taskMoveSchema.parse(JSON.parse(scopedBytes.move)).source,
    owner: { kind: "personal", userId: personId },
    audience: "personal",
    isDefault: true,
    name: "Default",
    capabilities: ["read", "moveComputerIn", "installComputer"],
  });
}

it("points an already registered computer at host use with the exact ID before minting", async () => {
  const row = await installSession();
  const install = await import("../../host/install-auth");
  vi.spyOn(install, "hostIdentityMayExist").mockResolvedValue(true);
  const { installTarget } = await import("../environment-hosts");
  await expect(installTarget(row.label, "production")).rejects.toMatchObject({
    message: expect.stringContaining("traycer host use " + row.environmentId),
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("reclaims an offline computer from a removed giver's exact tenure and waits for Personal placement", async () => {
  const session = await directory.openDirectory();
  const personal = personalDestination(session.personId);
  session.rows = [
    {
      ...personal,
      entry: personal,
      label: "Personal / Default",
      discovery: null,
    },
  ];
  session.owners = [
    {
      owner: personal.owner,
      directoryRevision: personal.directoryRevision,
      seatId: null,
      total: 1,
      capabilities: [],
    },
  ];
  const { hostId } = execution;
  const from = entry.environmentId;
  const host = {
    hostId,
    kind: "personal" as const,
    environmentId: from,
    sharingGeneration: 0,
    owner: { kind: "team" as const, id: "team", name: "Acme" },
  };
  const lookup = vi
    .spyOn(ownership, "readClaimableHostOwnershipViaHttp")
    .mockResolvedValue({ kind: "ok", host });
  mocks.transport.mockReset();
  respond({ personalAt: 0 });
  const result = await buildEnvironmentCommand({
    kind: "move",
    resource: "host",
    host: null,
    id: hostId,
    from,
    to: personal.environmentId,
  })(makeCtx());
  expect(lookup).toHaveBeenCalledWith(
    "https://authn.example.test",
    "test-token",
    hostId,
  );
  expect(result.human).toContain("Acme / " + from + " → Personal / Default");
  expect(mocks.transport).toHaveBeenCalledTimes(1);
  const { operationId } = z
    .object({ operationId: z.string() })
    .parse(result.data);
  const confirm = buildEnvironmentCommand({
    kind: "confirmMove",
    resource: "host",
    operationId,
  });
  lookup.mockResolvedValueOnce({
    kind: "ok",
    host: { ...host, sharingGeneration: 1 },
  });
  respond({ personalAt: 1 });
  await expect(confirm(makeCtx())).rejects.toMatchObject({
    details: { kind: "stalePreview" },
  });
  expect(mocks.transport.mock.calls.map(([request]) => request.method)).toEqual(
    ["GET", "GET"],
  );
  respond({ personalAt: 0 });
  mocks.transport.mockResolvedValueOnce({ status: 204, text: "" });
  respond({ state: "wanted", generation: 1 });
  const answer = await confirm(makeCtx());
  expect(mocks.transport.mock.calls[3][0]).toMatchObject({
    method: "POST",
    url: "https://authn.example.test/api/v3/hosts/" + hostId + "/team-release",
    body: { environmentId: from, personalAt: 0 },
  });
  expect(answer.data).toMatchObject({ operationId, status: "waiting" });
  lookup.mockResolvedValueOnce({
    kind: "ok",
    host: {
      ...host,
      owner: { kind: "user", id: session.personId },
      environmentId: personal.environmentId,
      sharingGeneration: 2,
    },
  });
  respond({ state: "personal", generation: 2 });
  const current = await buildEnvironmentCommand({
    kind: "status",
    operationId,
  })(makeCtx());
  expect(current.data).toMatchObject({ operationId, status: "committed" });
  expect(mocks.placement).not.toHaveBeenCalled();
});

async function taskMoveSession() {
  const fixture = taskMoveSchema.parse(JSON.parse(scopedBytes.move));
  const session = await directory.openDirectory();
  const source = directoryEntrySchema.parse({
    ...entry,
    ...fixture.source,
    capabilities: ["read", "moveTaskOut"],
  });
  const destination = directoryEntrySchema.parse({
    ...entry,
    isDefault: true,
    name: "Default",
    capabilities: ["read", "moveTaskIn", "useComputer"],
  });
  session.rows = [source, destination].map((row) => ({
    ...row,
    label: "Acme / " + row.name,
    entry: row,
    discovery: null,
  }));
  advertise("scoped.epic.list@1.0, scoped.epic.move@1.0");

  const command = buildEnvironmentCommand({
    kind: "move",
    resource: "task",
    id: fixture.home.taskId,
    from: source.environmentId,
    to: destination.environmentId,
    host: execution.hostId,
  });
  return { session, command, source, fixture };
}

it("requires both Move permissions and server negotiation before looking up a receiver", async () => {
  const { session, command } = await taskMoveSession();
  const [source, destination] = session.rows;
  session.rows = [{ ...source, capabilities: ["read"] }, destination];
  await expect(command(makeCtx())).rejects.toMatchObject({
    details: { kind: "denied" },
  });
  session.rows = [
    source,
    { ...destination, capabilities: ["read", "useComputer"] },
  ];
  await expect(command(makeCtx())).rejects.toMatchObject({
    details: { kind: "denied" },
  });
  session.rows = [source, destination];
  advertise("scoped.epic.list@1.0");
  await expect(command(makeCtx())).rejects.toMatchObject({
    details: { kind: "upgradeRequired", capability: "scoped.epic.move" },
  });
  expect(mocks.transport).not.toHaveBeenCalled();
});

function moveInventory() {
  respond({
    hosts: [
      {
        hostId: execution.hostId,
        owner: { kind: "team", id: "team", name: "Acme" },
        displayName: "Acme build server",
        platform: "linux",
        kind: "personal",
        publicKey: "host-key",
        createdAt: "2027-01-01T00:00:00Z",
        status: {
          connectivity: "connectable",
          viewerReachability: "unknown",
          clientCloud: "ok",
          updateState: "current",
          appVersion: "1.0.0",
          lastSeenAt: null,
        },
        updatePolicy: "manual",
      },
    ],
  });
}
async function taskReview(lostReaders: string[]) {
  const { command, source, fixture, session } = await taskMoveSession();
  moveInventory();
  respond({ rows: [], count: 1, facets: {}, nextCursor: "cursor-2" });
  respond({
    rows: [
      {
        home: fixture.home,
        origin: "environment",
        owner: source.owner,
        name: "Payments",
        title: "Payments",
        snippet: null,
        chatId: null,
        botId: null,
        pinned: false,
        activityAtMs: 1,
      },
    ],
    count: 1,
    facets: {},
    nextCursor: null,
  });
  const previewSchema = z.strictObject({
    home: taskHomeSchema,
    operation: targetedOperationSchema,
    receiver: bindingSchema,
    moveId: z.string(),
  });
  const review = (body: unknown) => ({
    ...fixture,
    ...previewSchema.parse(body),
    payerId: "team",
    previousAudienceSize: 3,
    lostReaders,
    gainedReaders: ["Ravi", "Mai"],
    changedReaders: [...["Ravi", "Mai"], ...lostReaders],
    chats: ["chat-1", "chat-2"],
    pausedChannels: ["Slack #releases"],
  });
  mocks.transport.mockImplementationOnce(async ({ body }) => ({
    status: 200,
    text: JSON.stringify(review(body)),
  }));
  const preview = await command(makeCtx());
  const reviewed = review(mocks.transport.mock.calls[4][0].body);
  return { source, preview, fixture, reviewed, session };
}
it("names gained and lost readers separately in the preview and JSON", async () => {
  const { preview } = await taskReview(["Meera"]);
  expect(preview.human).toContain(
    "2 more readers (Ravi, Mai) · 2 chats move · 1 bot pauses in Slack #releases\n1 person loses access (Meera).",
  );
  expect(preview.data).toMatchObject({
    readerCount: 2,
    lostReaderCount: 1,
    gainedReaders: ["Ravi", "Mai"],
    lostReaders: ["Meera"],
  });
});

it("confirms exactly the Move preview and checks status without issuing another Move when the reply is lost", async () => {
  const { source, preview, fixture, reviewed, session } = await taskReview([]);
  const {
    operation: { operationId },
    moveId,
  } = reviewed;
  expect(mocks.transport.mock.calls[3][0].body).toMatchObject({
    cursor: "cursor-2",
    environmentId: source.environmentId,
  });
  expect(preview.human).toBe(
    [
      "Acme / Production → Acme / Default · Acme build server",
      "2 more readers (Ravi, Mai) · 2 chats move · 1 bot pauses in Slack #releases",
      "Sandboxes stay in Production. Acme pays.",
      "Confirm with traycer task move --confirm " + operationId,
    ].join("\n"),
  );
  const confirm = buildEnvironmentCommand({
    kind: "confirmMove",
    resource: "task",
    operationId,
  });
  mocks.transport.mockResolvedValueOnce({ status: 404, text: "{}" });
  respond({ bindings: [{ ...execution, registrationGen: 1 }] });
  await expect(confirm(makeCtx())).rejects.toMatchObject({
    details: { kind: "stalePreview" },
  });
  mocks.transport.mockResolvedValueOnce({ status: 404, text: "{}" });
  respond({ bindings: [execution] });
  mocks.transport.mockRejectedValueOnce(new Error("lost move reply"));
  const status = {
    state: "ready",
    operationId,
    moveId,
    receiptId: "receipt",
    home: {
      ...fixture.home,
      homeEnvironmentId: target.environmentId,
      homeRevision: "8",
    },
    receiver: execution,
    chats: reviewed.chats.map((chatId) => ({
      chatId,
      epoch: "2",
      adopted: true,
    })),
  };
  respond(status);
  const confirmed = await confirm(makeCtx());
  expect(confirmed.data).toEqual(status);
  const [sourceRow, destination] = session.rows;
  if (!destination.entry) throw new Error("Missing destination");
  session.rows = [
    sourceRow,
    {
      ...destination,
      label: "Acme / Renamed",
      entry: { ...destination.entry, directoryRevision: "99" },
    },
  ];
  respond(status);
  const result = await confirm(makeCtx());
  expect(result.human).toBe(
    operationId +
      "   Committed · " +
      fixture.home.taskId +
      " is in Acme / Renamed on " +
      execution.hostId,
  );
  const read = {
    path: "/api/tasks/move/scoped/status",
    body: { operationId, moveId },
  };
  expect(
    mocks.transport.mock.calls
      .map(([req]) => ({ path: new URL(req.url).pathname, body: req.body }))
      .filter(
        ({ path }) => path.endsWith("/confirm") || path.endsWith("/status"),
      ),
  ).toEqual([
    read,
    read,
    { path: "/api/tasks/move/scoped/confirm", body: reviewed },
    read,
    read,
  ]);
});

it("reports a retired receiver as finished at rest on confirm and status", async () => {
  const { reviewed, fixture } = await taskReview([]);
  const {
    operation: { operationId },
    moveId,
  } = reviewed;
  const confirm = buildEnvironmentCommand({
    kind: "confirmMove",
    resource: "task",
    operationId,
  });
  const status = buildEnvironmentCommand({ kind: "status", operationId });
  const atRest = {
    state: "ready",
    operationId,
    moveId,
    receiptId: "receipt",
    receiver: execution,
    home: {
      ...fixture.home,
      homeEnvironmentId: target.environmentId,
      homeRevision: "8",
    },
    chats: reviewed.chats.map((chatId) => ({
      chatId,
      epoch: "2",
      adopted: false,
    })),
  };
  respond(atRest);
  const completed = await confirm(makeCtx());
  expect(completed.human).toContain(
    "is in Acme / Default. No computer is attached.",
  );
  respond(atRest);
  expect((await status(makeCtx())).data).toEqual(atRest);
  respond({ ...atRest, chats: atRest.chats.slice(1) });
  await expect(status(makeCtx())).rejects.toMatchObject({
    details: { kind: "unknown" },
  });
});

it("does not start a Move when the prior status is unavailable", async () => {
  const { reviewed } = await taskReview([]);
  const { operationId } = reviewed.operation;
  const confirm = buildEnvironmentCommand({
    kind: "confirmMove",
    resource: "task",
    operationId,
  });
  mocks.transport.mockResolvedValueOnce({ status: 503, text: "{}" });
  await expect(confirm(makeCtx())).rejects.toThrow();
  expect(
    mocks.transport.mock.calls
      .slice(5)
      .map(([req]) => new URL(req.url).pathname),
  ).toEqual(["/api/tasks/move/scoped/status"]);
});

async function personalReview() {
  const { command, session, fixture } = await taskMoveSession();
  const personal = directoryEntrySchema.parse({
    ...personalDestination(session.personId),
    capabilities: ["read", "moveTaskOut"],
  });
  session.rows = [
    {
      ...personal,
      entry: personal,
      discovery: null,
      label: "Personal / Default",
    },
    session.rows[1],
  ];
  moveInventory();
  respond({ rows: [], count: 0, facets: {}, nextCursor: null });
  const taskId = fixture.home.taskId;
  const task = {
    ownerEnvironmentId: personal.environmentId,
    epic: {
      light: { id: taskId },
      permission: {
        accessType: "direct",
        role: "owner",
        userId: session.personId,
      },
    },
  };
  return { command, session, task, taskId };
}

it("uses released Move only for the caller’s unstamped Personal task and recovers a lost start", async () => {
  const { command, session, task, taskId } = await personalReview();
  const preview = {
    refusals: [],
    blockingChats: [{ chatId: "private", reason: "no-synced-copy" }],
    losesAccess: [],
    stayingChats: 1,
    bindingImpacts: [],
  };
  respond({ task });
  respond(preview);
  const reviewed = await command(makeCtx());
  const { moveId, operationId } = z
    .object({ moveId: z.uuid(), operationId: z.uuid() })
    .parse(reviewed.data);
  expect(mocks.transport.mock.calls.at(-1)?.[0].url).toMatch(
    /api\/tasks\/move\/preview$/u,
  );
  const confirm = buildEnvironmentCommand({
    kind: "confirmMove",
    resource: "task",
    operationId,
  });
  respond({ startsAllowed: true, move: null });
  respond({ bindings: [execution] });
  respond({ task });
  respond(preview);
  mocks.transport.mockRejectedValueOnce(new Error("reply lost"));
  const to = { kind: "team", environmentId: target.environmentId };
  const move = {
    moveId,
    from: { kind: "personal", userId: session.personId },
    to,
    targetHostId: execution.hostId,
    state: "done",
    endReason: "moved",
    chats: [],
    requestedByUserId: null,
    expiresAt: null,
    pausedThreads: [],
  };
  respond({ startsAllowed: true, move });
  expect((await confirm(makeCtx())).human).toContain(
    "Committed · " + taskId + " is in Acme / Default",
  );
  respond({ startsAllowed: true, move });
  expect((await confirm(makeCtx())).data).toEqual({ operationId, move });
  expect(
    mocks.transport.mock.calls
      .filter(([req]) => req.url.endsWith("/start"))
      .map(([req]) => req.body),
  ).toEqual([
    {
      taskId,
      moveId,
      plan: {
        to,
        targetHostId: execution.hostId,
        privateChatIds: [],
        leaveChatIds: [],
        cloudCopyChatIds: [],
      },
    },
  ]);
});

it.each(["shared", "stamped"] as const)(
  "does not use released Move for a %s task absent from the scoped page",
  async (kind) => {
    const { command, task, taskId } = await personalReview();
    respond({
      task:
        kind === "shared"
          ? {
              ...task,
              epic: {
                ...task.epic,
                permission: { ...task.epic.permission, role: "editor" },
              },
            }
          : {
              ...task,
              taskHome: {
                taskId,
                homeEnvironmentId: task.ownerEnvironmentId,
                homeRevision: "1",
              },
            },
    });
    await expect(command(makeCtx())).rejects.toMatchObject({
      details: { kind: "notFound" },
    });
    expect(mocks.transport.mock.calls.at(-1)?.[0].url).toMatch(
      /api\/tasks\/context$/u,
    );
  },
);
