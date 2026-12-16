import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNARY_CAPABILITY_PERSISTENT_SESSION } from "@traycer/protocol/framework/index";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostTokenTable } from "../../../../shared/auth/host-token-store";
import { sandboxWakeReady } from "../../../../shared/host-client/sandbox-control";
import { hostRpcWroteNoRequest, type HostRpcDispatch } from "../host-rpc";
import {
  openTaskPlacement,
  type TaskHost,
  type TaskPlacement,
} from "../task-placement";
import { nextCasePerson, type CasePerson } from "./case-person-test-support";
import { hostRow, taskCloud } from "./task-cloud-test-support";
import {
  createWakeRequest,
  WAKE_A,
  wakeRows,
} from "./task-wake-no-send-fixture";

/**
 * A local sandbox host, over the real openTaskPlacement and the real unary
 * client, with an in-process recording socket in place of the loopback dial:
 * nothing is dialed, signed in or read from the machine. The sockets' frames
 * are the evidence: a `request` frame is an epic.create that went out.
 */

const HOST_ID = "local-wake-host";
const URL_LOCAL = "ws://127.0.0.1:9/rpc";
const HELD_TOKEN = "local-wake-held-host-token";
const STEP_MS = 10;
const BOUND_MS = 5_000;

const harness = vi.hoisted(() => {
  class RecordingSocket {
    onopen: ((event: { readonly type: "open" }) => void) | null = null;
    onmessage: ((event: { readonly data: string }) => void) | null = null;
    onerror: ((event: { readonly type: "error" }) => void) | null = null;
    onclose:
      | ((event: {
          readonly code: number;
          readonly reason: string;
          readonly wasClean: boolean;
        }) => void)
      | null = null;
    readonly sent: string[] = [];
    send(data: string): void {
      this.sent.push(data);
    }
    close(_code: number, _reason: string): void {}
    fireOpen(): void {
      this.onopen?.({ type: "open" });
    }
    drop(): void {
      this.onclose?.({ code: 1006, reason: "drop", wasClean: false });
    }
  }
  return {
    RecordingSocket,
    sockets: [] as InstanceType<typeof RecordingSocket>[],
    state: { table: new Map() as HostTokenTable },
  };
});

vi.mock("../host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../host-rpc")>()),
  resolveEndpoint: vi.fn(async () => ({
    hostId: HOST_ID,
    websocketUrl: URL_LOCAL,
  })),
}));
vi.mock("../managed-host-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../managed-host-auth")>()),
  isManagedSignIn: () => false,
  isManagedCliAuth: () => false,
}));
vi.mock("../../logger", () => {
  const logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
  return {
    createCliLogger: () => logger,
    noopLogger: logger,
    errorFromUnknown: (value: unknown) =>
      value instanceof Error ? value : new Error(String(value)),
  };
});
vi.mock("../../store/credentials-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/credentials-store")>()),
  createCliCredentialsStore: () => ({ dispose: () => undefined }),
  createStoreBackedRevalidator: () => ({
    revalidateCurrentContext: async () => "network-error" as const,
    adoptStoredSignIn: async () => undefined,
  }),
}));
vi.mock("@traycer-clients/shared/auth/host-token-file", () => ({
  createHostTokenFilePersistence: () => ({
    load: async () => harness.state.table,
    update: async (change: (table: HostTokenTable) => HostTokenTable) => {
      harness.state.table = change(harness.state.table);
      return harness.state.table;
    },
  }),
}));
vi.mock("@traycer-clients/shared/host-transport/remote/grant-client", () => ({
  mintHostTokenViaHttp: async () => ({ kind: "unavailable", detail: "none" }),
}));
vi.mock(
  "../../../../shared/host-transport/whatwg-ws-factory",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-transport/whatwg-ws-factory")
      >();
    const fake = () => ({
      create: () => {
        const socket = new harness.RecordingSocket();
        harness.sockets.push(socket);
        return socket;
      },
    });
    return {
      ...actual,
      createWhatwgWebSocketFactory: fake,
      createWhatwgWebSocketFactoryWith: fake,
    };
  },
);

let person: CasePerson;

const { readyWake, changes: WAKE_CHANGES } = wakeRows(HOST_ID);

/** The create's own dispatch, as `task create` states it. */
function createDispatch(signal: AbortSignal | null): HostRpcDispatch {
  return {
    responseTimeoutMs: null,
    requiredHostMethodVersion: null,
    signal,
    failFast: true,
    reauthenticate: "before-request",
    idempotencyKey: "local-wake-task",
  };
}

/** The same host, as a one-shot unary peer and as a persistent one. */
const NO_CAPABILITIES: readonly string[] = [];
const MODES = [
  { mode: "legacy", capabilities: NO_CAPABILITIES },
  {
    mode: "persistent",
    capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
  },
] as const;

type Frame = Record<string, unknown>;
type Socket = InstanceType<typeof harness.RecordingSocket>;

function framesOf(socket: Socket): Frame[] {
  return socket.sent.map((raw) => {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null
      ? Object.fromEntries(Object.entries(parsed))
      : {};
  });
}

/** Every request frame any socket of the case wrote. */
function requestFrames(): Frame[] {
  return harness.sockets.flatMap((socket) =>
    framesOf(socket).filter((frame) => frame.kind === "request"),
  );
}

async function until(done: () => boolean, what: string): Promise<void> {
  for (let waited = 0; !done(); waited += STEP_MS) {
    if (waited >= BOUND_MS) throw new Error(`${what} did not happen`);
    await vi.advanceTimersByTimeAsync(STEP_MS);
  }
}

/** The socket's OPEN is written, then its ack lets the call go on. */
async function attach(
  socket: Socket,
  capabilities: readonly string[],
): Promise<void> {
  socket.fireOpen();
  await until(
    () => framesOf(socket).some((frame) => frame.kind === "open"),
    "the OPEN frame",
  );
  const open = framesOf(socket).find((frame) => frame.kind === "open");
  socket.onmessage?.({
    data: JSON.stringify({
      kind: "openAck",
      manifest: open?.manifest,
      optionalManifest: open?.optionalManifest,
      capabilities,
    }),
  });
}

/**
 * Answers every request frame a socket holds, so a request a regression leaked
 * ends the call instead of leaving the test waiting on it.
 */
function answerLeaks(): void {
  for (const socket of harness.sockets) {
    for (const frame of framesOf(socket)) {
      if (frame.kind !== "request") continue;
      socket.onmessage?.({
        data: JSON.stringify({
          kind: "response",
          requestId: frame.requestId,
          method: frame.method,
          schemaVersion: frame.schemaVersion,
          result: { roomInfo: null, task: null, initialTurnStarted: false },
          error: null,
        }),
      });
    }
  }
}

/** The settled outcome of the call, within the bound, on the fake clock. */
async function outcomeOf(call: Promise<unknown>): Promise<unknown> {
  let settled = false;
  void call.then(() => {
    settled = true;
  });
  await until(() => settled, "the call to settle");
  return call;
}

interface Case {
  readonly placement: TaskPlacement;
  readonly evidence: { current: SandboxSummary | null };
  readonly proofs: {
    started: number;
    completed: PromiseWithResolvers<void>;
    hold: {
      n: number;
      entered: PromiseWithResolvers<void>;
      release: PromiseWithResolvers<void>;
    } | null;
    /** The signal the held proof read was handed. */
    heldSignal: AbortSignal | null;
  };
}

async function openLocal(identified: boolean): Promise<Case> {
  const evidence: { current: SandboxSummary | null } = { current: readyWake };
  const proofs: Case["proofs"] = {
    started: 0,
    completed: Promise.withResolvers<void>(),
    hold: null,
    heldSignal: null,
  };
  const confirm: NonNullable<TaskHost["confirmSandboxWake"]> = async (
    signal,
  ) => {
    proofs.started += 1;
    const n = proofs.started;
    signal?.throwIfAborted();
    if (proofs.hold?.n === n) {
      proofs.heldSignal = signal;
      proofs.hold.entered.resolve();
      await proofs.hold.release.promise;
      signal?.throwIfAborted();
    }
    const row = evidence.current;
    if (
      row === null ||
      row.id !== readyWake.id ||
      row.hostId !== readyWake.hostId ||
      row.environmentId !== readyWake.environmentId ||
      row.lastTransitionAt < readyWake.lastTransitionAt ||
      !sandboxWakeReady(row, WAKE_A)
    )
      throw new Error("the sandbox wake is no longer ready");
    if (n === 1) proofs.completed.resolve();
  };
  const base = taskCloud("local-wake@example.test");
  const cloud = {
    ...base,
    user: { ...base.user, user: { ...base.user.user, id: person.userId } },
  };
  const row = hostRow(HOST_ID, "Local sandbox", {});
  const placement = await openTaskPlacement(
    cloud,
    identified ? { ...row, confirmSandboxWake: confirm } : row,
  );
  return { placement, evidence, proofs };
}

function send(
  placement: TaskPlacement,
  signal: AbortSignal | null,
): Promise<unknown> {
  return placement
    .request(
      "epic.create",
      createWakeRequest({
        userId: person.userId,
        hostId: HOST_ID,
        label: "local-wake",
      }),
      createDispatch(signal),
    )
    .then(
      () => undefined,
      (error: unknown) => error,
    );
}

async function dial(): Promise<Socket> {
  await until(() => harness.sockets.length === 1, "the dial");
  const [socket] = harness.sockets;
  if (socket === undefined) throw new Error("no socket");
  return socket;
}

/** Nothing but epic.create may ever have gone out, whatever else is asserted. */
function expectOnlyEpicCreate(): void {
  expect(requestFrames().map((frame) => frame.method)).not.toContain(undefined);
  for (const frame of requestFrames()) expect(frame.method).toBe("epic.create");
}

beforeEach(() => {
  person = nextCasePerson();
  vi.useFakeTimers();
  harness.sockets.splice(0);
  harness.state.table = new Map([
    [
      person.userId,
      new Map([
        [HOST_ID, { token: HELD_TOKEN, expiresAtMs: Date.now() + 3_600_000 }],
      ]),
    ],
  ]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each(MODES)(
  "a local sandbox host ($mode unary) re-proves the wake before the first create frame",
  ({ capabilities }) => {
    it.each(WAKE_CHANGES)(
      "writes no create frame when $name lands during a slow attach, after the first proof",
      async ({ row }) => {
        const { placement, evidence, proofs } = await openLocal(true);
        try {
          const call = send(placement, null);
          const socket = await dial();
          await withBound(proofs.completed.promise, "the first proof");
          // The attach is slow; the wake changes before it finishes.
          evidence.current = row;
          await attach(socket, capabilities);
          await vi.advanceTimersByTimeAsync(STEP_MS * 5);
          // Counted before the outcome is awaited, so a leaked frame is a failure
          // of the assertion, not a wait for a call nothing answers.
          const leaked = requestFrames().length;
          answerLeaks();
          const error = await outcomeOf(call);

          expect(leaked).toBe(0);
          expectOnlyEpicCreate();
          expect(error).toBeInstanceOf(Error);
          expect(hostRpcWroteNoRequest(error)).toBe(true);
        } finally {
          placement.close();
        }
      },
    );

    it.each(["abort", "drop"] as const)(
      "writes no create frame when the %s lands while the second proof read is held",
      async (how) => {
        const { placement, proofs } = await openLocal(true);
        const caller = new AbortController();
        const hold = {
          n: 2,
          entered: Promise.withResolvers<void>(),
          release: Promise.withResolvers<void>(),
        };
        proofs.hold = hold;
        try {
          const call = send(placement, caller.signal);
          const socket = await dial();
          await attach(socket, capabilities);
          await withBound(hold.entered.promise, "the second proof read");
          if (how === "abort") {
            caller.abort();
            // The proof read itself has been told to stop, before it is released.
            expect(proofs.heldSignal?.aborted).toBe(true);
          } else socket.drop();
          hold.release.resolve();
          await vi.advanceTimersByTimeAsync(STEP_MS * 5);
          const leaked = requestFrames().length;
          answerLeaks();
          const error = await outcomeOf(call);

          expect(leaked).toBe(0);
          expectOnlyEpicCreate();
          expect(error).toBeInstanceOf(Error);
          expect(error).not.toBeInstanceOf(TypeError);
          expect(hostRpcWroteNoRequest(error)).toBe(true);
        } finally {
          hold.release.resolve();
          placement.close();
        }
      },
    );

    it("writes exactly one epic.create frame for the healthy wake A and settles on its answer", async () => {
      const { placement } = await openLocal(true);
      try {
        const call = send(placement, null);
        const socket = await dial();
        await attach(socket, capabilities);
        await until(() => requestFrames().length >= 1, "the create frame");
        await vi.advanceTimersByTimeAsync(STEP_MS * 5);
        const written = requestFrames().length;
        answerLeaks();

        expect(written).toBe(1);
        expectOnlyEpicCreate();
        expect(await outcomeOf(call)).toBeUndefined();
        expect(requestFrames()).toHaveLength(1);
      } finally {
        placement.close();
      }
    });

    it("calls the request possibly sent, and sends it once, when the socket drops after the frame went out", async () => {
      const { placement } = await openLocal(true);
      try {
        const call = send(placement, null);
        const socket = await dial();
        await attach(socket, capabilities);
        await until(() => requestFrames().length === 1, "the create frame");
        socket.drop();
        await vi.advanceTimersByTimeAsync(BOUND_MS);
        const written = requestFrames().length;
        const error = await outcomeOf(call);

        expect(written).toBe(1);
        expectOnlyEpicCreate();
        expect(error).toBeInstanceOf(Error);
        expect(hostRpcWroteNoRequest(error)).toBe(false);
      } finally {
        placement.close();
      }
    });

    it("keeps a legacy placement with no wake proof sending exactly one frame, unchanged", async () => {
      const { placement } = await openLocal(false);
      try {
        const call = send(placement, null);
        const socket = await dial();
        await attach(socket, capabilities);
        await until(() => requestFrames().length === 1, "the create frame");
        await vi.advanceTimersByTimeAsync(STEP_MS * 5);
        const written = requestFrames().length;
        answerLeaks();
        await outcomeOf(call);

        expect(written).toBe(1);
        expectOnlyEpicCreate();
      } finally {
        placement.close();
      }
    });
  },
);

/** A promise that fails the test, within the bound, instead of waiting forever. */
async function withBound(work: Promise<void>, what: string): Promise<void> {
  let done = false;
  void work.then(() => {
    done = true;
  });
  await until(() => done, what);
}
