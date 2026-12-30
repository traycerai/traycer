import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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
  UNDELIVERED_SEND_TOMBSTONE as UNDELIVERED_TOMBSTONE,
  undeliveredSendRecordKey,
  type UndeliveredSendStoreName,
  type UndeliveredSendWrite,
  type UndeliveredSendsRequest,
  type UndeliveredSendsResponse,
} from "@traycer-clients/shared/undelivered-sends-operations";
import { z } from "zod";
import { createHash } from "node:crypto";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { DraftImageStore } from "../../draft-images/draft-image-store";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateFs,
} from "../desktop-state-service";
import {
  nodeUndeliveredSendsFs,
  UNDELIVERED_SENDS_FILE_NAME,
  UndeliveredSendsStore,
  type UndeliveredSendsFs,
  type WriteAtEnd,
} from "../undelivered-sends-store";
import {
  FakeClock,
  RecordingLogger,
  writeLegacyStage,
} from "./desktop-state-test-support";
import type { LegacyImportAnswer } from "@traycer-clients/shared/legacy-import";
import { sendsLegacyApplier } from "../legacy-appliers";

const SENDS: UndeliveredSendStoreName = "traycer-gui-app:pending-sandbox-sends";
const HANDOFFS: UndeliveredSendStoreName =
  "traycer-gui-app:initial-chat-handoffs";
const STAGES: UndeliveredSendStoreName = "traycer-gui-app:staged-sandbox-sends";

function sendKey(id: string): string {
  return undeliveredSendRecordKey(SENDS, id);
}

function send(id: string, extra: Record<string, unknown>): string {
  return JSON.stringify({
    id,
    userId: "user-a",
    createdAt: 1,
    delivery: null,
    dispatch: null,
    ...extra,
  });
}

/** Node's file calls, each of which a test can make fail. */
class FailingFs implements UndeliveredSendsFs {
  failRead: NodeJS.ErrnoException | null = null;
  failWrites = 0;
  failSyncs = 0;
  syncCalls = 0;
  failUnlinks = false;
  failRenames = false;

  readFile(path: string): string {
    if (this.failRead !== null) throw this.failRead;
    return nodeUndeliveredSendsFs.readFile(path);
  }

  writeFile(path: string, data: string): void {
    if (this.failWrites > 0) {
      this.failWrites -= 1;
      throw ioError("EIO");
    }
    nodeUndeliveredSendsFs.writeFile(path, data);
  }

  writeUnforced(path: string, data: string): void {
    nodeUndeliveredSendsFs.writeUnforced(path, data);
  }

  writeAt(path: string, at: number, data: string, end: WriteAtEnd): void {
    nodeUndeliveredSendsFs.writeAt(path, at, data, end);
  }

  rename(from: string, to: string): void {
    if (this.failRenames) throw ioError("EIO");
    nodeUndeliveredSendsFs.rename(from, to);
  }

  syncDirectory(path: string): void {
    this.syncCalls += 1;
    if (this.failSyncs > 0) {
      this.failSyncs -= 1;
      throw ioError("EIO");
    }
    nodeUndeliveredSendsFs.syncDirectory(path);
  }

  unlink(path: string): void {
    if (this.failUnlinks) throw ioError("EIO");
    nodeUndeliveredSendsFs.unlink(path);
  }

  mkdir(path: string): string | undefined {
    return nodeUndeliveredSendsFs.mkdir(path);
  }

  readdir(path: string): readonly string[] {
    return nodeUndeliveredSendsFs.readdir(path);
  }
}

function ioError(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(code);
  error.code = code;
  return error;
}

interface Launch {
  readonly service: DesktopStateService;
  readonly store: UndeliveredSendsStore;
  readonly clock: FakeClock;
  readonly changes: (readonly string[])[];
  call(request: UndeliveredSendsRequest): UndeliveredSendsResponse;
  callAs(
    windowId: string,
    request: UndeliveredSendsRequest,
  ): UndeliveredSendsResponse;
}

let directory = "";
let fs = new FailingFs();
let serviceFs: DesktopStateFs = nodeDesktopStateFs;
const launches: Launch[] = [];

/** One process start on `directory`: the real service, then the store. */
async function launch(): Promise<Launch> {
  return launchAt(1_000);
}

/** A launch whose clock reads `now`. */
async function launchAt(now: number): Promise<Launch> {
  const started = await openStore(now, directory, fs, serviceFs, null);
  launches.push(started);
  return started;
}

interface LaunchOwner {
  readonly services: Set<DesktopStateService>;
  readonly stores: Set<UndeliveredSendsStore>;
  readonly current: () => void;
}

async function openStore(
  now: number,
  directory: string,
  fs: FailingFs,
  serviceFs: DesktopStateFs,
  owner: LaunchOwner | null,
): Promise<Launch> {
  const clock = new FakeClock(now);
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: serviceFs,
    clock,
    logger: new RecordingLogger(),
  });
  owner?.services.add(service);
  await service.load();
  owner?.current();
  const store = new UndeliveredSendsStore({
    directory,
    fs,
    clock,
    logger: new RecordingLogger(),
    ledger: service,
  });
  owner?.stores.add(store);
  store.load();
  service.registerLegacyFamily("sends", sendsLegacyApplier(store));
  await service.recoverLegacy();
  owner?.current();
  const changes: (readonly string[])[] = [];
  store.onChange((keys) => changes.push(keys));
  const callAs = (
    windowId: string,
    request: UndeliveredSendsRequest,
  ): UndeliveredSendsResponse => store.call(request, { windowId }).response;
  return {
    service,
    store,
    clock,
    changes,
    call: (request) => callAs("w1", request),
    callAs,
  };
}

/** What an earlier build kept in Local Storage, offered to main's legacy import. */
function importSends(
  started: Launch,
  entries: Record<string, string>,
): Promise<LegacyImportAnswer> {
  return started.service.importLegacy({
    family: "sends",
    scan: { kind: "complete", batch: { entries } },
  });
}

function read(started: Launch, key: string): string | null {
  const answer = started.call({ kind: "get", key });
  if (answer.kind !== "value") throw new Error(`answered ${answer.kind}`);
  return answer.value;
}

function revisionOf(started: Launch): number {
  const answer = started.call({ kind: "get", key: SENDS });
  if (answer.kind !== "value") throw new Error(`answered ${answer.kind}`);
  return answer.revision;
}

function put(
  started: Launch,
  key: string,
  value: string,
  expected: string | null,
): UndeliveredSendsResponse {
  return started.call({
    kind: "write",
    clearRevision: revisionOf(started),
    writes: [{ kind: "put", key, value, expected }],
  });
}

/** Later launches' service cannot read import.json until `recover`. */
function unreadableLedger(): { recover(): void } {
  let unreadable = true;
  serviceFs = {
    ...nodeDesktopStateFs,
    readFile: async (path) => {
      if (unreadable && basename(path) === "import.json") throw ioError("EIO");
      return nodeDesktopStateFs.readFile(path);
    },
  };
  return {
    recover: () => {
      unreadable = false;
    },
  };
}

async function heldJournals(): Promise<readonly string[]> {
  return (await readdir(directory)).filter((name) =>
    name.startsWith("undelivered-sends.held-"),
  );
}

async function seedHeldJournal(
  name: string,
  seq: number,
  writes: Readonly<Record<string, string | null>>,
): Promise<void> {
  await writeHeldJournal(directory, name, seq, writes);
}

async function writeHeldJournal(
  directory: string,
  name: string,
  seq: number,
  writes: Readonly<Record<string, string | null>>,
): Promise<void> {
  await writeFile(
    join(directory, name),
    `${JSON.stringify({
      formatVersion: 1,
      generation: 0,
      body: { seq, writes, caps: {} },
    })}\n`,
  );
}

async function seedSendsFile(
  entries: Readonly<Record<string, string>>,
  replayedJournals: readonly string[],
): Promise<void> {
  await writeFile(
    join(directory, UNDELIVERED_SENDS_FILE_NAME),
    `${JSON.stringify({
      formatVersion: 1,
      generation: 0,
      ...(replayedJournals.length === 0 ? {} : { replayedJournals }),
      body: { entries },
    })}\n`,
  );
}

function listed(
  started: Launch,
  name: UndeliveredSendStoreName,
): Readonly<Record<string, string>> {
  const answer = started.call({ kind: "list", name });
  if (answer.kind !== "list") throw new Error(`answered ${answer.kind}`);
  return answer.entries;
}

function listAs(
  started: Launch,
  windowId: string,
  name: UndeliveredSendStoreName,
): void {
  expect(started.callAs(windowId, { kind: "list", name })).toMatchObject({
    kind: "list",
  });
}

/** The outcome of each write `windowId` sends in one batch. */
function writeAs(
  started: Launch,
  windowId: string,
  writes: readonly UndeliveredSendWrite[],
): readonly string[] {
  const answer = started.callAs(windowId, {
    kind: "write",
    clearRevision: revisionOf(started),
    writes: [...writes],
  });
  if (answer.kind !== "written") throw new Error(`answered ${answer.kind}`);
  return answer.outcomes;
}

function putWrite(
  key: string,
  value: string,
  expected: string | null,
): UndeliveredSendWrite {
  return { kind: "put", key, value, expected };
}

/** The tombstones of `name` in the file on disk. */
async function tombstonesOnDisk(
  name: UndeliveredSendStoreName,
): Promise<number> {
  const file: unknown = JSON.parse(
    await readFile(join(directory, UNDELIVERED_SENDS_FILE_NAME), "utf8"),
  );
  const entries = z
    .object({ body: z.object({ entries: z.record(z.string(), z.string()) }) })
    .parse(file).body.entries;
  return Object.entries(entries).filter(
    ([key, value]) =>
      key.startsWith(`${name}:records:`) && value === UNDELIVERED_TOMBSTONE,
  ).length;
}

/** Own an incomplete launch before either service starts reading the directory. */
async function openProofFixture(signal: AbortSignal) {
  const ownedFs = new FailingFs();
  let setupFailed = false;
  const stores = new Set<UndeliveredSendsStore>();
  const services = new Set<DesktopStateService>();
  const pending = new Set<Promise<unknown>>();
  const owner: { directory: string | null; closing: boolean } = {
    directory: null,
    closing: false,
  };
  const track = <T>(work: Promise<T>): Promise<T> => {
    pending.add(work);
    void work.then(
      () => {
        pending.delete(work);
      },
      () => {
        pending.delete(work);
      },
    );
    return work;
  };
  const current = (): void => {
    if (owner.closing) throw new Error("send-store fixture is closing");
    signal.throwIfAborted();
  };
  const bounded = async <T>(work: Promise<T>, label: string): Promise<T> => {
    if (signal.aborted) throw new Error(`${label}: interrupted`);
    let timer: NodeJS.Timeout | null = null;
    let abort: (() => void) | null = null;
    const stop = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label}: incomplete`)),
        3_000,
      );
      abort = () => reject(new Error(`${label}: interrupted`));
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([work, stop]);
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (abort !== null) signal.removeEventListener("abort", abort);
    }
  };
  onTestFinished(async () => {
    owner.closing = true;
    const failures: unknown[] = [];
    for (const store of stores) {
      try {
        store.dispose();
      } catch (error) {
        failures.push(error);
      }
    }
    // Do not queue another operation behind a setup that may still be running.
    if (pending.size !== 0) {
      failures.push(new Error("send-store setup or operation remains active"));
    } else {
      // Both services use the same directory; never overlap their flushes.
      for (const service of services) {
        if (pending.size !== 0 || signal.aborted) {
          failures.push(
            new Error("send-store service drain skipped while work remains"),
          );
          break;
        }
        try {
          await bounded(track(service.flush()), "send-store service drain");
          if (service.unsavedStores().length !== 0)
            failures.push(new Error("send-store service has unsaved stores"));
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (signal.aborted || setupFailed || pending.size !== 0)
      failures.push(new Error("send-store teardown interrupted or incomplete"));
    if (failures.length !== 0 || owner.directory === null)
      throw new AggregateError(
        failures,
        "send-store fixture incomplete; directory retained",
      );
    try {
      await bounded(
        track(rm(owner.directory, { recursive: true, force: true })),
        "send-store removal",
      );
    } catch (error) {
      throw new AggregateError(
        [error],
        "send-store directory removal incomplete",
      );
    }
  });

  const directory = await track(
    mkdtemp(join(tmpdir(), "traycer-send-store-")).then((value) => {
      owner.directory = value;
      return value;
    }),
  );
  current();
  const launch = async (): Promise<Launch> => {
    current();
    try {
      const started = await track(
        openStore(1_000, directory, ownedFs, nodeDesktopStateFs, {
          services,
          stores,
          current,
        }),
      );
      current();
      return started;
    } catch (error) {
      setupFailed = true;
      throw error;
    }
  };
  return { launch, fs: ownedFs, directory, track, current };
}

describe("UndeliveredSendsStore record proofs", () => {
  it("proves only the exact dispatch and stage after the current file is synced", async ({
    signal,
  }) => {
    const { launch, fs } = await openProofFixture(signal);
    const first = await launch();
    const pendingKey = sendKey("durable-claim");
    const stageKey = undeliveredSendRecordKey(
      STAGES,
      "pending-send:durable-claim",
    );
    const stage = JSON.stringify({ phase: "handoff" });
    const original = send("durable-claim", { epicConfirmed: true });
    const claim = send("durable-claim", {
      epicConfirmed: true,
      dispatch: { id: "fixed-request" },
    });
    expect(put(first, stageKey, stage, null).kind).toBe("written");
    expect(put(first, pendingKey, original, null).kind).toBe("written");
    const revision = revisionOf(first);
    let renameCount = 0;
    const rename = vi.spyOn(fs, "rename").mockImplementation((from, to) => {
      renameCount += 1;
      if (renameCount === 2) throw ioError("EIO");
      nodeUndeliveredSendsFs.rename(from, to);
    });
    fs.failSyncs = 1;
    try {
      expect(put(first, pendingKey, claim, original).kind).toBe("undecided");
    } finally {
      rename.mockRestore();
    }
    expect(first.store.matchesServedRecord(pendingKey, claim, revision)).toBe(
      true,
    );
    fs.failSyncs = 1;
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        stage,
        revision,
      ),
    ).toBe(false);
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        `${stage} `,
        revision,
      ),
    ).toBe(false);
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        stage,
        revision + 1,
      ),
    ).toBe(false);
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        stage,
        revision,
      ),
    ).toBe(true);
    first.store.dispose();
    const reopened = await launch();
    expect(read(reopened, pendingKey)).toBe(claim);
    expect(read(reopened, stageKey)).toBe(stage);
  });

  it("proves a dispatch beside an unparsable held journal that replay keeps", async ({
    signal,
  }) => {
    const { launch, directory } = await openProofFixture(signal);
    const first = await launch();
    const pendingKey = sendKey("kept-journal");
    const stageKey = undeliveredSendRecordKey(
      STAGES,
      "pending-send:kept-journal",
    );
    const stage = JSON.stringify({ phase: "handoff" });
    const claim = send("kept-journal", {
      epicConfirmed: true,
      dispatch: { id: "fixed-request" },
    });
    expect(put(first, stageKey, stage, null).kind).toBe("written");
    expect(put(first, pendingKey, claim, null).kind).toBe("written");
    await writeFile(
      join(directory, "undelivered-sends.held-kept.json"),
      "not a journal",
    );
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        stage,
        revisionOf(first),
      ),
    ).toBe(true);
  });

  it("refuses the sampled proof if a stage changes during directory sync", async ({
    signal,
  }) => {
    const { launch, fs } = await openProofFixture(signal);
    const first = await launch();
    const pendingKey = sendKey("changed-claim");
    const stageKey = undeliveredSendRecordKey(
      STAGES,
      "pending-send:changed-claim",
    );
    const stage = JSON.stringify({ phase: "handoff" });
    const nextStage = JSON.stringify({ phase: "handoff", changed: true });
    const claim = send("changed-claim", {
      epicConfirmed: true,
      dispatch: { id: "fixed-request" },
    });
    expect(put(first, stageKey, stage, null).kind).toBe("written");
    expect(put(first, pendingKey, claim, null).kind).toBe("written");
    const revision = revisionOf(first);
    const responses: UndeliveredSendsResponse[] = [];
    let changed = false;
    const sync = vi.spyOn(fs, "syncDirectory").mockImplementation((path) => {
      nodeUndeliveredSendsFs.syncDirectory(path);
      if (!changed) {
        changed = true;
        responses.push(put(first, stageKey, nextStage, stage));
      }
    });
    try {
      expect(
        first.store.provePendingDispatchDurable(
          pendingKey,
          claim,
          stageKey,
          stage,
          revision,
        ),
      ).toBe(false);
    } finally {
      sync.mockRestore();
    }
    expect(responses).toMatchObject([
      { kind: "written", outcomes: ["written"] },
    ]);
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        nextStage,
        revision,
      ),
    ).toBe(true);
  });

  it("does not certify old entries when a failed rollback leaves an unreadable file", async ({
    signal,
  }) => {
    const { launch, fs } = await openProofFixture(signal);
    const first = await launch();
    const pendingKey = sendKey("invalid-proof");
    const stageKey = undeliveredSendRecordKey(
      STAGES,
      "pending-send:invalid-proof",
    );
    const stage = JSON.stringify({ phase: "handoff" });
    const old = send("invalid-proof", {
      epicConfirmed: true,
      dispatch: { id: "fixed-request" },
    });
    const unrelatedKey = sendKey("another-send");
    const unrelated = send("another-send", {});
    expect(put(first, stageKey, stage, null).kind).toBe("written");
    expect(put(first, pendingKey, old, null).kind).toBe("written");
    const revision = revisionOf(first);
    const identity = first.store.dispatchProofIdentity();
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        old,
        stageKey,
        stage,
        revision,
      ),
    ).toBe(true);
    expect(put(first, unrelatedKey, unrelated, null)).toMatchObject({
      kind: "written",
      outcomes: ["written"],
    });
    expect(first.store.dispatchProofIdentity()).toBe(identity);
    let renameCount = 0;
    const rename = vi.spyOn(fs, "rename").mockImplementation((from, to) => {
      renameCount += 1;
      if (renameCount === 2) {
        nodeUndeliveredSendsFs.writeFile(to, "invalid-envelope");
        throw ioError("EIO");
      }
      nodeUndeliveredSendsFs.rename(from, to);
    });
    fs.failSyncs = 1;
    try {
      const updated = send("another-send", { epicConfirmed: true });
      expect(put(first, unrelatedKey, updated, unrelated).kind).toBe(
        "unavailable",
      );
    } finally {
      rename.mockRestore();
    }
    expect(renameCount).toBe(2);
    expect(first.store.dispatchProofIdentity()).not.toBe(identity);
    expect(first.store.matchesServedRecord(pendingKey, old, revision)).toBe(
      true,
    );
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        old,
        stageKey,
        stage,
        revision,
      ),
    ).toBe(false);
  });

  it("holds an exact dispatch proof while a journal or unreadable file remains", async ({
    signal,
  }) => {
    const { launch, fs, directory, track, current } =
      await openProofFixture(signal);
    const first = await launch();
    const pendingKey = sendKey("held-claim");
    const stageKey = undeliveredSendRecordKey(
      STAGES,
      "pending-send:held-claim",
    );
    const stage = JSON.stringify({ phase: "handoff" });
    const claim = send("held-claim", {
      epicConfirmed: true,
      dispatch: { id: "fixed-request" },
    });
    expect(put(first, stageKey, stage, null).kind).toBe("written");
    expect(put(first, pendingKey, claim, null).kind).toBe("written");
    const revision = revisionOf(first);
    const journal = "undelivered-sends.held-0000000000000001-proof.json";
    await track(writeHeldJournal(directory, journal, 1, {}));
    current();
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        stage,
        revision,
      ),
    ).toBe(false);
    await track(rm(join(directory, journal)));
    current();
    await track(
      writeFile(
        join(directory, "undelivered-sends.recovery-another-account.json"),
        "archived",
      ),
    );
    current();
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        stage,
        revision,
      ),
    ).toBe(true);
    await track(writeFile(join(directory, journal + ".tmp"), "unfinished"));
    current();
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        stage,
        revision,
      ),
    ).toBe(true);
    fs.failRead = ioError("EIO");
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        stage,
        revision,
      ),
    ).toBe(false);
    fs.failRead = null;
    expect(
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        stage,
        revision,
      ),
    ).toBe(true);
  });

  it("only matches served exact bytes without retrying an unreadable store", async ({
    signal,
  }) => {
    const { launch, fs } = await openProofFixture(signal);
    const first = await launch();
    const key = sendKey("source-proof");
    const value = send("source-proof", {});
    expect(put(first, key, value, null).kind).toBe("written");
    const revision = revisionOf(first);
    expect(first.store.matchesServedRecord(key, value, revision)).toBe(true);
    expect(first.store.matchesServedRecord(key, `${value} `, revision)).toBe(
      false,
    );
    expect(first.store.matchesServedRecord(key, value, revision + 1)).toBe(
      false,
    );
    first.store.dispose();

    fs.failRead = ioError("EIO");
    let held: Launch;
    try {
      held = await launch();
    } finally {
      fs.failRead = null;
    }
    const reads = vi.spyOn(fs, "readFile");
    try {
      expect(held.store.matchesServedRecord(key, value, revision)).toBe(false);
      expect(reads).not.toHaveBeenCalled();
      expect(held.call({ kind: "get", key })).toMatchObject({
        kind: "value",
        value,
      });
      expect(held.store.matchesServedRecord(key, value, revision)).toBe(true);
    } finally {
      reads.mockRestore();
    }
  });
});

describe("UndeliveredSendsStore", () => {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "traycer-undelivered-sends-"));
    fs = new FailingFs();
    serviceFs = nodeDesktopStateFs;
    launches.length = 0;
  });

  afterEach(async () => {
    for (const started of launches) {
      started.store.dispose();
      // A ledger write a call queued must land before the folder goes.
      await started.service.flush();
    }
    await rm(directory, { recursive: true, force: true });
  });

  it("serves the in-flight and settled landing Create to a reloaded driver without retrying a lost reply", async () => {
    const process = await launch();
    const { store } = process;
    const source = {
      draftId: "draft",
      windowId: "w1",
      clearRevision: revisionOf(process),
      ownershipEpoch: 1,
    };
    const initial = send("s1", { landingSource: source, epicConfirmed: false });
    put(process, sendKey("s1"), initial, null);
    const create = {
      os: "linux" as const,
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: null,
      displayName: "new",
      idleMinutes: null,
      burst: false,
      createdByHostId: null,
      createdByAgentId: null,
      environmentId: null,
      destroyAfterRestingMinutes: 10080,
      createdByTaskId: null,
      clientRequestId: "s1",
    };
    const answer = Promise.withResolvers<{
      kind: "network-error";
      detail: string;
    }>();
    const issue = vi.fn(() => answer.promise);
    const original = store.landingSandboxCreate("user-a", create, issue);
    put(
      process,
      sendKey("s1"),
      send("s1", { landingSource: source, epicConfirmed: true }),
      initial,
    );
    const replay = store.landingSandboxCreate("user-a", { ...create }, issue);
    answer.resolve({ kind: "network-error", detail: "lost" });
    expect(await replay).toEqual(await original);
    expect(await store.landingSandboxCreate("user-a", create, issue)).toEqual(
      await original,
    );
    expect(
      await store.landingSandboxCreate("user-a", { ...create, cpus: 4 }, issue),
    ).not.toEqual(await original);
    expect(issue).toHaveBeenCalledTimes(1);
    await store.landingSandboxCreate(
      "user-a",
      { ...create, clientRequestId: "start-once" },
      issue,
    );
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it("admits one landing send per account and draft across windows and reload", async () => {
    const first = await launch();
    const source = {
      draftId: "draft",
      windowId: "w1",
      clearRevision: revisionOf(first),
      ownershipEpoch: 1,
    };
    const initial = send("s1", { landingSource: source, epicConfirmed: false });
    put(first, sendKey("s1"), initial, null);
    const other = send("s2", {
      landingSource: { ...source, windowId: "w2" },
      epicConfirmed: false,
    });
    const submit = (process: Launch) =>
      process.callAs("w2", {
        kind: "write",
        clearRevision: revisionOf(process),
        writes: [
          { kind: "put", key: sendKey("s2"), value: other, expected: null },
        ],
      });
    expect(submit(first)).toMatchObject({ outcomes: ["conflict"] });
    const reopened = await launch();
    expect(submit(reopened)).toMatchObject({ outcomes: ["conflict"] });
    expect(read(reopened, sendKey("s2"))).toBeNull();
    expect(
      put(
        reopened,
        sendKey("other"),
        send("other", {
          userId: "b",
          landingSource: source,
          epicConfirmed: false,
        }),
        null,
      ),
    ).toMatchObject({ outcomes: ["written"] });
    put(reopened, sendKey("s1"), UNDELIVERED_TOMBSTONE, initial);
    expect(submit(reopened)).toMatchObject({ outcomes: ["written"] });
  });

  it("keeps an answered write across a relaunch", async () => {
    const first = await launch();
    const claimed = send("s1", { dispatch: { input: { chatId: "c" } } });
    expect(put(first, sendKey("s1"), claimed, null)).toMatchObject({
      kind: "written",
      outcomes: ["written"],
    });

    const second = await launch();
    expect(read(second, sendKey("s1"))).toBe(claimed);
  });

  it("archives a valid previous journal with another account's handoff during retirement", async () => {
    const first = await launch();
    const previousName =
      "undelivered-sends.held-0000000000000001-seeded.json.prev";
    const otherKey = undeliveredSendRecordKey(
      HANDOFFS,
      "account-b\u001fpending",
    );
    const otherHandoff = JSON.stringify({
      userId: "account-b",
      status: "pending",
    });
    const deliveredKey = sendKey("delivered");
    const delivered = send("delivered", {
      userId: "account-a",
      delivery: { chatId: "chat-a" },
    });
    await seedHeldJournal(previousName, 1, {
      [otherKey]: otherHandoff,
      [deliveredKey]: delivered,
    });
    const fence = first.service.clearFence();
    if (fence === null) throw new Error("missing clear fence");

    first.store.retireAccount(credentialAccountHash("account-a"), fence);

    const files = await readdir(directory);
    expect(files).not.toContain(previousName);
    const recoveryName = files.find((name) =>
      name.startsWith("undelivered-sends.recovery-"),
    );
    if (recoveryName === undefined) throw new Error("missing recovery file");
    const recovered = JSON.parse(
      await readFile(join(directory, recoveryName), "utf8"),
    );
    expect(recovered).toMatchObject({
      body: { entries: { [otherKey]: otherHandoff } },
    });
    expect(recovered.body.entries).not.toHaveProperty(deliveredKey);
  });

  it("expires a given-up handoff after a day without another write or sign-out", async () => {
    const first = await launch();
    const failedKey = undeliveredSendRecordKey(
      HANDOFFS,
      "account-a\u001ffailed",
    );
    const pendingKey = undeliveredSendRecordKey(
      HANDOFFS,
      "account-a\u001fpending",
    );
    const value = {
      userId: "account-a",
      updatedAt: first.clock.now(),
      content: "failed text",
    };
    expect(
      put(
        first,
        pendingKey,
        JSON.stringify({
          ...value,
          status: "pending",
          content: "pending text",
        }),
        null,
      ).kind,
    ).toBe("written");
    expect(
      put(
        first,
        failedKey,
        JSON.stringify({ ...value, status: "failed" }),
        null,
      ).kind,
    ).toBe("written");
    first.clock.advance(24 * 60 * 60 * 1_000 - 1);
    expect(read(first, failedKey)).not.toBeNull();
    first.clock.advance(1);
    const reopened = await launch();
    expect(read(reopened, failedKey)).toBeNull();
    expect(read(reopened, pendingKey)).toContain("pending text");
  });

  it("refuses a write from a stale copy and keeps the newer record on disk", async () => {
    const first = await launch();
    const original = send("s1", {});
    put(first, sendKey("s1"), original, null);
    const claimed = send("s1", { dispatch: { input: { chatId: "c" } } });
    put(first, sendKey("s1"), claimed, original);

    // A second window still holding `original` asks to stop the send.
    const stopped = send("s1", { stopRequested: true });
    expect(put(first, sendKey("s1"), stopped, original)).toMatchObject({
      kind: "written",
      outcomes: ["conflict"],
    });

    const second = await launch();
    expect(read(second, sendKey("s1"))).toBe(claimed);
  });

  it("leaves a header-only legacy scan undecided and merges later records around real edits", async () => {
    const first = await launch();
    const header = JSON.stringify({
      state: { sends: {} },
      version: 1,
      recordStorage: true,
    });
    const edited = send("edited", { text: "new text" });
    const legacy = send("original", { text: "old text" });
    expect(await importSends(first, { [SENDS]: header })).toMatchObject({
      kind: "kept",
    });
    expect(put(first, SENDS, header, null)).toMatchObject({ kind: "written" });
    expect(put(first, sendKey("edited"), edited, null)).toMatchObject({
      kind: "written",
    });
    expect(
      await importSends(first, {
        [SENDS]: header,
        [sendKey("edited")]: send("edited", { text: "superseded" }),
        [sendKey("original")]: legacy,
      }),
    ).toEqual({ kind: "done" });
    expect(read(first, sendKey("edited"))).toBe(edited);
    expect(read(first, sendKey("original"))).toBe(legacy);
  });

  it("takes the legacy sends in once, whichever window asks first", async () => {
    const first = await launch();
    const imported = send("s1", {});
    expect(await importSends(first, { [sendKey("s1")]: imported })).toEqual({
      kind: "done",
    });
    expect(
      await importSends(first, {
        [sendKey("s1")]: send("s1", { ended: true }),
      }),
    ).toEqual({ kind: "done" });

    const second = await launch();
    expect(
      await importSends(second, { [sendKey("s2")]: send("s2", {}) }),
    ).toEqual({ kind: "done" });
    expect(read(second, sendKey("s1"))).toBe(imported);
    expect(read(second, sendKey("s2"))).toBeNull();
  });

  it("keeps the legacy sends' stage until their receipt is proven, though its rename stays live after its sync and rollback failed", async () => {
    const first = await launch();
    const imported = send("s1", {});
    // The rename lands; its sync fails, the rollback's unlink fails, and so
    // does the next sync.
    fs.failSyncs = 2;
    fs.failUnlinks = true;
    expect(await importSends(first, { [sendKey("s1")]: imported })).toEqual({
      kind: "unsettled",
    });
    expect(await readdir(directory)).toContain("legacy-sends.staged.json");
    // Nothing unproven is served or heard.
    expect(read(first, sendKey("s1"))).toBeNull();
    expect(first.changes).toEqual([]);

    // The first retry's sync fails too; a later one is proven.
    fs.failUnlinks = false;
    for (let step = 0; step < 3; step += 1) {
      first.clock.advance(60_000);
      await first.service.flush();
    }
    expect(await readdir(directory)).not.toContain("legacy-sends.staged.json");
    expect(read(first, sendKey("s1"))).toBe(imported);
    expect(first.changes).toEqual([[sendKey("s1")]]);
    expect(
      await first.service.importLegacy({
        family: "sends",
        scan: { kind: "status" },
      }),
    ).toEqual({ kind: "done" });
  });

  it("serves no legacy sends receipt a relaunch reads until it is proven, while the folder sync still fails", async () => {
    const first = await launch();
    const imported = send("s1", {});
    // The rename lands; its sync fails, and so does the rollback's unlink.
    fs.failSyncs = 1;
    fs.failUnlinks = true;
    expect(await importSends(first, { [sendKey("s1")]: imported })).toEqual({
      kind: "unsettled",
    });

    // Main stops, and the next launch's folder sync still fails.
    fs.failUnlinks = false;
    fs.failSyncs = Number.MAX_SAFE_INTEGER;
    const second = await launch();
    expect(second.call({ kind: "get", key: sendKey("s1") })).toMatchObject({
      kind: "unavailable",
    });
    expect(second.call({ kind: "list", name: SENDS })).toMatchObject({
      kind: "unavailable",
    });
    expect(
      second.call({
        kind: "write",
        clearRevision: 0,
        writes: [
          putWrite(sendKey("s1"), send("s1", { ended: true }), imported),
        ],
      }),
    ).toMatchObject({ kind: "unavailable" });

    fs.failSyncs = 0;
    for (let step = 0; step < 3; step += 1) {
      second.clock.advance(60_000);
      await second.service.flush();
    }
    expect(read(second, sendKey("s1"))).toBe(imported);
    expect(await readdir(directory)).not.toContain("legacy-sends.staged.json");
  });

  it("takes in none of a store's legacy sends once a window removed the store whole before the import, even with nothing in it", async () => {
    const first = await launch();
    expect(
      first.call({
        kind: "write",
        clearRevision: revisionOf(first),
        writes: [{ kind: "remove-store", name: SENDS }],
      }),
    ).toMatchObject({ kind: "written" });

    const second = await launch();
    expect(
      await importSends(second, { [sendKey("s1")]: send("s1", {}) }),
    ).toEqual({ kind: "done" });
    expect(read(second, sendKey("s1"))).toBeNull();
  });

  it("keeps the import in the ledger, so a lost file imports nothing again", async () => {
    const first = await launch();
    await importSends(first, { [sendKey("s1")]: send("s1", {}) });
    await rm(join(directory, UNDELIVERED_SENDS_FILE_NAME));

    const second = await launch();
    expect(
      await importSends(second, { [sendKey("s2")]: send("s2", {}) }),
    ).toEqual({ kind: "done" });
    expect(read(second, sendKey("s2"))).toBeNull();
  });

  it("keeps a send delivered after the import gone when main stopped before the stage was removed", async () => {
    const first = await launch();
    const legacy = send("s1", {});
    const entries = { [sendKey("s1")]: legacy };
    await importSends(first, entries);
    // Delivered: its record goes.
    expect(read(first, sendKey("s1"))).toBe(legacy);
    expect(
      first.call({
        kind: "write",
        clearRevision: revisionOf(first),
        writes: [
          {
            kind: "put",
            key: sendKey("s1"),
            value: UNDELIVERED_TOMBSTONE,
            expected: legacy,
          },
        ],
      }),
    ).toMatchObject({ kind: "written" });
    // Main stopped after the destination's write and before the stage's
    // removal was proven: the stage is still there, its mark on disk.
    const ledger = JSON.parse(
      await readFile(join(directory, "import.json"), "utf8"),
    );
    await writeLegacyStage(
      directory,
      "sends",
      ledger.legacyMarks.sends.generation,
      { entries },
    );

    const second = await launch();
    expect(read(second, sendKey("s1"))).toBe(UNDELIVERED_TOMBSTONE);
    expect(await readdir(directory)).not.toContain("legacy-sends.staged.json");
  });

  it("ignores only held journals that Clear still owes after an unlink failure", async () => {
    const journal = "undelivered-sends.held-0000000000000001-clear.json";
    let failUnlink = true;
    serviceFs = {
      ...nodeDesktopStateFs,
      unlink: async (path) => {
        if (failUnlink && basename(path) === journal) throw ioError("EIO");
        await nodeDesktopStateFs.unlink(path);
      },
    };
    const first = await launch();
    const pendingKey = sendKey("clear-proof");
    const stageKey = undeliveredSendRecordKey(
      STAGES,
      "pending-send:clear-proof",
    );
    const stage = JSON.stringify({ phase: "handoff" });
    const claim = send("clear-proof", {
      epicConfirmed: true,
      dispatch: { id: "fixed-request" },
    });
    const save = () => {
      expect(put(first, stageKey, stage, null).kind).toBe("written");
      expect(put(first, pendingKey, claim, null).kind).toBe("written");
    };
    const prove = () =>
      first.store.provePendingDispatchDurable(
        pendingKey,
        claim,
        stageKey,
        stage,
        revisionOf(first),
      );

    try {
      save();
      expect(prove()).toBe(true);
      await seedHeldJournal(journal, 1, { [pendingKey]: null });
      expect(first.service.clearOwes(journal)).toBe(false);
      expect(prove()).toBe(false);

      await first.service.clear({ requestId: "clear-held-journal" });
      save();
      expect(first.service.clearOwes(journal)).toBe(true);
      expect(await heldJournals()).toContain(journal);
      expect(prove()).toBe(true);

      const other = "undelivered-sends.held-0000000000000002-other.json";
      await seedHeldJournal(other, 2, { [stageKey]: null });
      expect(first.service.clearOwes(other)).toBe(false);
      expect(prove()).toBe(false);
    } finally {
      failUnlink = false;
    }
  });

  it("empties on an accepted clear and fences a write begun before it", async () => {
    const first = await launch();
    const before = revisionOf(first);
    put(first, sendKey("s1"), send("s1", {}), null);

    await first.service.clear({ requestId: "clear-1" });

    expect(read(first, sendKey("s1"))).toBeNull();
    expect(first.changes.at(-1)).toContain(SENDS);
    expect(
      first.call({
        kind: "write",
        clearRevision: before,
        writes: [
          {
            kind: "put",
            key: sendKey("s0"),
            value: send("s0", {}),
            expected: null,
          },
        ],
      }),
    ).toMatchObject({ kind: "fenced" });
    // A send made after the clear is kept, and the clear's cleanup keeps the file.
    put(first, sendKey("s2"), send("s2", {}), null);

    const second = await launch();
    expect(read(second, sendKey("s1"))).toBeNull();
    expect(read(second, sendKey("s0"))).toBeNull();
    expect(read(second, sendKey("s2"))).not.toBeNull();
    // The clear retired the legacy sends: nothing more is imported.
    expect(
      await importSends(second, { [sendKey("s3")]: send("s3", {}) }),
    ).toEqual({ kind: "done" });
    expect(read(second, sendKey("s3"))).toBeNull();
  });

  it("imports nothing after an accepted clear whose rewrite failed before main stopped", async () => {
    const first = await launch();
    first.store.dispose();
    // Nothing was imported yet; main stops after the clear's commit, before
    // anything else reaches the ledger.
    const crashing = new UndeliveredSendsStore({
      directory,
      fs,
      clock: first.clock,
      logger: new RecordingLogger(),
      ledger: {
        clearFence: () => first.service.clearFence(),
        clearAwaitingProof: () => first.service.clearAwaitingProof(),
        clearOwes: (name) => first.service.clearOwes(name),
        onChange: (listener) => first.service.onChange(listener),
        legacyFamilyPending: (family) =>
          first.service.legacyFamilyPending(family),
      },
    });
    crashing.load();
    fs.failWrites = 1;
    await first.service.clear({ requestId: "clear-1" });
    crashing.dispose();

    const second = await launch();
    expect(
      await importSends(second, {
        [sendKey("s1")]: send("s1", { text: "from before" }),
      }),
    ).toEqual({ kind: "done" });
    expect(read(second, sendKey("s1"))).toBeNull();
  });

  it("reads a file from before an accepted clear as cleared", async () => {
    const first = await launch();
    put(first, sendKey("s1"), send("s1", {}), null);
    const stale = await readFile(join(directory, UNDELIVERED_SENDS_FILE_NAME));
    // The clear's own rewrite fails, so only the generation fences the file.
    fs.failWrites = 1;
    await first.service.clear({ requestId: "clear-1" });
    await writeFile(join(directory, UNDELIVERED_SENDS_FILE_NAME), stale);

    const second = await launch();
    expect(read(second, sendKey("s1"))).toBeNull();
  });

  it("keeps a send written after the clear's rewrite failed, and still drops the cleared ones", async () => {
    const first = await launch();
    put(first, sendKey("s1"), send("s1", {}), null);
    fs.failWrites = 1;
    await first.service.clear({ requestId: "clear-1" });
    expect(fs.failWrites).toBe(0);

    put(first, sendKey("s2"), send("s2", {}), null);

    const second = await launch();
    expect(read(second, sendKey("s1"))).toBeNull();
    expect(read(second, sendKey("s2"))).toBe(send("s2", {}));
  });

  it("retries a failed clear rewrite until the cleared sends leave the disk", async () => {
    const first = await launch();
    put(first, sendKey("s1"), send("s1", {}), null);
    fs.failWrites = 1;

    await first.service.clear({ requestId: "clear-1" });
    first.clock.advance(1_000);

    const onDisk = await readFile(
      join(directory, UNDELIVERED_SENDS_FILE_NAME),
      "utf8",
    );
    expect(onDisk).not.toContain("s1");
    const second = await launch();
    expect(read(second, sendKey("s1"))).toBeNull();
  });

  it("rewrites a cleared file on relaunch when main stopped before the clear's rewrite", async () => {
    const sendsPath = join(directory, UNDELIVERED_SENDS_FILE_NAME);
    const first = await launch();
    put(first, sendKey("s1"), send("s1", { text: "cleared message" }), null);
    fs.failWrites = 1;
    await first.service.clear({ requestId: "clear-1" });
    await first.service.flush();
    // Main stops before the store's retry runs.
    first.store.dispose();
    expect(await readFile(sendsPath, "utf8")).toContain("cleared message");

    // The relaunch's first rewrite fails too; its retry lands.
    fs.failWrites = 1;
    const second = await launch();
    expect(read(second, sendKey("s1"))).toBeNull();
    expect(await readFile(sendsPath, "utf8")).toContain("cleared message");
    second.clock.advance(1_000);

    expect(await readFile(sendsPath, "utf8")).not.toContain("cleared message");
  });

  it("refuses a write that did not reach disk and keeps the old state", async () => {
    const first = await launch();
    const original = send("s1", {});
    put(first, sendKey("s1"), original, null);
    fs.failWrites = 1;

    expect(
      put(first, sendKey("s1"), send("s1", { ended: true }), original),
    ).toMatchObject({ kind: "unavailable" });
    expect(read(first, sendKey("s1"))).toBe(original);

    const second = await launch();
    expect(read(second, sendKey("s1"))).toBe(original);
  });

  it("rolls back a write whose folder sync failed and says it failed", async () => {
    const first = await launch();
    const original = send("s1", {});
    put(first, sendKey("s1"), original, null);
    fs.failSyncs = 1;

    expect(
      put(first, sendKey("s1"), UNDELIVERED_TOMBSTONE, original),
    ).toMatchObject({ kind: "unavailable" });
    expect(read(first, sendKey("s1"))).toBe(original);

    const second = await launch();
    expect(read(second, sendKey("s1"))).toBe(original);
  });

  it.each([
    { read: "answers the new text", liveReadFails: false },
    { read: "also fails", liveReadFails: true },
  ])(
    "answers undecided, and serves and names the new value, when the rollback fails and the live read $read",
    async ({ liveReadFails }) => {
      const first = await launch();
      const original = send("s1", {});
      put(first, sendKey("s1"), original, null);
      const clearRevision = revisionOf(first);
      fs.failSyncs = 1;
      // The rollback's own write fails, so the new file is what is there.
      const writeFile = fs.writeFile.bind(fs);
      let writes = 0;
      fs.writeFile = (path, data) => {
        writes += 1;
        if (writes === 2) {
          if (liveReadFails) fs.failRead = ioError("EIO");
          throw ioError("EIO");
        }
        writeFile(path, data);
      };

      const answer = first.store.call(
        {
          kind: "write",
          clearRevision,
          writes: [putWrite(sendKey("s1"), UNDELIVERED_TOMBSTONE, original)],
        },
        { windowId: "w1" },
      );
      fs.failRead = null;

      expect(answer.response).toMatchObject({ kind: "undecided" });
      expect(answer.changedKeys).toEqual([sendKey("s1")]);
      expect(read(first, sendKey("s1"))).toBe(UNDELIVERED_TOMBSTONE);
    },
  );

  it("holds an unreadable file, then serves it once a retry reads it", async () => {
    const first = await launch();
    put(first, sendKey("s1"), send("s1", {}), null);

    fs.failRead = ioError("EIO");
    const second = await launch();
    expect(second.call({ kind: "get", key: sendKey("s1") })).toMatchObject({
      kind: "unavailable",
    });
    expect(() => second.store.rootHashes()).toThrow();

    fs.failRead = null;
    second.clock.advance(1_000);
    expect(second.changes.at(-1)).toContain(SENDS);
    expect(read(second, sendKey("s1"))).not.toBeNull();
  });

  it("keeps an image an undelivered send names, and holds collection while the sends are unread", async () => {
    const bytes = new TextEncoder().encode("pasted");
    const hash = createHash("sha256").update(bytes).digest("hex");
    const openImages = async (sends: Launch): Promise<DraftImageStore> => {
      const images = new DraftImageStore({
        directory: join(directory, "draft-images"),
        logger: new RecordingLogger(),
        ledger: sends.service,
        clock: sends.clock,
      });
      // As desktop startup registers it.
      images.registerPersistedImageRootSource(() => sends.store.rootHashes());
      await images.load();
      return images;
    };
    const rootsNothing = () =>
      Promise.resolve({ rooted: new Set<string>(), current: () => true });
    const first = await launch();
    const images = await openImages(first);
    await images.put(hash, bytes, first.service.clearFence()?.revision ?? -1);
    put(
      first,
      sendKey("s1"),
      send("s1", { content: { type: "imageAttachment", attrs: { hash } } }),
      null,
    );

    expect(await images.collect(rootsNothing)).toEqual({
      kind: "collected",
      hashes: [],
    });

    fs.failRead = ioError("EIO");
    const held = await launch();
    expect(await (await openImages(held)).collect(rootsNothing)).toEqual({
      kind: "held",
      reason: "roots unreadable",
    });
    expect((await images.get(hash)).bytes).not.toBeNull();
  });

  it("keeps the newest delivered sends of the live store", async () => {
    const first = await launch();
    for (const [id, createdAt] of [
      ["old", 1],
      ["mid", 2],
      ["new", 3],
    ] as const) {
      put(
        first,
        sendKey(id),
        send(id, { createdAt, delivery: { chatId: id } }),
        null,
      );
    }
    first.call({
      kind: "write",
      clearRevision: revisionOf(first),
      writes: [{ kind: "cap-delivered", name: SENDS, keep: 2 }],
    });

    expect(read(first, sendKey("old"))).toBe(UNDELIVERED_TOMBSTONE);
    expect(read(first, sendKey("mid"))).not.toBe(UNDELIVERED_TOMBSTONE);
    expect(read(first, sendKey("new"))).not.toBe(UNDELIVERED_TOMBSTONE);
    // A later launch keeps the marker so stale progress cannot revive the send.
    const second = await launch();
    expect(read(second, sendKey("old"))).toBe(UNDELIVERED_TOMBSTONE);
  });

  it("writes a stage retry only while its send and stage still hold", async () => {
    const first = await launch();
    const stageKey = undeliveredSendRecordKey(STAGES, "pending-send:s1");
    put(first, sendKey("s1"), send("s1", {}), null);
    put(first, stageKey, JSON.stringify({ clientRequestId: "k1" }), null);
    const retry = (clientRequestId: string): UndeliveredSendsResponse =>
      first.call({
        kind: "write",
        clearRevision: revisionOf(first),
        writes: [
          {
            kind: "put-retry",
            key: undeliveredSendRecordKey(
              STAGES,
              "retry-request:pending-send:s1",
            ),
            value: JSON.stringify({ id: "r", clientRequestId }),
            guard: {
              kind: "stage",
              sendKey: sendKey("s1"),
              stageKey,
              userId: "user-a",
              clientRequestId,
            },
          },
        ],
      });

    expect(retry("k0")).toMatchObject({ outcomes: ["refused"] });
    expect(retry("k1")).toMatchObject({ outcomes: ["written"] });
  });

  describe("per-key delete markers", () => {
    it("keeps a cancellation over late progress after many other deletions", async () => {
      const first = await launch();
      const original = send("cancelled", {});
      writeAs(first, "w1", [putWrite(sendKey("cancelled"), original, null)]);
      listAs(first, "w2", SENDS);
      writeAs(first, "w1", [
        putWrite(sendKey("cancelled"), UNDELIVERED_TOMBSTONE, original),
      ]);

      const otherSends = Array.from({ length: 80 }, (_, index) => {
        const key = sendKey(`other-${index}`);
        const value = send(`other-${index}`, {});
        return { key, value };
      });
      writeAs(
        first,
        "w1",
        otherSends.map(({ key, value }) => putWrite(key, value, null)),
      );
      writeAs(
        first,
        "w1",
        otherSends.map(({ key, value }) =>
          putWrite(key, UNDELIVERED_TOMBSTONE, value),
        ),
      );

      expect(await tombstonesOnDisk(SENDS)).toBe(81);
      expect(
        writeAs(first, "w2", [
          putWrite(
            sendKey("cancelled"),
            send("cancelled", { text: "late" }),
            original,
          ),
        ]),
      ).toEqual(["conflict"]);
      expect(read(first, sendKey("cancelled"))).toBe(UNDELIVERED_TOMBSTONE);

      const reopened = await launch();
      expect(read(reopened, sendKey("cancelled"))).toBe(UNDELIVERED_TOMBSTONE);
    });

    it("lets the removing window replace its tombstone with an expected-null write", async () => {
      const first = await launch();
      const original = send("s1", {});
      writeAs(first, "w1", [putWrite(sendKey("s1"), original, null)]);
      writeAs(first, "w1", [
        putWrite(sendKey("s1"), UNDELIVERED_TOMBSTONE, original),
      ]);

      const replacement = send("s1", { createdAt: 2 });
      expect(
        writeAs(first, "w1", [putWrite(sendKey("s1"), replacement, null)]),
      ).toEqual(["written"]);
      expect(read(first, sendKey("s1"))).toBe(replacement);
    });

    it("keeps a held removal over the file's record through replay", async () => {
      const key = sendKey("s1");
      const original = send("s1", { text: "before" });
      const journal = "undelivered-sends.held-0000000000000002-tombstone.json";
      await seedSendsFile({ [key]: original }, []);
      await seedHeldJournal(journal, 1, { [key]: UNDELIVERED_TOMBSTONE });

      const replayed = await launch();

      expect(read(replayed, key)).toBe(UNDELIVERED_TOMBSTONE);
      expect(await heldJournals()).toEqual([]);
      expect(await tombstonesOnDisk(SENDS)).toBe(1);
      expect(read(await launch(), key)).toBe(UNDELIVERED_TOMBSTONE);
    });
  });

  it("does not replay a journal the file already holds when its removal was lost", async () => {
    const handoff = undeliveredSendRecordKey(HANDOFFS, "same-epic");
    const earlier = JSON.stringify({ chatId: "earlier" });
    const later = JSON.stringify({ chatId: "later" });
    const journal = "undelivered-sends.held-0000000000000003-replayed.json";
    await seedSendsFile({ [handoff]: later }, [journal]);
    await seedHeldJournal(journal, 1, { [handoff]: earlier });

    const reopened = await launch();

    expect(read(reopened, handoff)).toBe(later);
    expect(await heldJournals()).toEqual([]);
  });

  it("removes a leftover previous journal without replaying it", async () => {
    const key = undeliveredSendRecordKey(HANDOFFS, "recovered");
    const current = JSON.stringify({ chatId: "current" });
    const stale = JSON.stringify({ chatId: "stale" });
    const previous =
      "undelivered-sends.held-0000000000000004-recovered.json.prev";
    await seedSendsFile({ [key]: current }, []);
    await seedHeldJournal(previous, 1, { [key]: stale });

    const reopened = await launch();

    expect(read(reopened, key)).toBe(current);
    expect(await readdir(directory)).not.toContain(previous);
  });

  it("retries removing a replayed journal after unlink fails", async () => {
    const key = undeliveredSendRecordKey(HANDOFFS, "unlink-retry");
    const current = JSON.stringify({ chatId: "current" });
    const earlier = JSON.stringify({ chatId: "earlier" });
    const journal = "undelivered-sends.held-0000000000000005-unlink.json";
    await seedSendsFile({ [key]: current }, [journal]);
    await seedHeldJournal(journal, 1, { [key]: earlier });
    fs.failUnlinks = true;

    const reopened = await launch();

    expect(read(reopened, key)).toBe(current);
    expect(await heldJournals()).toContain(journal);
    fs.failUnlinks = false;
    reopened.clock.advance(1_000);
    expect(await heldJournals()).not.toContain(journal);
  });

  it("retries proving removal of a replayed journal after folder sync fails", async () => {
    const key = undeliveredSendRecordKey(HANDOFFS, "proof-retry");
    const current = JSON.stringify({ chatId: "current" });
    const earlier = JSON.stringify({ chatId: "earlier" });
    const journal = "undelivered-sends.held-0000000000000006-proof.json";
    await seedSendsFile({ [key]: current }, [journal]);
    await seedHeldJournal(journal, 1, { [key]: earlier });
    fs.failSyncs = 1;

    const reopened = await launch();

    expect(read(reopened, key)).toBe(current);
    expect(await heldJournals()).toContain(journal);
    expect(fs.syncCalls).toBe(2);
    reopened.clock.advance(1_000);
    expect(await heldJournals()).not.toContain(journal);
    expect(fs.syncCalls).toBe(4);
  });

  it("holds the store when the merged journal file cannot be proven", async () => {
    const key = undeliveredSendRecordKey(HANDOFFS, "unproven-replay");
    const earlier = JSON.stringify({ chatId: "earlier" });
    const journal = "undelivered-sends.held-0000000000000007-unproven.json";
    await seedHeldJournal(journal, 1, { [key]: earlier });
    fs.failSyncs = 1;

    const reopened = await launch();

    const merged = JSON.parse(
      await readFile(join(directory, UNDELIVERED_SENDS_FILE_NAME), "utf8"),
    );
    expect(merged.body.entries[key]).toBe(earlier);
    expect(() => reopened.store.rootHashes()).toThrow(
      "undelivered sends are not readable",
    );
  });

  it("keeps replay unavailable until a later load proves the merged file", async () => {
    const key = undeliveredSendRecordKey(HANDOFFS, "sync-retry");
    const value = JSON.stringify({ chatId: "held journal value" });
    const journal = "undelivered-sends.held-0000000000000008-sync.json";
    await seedHeldJournal(journal, 1, { [key]: value });
    fs.failSyncs = 1;

    const reopened = await launch();
    expect(fs.syncCalls).toBe(1);

    fs.failSyncs = 2;
    expect(reopened.call({ kind: "list", name: HANDOFFS })).toMatchObject({
      kind: "unavailable",
    });
    expect(fs.syncCalls).toBe(3);

    fs.failSyncs = 0;
    expect(listed(reopened, HANDOFFS)).toEqual({ [key]: value });
    expect(await heldJournals()).toEqual([]);
  });

  describe("while import.json cannot be read", () => {
    it("takes no legacy send in while it reads, and takes them once it does", async () => {
      await launch();
      const ledger = unreadableLedger();
      const second = await launch();
      const legacy = send("s1", {});
      expect(await importSends(second, { [sendKey("s1")]: legacy })).toEqual({
        kind: "unsettled",
      });
      expect(second.call({ kind: "list", name: SENDS })).toMatchObject({
        kind: "unavailable",
      });

      ledger.recover();
      await second.service.flush();
      expect(await importSends(second, { [sendKey("s1")]: legacy })).toEqual({
        kind: "done",
      });
      expect(listed(second, SENDS)).toEqual({ [sendKey("s1")]: legacy });
    });
  });
});
