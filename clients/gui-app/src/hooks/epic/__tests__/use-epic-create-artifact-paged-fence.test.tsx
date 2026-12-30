import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { HostRequestCoordinator } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  entryOf,
  indexStreamClientFactory,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  HostRequestAbortedError,
  RetryableTransportError,
  type HostRequestOptions,
  type IHostMessenger,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { createRetryingMessenger } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { UNARY_CAPABILITY_IDEMPOTENCY_KEY } from "@traycer/protocol/framework/ws-protocol";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { useEpicCreateArtifact } from "@/hooks/epic/use-epic-node-mutations";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host/host-write-outcome";
import { createAppQueryClient } from "@/lib/query-client";
import { listedArtifactsOf } from "@/lib/registries/artifact-record-port";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostClients,
} from "@/lib/registries/epic-session-registry";
import {
  assertTestFixture,
  FakePoolEndpoint,
  realPoolMessengerStack,
  type PoolEndpointSocket,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const toastMocks = vi.hoisted(() => ({
  toast: vi.fn<(message: unknown, options: unknown) => string>(),
  error: vi.fn<(message: unknown) => string>(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(toastMocks.toast, { error: toastMocks.error }),
}));

const EPIC = "epic-1";
const PARENT = "parent";
const BLOCKER = "blocker";
const SECOND_BLOCKER = "second-blocker";
const REFUSED_TOAST = "Couldn't create artifact.";

type Created = ResponseOfMethod<HostRpcRegistry, "epic.createArtifact">;

type Outcome =
  | { readonly status: "created"; readonly response: Created }
  | { readonly status: "failed"; readonly error: unknown };

interface HostScript {
  /** The first create applied stays unanswered until this resolves. */
  firstAnswer: Promise<void> | null;
  /** Every create applied after the first stays unanswered until this resolves. */
  laterAnswers: Promise<void> | null;
  /** Run as the first create is applied; its answer is then lost. */
  loseFirstAnswer: (() => void) | null;
}

interface Arrival {
  readonly method: string;
  readonly key: string | null;
}

interface LocalHost {
  readonly requester: HostClient<HostRpcRegistry>;
  /** One entry per attempt sent. */
  readonly arrivals: Arrival[];
  /** Takes the computer out of the directory. */
  readonly unlist: () => void;
}

interface Task {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  readonly handle: OpenedStoreForTest;
}

interface Rig extends Task {
  readonly host: LocalHost;
  readonly script: HostScript;
}

interface AddVariables {
  readonly epicId: string;
  readonly parentId: string | null;
  readonly artifactType: "spec";
  readonly title: string;
}

interface PerCallCallbacks {
  readonly onSuccess: (data: Created, variables: unknown) => void;
  readonly onSettled: (
    data: Created | undefined,
    error: unknown,
    variables: unknown,
  ) => void;
}

interface HookUnderTest {
  readonly result: {
    readonly current: {
      readonly mutateAsync: (variables: AddVariables) => Promise<Created>;
      readonly mutate: (
        variables: AddVariables,
        callbacks: PerCallCallbacks,
      ) => void;
      readonly isPending: boolean;
    };
  };
  readonly unmount: () => void;
}

interface OpenedRig extends Rig {
  readonly hook: HookUnderTest;
}

interface RigOptions {
  readonly pair: "state1" | "state2Index1";
  /** Whether the hook finds the index session in its context. */
  readonly sessionInContext: boolean;
  /** Whether a level draws the parent's row, which a child's press binds to. */
  readonly parentDrawn: boolean;
}

const PAGED: RigOptions = {
  pair: "state2Index1",
  sessionInContext: true,
  parentDrawn: true,
};

const disposals: (() => void)[] = [];

beforeEach(() => {
  toastMocks.toast.mockReset();
  toastMocks.error.mockReset();
});

afterEach(() => {
  cleanup();
  for (const dispose of disposals.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
});

/**
 * `MockHostMessenger` sends without asking the dispatch check; the real
 * transports ask it before every attempt, so this one does too.
 */
function askingPerAttempt(
  inner: IHostMessenger<HostRpcRegistry>,
  onSend: (arrival: Arrival) => void,
): IHostMessenger<HostRpcRegistry> {
  return {
    request: <Method extends keyof HostRpcRegistry & string>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> => {
      const signal = options.authority.abortSignal;
      if (signal.aborted || !hostDispatchIsCurrent(signal)) {
        return Promise.reject(
          new HostRequestAbortedError({
            message: "The dispatch check refused the attempt.",
            requestId: "asking-mock",
            method,
            mayHaveDispatched: false,
          }),
        );
      }
      onSend({ method, key: options.idempotencyKey });
      return inner.request(method, params, options);
    },
    requestWithResponseTimeout: <Method extends keyof HostRpcRegistry & string>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      responseTimeoutMs: number,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> =>
      inner.requestWithResponseTimeout(
        method,
        params,
        responseTimeoutMs,
        options,
      ),
  };
}

/**
 * A local host on the production scheduling policy, behind the real retrying
 * messenger. It applies a key once and answers a repeat with the first answer.
 */
function openHost(script: HostScript): LocalHost {
  const arrivals: Arrival[] = [];
  const answers = new Map<string, Created | Promise<Created>>();
  let applied = 0;
  let listed = true;
  // The handler sees only the params; it runs inside the send that set this.
  let currentKey: string | null = null;
  const mock = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "local-host",
    handlers: {
      "epic.createArtifact": (): Created | Promise<Created> => {
        const key = currentKey;
        const first = key === null ? undefined : answers.get(key);
        if (first !== undefined) return first;
        applied += 1;
        const created = {
          artifactId: `artifact-${String(applied)}`,
          committedSeq: null,
        };
        const held = applied === 1 ? script.firstAnswer : script.laterAnswers;
        const answer = held === null ? created : held.then(() => created);
        if (key !== null) answers.set(key, answer);
        if (applied === 1 && script.loseFirstAnswer !== null) {
          script.loseFirstAnswer();
          throw new RetryableTransportError({
            replaySafetyFromKey: true,
            code: "RPC_ERROR",
            message: "The connection dropped after the host applied the write.",
            requestId: "local-host",
            method: "epic.createArtifact",
            fatalDetails: null,
          });
        }
        return answer;
      },
    },
  });
  const recording = askingPerAttempt(mock, (arrival) => {
    arrivals.push(arrival);
    currentKey = arrival.key;
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) =>
      listed && id === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: createRetryingMessenger(recording, {
      maxRetries: 2,
      initialDelayMs: 0,
      maxDelayMs: 0,
      sleep: () => Promise.resolve(),
      random: () => 0,
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  disposals.push(() => client.dispose());
  return {
    // Reads its row on every access: no host id once the host is unlisted.
    requester: client.createRequesterForHostId(mockLocalHostEntry.hostId),
    arrivals,
    unlist: () => {
      listed = false;
    },
  };
}

function idleScript(): HostScript {
  return { firstAnswer: null, laterAnswers: null, loseFirstAnswer: null };
}

async function openTask(options: RigOptions): Promise<Task> {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf(PARENT, {})]);
  const session = createArtifactIndexSession({
    epicId: EPIC,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => {
      queueMicrotask(task);
    },
    now: () => 0,
  });
  disposals.push(() => session.dispose());
  const handle = openSeededArtifactStore(EPIC, [], null);
  disposals.push(() => {
    handleHostClients.delete(handle);
    handle.dispose();
  });
  await vi.waitFor(() => {
    expect(handle.store.getState().artifactRecordMode?.pair).toBe("state1");
    expect(epicIndexConfirmationOf(session)).not.toBeNull();
  });
  if (options.pair === "state2Index1") {
    handle.projection.apply(
      {
        artifactRecordMode: {
          pair: "state2Index1",
          authorityEpoch: lane.authorityEpoch,
          replicaGeneration: 1,
          cycle: 1,
        },
      },
      1,
    );
  }
  expect(handle.store.getState().artifactRecordMode?.pair).toBe(options.pair);
  if (options.parentDrawn) {
    session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    await vi.waitFor(() =>
      expect(listedArtifactsOf(session.store.getState(), PARENT)).toHaveLength(
        1,
      ),
    );
  }

  return { lane, session, handle };
}

/** The real hook over `task`, sending through `requester`. */
function mountHook(
  task: Task,
  requester: HostClient<HostRpcRegistry>,
  sessionInContext: boolean,
): HookUnderTest {
  const queryClient = createAppQueryClient();
  disposals.push(() => queryClient.clear());
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={task.handle}>
        <EpicSessionHostClientContext.Provider value={requester}>
          <ArtifactIndexSessionContext.Provider
            value={sessionInContext ? task.session : null}
          >
            {props.children}
          </ArtifactIndexSessionContext.Provider>
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
  return renderHook(() => useEpicCreateArtifact(), { wrapper });
}

async function openRig(options: RigOptions): Promise<OpenedRig> {
  const task = await openTask(options);
  const script = idleScript();
  const host = openHost(script);
  const hook = mountHook(task, host.requester, options.sessionInContext);
  return { ...task, host, script, hook };
}

function variablesUnder(parentId: string | null): AddVariables {
  return {
    epicId: EPIC,
    parentId,
    artifactType: "spec",
    title: "New spec",
  };
}

/** One press of Add; the returned promise never rejects. */
function pressWith(
  hook: HookUnderTest,
  variables: AddVariables,
): Promise<Outcome> {
  const pressed: Promise<Outcome>[] = [];
  act(() => {
    pressed.push(
      hook.result.current.mutateAsync(variables).then(
        (response): Outcome => ({ status: "created", response }),
        (error: unknown): Outcome => ({ status: "failed", error }),
      ),
    );
  });
  return pressed[0];
}

function pressAdd(
  hook: HookUnderTest,
  parentId: string | null,
): Promise<Outcome> {
  return pressWith(hook, variablesUnder(parentId));
}

function settled(outcome: Promise<Outcome>): Promise<Outcome> {
  return act(() => outcome);
}

/**
 * Presses Add while an identical create is unanswered. `epic.createArtifact` is
 * scheduled "fifo" by its params, so the press's request waits in the
 * coordinator behind that one, and is not joined to it.
 */
async function pressBehindBlocker(rig: OpenedRig, variables: AddVariables) {
  const gate = Promise.withResolvers<void>();
  rig.script.firstAnswer = gate.promise;
  const scheduled = vi.spyOn(HostRequestCoordinator.prototype, "request");
  const blocker = rig.host.requester.requestWithIdempotencyKey(
    "epic.createArtifact",
    variables,
    BLOCKER,
  );
  const outcome = pressWith(rig.hook, variables);
  await vi.waitFor(() => expect(scheduled).toHaveBeenCalledTimes(2));
  expect(keysOf(rig)).toEqual([BLOCKER]);
  return {
    scheduled,
    /** Answers the blocker and waits for the press's own end. */
    release: async (): Promise<Outcome> => {
      gate.resolve();
      await blocker;
      return settled(outcome);
    },
  };
}

function keysOf(rig: Rig): (string | null)[] {
  return rig.host.arrivals.map((arrival) => arrival.key);
}

function pinQueued(lane: FakeEpicIndexLane): boolean {
  return lane.session.queued.some((frame) => frame.kind === "pin");
}

function expectSentOnce(rig: Rig, outcome: Outcome): void {
  expect(outcome).toEqual({
    status: "created",
    response: { artifactId: "artifact-1", committedSeq: null },
  });
  expect(rig.host.arrivals.map((arrival) => arrival.method)).toEqual([
    "epic.createArtifact",
  ]);
  expect(keysOf(rig)[0]).not.toBeNull();
  expect(toastMocks.error).not.toHaveBeenCalled();
  expect(toastMocks.toast).not.toHaveBeenCalled();
}

function expectRefused(outcome: Outcome): void {
  expect(outcome).toMatchObject({
    status: "failed",
    error: { requestId: "client-unavailable" },
  });
  expect(toastMocks.error).toHaveBeenCalledTimes(1);
  expect(toastMocks.error.mock.calls.at(0)?.at(0)).toBe(REFUSED_TOAST);
  expect(toastMocks.toast).not.toHaveBeenCalled();
}

/** The press behind the blocker went out, keyed, after it. */
function expectSentAfterBlocker(rig: Rig, outcome: Outcome): void {
  expect(outcome).toEqual({
    status: "created",
    response: { artifactId: "artifact-2", committedSeq: null },
  });
  expect(rig.host.arrivals).toHaveLength(2);
  expect(keysOf(rig)[1]).not.toBeNull();
  expect(keysOf(rig)[1]).not.toBe(BLOCKER);
  expect(toastMocks.error).not.toHaveBeenCalled();
  expect(toastMocks.toast).not.toHaveBeenCalled();
}

const PLACES = [
  { where: "at the root", parentId: null },
  { where: "under a parent", parentId: PARENT },
];

describe("a create on a paged task whose standing holds", () => {
  it.each(PLACES)("is sent once, keyed, $where", async ({ parentId }) => {
    const rig = await openRig(PAGED);

    const outcome = await settled(pressAdd(rig.hook, parentId));

    expectSentOnce(rig, outcome);
  });

  it("is sent once when the parent is deleted and restored unchanged before the send", async () => {
    const rig = await openRig(PAGED);
    const waiting = await pressBehindBlocker(rig, variablesUnder(PARENT));
    act(() => rig.lane.remove([markerOf(PARENT)]));
    await vi.waitFor(() =>
      expect(readArtifactPin(rig.session, PARENT, "row").state).not.toBe(
        "live",
      ),
    );
    act(() => rig.lane.upsert([entryOf(PARENT, {})]));
    await vi.waitFor(() =>
      expect(rig.session.pinAnswerConfirmed(PARENT)).toBe(true),
    );

    expectSentAfterBlocker(rig, await waiting.release());
  });

  it("is still sent once after the hook unmounts before the send", async () => {
    const rig = await openRig(PAGED);
    const waiting = await pressBehindBlocker(rig, variablesUnder(PARENT));

    rig.hook.unmount();

    expectSentAfterBlocker(rig, await waiting.release());
  });

  it("releases the parent's pin once it is created", async () => {
    const rig = await openRig(PAGED);
    const waiting = await pressBehindBlocker(rig, variablesUnder(PARENT));
    expect(rig.lane.session.connection?.pins.has(PARENT)).toBe(true);

    expect((await waiting.release()).status).toBe("created");

    await vi.waitFor(() =>
      expect(rig.lane.session.connection?.pins.size).toBe(0),
    );
  });

  it("releases the parent's pin once it is refused", async () => {
    const rig = await openRig(PAGED);
    const waiting = await pressBehindBlocker(rig, variablesUnder(PARENT));
    expect(rig.lane.session.connection?.pins.has(PARENT)).toBe(true);

    act(() => rig.handle.projection.apply({ accessLost: true }, 1));
    expectRefused(await waiting.release());

    await vi.waitFor(() =>
      expect(rig.lane.session.connection?.pins.size).toBe(0),
    );
  });
});

interface StandingLoss {
  readonly loss: string;
  readonly parentId: string | null;
  readonly lose: (rig: Rig) => void;
}

const LOSSES: readonly StandingLoss[] = [
  {
    loss: "the index confirmation is lost",
    parentId: null,
    lose: (rig) => rig.lane.setIndexConfirmed(false),
  },
  {
    loss: "the index confirmation is lost and returns",
    parentId: null,
    lose: (rig) => {
      rig.lane.setIndexConfirmed(false);
      rig.lane.setIndexConfirmed(true);
    },
  },
  {
    loss: "the task moves to another authority epoch with identical rows",
    parentId: null,
    lose: (rig) => {
      const mode = rig.handle.store.getState().artifactRecordMode;
      if (mode === null) throw new Error("expected a record mode");
      rig.lane.changeAuthorityEpoch("epoch-next");
      rig.handle.projection.apply(
        {
          artifactRecordMode: {
            ...mode,
            authorityEpoch: "epoch-next",
            cycle: mode.cycle + 1,
          },
        },
        1,
      );
    },
  },
  {
    loss: "only the task's record mode moves to another authority epoch",
    parentId: null,
    lose: (rig) => {
      const mode = rig.handle.store.getState().artifactRecordMode;
      if (mode === null) throw new Error("expected a record mode");
      rig.handle.projection.apply(
        {
          artifactRecordMode: {
            ...mode,
            authorityEpoch: "epoch-next",
            cycle: mode.cycle + 1,
          },
        },
        1,
      );
    },
  },
  {
    loss: "the task is deleted",
    parentId: null,
    lose: (rig) => {
      rig.handle.projection.apply(
        {
          epicDeleted: {
            deletedByTraycerUserId: "user-1",
            deletedByDisplayName: "Viewer",
          },
        },
        1,
      );
      expect(rig.handle.store.getState()).toMatchObject({
        accessLost: false,
        permissionRole: "editor",
        artifactRecordMode: { pair: "state2Index1" },
      });
    },
  },
  {
    loss: "the role is unanswered",
    parentId: null,
    lose: (rig) => rig.handle.projection.apply({ permissionRole: null }, 1),
  },
  {
    loss: "access is lost",
    parentId: null,
    lose: (rig) => rig.handle.projection.apply({ accessLost: true }, 1),
  },
  {
    loss: "the record mode is withdrawn",
    parentId: null,
    lose: (rig) => {
      rig.handle.projection.apply({ artifactRecordMode: null }, 1);
      expect(rig.handle.store.getState().artifactRecordDisplayMode?.pair).toBe(
        "state2Index1",
      );
    },
  },
  {
    loss: "the index session is disposed",
    parentId: null,
    lose: (rig) => rig.session.dispose(),
  },
  {
    loss: "another client is stamped for the task",
    parentId: null,
    lose: (rig) => {
      const other = openHost(idleScript());
      handleHostClients.set(rig.handle, other.requester);
    },
  },
  {
    loss: "the parent is deleted",
    parentId: PARENT,
    lose: (rig) => rig.lane.remove([markerOf(PARENT)]),
  },
  {
    loss: "the parent's id is no artifact's",
    parentId: PARENT,
    lose: (rig) => rig.lane.forget([PARENT]),
  },
  {
    loss: "the parent is replaced by one of another creation time",
    parentId: PARENT,
    lose: (rig) => rig.lane.upsert([entryOf(PARENT, { createdAt: 2 })]),
  },
  {
    loss: "the parent is replaced by one of another kind",
    parentId: PARENT,
    lose: (rig) => rig.lane.upsert([entryOf(PARENT, { kind: "ticket" })]),
  },
];

describe("a create on a paged task whose standing is lost before it leaves", () => {
  it("is refused unsent with no answer about the parent", async () => {
    const rig = await openRig(PAGED);
    rig.lane.mode = "queued";
    const waiting = await pressBehindBlocker(rig, variablesUnder(PARENT));
    await vi.waitFor(() => expect(pinQueued(rig.lane)).toBe(true));
    expect(readArtifactPin(rig.session, PARENT, "row").state).toBe("pending");

    act(() => rig.lane.setIndexConfirmed(false));

    expectRefused(await waiting.release());
    expect(keysOf(rig)).toEqual([BLOCKER]);
  });

  it.each(LOSSES)(
    "is refused unsent from the coordinator when $loss",
    async ({ parentId, lose }) => {
      const rig = await openRig(PAGED);
      const waiting = await pressBehindBlocker(rig, variablesUnder(parentId));

      act(() => lose(rig));

      expectRefused(await waiting.release());
      expect(keysOf(rig)).toEqual([BLOCKER]);
    },
  );
});

describe("a create pressed on a paged task with nothing to stand on", () => {
  it.each(PLACES)(
    "is refused unsent $where while the index is not confirmed",
    async ({ parentId }) => {
      const rig = await openRig(PAGED);
      rig.lane.setIndexConfirmed(false);
      await vi.waitFor(() =>
        expect(epicIndexConfirmationOf(rig.session)).toBeNull(),
      );

      expectRefused(await settled(pressAdd(rig.hook, parentId)));
      expect(rig.host.arrivals).toEqual([]);
    },
  );

  it.each(PLACES)(
    "is refused unsent $where with no index session",
    async ({ parentId }) => {
      const rig = await openRig({ ...PAGED, sessionInContext: false });

      expectRefused(await settled(pressAdd(rig.hook, parentId)));
      expect(rig.host.arrivals).toEqual([]);
    },
  );
});

const UNANSWERED_PARENTS = [
  { parent: "a level draws", parentDrawn: true },
  { parent: "nothing draws or pins", parentDrawn: false },
];

interface StaleNegative {
  readonly answer: string;
  readonly change: (lane: FakeEpicIndexLane) => void;
  /** The pin's view of that answer. */
  readonly shown: object;
}

const STALE_NEGATIVES: readonly StaleNegative[] = [
  {
    answer: "the parent is deleted",
    change: (lane) => lane.remove([markerOf(PARENT)]),
    shown: { state: "deleted" },
  },
  {
    answer: "the parent has another creation time",
    change: (lane) => lane.upsert([entryOf(PARENT, { createdAt: 2 })]),
    shown: { state: "live", row: { artifact: { createdAt: 2 } } },
  },
];

describe("a child create and what is known of its parent", () => {
  it.each(UNANSWERED_PARENTS)(
    "is sent once, keyed, with no answer about a parent $parent",
    async ({ parentDrawn }) => {
      const rig = await openRig({ ...PAGED, parentDrawn });
      // Holding the answer keeps the press, and so its pin, in place.
      const answer = Promise.withResolvers<void>();
      rig.script.firstAnswer = answer.promise;
      rig.lane.mode = "queued";

      const outcome = pressAdd(rig.hook, PARENT);
      await vi.waitFor(() => {
        expect(rig.host.arrivals).toHaveLength(1);
        expect(pinQueued(rig.lane)).toBe(true);
      });
      expect(readArtifactPin(rig.session, PARENT, "row").state).toBe("pending");
      answer.resolve();

      expectSentOnce(rig, await settled(outcome));
    },
  );

  it.each(STALE_NEGATIVES)(
    "is sent once when the only answer that $answer is from before the index confirmed again",
    async ({ change, shown }) => {
      const rig = await openRig(PAGED);
      // Another reader's pin, answered under the first confirmation.
      disposals.push(rig.session.acquirePin(PARENT, "row"));
      await vi.waitFor(() =>
        expect(rig.session.pinAnswerConfirmed(PARENT)).toBe(true),
      );
      // The level's re-read waits, so it still draws the parent as it was.
      rig.lane.mode = "queued";
      act(() => change(rig.lane));
      await vi.waitFor(() =>
        expect(readArtifactPin(rig.session, PARENT, "row")).toMatchObject(
          shown,
        ),
      );
      expect(rig.session.pinAnswerConfirmed(PARENT)).toBe(true);
      act(() => {
        rig.lane.setIndexConfirmed(false);
        rig.lane.setIndexConfirmed(true);
      });
      // The session asks for the pin again; the answer waits in the queue.
      await vi.waitFor(() => expect(pinQueued(rig.lane)).toBe(true));
      expect(epicIndexConfirmationOf(rig.session)).not.toBeNull();
      expect(readArtifactPin(rig.session, PARENT, "row")).toMatchObject(shown);
      expect(rig.session.pinAnswerConfirmed(PARENT)).toBe(false);

      expectSentOnce(rig, await settled(pressAdd(rig.hook, PARENT)));

      expect(rig.session.pinAnswerConfirmed(PARENT)).toBe(false);
    },
  );

  it("is not compared with an identity learnt after a press that saw no parent", async () => {
    const rig = await openRig({ ...PAGED, parentDrawn: false });
    const waiting = await pressBehindBlocker(rig, variablesUnder(PARENT));
    await vi.waitFor(() =>
      expect(rig.session.pinAnswerConfirmed(PARENT)).toBe(true),
    );
    expect(readArtifactPin(rig.session, PARENT, "row").state).toBe("live");

    act(() => rig.lane.upsert([entryOf(PARENT, { createdAt: 2 })]));
    await vi.waitFor(() =>
      expect(readArtifactPin(rig.session, PARENT, "row")).toMatchObject({
        state: "live",
        row: { artifact: { createdAt: 2 } },
      }),
    );

    expectSentAfterBlocker(rig, await waiting.release());
  });

  it("is refused when the pin answers another creation time than a row drawn behind its level", async () => {
    const rig = await openRig(PAGED);
    rig.lane.mode = "queued";
    // The level hears of its new revision; its re-read waits in the queue.
    act(() => rig.lane.upsert([entryOf("sibling", {})]));
    await vi.waitFor(() =>
      expect(
        listedArtifactsOf(rig.session.store.getState(), PARENT),
      ).toHaveLength(0),
    );
    const waiting = await pressBehindBlocker(rig, variablesUnder(PARENT));
    await vi.waitFor(() => expect(pinQueued(rig.lane)).toBe(true));

    act(() => {
      rig.lane.upsert([entryOf(PARENT, { createdAt: 2 })]);
      for (const frame of rig.lane.session.queued.splice(0)) {
        if (frame.kind === "pin") rig.lane.answer(rig.lane.session, frame);
      }
    });
    await vi.waitFor(() =>
      expect(rig.session.pinAnswerConfirmed(PARENT)).toBe(true),
    );

    expectRefused(await waiting.release());
    expect(keysOf(rig)).toEqual([BLOCKER]);
  });
});

function expectUnknownOutcome(outcome: Outcome): void {
  expect(outcome.status).toBe("failed");
  expect(toastMocks.toast).toHaveBeenCalledTimes(1);
  expect(toastMocks.toast.mock.calls.at(0)?.at(0)).toBe(
    HOST_UNKNOWN_OUTCOME_NOTICE,
  );
  expect(toastMocks.error).not.toHaveBeenCalled();
}

describe("a create on a paged task whose first answer is lost", () => {
  it("is sent again with the same key while its standing holds", async () => {
    const rig = await openRig(PAGED);
    rig.script.loseFirstAnswer = () => undefined;

    const outcome = await settled(pressAdd(rig.hook, null));

    expect(outcome).toEqual({
      status: "created",
      response: { artifactId: "artifact-1", committedSeq: null },
    });
    expect(rig.host.arrivals).toHaveLength(2);
    const [first, second] = keysOf(rig);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(toastMocks.error).not.toHaveBeenCalled();
    expect(toastMocks.toast).not.toHaveBeenCalled();
  });

  it("is not sent again once standing is lost, and says the outcome is unknown", async () => {
    const rig = await openRig(PAGED);
    rig.script.loseFirstAnswer = () => rig.lane.setIndexConfirmed(false);

    const outcome = await settled(pressAdd(rig.hook, null));

    expectUnknownOutcome(outcome);
    if (outcome.status !== "failed") return;
    expect(outcome.error).toBeInstanceOf(HostRequestAbortedError);
    expect(rig.host.arrivals).toHaveLength(1);
  });

  it("is not sent again once its computer has left the directory", async () => {
    const rig = await openRig(PAGED);
    rig.script.loseFirstAnswer = () => rig.host.unlist();
    const confirmation = epicIndexConfirmationOf(rig.session);
    const { permissionRole, artifactRecordMode } = rig.handle.store.getState();

    const outcome = await settled(pressAdd(rig.hook, null));

    expect(rig.host.requester.getActiveHostId()).toBeNull();
    expect(epicIndexConfirmationOf(rig.session)).toBe(confirmation);
    expect(rig.handle.store.getState()).toMatchObject({
      permissionRole,
      artifactRecordMode,
      accessLost: false,
    });
    expect(handleHostClients.has(rig.handle)).toBe(false);
    expectUnknownOutcome(outcome);
    if (outcome.status !== "failed") return;
    expect(outcome.error).toBeInstanceOf(HostRequestAbortedError);
    expect(rig.host.arrivals).toHaveLength(1);
  });
});

/**
 * The app's own unary stack on a real pool session. `onCreate` scripts what the
 * endpoint does with each `epic.createArtifact` request it receives.
 */
function openPoolWire(
  acknowledgeOpen: boolean,
  onCreate: () => "answer" | "drop",
) {
  const endpoint = new FakePoolEndpoint("wss://pool.test/rpc", {
    omittedStreamMethods: [],
    acknowledgeOpen,
  });
  const received: unknown[] = [];
  endpoint.requestHandler = (
    socket: PoolEndpointSocket,
    streamId: number,
    json: Record<string, unknown>,
  ) => {
    if (json.method !== "epic.createArtifact") return;
    received.push(json.idempotencyKey);
    if (onCreate() === "drop") {
      socket.closeFromServer();
      return;
    }
    socket.sendResponse(streamId, {
      requestId: json.requestId,
      method: json.method,
      result: { artifactId: "artifact-1", committedSeq: null },
      error: null,
    });
  };
  const entry = poolHostDirectoryEntry(endpoint.url);
  assertTestFixture(entry, "expected a pool directory entry");
  const userId = "paged-fence-wire-user";
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    messenger: realPoolMessengerStack(endpoint, userId),
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === POOL_HOST_ID ? entry : null),
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "pool-test-bearer",
      identity: { userId, username: "owner", providerHandle: null },
    }),
  );
  // Without it the session sends no idempotency key and replays nothing.
  endpoint.advertisedCapabilities = [UNARY_CAPABILITY_IDEMPOTENCY_KEY];
  disposals.push(() => {
    client.dispose();
    retireAllRemoteSessions();
  });
  return {
    received,
    requester: client.createRequester(entry),
    /** The session has dialled and is waiting on its handshake. */
    opening: () =>
      vi.waitFor(() => expect(endpoint.sockets.at(0)?.opens).toHaveLength(1)),
    /** Lets the handshake the endpoint sat on complete. */
    connect: (): void => {
      endpoint.setAcknowledgeOpen(true);
      endpoint.sockets[0].sendOpenAck();
    },
  };
}

describe("a create on a real pool session", () => {
  it("is never written once its standing is lost while the connection opens", async () => {
    const task = await openTask(PAGED);
    const wire = openPoolWire(false, () => "answer");
    const hook = mountHook(task, wire.requester, true);
    const outcome = pressAdd(hook, null);
    await wire.opening();

    act(() => task.lane.setIndexConfirmed(false));
    act(() => wire.connect());

    expectRefused(await settled(outcome));
    expect(wire.received).toEqual([]);
  });

  it("is written once when its standing holds while the connection opens", async () => {
    const task = await openTask(PAGED);
    const wire = openPoolWire(false, () => "answer");
    const hook = mountHook(task, wire.requester, true);
    const outcome = pressAdd(hook, null);
    await wire.opening();

    act(() => wire.connect());

    expect(await settled(outcome)).toEqual({
      status: "created",
      response: { artifactId: "artifact-1", committedSeq: null },
    });
    expect(wire.received).toHaveLength(1);
    expect(toastMocks.error).not.toHaveBeenCalled();
    expect(toastMocks.toast).not.toHaveBeenCalled();
  });

  it("ends in doubt, and is not written again, when standing is lost after a send that may have landed", async () => {
    const task = await openTask(PAGED);
    const wire = openPoolWire(true, () => {
      task.lane.setIndexConfirmed(false);
      return "drop";
    });
    const hook = mountHook(task, wire.requester, true);

    const outcome = await settled(pressAdd(hook, null));

    expectUnknownOutcome(outcome);
    expect(wire.received).toHaveLength(1);
  });
});

function moveToWholeList(rig: Rig): void {
  const mode = rig.handle.store.getState().artifactRecordMode;
  if (mode === null) throw new Error("expected a record mode");
  rig.handle.projection.apply(
    { artifactRecordMode: { ...mode, pair: "state1", cycle: mode.cycle + 1 } },
    1,
  );
}

/** What can change between two presses and end the first one's standing. */
const BETWEEN_PRESSES = [
  {
    change: "the index confirmation is lost and returns",
    between: (rig: Rig): void => {
      rig.lane.setIndexConfirmed(false);
      rig.lane.setIndexConfirmed(true);
    },
  },
  {
    change: "the task's records become a whole list",
    between: moveToWholeList,
  },
];

describe("two presses with the same variables object", () => {
  it.each(BETWEEN_PRESSES)(
    "each answers for itself when $change between them",
    async ({ between }) => {
      const rig = await openRig(PAGED);
      const variables = variablesUnder(null);
      const first = await pressBehindBlocker(rig, variables);
      act(() => between(rig));
      const second = pressWith(rig.hook, variables);
      await vi.waitFor(() => expect(first.scheduled).toHaveBeenCalledTimes(3));

      const firstOutcome = await first.release();
      const secondOutcome = await settled(second);

      expectRefused(firstOutcome);
      expect(secondOutcome).toEqual({
        status: "created",
        response: { artifactId: "artifact-2", committedSeq: null },
      });
      // The blocker, then the second press alone.
      expect(rig.host.arrivals).toHaveLength(2);
      expect(keysOf(rig)[1]).not.toBeNull();
      expect(keysOf(rig)[1]).not.toBe(BLOCKER);
    },
  );

  it.each(
    BETWEEN_PRESSES.flatMap((between) =>
      PLACES.map((place) => ({ ...between, ...place })),
    ),
  )(
    "stops the first press when the second one comes before it was handed on, $where, as $change",
    async ({ between, parentId }) => {
      const rig = await openRig(PAGED);
      const variables = variablesUnder(parentId);
      const presses: Promise<Outcome>[] = [];

      // No await: the first press has not left `prepareRequest`.
      act(() => {
        presses.push(pressWith(rig.hook, variables));
        between(rig);
        presses.push(pressWith(rig.hook, variables));
      });
      const firstOutcome = await settled(presses[0]);
      const secondOutcome = await settled(presses[1]);

      expect(rig.host.arrivals).toHaveLength(1);
      expectRefused(firstOutcome);
      expect(secondOutcome).toEqual({
        status: "created",
        response: { artifactId: "artifact-1", committedSeq: null },
      });
    },
  );

  it("keeps the second press's pin and check when the first one settles", async () => {
    const rig = await openRig(PAGED);
    const variables = variablesUnder(PARENT);
    const first = await pressBehindBlocker(rig, variables);
    // Holds the second press in the queue after the first has settled.
    const gate = Promise.withResolvers<void>();
    rig.script.laterAnswers = gate.promise;
    const secondBlocker = rig.host.requester.requestWithIdempotencyKey(
      "epic.createArtifact",
      variables,
      SECOND_BLOCKER,
    );
    act(() => {
      rig.lane.setIndexConfirmed(false);
      rig.lane.setIndexConfirmed(true);
    });
    const second = pressWith(rig.hook, variables);
    await vi.waitFor(() => expect(first.scheduled).toHaveBeenCalledTimes(4));

    expectRefused(await first.release());

    expect(rig.lane.session.connection?.pins.has(PARENT)).toBe(true);
    act(() => rig.lane.remove([markerOf(PARENT)]));
    await vi.waitFor(() => {
      expect(readArtifactPin(rig.session, PARENT, "row").state).toBe("deleted");
      expect(rig.session.pinAnswerConfirmed(PARENT)).toBe(true);
    });
    gate.resolve();
    await secondBlocker;

    expect(await settled(second)).toMatchObject({
      status: "failed",
      error: { requestId: "client-unavailable" },
    });
    expect(keysOf(rig)).toEqual([BLOCKER, SECOND_BLOCKER]);
    expect(toastMocks.error).toHaveBeenCalledTimes(2);
    expect(toastMocks.toast).not.toHaveBeenCalled();
  });

  it("sends both under one key while standing holds, and another object under another", async () => {
    const rig = await openRig(PAGED);
    const variables = variablesUnder(null);

    const first = pressWith(rig.hook, variables);
    const second = pressWith(rig.hook, variables);
    await settled(first);
    await settled(second);
    await settled(pressWith(rig.hook, variablesUnder(null)));

    const [firstKey, secondKey, otherKey] = keysOf(rig);
    expect(rig.host.arrivals).toHaveLength(3);
    expect(firstKey).not.toBeNull();
    expect(secondKey).toBe(firstKey);
    expect(otherKey).not.toBeNull();
    expect(otherKey).not.toBe(firstKey);
    expect(toastMocks.error).not.toHaveBeenCalled();
    expect(toastMocks.toast).not.toHaveBeenCalled();
  });
});

describe("a press through mutate on a paged task", () => {
  it("runs its own onSuccess and onSettled once, with what was passed", async () => {
    const rig = await openRig(PAGED);
    const variables = variablesUnder(PARENT);
    const done = Promise.withResolvers<void>();
    const onSuccess = vi.fn<PerCallCallbacks["onSuccess"]>();
    const onSettled = vi.fn<PerCallCallbacks["onSettled"]>(() =>
      done.resolve(),
    );

    act(() =>
      rig.hook.result.current.mutate(variables, { onSuccess, onSettled }),
    );
    await act(() => done.promise);

    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess.mock.calls.at(0)?.at(1)).toEqual(variables);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls.at(0)?.at(2)).toEqual(variables);
    expect(rig.host.arrivals).toHaveLength(1);
  });
});

describe("a create on a whole-list task", () => {
  it.each(PLACES)(
    "is sent $where though the index in context is unconfirmed",
    async ({ parentId }) => {
      const rig = await openRig({ ...PAGED, pair: "state1" });
      rig.lane.setIndexConfirmed(false);
      await vi.waitFor(() =>
        expect(epicIndexConfirmationOf(rig.session)).toBeNull(),
      );

      expectSentOnce(rig, await settled(pressAdd(rig.hook, parentId)));
    },
  );
});
