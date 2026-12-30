import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { HostDirectoryService } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import { refreshDirectoryPaced } from "@/lib/host/paced-directory-refresh";
import {
  runStagedSandbox,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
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
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { sandboxHostEntry } from "./sandbox-host-directory-fixture";
import {
  harness,
  LEGACY_READY_SETTINGS,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  SANDBOX_ID,
} from "./staged-sandbox-run-harness";

const ATTACHING = row({
  state: "awake",
  guestConfigured: null,
  phase: "attaching",
});
const READY = row({ state: "awake", guestConfigured: true, phase: "ready" });

const EXISTING: StagedSandboxTarget = {
  kind: "existing",
  hostId: NEW_HOST_ID,
  sandboxId: SANDBOX_ID,
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
};

beforeEach(() => {
  vi.useFakeTimers();
  useStagedSandboxStore.setState({ bySurface: {} });
});

afterEach(() => {
  vi.useRealTimers();
  setup.useSetupAfter.setState(new Map(), true);
});

type ListingRead = (entries: RemoteHostDirectoryEntry[]) => void;

const MISSING: RemoteHostDirectoryEntry[] = [];
const listed = (): RemoteHostDirectoryEntry[] => [
  sandboxHostEntry(NEW_HOST_ID, null),
];

/**
 * A started real directory, so that callers join a read in flight as they do in
 * the app. Each read after the first stays open until the test answers it.
 */
async function heldDirectory() {
  const reads: ListingRead[] = [];
  /** The credential generation each read was issued under. */
  const starts: number[] = [];
  let generation = 0;
  let started = false;
  const directory = new HostDirectoryService({
    runnerHost: createFakeRunnerHost({}),
    remoteFetcher: (era) =>
      new Promise((resolve) => {
        const answer: ListingRead = (entries) =>
          resolve({ kind: "hosts", entries });
        starts.push(era.credentialGeneration);
        reads.push(answer);
        if (!started) answer(MISSING);
      }),
    onRegistryPollTick: null,
    authContextId: null,
    credentialGeneration: () => generation,
    localHostIdSeeder: () => Promise.resolve(null),
  });
  onTestFinished(() => directory.dispose());
  await directory.start();
  started = true;
  return {
    directory,
    starts,
    generation: () => generation,
    /** Same account, new bearer: the app retires the read in flight. */
    rotate: () => {
      generation += 1;
      directory.invalidateInFlightRefresh();
    },
    readCount: () => reads.length,
    held: (): ListingRead => {
      const latest = reads.at(-1);
      if (latest === undefined) throw new Error("No listing read to answer");
      return latest;
    },
    answer: async (entries: RemoteHostDirectoryEntry[]): Promise<void> => {
      const latest = reads.at(-1);
      if (latest === undefined) throw new Error("No listing read to answer");
      latest(entries);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

/**
 * A plain Send's start, unless `options` says otherwise. Its row reads stay
 * open until `showRow` answers the first; later reads repeat the latest row.
 */
async function start(options: {
  readonly surfaceKey?: string;
  readonly target?: StagedSandboxTarget;
  readonly resume?: boolean;
  readonly openTerminal?: boolean;
  readonly draftStart?: boolean;
  readonly userId?: string;
}) {
  const listing = await heldDirectory();
  const base = harness({}, true, 0);
  vi.spyOn(base.auth, "getCredentialGeneration").mockImplementation(
    listing.generation,
  );
  const surfaceKey = options.surfaceKey ?? composerSurfaceKey("first-awake");
  const draftStart = options.draftStart ?? false;
  const openTerminal = options.openTerminal ?? false;

  let current: SandboxSummary | null = null;
  const first = Promise.withResolvers<SandboxFetchResult>();
  const getSandbox = vi
    .spyOn(base.auth, "getSandbox")
    .mockImplementation(() =>
      current === null
        ? first.promise
        : Promise.resolve({ kind: "ok", sandbox: current }),
    );
  const showRow = async (next: SandboxSummary): Promise<void> => {
    const opening = current === null;
    current = next;
    if (opening) first.resolve({ kind: "ok", sandbox: next });
    await vi.advanceTimersByTimeAsync(opening ? 0 : 500);
  };

  useStagedSandboxStore
    .getState()
    .stage(surfaceKey, options.target ?? PERSONAL_NEW);
  useStagedSandboxStore.getState().report(surfaceKey, {
    sendTaken: !draftStart && !openTerminal,
    openTerminal,
    draftStart,
  });
  const unmount = holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount);
  onTestFinished(unmount);
  onTestFinished(() => useStagedSandboxStore.getState().cancel(surfaceKey));

  const readSettings = vi.fn<StagedSandboxRunDeps["readSettings"]>(() =>
    Promise.resolve(LEGACY_READY_SETTINGS),
  );
  void runStagedSandbox(
    surfaceKey,
    false,
    { taskId: null, resume: options.resume ?? false },
    {
      ...base.deps,
      userId: options.userId ?? null,
      directory: listing.directory,
      readSettings,
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(getSandbox).toHaveBeenCalledOnce();

  return {
    listing,
    auth: base.auth,
    surfaceKey,
    unmount,
    showRow,
    readSettings,
    phase: () => readStagedSandbox(surfaceKey)?.phase,
  };
}

it("reads the directory once at the first awake row, leaving the shared pace alone", async () => {
  const run = await start({});
  // The read the Create's answer started is over before the sandbox wakes.
  await run.listing.answer(MISSING);
  const before = run.listing.readCount();

  await run.showRow(ATTACHING);
  expect(run.listing.readCount()).toBe(before + 1);

  await run.listing.answer(MISSING);
  await run.showRow(ATTACHING);
  expect(run.listing.readCount()).toBe(before + 1);
  // A paced caller is still due: the extra read did not take its turn.
  expect(refreshDirectoryPaced(run.listing.directory, Date.now())).toBe(true);
});

it("reads nothing extra for a sandbox the directory can already dial", async () => {
  const run = await start({});
  await run.listing.answer(listed());
  const before = run.listing.readCount();

  await run.showRow(ATTACHING);

  expect(run.listing.readCount()).toBe(before);
  expect(run.readSettings).not.toHaveBeenCalled();
  expect(run.phase()).toBe("creating");
});

it("waits for a ready row and its own settings answer after the early read lists the host", async () => {
  const run = await start({});
  await run.listing.answer(MISSING);
  await run.showRow(ATTACHING);
  await run.listing.answer(listed());

  expect(run.readSettings).not.toHaveBeenCalled();
  expect(run.phase()).toBe("creating");

  await run.showRow(READY);

  expect(run.readSettings).toHaveBeenCalledOnce();
  expect(run.phase()).toBe("handoff");
});

it("reads again at the ready row when the awake row's read missed", async () => {
  const run = await start({});
  await run.listing.answer(MISSING);
  await run.showRow(ATTACHING);
  await run.listing.answer(MISSING);
  const before = run.listing.readCount();

  await run.showRow(READY);

  expect(run.listing.readCount()).toBe(before + 1);
  expect(run.readSettings).not.toHaveBeenCalled();
});

it("reads exactly once more after the Create answer's read misses a ready row", async () => {
  const run = await start({});
  await run.showRow(ATTACHING);
  await run.showRow(READY);
  const joined = run.listing.readCount();

  await run.listing.answer(MISSING);
  // Short of the next paced read, so only the owed one can have left.
  await vi.advanceTimersByTimeAsync(500);
  expect(run.listing.readCount()).toBe(joined + 1);

  await run.listing.answer(MISSING);
  await vi.advanceTimersByTimeAsync(500);
  expect(run.listing.readCount()).toBe(joined + 1);
  expect(run.readSettings).not.toHaveBeenCalled();
  expect(run.phase()).toBe("creating");
});

it("adds no read when the pending one lists the host after the ready row", async () => {
  const run = await start({});
  await run.showRow(ATTACHING);
  await run.showRow(READY);
  const joined = run.listing.readCount();

  await run.listing.answer(listed());
  await vi.advanceTimersByTimeAsync(500);

  expect(run.listing.readCount()).toBe(joined);
  expect(run.readSettings).toHaveBeenCalledOnce();
  expect(run.phase()).toBe("handoff");
});

it.each([
  { label: "a resumed start", options: { resume: true } },
  { label: "Start now", options: { draftStart: true } },
  { label: "an open terminal", options: { openTerminal: true } },
  {
    label: "a task terminal",
    options: { surfaceKey: tabSurfaceKey("new-terminal", "first-awake") },
  },
  { label: "an existing sandbox", options: { target: EXISTING } },
  {
    label: "a team sandbox",
    options: {
      target: {
        ...PERSONAL_NEW,
        configuration: { kind: "team", teamId: "team-1", teamName: "QA" },
      } satisfies StagedSandboxTarget,
    },
  },
])("adds no awake-row read for $label", async ({ options }) => {
  const run = await start(options);
  await run.listing.answer(MISSING);
  const before = run.listing.readCount();

  await run.showRow(ATTACHING);

  expect(run.listing.readCount()).toBe(before);
});

it.each([
  {
    label: "a frozen sandbox",
    shown: row({ state: "awake", frozen: true, guestConfigured: null }),
  },
  {
    label: "a failed setup",
    shown: row({ state: "awake", guestConfigured: false }),
  },
  {
    label: "another host's row",
    shown: { ...ATTACHING, hostId: "host-other" },
  },
])("adds no awake-row read for $label", async ({ shown }) => {
  const run = await start({});
  await run.listing.answer(MISSING);
  const before = run.listing.readCount();

  await run.showRow(shown);

  expect(run.listing.readCount()).toBe(before);
});

it("adds no read for an awake row that answers after its Send was cancelled", async () => {
  const run = await start({});
  await run.listing.answer(MISSING);
  const before = run.listing.readCount();

  useStagedSandboxStore.getState().cancel(run.surfaceKey);
  await run.showRow(ATTACHING);

  expect(run.listing.readCount()).toBe(before);
});

it("adds no read for an awake row that answers after the account changed", async () => {
  const run = await start({});
  await run.listing.answer(MISSING);
  const before = run.listing.readCount();

  const generation = run.auth.getAccountGeneration();
  vi.spyOn(run.auth, "getAccountGeneration").mockReturnValue(generation + 1);
  await run.showRow(ATTACHING);

  expect(run.listing.readCount()).toBe(before);
});

it("a retired speculative read cannot delay the ready read for the new credential", async () => {
  const run = await start({});
  const { listing } = run;
  await listing.answer(MISSING);
  await run.showRow(ATTACHING);
  expect(listing.directory.isRefreshing()).toBe(true);
  const old = listing.held();
  // Another paced caller joins the speculative read. The 2 s pace is spent.
  expect(refreshDirectoryPaced(listing.directory, Date.now())).toBe(true);
  const boundary = listing.starts.length;
  listing.rotate();
  expect(listing.directory.isRefreshing()).toBe(false);
  try {
    await run.showRow(READY);
    expect(setup.setupFor(NEW_HOST_ID)?.stamp).toBeDefined();
    expect(listing.starts.slice(boundary)).toEqual([1]);
    await listing.answer(listed());
    await vi.advanceTimersByTimeAsync(250);
    expect(run.phase()).toBe("handoff");
  } finally {
    old(MISSING);
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(listing.directory.findById(NEW_HOST_ID)?.hostId).toBe(NEW_HOST_ID);
});

it("a still-owned speculative read stays shared through ready and gets one follow-up on a miss", async () => {
  const run = await start({});
  const { listing } = run;
  await listing.answer(MISSING);
  await run.showRow(ATTACHING);
  expect(listing.directory.isRefreshing()).toBe(true);
  const boundary = listing.starts.length;
  await run.showRow(READY);
  expect(setup.setupFor(NEW_HOST_ID)?.stamp).toBeDefined();
  expect(listing.starts.slice(boundary)).toEqual([]);
  await listing.answer(MISSING);
  await vi.advanceTimersByTimeAsync(250);
  expect(listing.starts.slice(boundary)).toEqual([0]);
  await listing.answer(listed());
  await vi.advanceTimersByTimeAsync(250);
  expect(run.phase()).toBe("handoff");
});

it("sends no unpaced read for a held miss once its composer has unmounted", async () => {
  const run = await start({});
  const { listing } = run;
  await listing.answer(MISSING);
  await run.showRow(ATTACHING);
  await run.showRow(READY);
  expect(listing.directory.isRefreshing()).toBe(true);

  run.unmount();
  // The owner is let go after the commit, in a microtask.
  await vi.advanceTimersByTimeAsync(0);
  expect(readStagedSandbox(run.surfaceKey)?.sendTaken).toBe(false);
  const boundary = listing.starts.length;
  await listing.answer(MISSING);
  await vi.advanceTimersByTimeAsync(250);

  expect(listing.starts.slice(boundary)).toEqual([]);
});

it.each([
  "its Send is cancelled",
  "its account signs out",
  "another stage replaces its own",
  "the sandbox is bound to another host",
])("sends no follow-up for a held read once %s", async (change) => {
  const userId = change === "its account signs out" ? "user-1" : undefined;
  if (userId !== undefined) {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId, userName: "U", email: "u@example.com" },
        { userId, username: "U" },
        [],
      );
    onTestFinished(() => useAuthStore.getState().setSignedOut());
  }
  const run = await start({ userId });
  await run.listing.answer(MISSING);
  await run.showRow(ATTACHING);
  await run.showRow(READY);
  expect(run.listing.directory.isRefreshing()).toBe(true);

  switch (change) {
    case "its Send is cancelled":
      useStagedSandboxStore.getState().cancel(run.surfaceKey);
      break;
    case "its account signs out": {
      const generation = run.auth.getAccountGeneration();
      vi.spyOn(run.auth, "getAccountGeneration").mockReturnValue(
        generation + 1,
      );
      useAuthStore.getState().setSignedOut();
      break;
    }
    case "another stage replaces its own":
      useStagedSandboxStore.getState().stage(run.surfaceKey, PERSONAL_NEW);
      break;
    case "the sandbox is bound to another host":
      await run.showRow({ ...READY, hostId: "host-other" });
      break;
  }
  const before = run.listing.readCount();
  await run.listing.answer(MISSING);
  await vi.advanceTimersByTimeAsync(500);

  expect(run.listing.readCount()).toBe(before);
  expect(run.readSettings).not.toHaveBeenCalled();
});
