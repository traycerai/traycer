import "../../../../../live/__tests__/browser-globals";
import { computeMovePlan } from "@traycer/protocol/environment/move-plan";
import {
  computeEffectiveSettingsSnapshotHash,
  type HostEffectiveSettingsSnapshot,
} from "@traycer/protocol/host/environment/effective-settings-contracts";
import { HostTransportFailureError } from "@traycer/protocol/host-transport/remote/rpc-types";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComputerClient } from "../../../../../client";
import { fakeRemote } from "../../../../create/__tests__/fake-remote";
import { createAccountReads } from "../../../accountReads";
import { fleetOf } from "../../fleet";
import { activeMove, movesOf, type AccountMoves } from "../moves";
import { sendMove, type MoveSend } from "../send";

const stored = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => stored.get(key) ?? null,
    setItemSync: (key: string, value: string) => void stored.set(key, value),
    removeItemSync: (key: string) => void stored.delete(key),
  },
}));
vi.mock("@react-navigation/native", () => ({}));
vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
}));
vi.mock("../../../../../native/iap", () => ({
  readIapKey: null,
  iapProxyToken: async () => null,
}));
vi.mock("../../../controls", async () => ({
  rpc: (await import("../../../../create/creation")).request,
}));

const ACCEPTANCE_ID = "22222222-2222-4222-8222-222222222222";
const HOST_ID = "host-1";
const declarative: HostEffectiveSettingsSnapshot["declarative"] = {
  providerEnabled: { claude: true, codex: true, antigravity: true },
  cliSelections: {},
  providerOptions: {},
  autoJudge: {},
  variables: {},
  providerEnvOverrides: {},
  shell: null,
  mcpServers: [],
  skills: [],
  modelProviders: [],
};
const sourceSnapshot: HostEffectiveSettingsSnapshot = {
  hostId: HOST_ID,
  hostOs: "macos",
  bindingKind: "personal",
  environmentId: "env-personal",
  teamId: null,
  sharingGeneration: 2,
  environmentRevision: "4",
  overrideRevision: "1",
  snapshotHash: computeEffectiveSettingsSnapshotHash(declarative),
  declarative,
  telemetry: { detectedVersions: {}, accountLabels: {}, probedAt: 0 },
};
const computed = computeMovePlan(sourceSnapshot, null, {
  direction: "personal_to_local",
  hostId: HOST_ID,
  hostName: "Studio",
  sourceHostOs: "macos",
  sourceEnvironmentId: "env-personal",
  sourceEnvironmentLabel: null,
  sourceTeamId: null,
  isThisHost: false,
  sourceOnline: true,
});

let account = 0;
/** What the account service says of the acceptance, or null for no answer. */
let verdict: "closed" | null = null;

/** One signed-in person's phone, connected to the computer that moves. */
function phone() {
  const { remote, sendUnary } = fakeRemote(0);
  const connection = new AbortController();
  const person = new AbortController();
  const reads = createAccountReads(
    "https://authn.example.test",
    () => "token",
    person.signal,
  );
  const cloud = {
    ...reads.cloud,
    transport: async ({ method }: { readonly method: string }) =>
      method === "POST"
        ? {
            status: 200,
            text: JSON.stringify({
              acceptanceId: ACCEPTANCE_ID,
              expiresAt: "2099-01-01T00:00:00.000Z",
              planHash: computed.planHash,
              requiresExecutableWrite: false,
              commit: null,
            }),
          }
        : verdict === null
          ? { status: 503, text: null }
          : {
              status: 200,
              text: JSON.stringify({
                state: verdict,
                acceptanceId: ACCEPTANCE_ID,
              }),
            },
  };
  const userId = `user-${String(++account)}`;
  const computer: ComputerClient = {
    name: "Studio",
    pool: () => null,
    tasks: async () => [],
    chats: async () => [],
    copies: () => null,
    open: () => {
      throw new Error("No chat is opened here.");
    },
    dispose: () => undefined,
    account: {
      userId,
      authnBaseUrl: "https://authn.example.test",
      relayBaseUrl: "https://relay.example.test",
      signal: person.signal,
      getBearerToken: () => "token",
    },
    remote: { ...remote, signal: connection.signal },
  };
  const moves = movesOf({
    ...computer,
    accountReads: { ...reads, cloud },
  });
  if (moves === null) throw new Error("The phone has no account.");
  const fleet = fleetOf(computer);
  moves.attach(fleet, { ...reads, cloud });
  const send = (): MoveSend => ({
    moves,
    fleet,
    signal: person.signal,
    hostName: "Studio",
    destination: { kind: "local" },
    destinationLabel: "Local",
    targetEnvironmentId: null,
    onLocal: null,
    confirm: {
      cloud,
      remote: computer.remote,
      hostId: HOST_ID,
      hostVersion: "1.0.0",
      reading: {
        plan: {
          planId: "11111111-1111-4111-8111-111111111111",
          planHash: computed.planHash,
          direction: computed.direction,
          targetEnvironmentId: computed.targetEnvironmentId,
          targetTeamId: computed.targetTeamId,
          firstMoveToPersonal: computed.firstMoveToPersonal,
          rows: computed.rows,
          summary: computed.summary,
          destRevision: null,
          overrideRevision: "1",
          sharingGeneration: 2,
          sourceSnapshotHash: computed.sourceSnapshotHash,
        },
        target: {
          direction: "personal_to_local",
          targetEnvironmentId: null,
          targetTeamId: null,
          sourceSnapshot,
          isThisHost: false,
        },
      },
      sourceEnvironmentId: "env-personal",
      profileMode: "keep-personal",
      profileSignIns: [],
    },
  });
  /** Answers the move itself; every other read fails. */
  const execute = (answer: () => Promise<unknown>) =>
    sendUnary.mockImplementation((method: string) =>
      method === "environment.move.execute"
        ? answer()
        : Promise.reject(new Error("No answer")),
    );
  return { moves, send, execute, connection, userId };
}

const pendingOf = (moves: AccountMoves) =>
  activeMove(moves.getSnapshot(), HOST_ID);
const savedPending = (userId: string) =>
  stored.get(`settings.move.pending.${userId}`);

beforeEach(() => {
  vi.useFakeTimers();
  stored.clear();
  verdict = null;
});
afterEach(() => vi.useRealTimers());

it("follows a move whose answer was lost until the account says it ended", async () => {
  const { moves, send, execute, userId } = phone();
  execute(() =>
    Promise.reject(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "Closed",
        requestId: "1",
        method: "environment.move.execute",
        fatalDetails: null,
      }),
    ),
  );
  await expect(sendMove(send())).resolves.toMatchObject({
    kind: "lost",
    target: { commit: { acceptanceId: ACCEPTANCE_ID, known: false } },
  });
  expect(pendingOf(moves)?.executing).toBe(false);
  expect(savedPending(userId)).toContain(ACCEPTANCE_ID);
  await expect(sendMove(send())).resolves.toEqual({ kind: "busy" });

  verdict = "closed";
  await vi.advanceTimersByTimeAsync(5_000);
  expect(pendingOf(moves)).toBeNull();
  expect(savedPending(userId)).toBeUndefined();
  expect(moves.getSnapshot().ended.get(HOST_ID)).toEqual({
    acceptanceId: ACCEPTANCE_ID,
    result: "dropped",
  });
});

it("does not forget a move whose connection closed as its answer came", async () => {
  const { moves, send, execute, connection } = phone();
  execute(async () => {
    connection.abort();
    return { outcome: "completed" };
  });
  await expect(sendMove(send())).resolves.toMatchObject({ kind: "lost" });
  expect(pendingOf(moves)).not.toBeNull();
});

it("ends a move whose answer came as landed", async () => {
  const { moves, send, execute } = phone();
  execute(() => Promise.resolve({ outcome: "completed" }));
  await expect(sendMove(send())).resolves.toEqual({
    kind: "completed",
    profileResults: [],
  });
  expect(pendingOf(moves)).toBeNull();
  expect(moves.getSnapshot().ended.get(HOST_ID)?.result).toBe("landed");
});

it("lets a refused move be sent again", async () => {
  const { moves, send, execute } = phone();
  execute(() => Promise.resolve({ outcome: "conflict" }));
  await expect(sendMove(send())).resolves.toEqual({ kind: "conflict" });
  expect(pendingOf(moves)).toBeNull();
  execute(() => Promise.resolve({ outcome: "completed" }));
  await expect(sendMove(send())).resolves.toMatchObject({ kind: "completed" });
});
