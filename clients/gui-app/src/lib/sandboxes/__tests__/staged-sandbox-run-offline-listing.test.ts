import * as sessions from "@traycer-clients/shared/host-transport/remote/index";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import {
  beginSandboxCreateTiming,
  finishSandboxDelivery,
  markSandboxDeliveryReadiness,
  setSandboxDeliveryClockForTests,
} from "@/lib/sandboxes/sandbox-delivery-timing";
import { appLogger } from "@/lib/logger";
import { NewSandboxStart } from "@/lib/sandboxes/new-sandbox-start";
import { waitingSends } from "@/lib/host/send-interest";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import { observeSandboxSetup } from "@/lib/host/return-watch";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  runStagedSandbox,
  STAGED_CREATE_BUDGET_MS,
  type StagedSandboxRunDeps,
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
import {
  composerSurfaceKey,
  tabSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import { refreshDirectoryPaced } from "@/lib/host/paced-directory-refresh";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "./sandbox-host-directory-fixture";
import { listingDirectory, type Listing } from "./sandbox-listing-fixture";
import {
  harness,
  LEGACY_READY_SETTINGS,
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

const readyRow = row({ state: "awake", guestConfigured: true, phase: "ready" });
const READY = listOf(readyRow);

beforeEach(() => {
  vi.useFakeTimers();
  useStagedSandboxStore.setState({ bySurface: {} });
});

afterEach(() => {
  vi.useRealTimers();
  setup.useSetupAfter.setState(new Map(), true);
});

interface OfflineListing extends Listing {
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
): Promise<OfflineListing> {
  const listing = listingDirectory((elapsed) =>
    onRelay(elapsed)
      ? sandboxHostEntry(NEW_HOST_ID, null)
      : offlineSandboxHost(NEW_HOST_ID),
  );
  const { directory, reads } = listing;
  directory.onChange(() => {
    observeSandboxSetup(directory.snapshot(), new Set());
  });
  await directory.start();
  observeSandboxSetup(directory.snapshot(), new Set());
  const first = reads.length;
  return {
    ...listing,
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
    readonly readSettings?: StagedSandboxRunDeps["readSettings"];
  },
) {
  const { surfaceKey } = input;
  const base = harness({}, true, 0);
  vi.spyOn(base.auth, "listSandboxes").mockImplementation(input.list);
  useStagedSandboxStore.getState().stage(surfaceKey, input.target);
  useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
  onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  onTestFinished(() => useStagedSandboxStore.getState().cancel(surfaceKey));
  const paused = Promise.withResolvers<void>();
  const completed = runStagedSandbox(
    surfaceKey,
    false,
    { taskId: null, resume: false },
    {
      ...base.deps,
      userId: input.userId,
      readSettings: input.readSettings ?? base.deps.readSettings,
      directory: listing.directory,
      now: () => Date.now(),
      sleep: (ms) => {
        paused.resolve();
        return new Promise((resolve) => setTimeout(resolve, ms));
      },
    },
  );
  return {
    paused: paused.promise,
    completed,
    wake: base.wake,
    queryClient: base.deps.queryClient,
    stage: () => readStagedSandbox(surfaceKey),
  };
}

const awake = (): Promise<SandboxListFetchResult> => Promise.resolve(READY);

function gaps(times: readonly number[]): number[] {
  return times.slice(1).map((at, index) => at - times[index]);
}

it("names the create settlement that first lists the new computer", async () => {
  const info = vi.spyOn(appLogger, "info");
  let online = false;
  const listing = await offlineListing(() => online);
  online = true;
  start(listing, {
    surfaceKey: composerSurfaceKey("listing-create"),
    target: PERSONAL_NEW,
    userId: null,
    list: awake,
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(info).toHaveBeenCalledWith(
    "[remote-listed]",
    expect.objectContaining({
      hostId: NEW_HOST_ID,
      listedBy: "create-settled",
    }),
  );
});

it.each(["new", "joined"])(
  "names the first asker for a %s registration read",
  async (mode) => {
    const info = vi.spyOn(appLogger, "info");
    let online = false;
    const { directory, reads } = await offlineListing(() => online);
    const before = reads.length;
    const send = new NewSandboxStart(Date.now, Date.now());
    send.awake(readyRow, "initial", "row");
    online = true;
    const first =
      mode === "joined" ? directory.refresh("registry-directory:ring") : null;
    send.needsListing(directory, false, "registration");
    await (first ?? directory.refresh());
    expect(reads).toHaveLength(before + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(info).toHaveBeenCalledWith(
      "[remote-listed]",
      expect.objectContaining({
        hostId: NEW_HOST_ID,
        listedBy: mode === "joined" ? "push" : "registration",
      }),
    );
  },
);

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

it("rereads the row and proves settings as soon as its host registers, before the next poll", async () => {
  let registered = false;
  const listing = await offlineListing(() => registered);
  const list = vi.fn(() =>
    Promise.resolve(registered ? READY : listOf(row({ state: "creating" }))),
  );
  const readSettings = vi.fn(() => Promise.resolve(LEGACY_READY_SETTINGS));
  const run = start(listing, {
    surfaceKey: composerSurfaceKey("registration-event"),
    target: PERSONAL_NEW,
    userId: null,
    list,
    readSettings,
  });

  await vi.advanceTimersByTimeAsync(3_000);
  list.mockClear();
  expect(run.stage()?.phase).toBe("creating");
  setup.observeHostRegistration("unrelated-host", {
    websocketUrl: "ws://unrelated-host.test",
    transportDialability: "dialable",
  });
  onTestFinished(() => {
    setup.observeHostRegistration("unrelated-host", null);
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(list).not.toHaveBeenCalled();

  registered = true;
  await listing.directory.refresh();
  await vi.advanceTimersByTimeAsync(0);

  expect(list).toHaveBeenCalledOnce();
  expect(readSettings).toHaveBeenCalledOnce();
  expect(run.stage()?.phase).toBe("handoff");
});

it("refreshes the directory immediately for the first ready row even inside the refresh pace", async () => {
  const listing = await offlineListing(() => false);
  const list = vi.fn(() =>
    Promise.resolve(
      listing.elapsed() < 250
        ? listOf(
            row({ state: "awake", guestConfigured: null, phase: "attaching" }),
          )
        : READY,
    ),
  );
  const run = start(listing, {
    surfaceKey: composerSurfaceKey("ready-row-refresh"),
    target: PERSONAL_NEW,
    userId: null,
    list,
  });

  await vi.advanceTimersByTimeAsync(249);
  const before = listing.reads.length;
  expect(run.stage()?.phase).toBe("creating");

  await vi.advanceTimersByTimeAsync(1);
  expect(listing.reads.length).toBe(before + 1);
  expect(run.stage()?.phase).toBe("creating");
});

it("asks once more when a pre-configuration directory read finishes offline", async () => {
  const oldListing = Promise.withResolvers<RemoteHostDirectoryEntry>();
  let reads = 0;
  const listing = listingDirectory(() => {
    reads += 1;
    if (reads === 1) return offlineSandboxHost(NEW_HOST_ID);
    if (reads === 2) return oldListing.promise;
    return sandboxHostEntry(NEW_HOST_ID, null);
  });
  listing.directory.onChange(() => {
    observeSandboxSetup(listing.directory.snapshot(), new Set());
  });
  await listing.directory.start();
  observeSandboxSetup(listing.directory.snapshot(), new Set());
  const run = start(listing, {
    surfaceKey: composerSurfaceKey("joined-stale-directory-read"),
    target: PERSONAL_NEW,
    userId: null,
    list: awake,
  });
  // Keep the Create-time listing out until the configured row has joined it.
  await run.paused;
  expect(run.stage()?.step).toBe("applying");
  expect(listing.directory.isRefreshing()).toBe(true);
  const joined = listing.directory.refresh();
  const followUp = vi.spyOn(listing.directory, "refreshForEra");
  oldListing.resolve(offlineSandboxHost(NEW_HOST_ID));
  await joined;
  expect(listing.directory.isRefreshing()).toBe(true);
  await run.completed;
  expect(listing.reads).toHaveLength(3);
  expect(followUp).toHaveBeenCalledWith(
    expect.anything(),
    "registry-directory:mismatch",
  );
  expect(run.stage()?.phase).toBe("handoff");
});

it("keeps an offline task terminal on the main directory cadence when its row becomes ready", async () => {
  const listing = await offlineListing(() => false);
  refreshDirectoryPaced(listing.directory, Date.now());
  const taskTerminal = tabSurfaceKey("new-terminal", "offline-task-terminal");
  const list = vi.fn(() =>
    Promise.resolve(
      listing.elapsed() < 250
        ? listOf(
            row({ state: "awake", guestConfigured: null, phase: "attaching" }),
          )
        : READY,
    ),
  );
  const run = start(listing, {
    surfaceKey: taskTerminal,
    target: PERSONAL_NEW,
    userId: null,
    list,
  });

  await vi.advanceTimersByTimeAsync(0);
  const directoryAtAttaching = [...listing.reads];
  expect(run.stage()).toMatchObject({
    phase: "creating",
    sendTaken: true,
    openTerminal: false,
  });
  await vi.advanceTimersByTimeAsync(250);

  expect(listing.reads).toEqual(directoryAtAttaching);
  expect(run.stage()?.phase).toBe("creating");
});

it("does not retry a failed ready-row directory exception before the shared pace", async () => {
  let failed = false;
  const listing = await offlineListing((elapsed) => {
    if (elapsed === 250 && !failed) {
      failed = true;
      throw new Error("directory unavailable");
    }
    return false;
  });
  refreshDirectoryPaced(listing.directory, Date.now());
  const list = vi.fn(() =>
    Promise.resolve(
      listing.elapsed() < 250
        ? listOf(
            row({ state: "awake", guestConfigured: null, phase: "attaching" }),
          )
        : READY,
    ),
  );
  const run = start(listing, {
    surfaceKey: composerSurfaceKey("failed-ready-refresh"),
    target: PERSONAL_NEW,
    userId: null,
    list,
  });

  await vi.advanceTimersByTimeAsync(249);
  const beforeReady = listing.reads.length;
  await vi.advanceTimersByTimeAsync(1);
  expect(listing.reads.length).toBe(beforeReady + 1);
  const failedRead = listing.reads.length;
  await vi.advanceTimersByTimeAsync(999);
  expect(listing.reads.length).toBe(failedRead);
  await vi.advanceTimersByTimeAsync(1);
  expect(listing.reads.length).toBe(failedRead + 1);
  const recoveredRead = listing.reads.length;
  await vi.advanceTimersByTimeAsync(749);

  expect(listing.reads.length).toBe(recoveredRead);
  await vi.advanceTimersByTimeAsync(1);
  expect(listing.reads.length).toBe(recoveredRead + 1);
  expect(failed).toBe(true);
  expect(run.stage()?.phase).toBe("creating");
});

it("remembers registration during a slow read without racing two row requests", async () => {
  let registered = false;
  const listing = await offlineListing(() => registered);
  const first = Promise.withResolvers<SandboxListFetchResult>();
  const list = vi.fn(awake).mockReturnValueOnce(first.promise);
  const run = start(listing, {
    surfaceKey: composerSurfaceKey("registration-during-read"),
    target: PERSONAL_NEW,
    userId: null,
    list,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(list).toHaveBeenCalledOnce();
  registered = true;
  await listing.directory.refresh();
  expect(list).toHaveBeenCalledOnce();
  first.resolve(listOf(row({ state: "creating" })));
  await vi.advanceTimersByTimeAsync(0);
  expect(run.stage()?.phase).toBe("handoff");
});

const applying = listOf(row({ state: "awake", guestConfigured: null }));

it("checks the row again when setup reports ready and waits if the row disagrees", async () => {
  const listing = await offlineListing(() => true);
  const list = vi.fn(() => Promise.resolve(applying));
  const readSettings = vi.fn(() => Promise.resolve(LEGACY_READY_SETTINGS));
  const run = start(listing, {
    surfaceKey: composerSurfaceKey("setup-read-event"),
    target: PERSONAL_NEW,
    userId: null,
    list,
    readSettings,
  });

  await vi.advanceTimersByTimeAsync(1_100);
  list.mockClear();
  setup.recordSetupRead([readyRow], setup.nextListRead());
  await vi.advanceTimersByTimeAsync(0);

  expect(list).toHaveBeenCalledOnce();
  expect(readSettings).not.toHaveBeenCalled();
  expect(run.stage()?.phase).toBe("creating");
});

it("rechecks setup when the mounted host settings query receives a successful answer", async () => {
  const listing = await offlineListing(() => true);
  const readSettings = vi
    .fn<StagedSandboxRunDeps["readSettings"]>()
    .mockResolvedValue(null);
  const run = start(listing, {
    surfaceKey: composerSurfaceKey("environment-status-event"),
    target: PERSONAL_NEW,
    userId: null,
    list: awake,
    readSettings,
  });
  const key = hostQueryKeys.method<HostRpcRegistry, "environment.status">(
    NEW_HOST_ID,
    "environment.status",
    {},
  );
  const observer = new QueryObserver(run.queryClient, {
    queryKey: [...key, "current-episode"],
    queryFn: () => Promise.resolve(LEGACY_READY_SETTINGS),
    enabled: false,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  onTestFinished(unsubscribe);

  await vi.advanceTimersByTimeAsync(1_100);
  expect(run.stage()?.phase).not.toBe("handoff");
  readSettings.mockClear().mockResolvedValue(LEGACY_READY_SETTINGS);
  await observer.refetch();
  await vi.advanceTimersByTimeAsync(0);

  expect(readSettings).toHaveBeenCalledOnce();
  expect(run.stage()?.phase).toBe("handoff");
});

it("does not hand off after cancellation while event-driven settings proof is pending", async () => {
  const listing = await offlineListing(() => true);
  const settings = Promise.withResolvers<"unsupported">();
  const surfaceKey = composerSurfaceKey("cancel-setup-read-event");
  const list = vi.fn(() => Promise.resolve(applying));
  const readSettings = vi.fn(() => settings.promise);
  const run = start(listing, {
    surfaceKey,
    target: PERSONAL_NEW,
    userId: null,
    list,
    readSettings,
  });

  await vi.advanceTimersByTimeAsync(1_100);
  list.mockResolvedValue(READY);
  setup.recordSetupRead([readyRow], setup.nextListRead());
  await vi.advanceTimersByTimeAsync(0);
  expect(readSettings).toHaveBeenCalledOnce();
  expect(run.stage()?.phase).not.toBe("handoff");
  useStagedSandboxStore.getState().cancel(surfaceKey);
  settings.resolve("unsupported");
  await vi.advanceTimersByTimeAsync(0);

  expect(run.stage()).toMatchObject({
    phase: "staged",
    handedOffSandboxId: null,
  });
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

it.each(["missing", "dialable"])(
  "preserves the Awake refresh across an attaching listing that answers %s",
  async (answer) => {
    setup.observeHostRegistration(NEW_HOST_ID, null);
    onTestFinished(() => {
      setup.observeHostRegistration(NEW_HOST_ID, null);
    });
    const held = Promise.withResolvers<RemoteHostDirectoryEntry>();
    const started = Promise.withResolvers<void>();
    const missing = sandboxHostEntry("other-host", null);
    const dialable = sandboxHostEntry(NEW_HOST_ID, null);
    let reads = 0;
    const listing = listingDirectory(() => {
      reads += 1;
      if (reads <= 2) return missing;
      if (reads === 3) {
        started.resolve();
        return held.promise;
      }
      return dialable;
    });
    const { directory } = listing;
    directory.onChange(() =>
      observeSandboxSetup(directory.snapshot(), new Set()),
    );
    await directory.start();
    const hold = waitingSends(directory).hold(directory, {
      userId: "user-1",
      hostId: NEW_HOST_ID,
      current: () => true,
    });
    onTestFinished(hold.release);
    const list = vi
      .fn(awake)
      .mockResolvedValueOnce(
        listOf(row({ state: "creating", phase: "attaching" })),
      );
    const settings = vi.fn(() => Promise.resolve(LEGACY_READY_SETTINGS));
    const run = start(listing, {
      surfaceKey: composerSurfaceKey("discovery-across-awake"),
      target: PERSONAL_NEW,
      userId: null,
      list,
      readSettings: settings,
    });
    await run.paused;
    expect(reads).toBe(2);
    hold.observe("arriving");
    await started.promise;
    await vi.advanceTimersByTimeAsync(PACE_MS);
    expect(run.stage()?.step).toBe("applying");
    expect(settings).not.toHaveBeenCalled();
    expect(reads).toBe(3);
    held.resolve(answer === "missing" ? missing : dialable);
    await run.completed;
    expect(reads).toBe(answer === "missing" ? 4 : 3);
    expect(settings).toHaveBeenCalledOnce();
    expect(run.stage()?.phase).toBe("handoff");
  },
);

it.each(["active", "released", "found"])(
  "rechecks a listing older than attaching only on a live miss (%s)",
  async (mode) => {
    const held = Promise.withResolvers<RemoteHostDirectoryEntry>();
    const missing = sandboxHostEntry("elsewhere", null);
    const target = sandboxHostEntry(NEW_HOST_ID, null);
    let reads = 0;
    const { directory } = listingDirectory(() => {
      reads++;
      if (reads === 2) return held.promise;
      return missing;
    });
    await directory.start();
    const old = directory.refresh();
    const hold = waitingSends(directory).hold(directory, {
      userId: "user-1",
      hostId: NEW_HOST_ID,
      current: () => true,
    });
    onTestFinished(hold.release);
    hold.observe("arriving");
    hold.observe("unknown");
    hold.observe("arriving");
    if (mode === "released") hold.release();
    held.resolve(mode === "found" ? target : missing);
    await old;
    if (mode === "active") await vi.waitFor(() => expect(reads).toBe(3));
    expect(reads).toBe(mode === "active" ? 3 : 2);
  },
);

const creating = listOf(row({ state: "creating", phase: "attaching" }));

async function waitingStart(options: {
  lateInterest?: boolean;
  noPress?: boolean;
  missing?: boolean;
}) {
  const id = crypto.randomUUID();
  const locks = installFakeWebLocks();
  onTestFinished(locks.restore);
  const surfaceKey = await ownedPendingSend(id);
  const offline = offlineSandboxHost(NEW_HOST_ID);
  const online = sandboxHostEntry(NEW_HOST_ID, null);
  const initial = options.missing ? offlineSandboxHost("another") : offline;
  const early = Promise.withResolvers<RemoteHostDirectoryEntry>();
  const entry = vi
    .fn<() => RemoteHostDirectoryEntry | Promise<RemoteHostDirectoryEntry>>()
    .mockReturnValue(offline)
    .mockReturnValueOnce(initial)
    .mockReturnValueOnce(initial)
    .mockReturnValueOnce(early.promise);
  let generation = 1;
  const listing = listingDirectory(entry, () => generation);
  const { directory, elapsed, reads } = listing;
  directory.onChange(() =>
    observeSandboxSetup(directory.snapshot(), new Set()),
  );
  await directory.start();
  const interest = waitingSends(directory).hold(directory, {
    hostId: NEW_HOST_ID,
    userId: "user-1",
    sendId: id,
    current: () => true,
  });
  onTestFinished(interest.release);
  if (!options.lateInterest) interest.observe("eligible");
  const list = vi.fn(() => Promise.resolve(creating));
  const settings = vi.fn(() => Promise.resolve(LEGACY_READY_SETTINGS));
  setSandboxDeliveryClockForTests(elapsed);
  onTestFinished(() => setSandboxDeliveryClockForTests(null));
  if (!options.noPress) beginSandboxCreateTiming(id, -100);
  const run = start(listing, {
    surfaceKey,
    target: PERSONAL_NEW,
    userId: "user-1",
    list,
    readSettings: settings,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(list).toHaveBeenCalledOnce();
  return {
    rotate: () => {
      generation += 1;
    },
    id,
    surfaceKey,
    early,
    entry,
    online,
    offline,
    list,
    settings,
    run,
    directory,
    reads,
    interest,
  };
}

async function waitingRound() {
  const start = await waitingStart({});
  // The first row shares the create timestamp. Only the next one proves freshness.
  await vi.advanceTimersByTimeAsync(2_000);
  expect(start.list).toHaveBeenCalledTimes(2);
  return start;
}

it("spends only two paced reads while the same Send waits offline", async () => {
  const { early, offline, reads, run } = await waitingRound();
  early.resolve(offline);
  await vi.advanceTimersByTimeAsync(8_000);
  expect(run.stage()?.phase).toBe("creating");
  expect(reads.slice(2)).toEqual([2_000, 4_000]);
});

it.each(["push first", "miss first", "configured", "late success"])(
  "preserves the ordinary read across a speculative listing (%s)",
  async (order) => {
    const { early, offline, online, entry, directory, reads, list, run } =
      await waitingRound();
    expect(reads).toHaveLength(3);
    const stale = order === "late success";
    entry.mockReturnValue(stale ? offline : online);
    if (order === "miss first") {
      early.resolve(offline);
      await vi.advanceTimersByTimeAsync(0);
    }
    if (order === "configured") {
      list.mockResolvedValue(READY);
      await vi.advanceTimersByTimeAsync(2_000);
    } else {
      void directory.refresh("registry-directory:ring");
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(reads.length).toBeGreaterThan(3);
    if (!stale)
      expect(directory.findById(NEW_HOST_ID)).toMatchObject({
        transportDialability: "dialable",
      });
    early.resolve(stale ? online : offline);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(directory.findById(NEW_HOST_ID)?.transportDialability).toBe(
      stale ? "not-dialable" : "dialable",
    );
    if (order === "configured") expect(run.stage()?.phase).toBe("handoff");
    else expect(list.mock.calls.length).toBeLessThanOrEqual(3);
  },
);

it.each(["creating", "failed", "slow"])(
  "keeps the original deadline after a %s midpoint",
  async (answer) => {
    const { early, online, list, run, settings } = await waitingRound();
    await vi.advanceTimersByTimeAsync(100);
    early.resolve(online);
    await vi.advanceTimersByTimeAsync(0);
    expect(list).toHaveBeenCalledTimes(3);
    const mid = Promise.withResolvers<SandboxListFetchResult>();
    list.mockReturnValueOnce(mid.promise);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(list).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(answer === "slow" ? 1_500 : 400);
    if (answer === "failed") mid.reject(new Error("unavailable"));
    else mid.resolve(creating);
    await vi.advanceTimersByTimeAsync(answer === "slow" ? 0 : 600);
    expect(list).toHaveBeenCalledTimes(5);
    expect(settings).not.toHaveBeenCalled();
    expect(run.stage()?.phase).toBe("creating");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(list).toHaveBeenCalledTimes(5);
  },
);

it.each(["cancel", "hidden", "sign out", "rotate", "unknown"])(
  "drops a pending early success after %s",
  async (event) => {
    const { early, online, reads, surfaceKey, directory, interest, rotate } =
      await waitingRound();
    expect(reads).toHaveLength(3);
    if (event === "rotate") rotate();
    if (event === "cancel") useStagedSandboxStore.getState().cancel(surfaceKey);
    if (event === "hidden") {
      setDesktopWindowOnScreen(false);
      onTestFinished(() => setDesktopWindowOnScreen(true));
    }
    if (event === "sign out") useAuthStore.getState().setSignedOut();
    if (event === "unknown") interest.observe("unknown");
    early.resolve(online);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(directory.findById(NEW_HOST_ID)?.transportDialability).toBe(
      "not-dialable",
    );
    expect(reads).toHaveLength(3);
  },
);

it.each([
  ["listing first", 400],
  ["initial", 100],
  ["session drops", 400],
  ["interest first", 400],
  ["recommit", 450],
  ["no press", null],
] as const)(
  "records the first usable wait from Send (%s)",
  async (order, expected) => {
    const info = vi.spyOn(appLogger, "info");
    const listeners = new Set<() => void>();
    let ready = order === "session drops";
    if (ready) {
      vi.spyOn(sessions, "hasReadyRemoteSession").mockImplementation(
        () => ready,
      );
      vi.spyOn(sessions, "subscribeRemoteSessionReadiness").mockImplementation(
        (notify) => {
          listeners.add(notify);
          return () => {
            listeners.delete(notify);
          };
        },
      );
    }
    const {
      id,
      early,
      offline,
      online,
      list,
      run,
      interest,
      directory,
      entry,
      rotate,
    } = await waitingStart({
      lateInterest: order === "listing first" || order === "recommit",
      noPress: order === "no press",
      missing: order === "interest first",
    });
    await vi.advanceTimersByTimeAsync(300);
    if (ready) {
      ready = false;
      for (const notify of listeners) notify();
    }
    if (order === "recommit") rotate();
    interest.observe("eligible");
    if (order === "recommit" || order === "interest first") {
      if (order === "recommit") await vi.advanceTimersByTimeAsync(50);
      early.resolve(offline);
      await directory.refresh();
    }
    await vi.advanceTimersByTimeAsync(200);
    list.mockResolvedValue(READY);
    entry.mockReturnValue(online);
    early.resolve(online);
    await directory.refresh();
    await vi.advanceTimersByTimeAsync(2_000);
    const stage = run.stage();
    if (stage?.phase !== "handoff") throw new Error("Expected handoff");
    markSandboxDeliveryReadiness(
      id,
      { settingsReady: true, agentReady: true, modelReady: true },
      { agents: true, providers: true },
      stage,
    );
    finishSandboxDelivery(id, "delivered");
    expect(
      info.mock.calls.findLast(
        ([message]) => message === "[sandbox-delivery]",
      )?.[1],
    ).toMatchObject({
      waitingUsableFromSendMs: expected,
    });
    expect(listeners.size).toBe(0);
  },
);

it.each(["hidden", "lost interest", "ready"])(
  "rechecks admission at the middle of the pause (%s)",
  async (event) => {
    const { early, online, entry, list, run, interest, settings } =
      await waitingRound();
    entry.mockReturnValue(online);
    early.resolve(online);
    await vi.advanceTimersByTimeAsync(500);
    expect(list).toHaveBeenCalledTimes(3);
    if (event === "hidden") {
      setDesktopWindowOnScreen(false);
      onTestFinished(() => setDesktopWindowOnScreen(true));
    } else if (event === "lost interest") interest.release();
    else list.mockResolvedValue(READY);
    await vi.advanceTimersByTimeAsync(500);
    if (event === "ready") {
      expect(settings).toHaveBeenCalledOnce();
      expect(run.stage()?.phase).toBe("handoff");
    } else {
      expect(list).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1000);
      expect(list).toHaveBeenCalledTimes(4);
    }
  },
);

it.each(["busy", "paced", "unknown", "missing", "foreign", "frozen"])(
  "keeps both chances when the first round is %s",
  async (reason) => {
    const { directory, early, offline, reads, interest, list } =
      await waitingStart({ missing: reason === "missing" });
    await vi.advanceTimersByTimeAsync(1_000);
    const other = waitingSends(directory).hold(directory, {
      sendId: "other",
      userId: "user-1",
      hostId: NEW_HOST_ID,
      current: () => true,
    });
    onTestFinished(other.release);
    if (reason === "busy") void directory.refresh();
    if (reason === "paced") refreshDirectoryPaced(directory, Date.now());
    if (reason === "unknown") interest.observe("unknown");
    if (reason === "foreign") {
      interest.observe("blocked");
      other.observe("eligible");
    }
    if (reason === "frozen")
      list.mockResolvedValueOnce(
        listOf(row({ state: "creating", frozen: true })),
      );
    if (reason !== "busy") early.resolve(offline);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads).not.toContain(2_000);
    early.resolve(offline);
    interest.observe("eligible");
    if (reason === "missing") await directory.refresh();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(reads.filter((at) => at > 2_000)).toEqual([4_000, 6_000]);
  },
);

it("keeps an ordinary read in charge if a probe answers before that read", async () => {
  const { early, online, offline, directory, entry, reads, list } =
    await waitingRound();
  expect(reads).toHaveLength(3);
  const push = Promise.withResolvers<RemoteHostDirectoryEntry>();
  entry.mockReturnValueOnce(push.promise);
  const ordinary = directory.refresh("registry-directory:ring");
  early.resolve(online);
  await vi.advanceTimersByTimeAsync(100);
  expect(directory.findById(NEW_HOST_ID)?.transportDialability).toBe(
    "not-dialable",
  );
  expect(list).toHaveBeenCalledTimes(2);
  push.resolve(offline);
  await ordinary;
});

it.each(["starting", "resuming", "applying", "clock correction"] as const)(
  "preserves the next poll time across a midpoint (%s)",
  async (state) => {
    const { early, online, list, run } = await waitingRound();
    early.resolve(online);
    await vi.advanceTimersByTimeAsync(500);
    expect(list).toHaveBeenCalledTimes(3);
    const mid = Promise.withResolvers<SandboxListFetchResult>();
    list.mockReturnValueOnce(mid.promise);
    await vi.advanceTimersByTimeAsync(500);
    expect(list).toHaveBeenCalledTimes(4);
    if (state === "clock correction") {
      vi.setSystemTime(Date.now() - 60_000);
      mid.resolve(creating);
    } else {
      const change =
        state === "applying"
          ? { state: "awake" as const, guestConfigured: null }
          : { state };
      mid.resolve(listOf(row(change)));
    }
    await vi.advanceTimersByTimeAsync(0);
    if (state === "clock correction") vi.setSystemTime(Date.now() + 60_000);
    if (state === "applying") expect(run.stage()?.step).toBe("applying");
    await vi.advanceTimersByTimeAsync(state === "applying" ? 249 : 999);
    expect(list).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(list).toHaveBeenCalledTimes(5);
  },
);
