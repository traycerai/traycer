import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import { HostDirectoryService } from "@/lib/host";
import { observeSandboxSetup } from "@/lib/host/return-watch";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  runStagedSandbox,
  STAGED_CREATE_BUDGET_MS,
} from "@/lib/sandboxes/staged-sandbox-run";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  holdHandoffOwner,
  ownerGoneOnUnmount,
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { composerSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "./sandbox-host-directory-fixture";
import {
  harness,
  listOf,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  SANDBOX_ID,
} from "./staged-sandbox-run-harness";

/** The directory's own poll, which reads whatever a start does. */
const DIRECTORY_POLL_MS = 60_000;
/** The closest together the starts may ask for a listing. */
const PACE_MS = 2_000;

const RESTING: StagedSandboxTarget = {
  kind: "existing",
  hostId: NEW_HOST_ID,
  sandboxId: SANDBOX_ID,
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
};

const READY = listOf(
  row({ state: "awake", guestConfigured: true, phase: "ready" }),
);

beforeEach(() => {
  vi.useFakeTimers();
  useStagedSandboxStore.setState({ bySurface: {} });
});

afterEach(() => {
  vi.useRealTimers();
  setup.useSetupAfter.setState(new Map(), true);
});

interface Listing {
  readonly directory: HostDirectoryService;
  readonly elapsed: () => number;
  /** When the starts read the listing: not the first read, nor the poll. */
  readonly startReads: () => number[];
}

/**
 * A real directory whose first listing has the sandbox offline, and which has
 * it dialable once `onRelay` answers true. Every listing is applied to the
 * setup guards, as the app does.
 */
async function offlineListing(
  onRelay: (elapsed: number) => boolean,
): Promise<Listing> {
  const startedAt = Date.now();
  const elapsed = (): number => Date.now() - startedAt;
  const reads: number[] = [];
  const directory = new HostDirectoryService({
    runnerHost: createFakeRunnerHost({}),
    remoteFetcher: () => {
      reads.push(elapsed());
      return Promise.resolve({
        kind: "hosts",
        entries: [
          onRelay(elapsed())
            ? sandboxHostEntry(NEW_HOST_ID, null)
            : offlineSandboxHost(NEW_HOST_ID),
        ],
      });
    },
    onRegistryPollTick: null,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: () => Promise.resolve(null),
  });
  onTestFinished(() => directory.dispose());
  directory.onChange(() => {
    observeSandboxSetup(directory.snapshot(), new Set());
  });
  await directory.start();
  observeSandboxSetup(directory.snapshot(), new Set());
  const first = reads.length;
  return {
    directory,
    elapsed,
    startReads: () =>
      reads.slice(first).filter((at) => at % DIRECTORY_POLL_MS !== 0),
  };
}

/** A send's start on `surfaceKey`, over `listing` and a scripted control plane. */
function start(
  listing: Listing,
  input: {
    readonly surfaceKey: string;
    readonly target: StagedSandboxTarget;
    readonly userId: string | null;
    readonly list: () => Promise<SandboxListFetchResult>;
  },
) {
  const { surfaceKey } = input;
  const base = harness({}, true, 0);
  vi.spyOn(base.auth, "listSandboxes").mockImplementation(input.list);
  useStagedSandboxStore.getState().stage(surfaceKey, input.target);
  useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
  onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  onTestFinished(() => useStagedSandboxStore.getState().cancel(surfaceKey));
  void runStagedSandbox(
    surfaceKey,
    false,
    { taskId: null, resume: false },
    {
      ...base.deps,
      userId: input.userId,
      directory: listing.directory,
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
  );
  return {
    wake: base.wake,
    stage: () => readStagedSandbox(surfaceKey),
  };
}

const awake = (): Promise<SandboxListFetchResult> => Promise.resolve(READY);

function gaps(times: readonly number[]): number[] {
  return times.slice(1).map((at, index) => at - times[index]);
}

it("hands off a new sandbox within seconds when the listing was read before it reached the relay", async () => {
  const listing = await offlineListing((elapsed) => elapsed >= 2_000);
  const run = start(listing, {
    surfaceKey: composerSurfaceKey("new"),
    target: PERSONAL_NEW,
    userId: null,
    list: () =>
      Promise.resolve(
        listing.elapsed() >= 4_000 ? READY : listOf(row({ state: "creating" })),
      ),
  });

  await vi.advanceTimersByTimeAsync(8_000);

  expect(run.stage()?.phase).toBe("handoff");
});

it("hands off a woken sandbox within seconds when the listing was read before it reached the relay", async () => {
  let wokenAt: number | null = null;
  const sinceWake = (elapsed: number): number =>
    wokenAt === null ? -1 : elapsed - wokenAt;
  const listing = await offlineListing(
    (elapsed) => sinceWake(elapsed) >= 2_000,
  );
  const run = start(listing, {
    surfaceKey: composerSurfaceKey("woken"),
    target: RESTING,
    userId: null,
    list: () => {
      if (wokenAt === null)
        return Promise.resolve(listOf(row({ state: "suspended" })));
      return Promise.resolve(
        sinceWake(listing.elapsed()) >= 4_000
          ? READY
          : listOf(row({ state: "awake", guestConfigured: null })),
      );
    },
  });
  run.wake.mockImplementation(() => {
    wokenAt = listing.elapsed();
    return Promise.resolve(true);
  });

  await vi.advanceTimersByTimeAsync(8_000);

  expect(run.wake).toHaveBeenCalledOnce();
  expect(run.stage()?.phase).toBe("handoff");
});

it("asks for a listing at most once per pace while the sandbox stays off the relay, and not after the start timed out", async () => {
  const listing = await offlineListing(() => false);
  const run = start(listing, {
    surfaceKey: composerSurfaceKey("never"),
    target: PERSONAL_NEW,
    userId: null,
    list: awake,
  });

  await vi.advanceTimersByTimeAsync(STAGED_CREATE_BUDGET_MS + 10_000);

  expect(run.stage()?.failure?.kind).toBe("timed-out");
  const during = listing.startReads();
  // The whole wait kept asking, so the bound below is one it was held to.
  expect(during.at(-1)).toBeGreaterThan(STAGED_CREATE_BUDGET_MS - 2 * PACE_MS);
  expect(Math.min(...gaps(during))).toBeGreaterThanOrEqual(PACE_MS);

  await vi.advanceTimersByTimeAsync(3 * DIRECTORY_POLL_MS);

  expect(listing.startReads()).toEqual(during);
});

/** A pending send of the signed-in owner, this window holding its ownership. */
async function ownedPendingSend(id: string): Promise<string> {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  onTestFinished(() => useAuthStore.getState().setSignedOut());
  usePendingSandboxSendStore
    .getState()
    .add(pendingSend({ id, stopRequested: false }));
  onTestFinished(() => {
    usePendingSandboxSendStore.setState({ sends: {} });
  });
  const ownership = holdPendingSandboxSendOwnership(id);
  onTestFinished(ownership.release);
  await ownership.ready;
  return pendingSendSurfaceKey(id);
}

/** The durable Stop a pending send holds, as its own suite writes it. */
function holdStop(id: string): void {
  usePendingSandboxSendStore.setState((state) => ({
    sends: {
      ...state.sends,
      [id]: { ...state.sends[id], stopRequested: true },
    },
  }));
}

it.each([
  {
    how: "Cancel",
    open: () =>
      Promise.resolve({
        surfaceKey: composerSurfaceKey("cancelled"),
        userId: null,
        end: (surfaceKey: string) =>
          useStagedSandboxStore.getState().cancel(surfaceKey),
      }),
  },
  {
    how: "a pending send's Stop",
    open: async () => ({
      surfaceKey: await ownedPendingSend("send-offline-stop"),
      userId: "user-1",
      end: () => holdStop("send-offline-stop"),
    }),
  },
])(
  "asks for no listing after $how, even when a sandbox read already on its way answers",
  async ({ open }) => {
    const { surfaceKey, userId, end } = await open();
    const listing = await offlineListing(() => false);
    const held = Promise.withResolvers<SandboxListFetchResult>();
    let holding = false;
    let heldReads = 0;
    start(listing, {
      surfaceKey,
      target: PERSONAL_NEW,
      userId,
      list: () => {
        if (!holding) return awake();
        heldReads += 1;
        return held.promise;
      },
    });
    await vi.advanceTimersByTimeAsync(10_000);
    const before = listing.startReads();
    expect(before.length).toBeGreaterThan(0);

    holding = true;
    // Long enough that the pace would let this read's answer ask again.
    await vi.advanceTimersByTimeAsync(3 * PACE_MS);
    expect(heldReads).toBe(1);
    expect(listing.startReads()).toEqual(before);
    end(surfaceKey);
    held.resolve(READY);
    await vi.advanceTimersByTimeAsync(2 * DIRECTORY_POLL_MS);

    expect(listing.startReads()).toEqual(before);
  },
);

it("shares one pace between two starts waiting on the same directory", async () => {
  const listing = await offlineListing(() => false);
  const input = { target: PERSONAL_NEW, userId: null, list: awake };
  const first = start(listing, {
    ...input,
    surfaceKey: composerSurfaceKey("first"),
  });
  // Half a pace out of step, past the first start's short pauses.
  await vi.advanceTimersByTimeAsync(9_000);
  const joinedAt = listing.elapsed();
  const second = start(listing, {
    ...input,
    surfaceKey: composerSurfaceKey("second"),
  });

  await vi.advanceTimersByTimeAsync(30_000);

  expect(first.stage()?.step).toBe("applying");
  expect(second.stage()?.step).toBe("applying");
  // After the second start's create, which reads once whatever the pace.
  const together = listing.startReads().filter((at) => at > joinedAt);
  expect(Math.min(...gaps(together))).toBeGreaterThanOrEqual(PACE_MS);
});
