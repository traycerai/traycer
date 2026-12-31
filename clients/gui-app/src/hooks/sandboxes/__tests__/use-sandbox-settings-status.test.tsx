import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  HostClient,
  type HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { environmentStatusResponseSchemaV14 } from "@traycer/protocol/host/environment-schemas";
import { hostStatusV112 } from "@traycer/protocol/host/status/contracts";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { observeSandboxSetup } from "@/lib/host/return-watch";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { registrationTestDirectory } from "@/lib/host/test-support/registration-directory";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  created,
  DIALABLE,
  harness as runHarness,
  LEGACY_READY_SETTINGS,
  listOf,
  PERSONAL_NEW,
  row as runRow,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  holdHandoffOwner,
  ownerGoneOnUnmount,
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { composerSurfaceKey } from "@/stores/host/surface-host-selection-store";

/**
 * The readiness `useSandboxSettingsStatus` gives a pending send, through the
 * real host query: a receipt from before this wake never counts, a failed read
 * or a stale in-flight answer never unlocks, and a host known to lack
 * `environment.status` falls back to the older evidence.
 */

const state = vi.hoisted(() => ({
  client: null as HostRequester<HostRpcRegistry> | null,
  support: true as boolean | null,
  directory: null as HostDirectoryService | null,
  entry: null as {
    websocketUrl: string | null;
    version?: string | null;
    transportDialability: string;
    publicKey?: string | null;
    pqPublicKey?: string | null;
    registrationRevision?: string;
  } | null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => state.client,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    state.directory?.findById(hostId ?? "") ?? state.entry,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    state.directory === null ? null : { directory: state.directory },
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => state.support,
}));

import {
  nextListRead,
  recordSetupRead,
  useSetupAfter,
  readHostRegistrationEpoch,
  useHostRegistrationEpoch,
  type HostRegistrationDirectory,
} from "../use-sandbox-setup-held";
import { useSandboxSettingsStatus } from "@/hooks/sandboxes/use-sandbox-settings-status";

const HOST_ID = mockLocalHostEntry.hostId;

function status(items: readonly { kind: string; status: string }[]) {
  return environmentStatusResponseSchemaV14.parse({
    principal: { kind: "personal" },
    reachability: "connected",
    bindingGeneration: 1,
    desiredRevision: 5,
    receivedRevision: 5,
    appliedRevision: 5,
    receiptAgeMs: 0,
    remoteAccess: "on",
    pendingUploads: [],
    setup: null,
    items: items.map((item, index) => ({
      kind: item.kind,
      key: `key-${String(index)}`,
      os: "any",
      desiredRevision: 3,
      status: item.status,
      code: "ok",
      args: { exitStatus: null, stage: null, durationMs: null, kind: null },
      brokerEnforced: null,
      minimumHostVersion: null,
      appliedAs: null,
    })),
  });
}

const HOST_STATUS = {
  ready: true,
  hostVersion: "1.2.3",
  protocolVersion: { major: 1, minor: 0 },
  busy: false,
  busySessionCount: 0,
  updateProgress: null,
  busyBreakdown: null,
  updateOperation: null,
  updateTransaction: null,
  storeFormats: null,
  install: null,
  processMemory: null,
  crossHostMessaging: null,
  sessions: null,
  updatesExternallyManaged: null,
  previousExit: null,
  recordsHub: false,
};

const APPLIED = status([{ kind: "variable", status: "applied" }]);

interface Gate {
  readonly promise: Promise<unknown>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

function gate(): Gate {
  let resolve: (value: unknown) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Answers `environment.status` from a script: each read takes the next answer, the last repeats. */
function mount(
  answers: readonly (() => unknown)[],
  hostStatusAnswers: readonly (() => unknown)[],
) {
  return mountGuest(answers, hostStatusAnswers, false);
}

/** A real host client answering `host.status` and `environment.status` from scripts. */
function hostHarness(
  answers: readonly (() => unknown)[],
  hostStatusAnswers: readonly (() => unknown)[],
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  let reads = 0;
  let probes = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `req-${String(reads)}`,
    handlers: {
      "host.status": async () => {
        const answer =
          hostStatusAnswers[Math.min(probes, hostStatusAnswers.length - 1)];
        probes += 1;
        return hostStatusV112.responseSchema.parse(await answer());
      },
      "environment.status": async () => {
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        return environmentStatusResponseSchemaV14.parse(await answer());
      },
    },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      state.directory?.findById(hostId) ??
      (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  state.client = client.createRequester(
    state.directory?.findById(HOST_ID) ?? mockLocalHostEntry,
  );
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  /** Resolves when an `environment.status` read lands in the query cache. */
  const answered = () =>
    new Promise<void>((resolve) => {
      const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type === "updated" &&
          event.action.type === "success" &&
          JSON.stringify(event.query.queryKey).includes("environment.status")
        ) {
          unsubscribe();
          resolve();
        }
      });
      onTestFinished(unsubscribe);
    });
  return {
    client,
    queryClient,
    Wrapper,
    answered,
    probes: () => probes,
    reads: () => reads,
  };
}

function mountGuest(
  answers: readonly (() => unknown)[],
  hostStatusAnswers: readonly (() => unknown)[],
  positive: boolean,
) {
  const harness = hostHarness(answers, hostStatusAnswers);
  interface Props {
    readonly transitionAt: number;
    readonly guestConfigured?: boolean;
  }
  const initialProps: Props = positive
    ? { transitionAt: 1, guestConfigured: true }
    : { transitionAt: 1 };
  const firstAnswered = harness.answered();
  const view = renderHook(
    ({ transitionAt, guestConfigured }: Props) =>
      useSandboxSettingsStatus(
        sandboxSummaryFixture({
          hostId: HOST_ID,
          state: "awake",
          lastTransitionAt: transitionAt,
          phase: positive ? "ready" : null,
          ...(guestConfigured === undefined ? {} : { guestConfigured }),
        }),
        true,
      ),
    { wrapper: harness.Wrapper, initialProps },
  );
  return Object.assign(view, {
    firstAnswered,
    answered: harness.answered,
    probes: harness.probes,
    reads: harness.reads,
  });
}

/**
 * The hook as its owner holds it: one row object, and a render on every
 * change to the host's setup guard, as `useSandboxSetupHeld` gives the
 * pending send's row.
 */
function mountOwnedRow(row: SandboxSummary) {
  const harness = hostHarness([() => APPLIED], [() => HOST_STATUS]);
  const firstAnswered = harness.answered();
  const view = renderHook(
    () => {
      useSetupAfter((setups) => setups.get(row.hostId));
      return useSandboxSettingsStatus(row, true);
    },
    { wrapper: harness.Wrapper },
  );
  return Object.assign(view, {
    client: harness.client,
    reads: harness.reads,
    firstAnswered,
    answered: harness.answered,
  });
}

function mockEntry() {
  return {
    websocketUrl: "wss://sandbox-1.example/a",
    transportDialability: "dialable",
  };
}

beforeEach(() => {
  state.support = true;
  state.entry = mockEntry();
});

afterEach(() => {
  cleanup();
  state.client = null;
  state.directory = null;
  useSetupAfter.setState(new Map(), true);
  vi.useRealTimers();
});

describe("useSandboxSettingsStatus readiness", () => {
  it.each([false, true])(
    "keeps a slow receipt across three two-second list polls only during continuous readiness (interrupted=%s)",
    async (interrupted) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      // Query notifications land inside act, so each step awaits an event, not time.
      notifyManager.setScheduler((callback) => callback());
      onTestFinished(() => {
        notifyManager.setScheduler(defaultScheduler);
      });
      const first = gate();
      const second = gate();
      const firstAsked = gate();
      const secondAsked = gate();
      const row = sandboxSummaryFixture({
        hostId: HOST_ID,
        state: "awake",
        guestConfigured: true,
        phase: "ready",
        lastTransitionAt: 1,
      });
      recordSetupRead([row], nextListRead());
      const view = mountGuest(
        [
          () => {
            firstAsked.resolve(undefined);
            return first.promise;
          },
          () => {
            secondAsked.resolve(undefined);
            return second.promise;
          },
        ],
        [() => HOST_STATUS],
        true,
      );
      await act(async () => {
        await firstAsked.promise;
      });
      expect(view.reads()).toBe(1);
      for (let poll = 1; poll <= 3; poll += 1) {
        vi.setSystemTime(Date.now() + 2_000);
        if (interrupted && poll === 2)
          recordSetupRead([{ ...row, phase: null }], nextListRead());
        recordSetupRead([{ ...row }], nextListRead());
        view.rerender({ transitionAt: 1, guestConfigured: true });
        expect(view.result.current.ready).toBe(false);
      }
      if (interrupted) {
        await act(async () => {
          first.resolve(APPLIED);
          await first.promise;
          await secondAsked.promise;
        });
        expect(view.reads()).toBe(2);
        expect(view.result.current.readyNow()).toBe(false);
        expect(view.result.current.ready).toBe(false);
        await act(async () => {
          const landed = view.answered();
          second.resolve(APPLIED);
          await landed;
        });
      } else {
        await act(async () => {
          const landed = view.answered();
          first.resolve(APPLIED);
          await landed;
        });
      }
      expect(view.result.current.ready).toBe(true);
      expect(view.result.current.readyNow()).toBe(true);
      expect(view.reads()).toBe(interrupted ? 2 : 1);
    },
  );

  it("is ready once a fresh status reports every item applied", async () => {
    const view = mount([() => APPLIED], [() => HOST_STATUS]);
    expect(view.result.current.ready).toBe(false);

    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });
  });

  it("holds old applied item receipts until the current revision arrives", async () => {
    const stale = {
      ...APPLIED,
      sandboxSettingsOperationId: "op-1",
      desiredRevision: 6,
    };
    const current = {
      ...APPLIED,
      sandboxSettingsOperationId: "op-1",
      desiredRevision: 6,
      receivedRevision: 6,
      appliedRevision: 6,
    };
    const view = mount([() => stale, () => current], [() => HOST_STATUS]);

    await waitFor(() => {
      expect(view.result.current.isSuccess).toBe(true);
    });
    expect(view.result.current.ready).toBe(false);
    expect(view.result.current.failure).toBeNull();

    await act(async () => {
      await view.result.current.refetch();
    });
    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });
  });

  it("shows the setup failure from an unconfigured row without waiting for a host reply", () => {
    const pending = gate();
    const view = mount([() => pending.promise], [() => HOST_STATUS]);
    view.rerender({ transitionAt: 1, guestConfigured: false });
    expect(view.result.current.failure).toEqual({
      applied: [],
      notApplied: ["Sandbox setup"],
    });
    pending.resolve(APPLIED);
  });

  it("reports a failed applying setup despite old applied item receipts", async () => {
    const failedSetup = {
      ...APPLIED,
      sandboxSettingsOperationId: "op-1",
      desiredRevision: 6,
      setup: { stage: "applying", state: "failed" },
    };
    const view = mount([() => failedSetup], [() => HOST_STATUS]);

    await waitFor(() => {
      expect(view.result.current.isSuccess).toBe(true);
    });
    expect(view.result.current.ready).toBe(false);
    expect(view.result.current.failure).toEqual({
      applied: [],
      notApplied: ["Sandbox setup"],
    });
  });

  it("keeps an older host ready when its applied revision lags and the operation is omitted", async () => {
    const view = mount(
      [() => ({ ...APPLIED, appliedRevision: 4 })],
      [() => HOST_STATUS],
    );

    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });
  });

  it.each([
    ["an unknown binding generation", { bindingGeneration: null }],
    ["an applying setup", { setup: { stage: "applying", state: "running" } }],
    ["a stalled setup", { setup: { stage: "applying", state: "stalled" } }],
  ])("stays held on %s", async (_name, change) => {
    const view = mount(
      [() => ({ ...APPLIED, sandboxSettingsOperationId: "op-1", ...change })],
      [() => HOST_STATUS],
    );

    await waitFor(() => {
      expect(view.result.current.isSuccess).toBe(true);
    });
    expect(view.result.current.ready).toBe(false);
    expect(view.result.current.failure).toBeNull();
  });

  it("keeps current settings ready when host reachability, stoppedAt or another setup stage changes", async () => {
    const view = mount(
      [
        () => ({
          ...APPLIED,
          sandboxSettingsOperationId: "op-1",
          reachability: "offline",
          stoppedAt: 1,
          setup: { stage: "moving_settings", state: "awaiting_consent" },
        }),
      ],
      [() => HOST_STATUS],
    );

    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });
  });

  it("parks the previous wake's receipt: a new awake generation is held until its own fresh applied status", async () => {
    const second = gate();
    const view = mount(
      [() => APPLIED, () => second.promise],
      [() => HOST_STATUS],
    );
    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });

    view.rerender({ transitionAt: 2 });

    await waitFor(() => {
      expect(view.result.current.ready).toBe(false);
    });
    // The old receipt is still in the cache; it must not unlock the new wake.
    expect(view.result.current.ready).toBe(false);
    await act(async () => {
      second.resolve(APPLIED);
      await second.promise;
    });
    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });
  });

  it.each([
    ["a new endpoint", { websocketUrl: "wss://sandbox-1.example/b" }],
    ["a changed dialability", { transportDialability: "undialable" }],
  ])(
    "holds the prior receipt on %s of the same host and wake, until a new read answers",
    async (_name, change) => {
      const second = gate();
      const view = mount(
        [() => APPLIED, () => second.promise],
        [() => HOST_STATUS],
      );
      await waitFor(() => {
        expect(view.result.current.ready).toBe(true);
      });

      state.entry = { ...(state.entry ?? mockEntry()), ...change };
      view.rerender({ transitionAt: 1 });

      await waitFor(() => {
        expect(view.result.current.ready).toBe(false);
      });
      await act(async () => {
        second.resolve(APPLIED);
        await second.promise;
      });
      await waitFor(() => {
        expect(view.result.current.ready).toBe(true);
      });
    },
  );

  it("keeps a verified ready through an ordinary refetch, pending or completed", async () => {
    const refetch = gate();
    const view = mount(
      [() => APPLIED, () => refetch.promise],
      [() => HOST_STATUS],
    );
    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });

    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = view.result.current.refetch();
    });
    await waitFor(() => {
      expect(view.result.current.isFetching).toBe(true);
    });
    expect(view.result.current.ready).toBe(true);

    await act(async () => {
      refetch.resolve(APPLIED);
      await pending;
    });
    expect(view.result.current.ready).toBe(true);
  });

  it("stays held when the status read fails", async () => {
    const view = mount(
      [
        () => {
          throw new Error("host unreachable");
        },
      ],
      [() => HOST_STATUS],
    );

    await waitFor(() => {
      expect(view.result.current.fetchStatus).toBe("idle");
    });
    expect(view.result.current.ready).toBe(false);
  });

  it("is not unlocked by a stale answer to a request begun before the wake", async () => {
    const before = gate();
    const after = gate();
    const view = mount(
      [() => before.promise, () => after.promise],
      [() => HOST_STATUS],
    );
    await waitFor(() => {
      expect(view.result.current.isFetching).toBe(true);
    });

    view.rerender({ transitionAt: 2 });
    await act(async () => {
      before.resolve(APPLIED);
      await before.promise;
    });

    expect(view.result.current.ready).toBe(false);
    await act(async () => {
      after.resolve(APPLIED);
      await after.promise;
    });
    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });
  });

  it.each([
    [
      "an explicit settings operation still pending (null operation id)",
      { ...APPLIED, sandboxSettingsOperationId: null },
    ],
    [
      "a status with no principal, though a received revision is cached",
      { ...APPLIED, principal: null },
    ],
  ])("stays held on %s", async (_name, answer) => {
    const view = mount([() => answer], [() => HOST_STATUS]);

    await waitFor(() => {
      expect(view.result.current.isSuccess).toBe(true);
    });
    expect(view.result.current.ready).toBe(false);
  });

  it("is ready on a named operation id with every item applied, and on an older host that sends none", async () => {
    const named = mount(
      [() => ({ ...APPLIED, sandboxSettingsOperationId: "op-1" })],
      [() => HOST_STATUS],
    );
    await waitFor(() => {
      expect(named.result.current.ready).toBe(true);
    });
    cleanup();

    const older = mount([() => APPLIED], [() => HOST_STATUS]);
    await waitFor(() => {
      expect(older.result.current.ready).toBe(true);
    });
  });

  it("stays held on an item status this app does not know", async () => {
    const view = mount(
      [() => status([{ kind: "variable", status: "some_future_status" }])],
      [() => HOST_STATUS],
    );

    await waitFor(() => {
      expect(view.result.current.isSuccess).toBe(true);
    });
    expect(view.result.current.ready).toBe(false);
  });

  it("starts a host.status probe while the manifest is unknown, then reads environment.status once support is known", async () => {
    state.support = null;
    const view = mount([() => APPLIED], [() => HOST_STATUS]);
    await waitFor(() => {
      expect(view.probes()).toBe(1);
    });
    expect(view.reads()).toBe(0);
    expect(view.result.current.ready).toBe(false);

    state.support = true;
    view.rerender({ transitionAt: 1 });

    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });
    expect(view.reads()).toBeGreaterThan(0);
  });

  it("holds a known-absent method until this episode's own probe answers, then falls back to the older evidence", async () => {
    state.support = false;
    const probe = gate();
    const view = mount([() => APPLIED], [() => probe.promise]);

    await waitFor(() => {
      expect(view.probes()).toBe(1);
    });
    expect(view.result.current.ready).toBe(false);
    expect(view.reads()).toBe(0);

    await act(async () => {
      probe.resolve(HOST_STATUS);
      await probe.promise;
    });
    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });
    expect(view.reads()).toBe(0);
  });

  it("holds the older-evidence fallback again across a wake until a fresh probe answers", async () => {
    state.support = false;
    const second = gate();
    const view = mount(
      [() => APPLIED],
      [() => HOST_STATUS, () => second.promise],
    );
    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });

    view.rerender({ transitionAt: 2 });

    await waitFor(() => {
      expect(view.result.current.ready).toBe(false);
    });
    await act(async () => {
      second.resolve(HOST_STATUS);
      await second.promise;
    });
    await waitFor(() => {
      expect(view.result.current.ready).toBe(true);
    });
  });
});

function publishSettingsSynchronously() {
  notifyManager.setScheduler((callback) => callback());
  onTestFinished(() => notifyManager.setScheduler(defaultScheduler));
}

it("a captured readiness callback sees a replacement receipt without a new callback", async () => {
  publishSettingsSynchronously();
  const first = gate();
  const view = mount(
    [
      () => first.promise,
      () => status([{ kind: "variable", status: "pending" }]),
    ],
    [() => HOST_STATUS],
  );
  const { readyNow, statusNow } = view.result.current;
  expect(readyNow()).toBe(false);
  expect(statusNow()).toBe("pending");
  await act(async () => {
    first.resolve(APPLIED);
    await view.firstAnswered;
  });
  expect(view.result.current.ready).toBe(true);
  expect(readyNow()).toBe(true);
  expect(statusNow()).toBe("ready");
  await act(async () => {
    await view.result.current.refetch();
  });
  expect(readyNow()).toBe(false);
  expect(statusNow()).toBe("unready");
});

it.each(["a re-admission", "the row leaving the list"] as const)(
  "a captured readiness callback stops counting a ready receipt after %s, before the next render",
  async (change) => {
    const row = sandboxSummaryFixture({
      hostId: HOST_ID,
      state: "awake",
      guestConfigured: true,
      phase: "ready",
      lastTransitionAt: 1,
    });
    recordSetupRead([row], nextListRead());
    publishSettingsSynchronously();
    const view = mountGuest([() => APPLIED], [() => HOST_STATUS], true);
    await act(async () => view.firstAnswered);
    expect(view.result.current.ready).toBe(true);
    const { readyNow, statusNow } = view.result.current;
    expect(statusNow()).toBe("ready");

    const refreshed = view.answered();
    if (change === "a re-admission") {
      recordSetupRead([{ ...row, phase: "starting" }], nextListRead());
      recordSetupRead([row], nextListRead());
    } else recordSetupRead([], nextListRead());

    expect(statusNow(), "superseded receipt still counts").toBe("pending");
    expect(readyNow()).toBe(false);
    view.rerender({ transitionAt: 1, guestConfigured: true });
    await act(async () => refreshed);
    expect(view.result.current.readyNow()).toBe(true);
    expect(view.reads()).toBe(2);
  },
);

it.each([
  "a list read re-admits its row",
  "an outage drops its setup",
  "the account switches",
] as const)(
  "starts a new settings episode when %s, with the row, host entry and client unchanged",
  async (change) => {
    const row = sandboxSummaryFixture({
      hostId: HOST_ID,
      state: "awake",
      guestConfigured: true,
      phase: "ready",
      lastTransitionAt: 1,
    });
    recordSetupRead([row], nextListRead());
    publishSettingsSynchronously();
    const view = mountOwnedRow(row);
    await act(async () => view.firstAnswered);
    expect(view.result.current.ready).toBe(true);
    const { statusNow, readyNow } = view.result.current;
    expect(statusNow()).toBe("ready");
    const before = view.result.current.episode;
    const refreshed = view.answered();

    act(() => {
      if (change === "a list read re-admits its row") {
        recordSetupRead([{ ...row, phase: "starting" }], nextListRead());
        recordSetupRead([row], nextListRead());
      } else if (change === "an outage drops its setup") {
        observeSandboxSetup([], new Set([HOST_ID]));
      } else {
        view.client.setRequestContext(
          createRequestContextFixture({
            origin: "renderer",
            bearerToken: "tok-2",
            identity: {
              userId: "user-2",
              username: "second",
              providerHandle: null,
            },
          }),
        );
        // The issue callback still belongs to the prior commit.
        expect(statusNow()).toBe("pending");
        expect(readyNow()).toBe(false);
      }
    });

    expect(view.result.current.episode).not.toBe(before);
    expect(view.result.current.ready, "receipt read before the change").toBe(
      false,
    );
    expect(view.result.current.data).toBeUndefined();
    expect(view.result.current.readyNow()).toBe(false);
    await act(async () => refreshed);
    expect(view.result.current.ready).toBe(true);
    expect(view.reads()).toBe(2);
  },
);

it("changes the reported settings episode when host registration fields change", async () => {
  state.entry = {
    websocketUrl: "ws://host-a.test",
    version: "2.0.0",
    transportDialability: "dialable",
  };
  publishSettingsSynchronously();
  const view = mount([() => APPLIED], [() => HOST_STATUS]);
  await act(async () => view.firstAnswered);
  expect(view.result.current.ready).toBe(true);
  const initial = view.result.current.episode;

  for (const next of [
    {
      websocketUrl: "ws://host-b.test",
      version: "2.0.0",
      transportDialability: "dialable",
    },
    {
      websocketUrl: "ws://host-a.test",
      version: "2.1.0",
      transportDialability: "dialable",
    },
    {
      websocketUrl: "ws://host-a.test",
      version: "2.0.0",
      transportDialability: "not-dialable",
    },
  ]) {
    state.entry = next;
    view.rerender({ transitionAt: 1 });
    expect(view.result.current.episode).not.toBe(initial);
  }
});

it.each(["late success", "late failure"] as const)(
  "retires a guest settings %s after a newer registration and reads the new episode",
  async (outcome) => {
    const old = gate();
    const fresh = gate();
    const entries = ["7", "12"].map((registrationRevision) => ({
      ...remoteEntry(HOST_ID, null),
      registrationRevision,
    }));
    const answers = [...entries];
    const directory = registrationTestDirectory(() => {
      const entry = answers.shift();
      if (entry === undefined) throw new Error("No settings directory listing");
      return Promise.resolve({ kind: "hosts", entries: [entry] });
    });
    onTestFinished(() => directory.dispose());
    await directory.start();
    state.directory = directory;
    const view = mount(
      [() => old.promise, () => fresh.promise],
      [() => HOST_STATUS],
    );
    await waitFor(() => expect(view.reads()).toBe(1));
    const previousEpisode = view.result.current.episode;

    act(() => {
      view.rerender({ transitionAt: 1 });
    });
    await act(async () => directory.refresh());
    expect(view.result.current.episode).not.toBe(previousEpisode);

    await act(async () => {
      if (outcome === "late success") old.resolve(APPLIED);
      else old.reject(new Error("stale guest status"));
      await old.promise.catch(() => undefined);
    });
    await waitFor(() => expect(view.reads()).toBe(2));
    expect(view.result.current.statusNow()).toBe("pending");
    const answered = view.answered();
    await act(async () => {
      fresh.resolve(APPLIED);
      await answered;
    });
    await waitFor(() => expect(view.result.current.ready).toBe(true));
    expect(view.result.current.statusNow()).toBe("ready");
  },
);

it("never reuses a settings episode token when host registration returns A -> B -> A, including across remounts", async () => {
  const entryA = {
    websocketUrl: "ws://host-a.test",
    version: "2.0.0",
    transportDialability: "dialable",
  };
  const entryB = {
    websocketUrl: "ws://host-b.test",
    version: "2.0.0",
    transportDialability: "dialable",
  };
  state.entry = entryA;
  publishSettingsSynchronously();
  const view = mount([() => APPLIED], [() => HOST_STATUS]);
  await act(async () => view.firstAnswered);
  expect(view.result.current.ready).toBe(true);
  const firstA = view.result.current.episode;

  // Remounting without an intermediate change preserves the claiming-page token.
  view.unmount();
  const sameA = mount([() => APPLIED], [() => HOST_STATUS]);
  await act(async () => sameA.firstAnswered);
  expect(sameA.result.current.ready).toBe(true);
  expect(sameA.result.current.episode).toBe(firstA);

  // Returning A -> B -> A while mounted advances past the original token.
  state.entry = entryB;
  sameA.rerender({ transitionAt: 1 });
  const duringB = sameA.result.current.episode;
  expect(duringB).not.toBe(firstA);

  state.entry = entryA;
  sameA.rerender({ transitionAt: 1 });
  const returnedMounted = sameA.result.current.episode;
  expect(returnedMounted).not.toBe(firstA);
  expect(returnedMounted).not.toBe(duringB);

  // Returning A -> B -> unmount -> remount at A also advances past the prior token.
  state.entry = entryB;
  sameA.rerender({ transitionAt: 1 });
  const secondB = sameA.result.current.episode;
  sameA.unmount();

  state.entry = entryA;
  const returnedRemounted = mount([() => APPLIED], [() => HOST_STATUS]);
  await act(async () => returnedRemounted.firstAnswered);
  expect(returnedRemounted.result.current.ready).toBe(true);
  expect(returnedRemounted.result.current.episode).not.toBe(firstA);
  expect(returnedRemounted.result.current.episode).not.toBe(returnedMounted);
  expect(returnedRemounted.result.current.episode).not.toBe(secondB);
});

it("does not let a mounted registration snapshot restore A after the directory emits B", () => {
  const entryA = sandboxHostEntry(HOST_ID, null);
  const entryB = {
    ...entryA,
    websocketUrl: "wss://relay-b.invalid/attach",
  };
  let current = entryA;
  const listeners = new Set<(entries: readonly HostDirectoryEntry[]) => void>();
  const directory: HostRegistrationDirectory = {
    findById: () => current,
    snapshot: () => [current],
    onChange: (listener) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  };
  const first = renderHook(() =>
    useHostRegistrationEpoch(HOST_ID, directory, entryA),
  );
  const epochA = first.result.current;
  const second = renderHook(() =>
    useHostRegistrationEpoch(HOST_ID, directory, entryA),
  );
  expect(second.result.current).toBe(epochA);

  act(() => {
    current = entryB;
    for (const listener of [...listeners]) listener([entryB]);
  });

  expect(readHostRegistrationEpoch(HOST_ID)).toBe(epochA + 1);
  expect(first.result.current).toBe(epochA + 1);
  expect(second.result.current).toBe(epochA + 1);
});

it.each(["websocketUrl", "publicKey"] as const)(
  "starts a new settings episode when host registration flaps A -> B -> A on %s between observations, while mounted and across unmount",
  async (field) => {
    const baseEntry = sandboxHostEntry(HOST_ID, null);
    const entryA = { ...baseEntry };
    const entryB =
      field === "websocketUrl"
        ? { ...baseEntry, websocketUrl: "wss://relay-b.invalid/attach" }
        : { ...baseEntry, publicKey: `pubkey-rotated-${HOST_ID}` };
    state.entry = entryA;
    const row = sandboxSummaryFixture({
      hostId: HOST_ID,
      state: "awake",
      guestConfigured: true,
      phase: "ready",
      lastTransitionAt: 1,
    });
    recordSetupRead([row], nextListRead());
    publishSettingsSynchronously();
    const view = mountOwnedRow(row);
    await act(async () => view.firstAnswered);
    expect(view.result.current.ready).toBe(true);
    const firstA = view.result.current.episode;
    const { statusNow, readyNow, episodeNow } = view.result.current;
    expect(statusNow()).toBe("ready");
    expect(episodeNow()).toBe(firstA);

    const refreshed = view.answered();
    // Two synchronous registration changes return to A before React renders.
    observeSandboxSetup([entryB], new Set());
    observeSandboxSetup([entryA], new Set());
    expect(statusNow(), "pre-render callback kept prior receipt").toBe(
      "pending",
    );
    expect(readyNow()).toBe(false);
    expect(episodeNow(), "pre-render episode reused prior A token").not.toBe(
      firstA,
    );

    await act(async () => refreshed);
    expect(view.result.current.episode).not.toBe(firstA);
    expect(view.result.current.ready).toBe(true);
    expect(view.reads()).toBe(2);
    const secondA = view.result.current.episode;

    // Unmount at A, flap A -> B -> A while unmounted, and remount at A.
    view.unmount();
    observeSandboxSetup([entryB], new Set());
    observeSandboxSetup([entryA], new Set());
    const remounted = mountOwnedRow(row);
    await act(async () => remounted.firstAnswered);
    expect(remounted.result.current.ready).toBe(true);
    expect(remounted.result.current.episode).not.toBe(firstA);
    expect(remounted.result.current.episode).not.toBe(secondA);
  },
);

describe("useSandboxSettingsStatus at a staged run's hand-off", () => {
  it("turns ready from a read of its own computer, with no poll tick", async () => {
    vi.useFakeTimers();
    notifyManager.setScheduler((callback) => callback());
    onTestFinished(() => notifyManager.setScheduler(defaultScheduler));
    const view = hostHarness(
      [() => status([{ kind: "variable", status: "pending" }]), () => APPLIED],
      [() => HOST_STATUS],
    );
    const elsewhere = vi.fn(() => Promise.resolve(APPLIED));
    const elsewhereAnswered = view.answered();
    onTestFinished(
      new QueryObserver(view.queryClient, {
        queryKey: hostQueryKeys.methodScope(
          "host-elsewhere",
          "environment.status",
        ),
        queryFn: elsewhere,
      }).subscribe(() => undefined),
    );
    await elsewhereAnswered;

    const summary = runRow({
      hostId: HOST_ID,
      state: "awake",
      guestConfigured: true,
      phase: "ready",
    });
    // The run and the hook see one registration of the host, so only the
    // hand-off can make the hook read again.
    const entry = { ...DIALABLE, hostId: HOST_ID };
    state.entry = entry;
    const built = runHarness(
      {
        createSandbox: () => ({
          ...created,
          accepted: {
            ...created.accepted,
            hostId: HOST_ID,
            sandbox: runRow({ hostId: HOST_ID, state: "creating" }),
          },
        }),
        lists: [listOf(summary)],
        entries: [entry],
      },
      true,
      1_000_000,
    );
    onTestFinished(() => built.directory.dispose());
    const asked = gate();
    const settings = gate();
    const surfaceKey = composerSurfaceKey("settings-hand-off");
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    const run = runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      {
        ...built.deps,
        queryClient: view.queryClient,
        readSettings: async () => {
          asked.resolve(undefined);
          await settings.promise;
          return LEGACY_READY_SETTINGS;
        },
      },
    );
    await asked.promise;

    // The held message's read, mounted while the settings still apply.
    const applying = view.answered();
    const held = renderHook(() => useSandboxSettingsStatus(summary, true), {
      wrapper: view.Wrapper,
    });
    await act(() => applying);
    expect(view.reads()).toBe(1);
    expect(held.result.current.ready).toBe(false);

    const landed = view.answered();
    await act(async () => {
      settings.resolve(undefined);
      await run;
      await landed;
    });

    expect(readStagedSandbox(surfaceKey)?.phase).toBe("handoff");
    expect(view.reads()).toBe(2);
    expect(held.result.current.ready).toBe(true);
    expect(elsewhere).toHaveBeenCalledTimes(1);
  });
});
