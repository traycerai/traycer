import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  const clock = new FakeClock(now);
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: serviceFs,
    clock,
    logger: new RecordingLogger(),
  });
  await service.load();
  const store = new UndeliveredSendsStore({
    directory,
    fs,
    clock,
    logger: new RecordingLogger(),
    ledger: service,
  });
  store.load();
  service.registerLegacyFamily("sends", sendsLegacyApplier(store));
  await service.recoverLegacy();
  const changes: (readonly string[])[] = [];
  store.onChange((keys) => changes.push(keys));
  const callAs = (
    windowId: string,
    request: UndeliveredSendsRequest,
  ): UndeliveredSendsResponse => store.call(request, { windowId }).response;
  const started: Launch = {
    service,
    store,
    clock,
    changes,
    call: (request) => callAs("w1", request),
    callAs,
  };
  launches.push(started);
  return started;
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

describe("UndeliveredSendsStore", () => {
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
