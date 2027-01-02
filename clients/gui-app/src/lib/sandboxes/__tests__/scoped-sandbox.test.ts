import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { ScopedSandboxRetry } from "@/components/settings/panels/scoped-sandbox-create";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { scopedBytes } from "@traycer/protocol/environment/__tests__/environment-operations-fixtures";
import {
  spendSummarySchema,
  taskMoveSchema,
  sendPreviewSchema,
} from "@traycer/protocol/environment/operation-codecs";
import type {
  DirectoryPage,
  EnvironmentBinding,
} from "@traycer/protocol/environment/multi-environment";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import type {
  ScopedTaskCall,
  ScopedTaskExchange,
} from "@traycer-clients/shared/host-client/scoped-task";
import {
  mountSignedInTeamPage,
  poolSource,
  resetTeamPageHarness,
  teamPageSignedIn,
  TEAM_TEST_VIEWER,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { composerSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { sandboxConfigurationOf } from "@/hooks/sandboxes/use-sandbox-configurations";
import { rowInConfiguration, configurationKeyOf } from "../sandbox-row-lines";
import { handPendingSandboxSend } from "../pending-sandbox-send";
import {
  canStartQuotedSandbox,
  createQuotedSandbox,
  quotedSandboxDispatch,
  sandboxPlacement,
  sandboxShapeForPreview,
} from "../scoped-sandbox";
import { SHAPE, created, row } from "./staged-sandbox-run-harness";
import { pendingSend } from "./pending-send-fixtures";

const move = taskMoveSchema.parse(JSON.parse(scopedBytes.move));
const { target } = move.operation;
const { environmentId } = target;
const surface = composerSurfaceKey("quoted-create");
const accepted = { ...created.accepted, sandbox: row({ environmentId }) };
const binding: EnvironmentBinding = {
  ...move.receiver,
  kind: "sandbox",
  hostId: accepted.hostId,
  registrationGen: 0,
};
const request = stagedSandboxCreateRequest(
  SHAPE,
  "build-box",
  environmentId,
  "task",
  "create-key",
  undefined,
);

afterEach(() => {
  cleanup();
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  resetTeamPageHarness();
  vi.restoreAllMocks();
});

function stageAt(key: string) {
  const stage = readStagedSandbox(key);
  if (!stage) throw new Error("Expected a staged sandbox");
  return stage;
}

async function prepare() {
  const harness = mountSignedInTeamPage(poolSource("editor"), {});
  await teamPageSignedIn();
  const page: DirectoryPage = {
    authorized: [
      {
        ...target,
        role: "viewer",
        isDefault: false,
        orderKey: "2",
        audience: "chosen",
        name: "QA",
        capabilities: ["read", "useComputer", "createWork", "createSandbox"],
      },
    ],
    owners: [
      {
        owner: target.owner,
        directoryRevision: target.directoryRevision,
        total: 2,
        seatId: "seat",
        capabilities: [],
      },
    ],
    nextCursor: null,
  };
  const metadata = {
    userId: TEAM_TEST_VIEWER,
    username: "Meera",
    directory: page,
    scopedMethods: new Map([["scoped.host.directory", { major: 1, minor: 0 }]]),
  };
  useAuthStore.setState({
    contextMetadata: metadata,
    shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
  });
  const preview = sendPreviewSchema.parse({
    operation: {
      ...move.operation,
      actor: { personId: TEAM_TEST_VIEWER, seatId: "seat", actingAs: null },
    },
    selected: target,
    implied: target,
    execution: null,
    hostName: "build-box",
    location: SHAPE.region,
    audience: "chosen",
    readerCount: 3,
    readers: "3",
    payerId: "team",
    payerName: "Acme",
    quote: {
      shape: sandboxShapeForPreview(SHAPE),
      pricePerHour: "0.12",
      currency: "credits",
    },
    totals: spendSummarySchema.parse(JSON.parse(scopedBytes.billing)).spend,
    remaining: "2000",
    expiresAtMs: Date.now() + 120000,
    confirmationRef: "shown",
  });
  useStagedSandboxStore.getState().stage(surface, {
    kind: "new",
    configuration: { kind: "team", teamId: "team", teamName: "Acme" },
    environmentId,
    shape: SHAPE,
    name: "build-box",
    wakeString: null,
  });
  const stage = stageAt(surface);
  const sent: ScopedTaskCall[] = [];
  const server = {
    methods: "scoped.work.createTarget@1.0",
    answer: accepted,
    bindings: [binding],
  };
  const scopedTask: ScopedTaskExchange = (_token, call) => {
    if (!call) return Promise.resolve(server.methods);
    sent.push(call);
    if ("sandboxShape" in call.payload) {
      return Promise.resolve({
        ...preview,
        operation: call.payload.operation,
        quote: {
          shape: call.payload.sandboxShape,
          pricePerHour: "0.12",
          currency: "credits",
        },
      });
    }
    return Promise.resolve(server.answer);
  };
  Object.assign(harness.runnerHost, { scopedTask });
  const cloud = harness.auth.environmentCloud();
  vi.spyOn(harness.auth, "environmentCloud").mockReturnValue({
    ...cloud,
    transport: (call) => {
      const url = new URL(call.url);
      const matches =
        url.pathname === "/api/v3/hosts/placements" &&
        url.searchParams.get("environmentId") === environmentId;
      return Promise.resolve({
        status: matches ? 200 : 404,
        text: JSON.stringify({ bindings: server.bindings }),
      });
    },
  });
  return {
    stage,
    metadata,
    preview,
    sent,
    server,
    auth: harness.auth,
    client: harness.queryClient,
    wrapper: harness.Wrapper,
  };
}

it("moves the exact confirmed preview only to the pending send", async () => {
  const { stage, preview } = await prepare();
  const { epicId, request: chat, content, text, settings } = pendingSend({});
  const id = handPendingSandboxSend({
    fromSurfaceKey: surface,
    expectedStage: stage,
    epicId,
    request: chat,
    content,
    text,
    settings,
    epicConfirmed: true,
    now: Date.now(),
    sandboxPreview: preview,
  });
  if (!id) throw new Error("Expected a pending send");
  expect(stage.sandboxPreview).toBeUndefined();
  expect(stageAt(pendingSendSurfaceKey(id))).toMatchObject({
    sandboxPreview: preview,
    clientRequestId: preview.operation.operationId,
    target: { environmentId },
  });
});

it("tracks a fresh confirmed start by the operation ID used on the wire", async () => {
  const { preview } = await prepare();
  const store = useStagedSandboxStore.getState();
  store.report(surface, { sandboxPreview: preview });
  expect(store.begin(surface, true, Date.now(), false)).toBe(
    preview.operation.operationId,
  );
  expect(stageAt(surface).clientRequestId).toBe(preview.operation.operationId);
});

it("refuses stale, changed, incomplete and unauthorized sandbox choices", async () => {
  const { stage, metadata, preview } = await prepare();
  expect(canStartQuotedSandbox(stage, preview)).toBe(true);
  expect(canStartQuotedSandbox(stage, { ...preview, expiresAtMs: 0 })).toBe(
    false,
  );
  expect(
    canStartQuotedSandbox(stage, { ...preview, implied: move.source }),
  ).toBe(false);
  expect(
    canStartQuotedSandbox(stage, {
      ...preview,
      quote: { shape: "{}", currency: "credits", pricePerHour: "1" },
    }),
  ).toBe(false);
  useAuthStore.setState({
    contextMetadata: {
      ...metadata,
      directory: { ...metadata.directory, nextCursor: "next" },
    },
  });
  expect(canStartQuotedSandbox(stage, preview)).toBe(false);
  useAuthStore.setState({
    contextMetadata: { ...metadata, scopedMethods: new Map() },
  });
  expect(canStartQuotedSandbox(stage, preview)).toBe(false);
  metadata.directory.authorized[0].capabilities = [
    "read",
    "useComputer",
    "createWork",
  ];
  useAuthStore.setState({ contextMetadata: metadata });
  expect(canStartQuotedSandbox(stage, preview)).toBe(false);
});

it("negotiates the server independently, retries both keys and rejects an accepted sibling row", async () => {
  const { stage, auth, preview, server, sent } = await prepare();
  const pending = {
    ...stage,
    sandboxPreview: preview,
    clientRequestId: request.clientRequestId,
  };
  const create = () => createQuotedSandbox(auth, pending, request);
  await expect(create()).resolves.toMatchObject({
    kind: "ok",
    accepted: { hostId: accepted.hostId },
  });
  server.answer = {
    ...accepted,
    sandbox: row({ environmentId: move.source.environmentId }),
  };
  await expect(create()).resolves.toMatchObject({ kind: "unauthorized" });
  const expected = {
    method: "scoped.work.createTarget",
    path: "/api/environments/" + environmentId + "/sandboxes",
    payload: {
      operation: preview.operation,
      request: {
        ...request,
        clientRequestId: preview.operation.operationId,
        accountContext: { type: "TEAM", teamId: "team" },
      },
      payerId: preview.payerId,
      confirmationRef: "shown",
    },
  };
  expect(sent).toEqual([expected, expected]);
  server.methods = "";
  await expect(create()).rejects.toThrow();
  expect(sent).toHaveLength(2);
});

it("re-reads placement, preserving generation zero and rejecting stale registrations and moves", async () => {
  const { stage, auth, client, preview, server } = await prepare();
  const current = {
    ...stage,
    createdHostId: accepted.hostId,
    sandboxPreview: preview,
  };
  const read = () => sandboxPlacement(auth, client, current, accepted.hostId);
  await expect(read()).resolves.toEqual(binding);
  for (const change of [
    { registrationGen: undefined },
    { movingAcceptanceId: "pending" },
    { generation: "9" },
    { hostId: "other" },
  ]) {
    server.bindings = [{ ...binding, ...change }];
    await expect(read()).resolves.toBeNull();
  }
});

it("checks the accepted sandbox registration again when the first chat leaves the queue", async () => {
  const { stage, preview } = await prepare();
  const ready = {
    ...stage,
    createdHostId: accepted.hostId,
    sandboxPreview: { ...preview, expiresAtMs: 1 },
    sandboxBinding: binding,
  };
  const current = quotedSandboxDispatch(ready, accepted.hostId);
  expect(current(ready)).toBe(true);
  expect(current(null)).toBe(false);
  expect(quotedSandboxDispatch(ready, "another-host")(ready)).toBe(false);
  expect(
    current({ ...ready, sandboxBinding: { ...binding, registrationGen: 1 } }),
  ).toBe(false);
  expect(
    current({
      ...ready,
      sandboxPreview: { ...preview, confirmationRef: "another" },
    }),
  ).toBe(false);
});

it("keeps Personal siblings separate and never classifies an unknown sandbox as Personal", () => {
  const scope = {
    id: environmentId,
    ownerId: "me",
    generation: binding.generation,
    everyone: false,
    owner: "Personal",
    name: "QA",
    personal: true,
    isDefault: false,
    ownerCount: 2,
    role: "Editor",
    capabilities: ["read"],
  } as const;
  const configuration = { kind: "personal", scope } as const;
  const reads = {
    scoped: true,
    configurations: [configuration],
    teamEnvironmentIds: new Set<string>(),
    complete: true,
    personalEnvironmentId: move.source.environmentId,
  };
  expect(configurationKeyOf(configuration)).not.toBe(
    configurationKeyOf({
      kind: "personal",
      scope: { ...scope, id: move.source.environmentId },
    }),
  );
  expect(
    rowInConfiguration(
      row({ environmentId }),
      configuration,
      reads.teamEnvironmentIds,
    ),
  ).toBe(true);
  expect(
    sandboxConfigurationOf(
      row({ environmentId: move.source.environmentId }),
      reads,
    ),
  ).toBeNull();
  expect(
    rowInConfiguration(
      row({ environmentId: null }),
      configuration,
      reads.teamEnvironmentIds,
    ),
  ).toBe(false);
});

it("quotes a failed sandbox again and creates in the same environment only after Try again", async () => {
  const { wrapper, sent, metadata, preview } = await prepare();
  const done = Promise.withResolvers<void>();
  render(
    createElement(ScopedSandboxRetry, {
      home: {
        id: environmentId,
        name: "QA",
        ownerId: "team",
        owner: "Acme",
        isDefault: false,
        ownerCount: 2,
        role: "Viewer",
        personal: false,
        generation: metadata.directory.authorized[0].generation,
        everyone: false,
        capabilities: metadata.directory.authorized[0].capabilities,
      },
      summary: row({ state: "failed", environmentId }),
      close: () => done.resolve(),
    }),
    { wrapper },
  );
  await screen.findByText("Acme credits");
  expect(sent.map((call) => call.path)).toEqual([
    "/api/environments/" + environmentId + "/send-preview",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await done.promise;
  const quoted = sent[0].payload;
  if (!("sandboxShape" in quoted)) throw new Error("Expected a sandbox quote");
  expect(sent[1]).toMatchObject({
    path: "/api/environments/" + environmentId + "/sandboxes",
    payload: {
      operation: quoted.operation,
      payerId: preview.payerId,
      confirmationRef: preview.confirmationRef,
      request: {
        environmentId,
        clientRequestId: quoted.operation.operationId,
        createdByTaskId: null,
        createdByHostId: null,
        createdByAgentId: null,
        accountContext: { type: "TEAM", teamId: "team" },
      },
    },
  });
});
