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
  UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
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

  link(existing: string, path: string): void {
    nodeUndeliveredSendsFs.link(existing, path);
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
  /** The open windows main counts; `w1` unless a test opens or closes one. */
  readonly windows: string[];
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
  return launchAt(1_000, UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT);
}

/** A launch whose clock reads `now`. */
async function launchAt(
  now: number,
  staleTombstonesKept: number,
): Promise<Launch> {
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
    staleTombstonesKept,
  });
  store.load();
  service.registerLegacyFamily("sends", sendsLegacyApplier(store));
  await service.recoverLegacy();
  const changes: (readonly string[])[] = [];
  store.onChange((keys) => changes.push(keys));
  const windows = ["w1"];
  const callAs = (
    windowId: string,
    request: UndeliveredSendsRequest,
  ): UndeliveredSendsResponse =>
    store.call(request, { windowId, liveWindowIds: windows }).response;
  const started: Launch = {
    service,
    store,
    clock,
    changes,
    windows,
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

  it("scrubs a retired account key that survives on disk only as a tombstone", async () => {
    const first = await launch();
    const key = undeliveredSendRecordKey(HANDOFFS, "account-a\u001fconsumed");
    const handoff = JSON.stringify({ userId: "account-a", status: "pending" });
    expect(put(first, key, handoff, null).kind).toBe("written");
    expect(put(first, key, "null", handoff).kind).toBe("written");

    const reopened = await launch();
    expect(read(reopened, key)).toBeNull();
    const path = join(directory, UNDELIVERED_SENDS_FILE_NAME);
    expect(await readFile(path, "utf8")).toContain(key);
    const stop = reopened.service.onAccountRetirementCleanup(
      (hash, fence, stagedSends) =>
        reopened.store.retireAccount(hash, fence, stagedSends),
    );
    try {
      await reopened.service.retireAccount({
        requestId: "signed-out",
        accountId: "account-a",
        accepted: () => undefined,
      });
      expect(await readFile(path, "utf8")).not.toContain(key);
    } finally {
      stop();
    }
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
    expect(read(second, sendKey("s1"))).toBeNull();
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
        liveClearRevision: () => first.service.liveClearRevision(),
        clearAwaitingProof: () => first.service.clearAwaitingProof(),
        clearOwes: (name) => first.service.clearOwes(name),
        removeOnClear: (names) => first.service.removeOnClear(names),
        onChange: (listener) => first.service.onChange(listener),
        legacyFamilyPending: (family) =>
          first.service.legacyFamilyPending(family),
      },
      staleTombstonesKept: UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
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

  it("keeps a send written while the clear's cleanup runs after its rewrite failed", async () => {
    const sendsPath = join(directory, UNDELIVERED_SENDS_FILE_NAME);
    let land: (() => void) | null = null;
    // The send lands between the cleanup's read of the file and its unlink.
    serviceFs = {
      ...nodeDesktopStateFs,
      readFile: async (path) => {
        const text = await nodeDesktopStateFs.readFile(path);
        if (path === sendsPath && land !== null) {
          land();
          land = null;
        }
        return text;
      },
    };
    const first = await launch();
    put(first, sendKey("s1"), send("s1", {}), null);
    fs.failWrites = 1;
    land = () => put(first, sendKey("s2"), send("s2", {}), null);

    await first.service.clear({ requestId: "clear-1" });
    land?.();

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
        { windowId: "w1", liveWindowIds: ["w1", "w2"] },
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
    // A tombstone fences no window that loads after it, so a load drops it.
    const second = await launch();
    expect(read(second, sendKey("old"))).toBeNull();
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

  describe("tombstones in a long-running session", () => {
    const mailboxKey = (id: string): string =>
      undeliveredSendRecordKey(SENDS, `retry-request:${id}`);
    const stageKey = (id: string): string =>
      undeliveredSendRecordKey(STAGES, `pending-send:${id}`);

    it("reclaims a removed send once every open window has listed past it", async () => {
      const first = await launch();
      first.windows.push("w2");
      listAs(first, "w1", SENDS);
      listAs(first, "w2", SENDS);
      const original = send("s1", {});
      writeAs(first, "w1", [putWrite(sendKey("s1"), original, null)]);
      writeAs(first, "w1", [
        putWrite(sendKey("s1"), UNDELIVERED_TOMBSTONE, original),
      ]);

      // The second window listed before the send existed: it may still put
      // it as new, and the tombstone refuses that.
      writeAs(first, "w1", [putWrite(sendKey("s2"), send("s2", {}), null)]);
      expect(read(first, sendKey("s1"))).toBe(UNDELIVERED_TOMBSTONE);
      expect(
        writeAs(first, "w2", [putWrite(sendKey("s1"), original, null)]),
      ).toEqual(["conflict"]);

      listAs(first, "w2", SENDS);
      writeAs(first, "w1", [putWrite(sendKey("s3"), send("s3", {}), null)]);
      expect(read(first, sendKey("s1"))).toBeNull();
      expect(await tombstonesOnDisk(SENDS)).toBe(0);
    });

    it("puts a new record where a window saw one removed, before and after main reclaims the tombstone", async () => {
      const first = await launch();
      first.windows.push("w2");
      listAs(first, "w1", SENDS);
      listAs(first, "w2", SENDS);
      const original = send("s1", {});
      writeAs(first, "w1", [putWrite(sendKey("s1"), original, null)]);
      writeAs(first, "w1", [
        putWrite(sendKey("s1"), UNDELIVERED_TOMBSTONE, original),
      ]);

      // Over the tombstone it left, expecting nothing; the window that listed
      // before the removal still cannot put one there as new.
      const second = send("s1", { createdAt: 2 });
      expect(
        writeAs(first, "w2", [putWrite(sendKey("s1"), second, null)]),
      ).toEqual(["conflict"]);
      expect(
        writeAs(first, "w1", [putWrite(sendKey("s1"), second, null)]),
      ).toEqual(["written"]);
      writeAs(first, "w1", [
        putWrite(sendKey("s1"), UNDELIVERED_TOMBSTONE, second),
      ]);

      // A window that listed the tombstone, after main reclaimed it.
      listAs(first, "w2", SENDS);
      writeAs(first, "w1", [putWrite(sendKey("s2"), send("s2", {}), null)]);
      expect(read(first, sendKey("s1"))).toBeNull();
      const third = send("s1", { createdAt: 3 });
      expect(
        writeAs(first, "w2", [
          putWrite(sendKey("s1"), third, UNDELIVERED_TOMBSTONE),
        ]),
      ).toEqual(["written"]);
      expect(read(first, sendKey("s1"))).toBe(third);
    });

    it("stops counting a closed window's observation", async () => {
      const first = await launch();
      first.windows.push("w2");
      listAs(first, "w1", SENDS);
      listAs(first, "w2", SENDS);
      const original = send("s1", {});
      writeAs(first, "w1", [putWrite(sendKey("s1"), original, null)]);
      writeAs(first, "w1", [
        putWrite(sendKey("s1"), UNDELIVERED_TOMBSTONE, original),
      ]);
      writeAs(first, "w1", [putWrite(sendKey("s2"), send("s2", {}), null)]);
      expect(read(first, sendKey("s1"))).toBe(UNDELIVERED_TOMBSTONE);

      first.windows.splice(first.windows.indexOf("w2"), 1);
      writeAs(first, "w1", [putWrite(sendKey("s3"), send("s3", {}), null)]);
      expect(await tombstonesOnDisk(SENDS)).toBe(0);
    });

    it("stays bounded while an open window never lists again, and refuses that window's stale put of a reclaimed send", async () => {
      // Cross the same retention boundary without syncing dozens of batches.
      const staleTombstonesKept = 4;
      const sendCount = staleTombstonesKept + 6;
      const first = await launchAt(1_000, staleTombstonesKept);
      first.windows.push("w2");
      for (const windowId of ["w1", "w2"]) {
        listAs(first, windowId, SENDS);
        listAs(first, windowId, STAGES);
      }
      const outcomes: string[] = [];
      for (let index = 0; index < sendCount; index += 1) {
        const id = `s${index}`;
        const pending = send(id, { createdAt: index });
        const mailbox = JSON.stringify({
          userId: "user-a",
          chatId: `chat-${id}`,
          hostId: "host-a",
        });
        const stage = JSON.stringify({ clientRequestId: `create-${id}` });
        outcomes.push(
          ...writeAs(first, "w1", [
            putWrite(sendKey(id), pending, null),
            putWrite(stageKey(id), stage, null),
          ]),
          ...writeAs(first, "w1", [putWrite(mailboxKey(id), mailbox, null)]),
          // Delivered: the stage is removed by name, and the cap evicts the
          // oldest delivered send with its mailbox.
          ...writeAs(first, "w1", [
            putWrite(
              sendKey(id),
              send(id, {
                createdAt: index,
                delivery: { chatId: `chat-${id}` },
              }),
              pending,
            ),
            putWrite(stageKey(id), UNDELIVERED_TOMBSTONE, stage),
            { kind: "cap-delivered", name: SENDS, keep: 2 },
          ]),
        );
        // The writer hears what its cap evicted, and lists it.
        listAs(first, "w1", SENDS);
      }
      // Every send of the busy window was taken.
      expect(
        outcomes.filter(
          (outcome) => outcome !== "written" && outcome !== "unchanged",
        ),
      ).toEqual([]);
      // The tail kept for the stale window, plus the last batch's own: a
      // send and its mailbox, or a stage.
      expect(await tombstonesOnDisk(SENDS)).toBeLessThanOrEqual(
        staleTombstonesKept + 2,
      );
      expect(await tombstonesOnDisk(STAGES)).toBeLessThanOrEqual(
        staleTombstonesKept + 1,
      );

      // The window that never listed again puts the first send as new, and a
      // retry for it: neither brings it back.
      expect(read(first, sendKey("s0"))).toBeNull();
      expect(read(first, stageKey("s0"))).toBeNull();
      expect(read(first, mailboxKey("s0"))).toBeNull();
      expect(
        writeAs(first, "w2", [
          putWrite(sendKey("s0"), send("s0", {}), null),
          putWrite(stageKey("s0"), "{}", null),
          putWrite(mailboxKey("s0"), "{}", null),
        ]),
      ).toEqual(["stale", "stale", "stale"]);
      expect(
        writeAs(first, "w2", [
          {
            kind: "put-retry",
            key: mailboxKey("s0"),
            value: JSON.stringify({ userId: "user-a", chatId: "chat-s0" }),
            guard: { kind: "dispatch", sendKey: sendKey("s0") },
          },
        ]),
      ).toEqual(["refused"]);
      // Reading one record is not a list of the store.
      read(first, sendKey("s0"));
      expect(
        writeAs(first, "w2", [putWrite(sendKey("s0"), send("s0", {}), null)]),
      ).toEqual(["stale"]);
      // Nor is expecting the tombstone of a record main has since reclaimed.
      expect(
        writeAs(first, "w2", [
          putWrite(sendKey("s0"), send("s0", {}), UNDELIVERED_TOMBSTONE),
        ]),
      ).toEqual(["stale"]);
      expect(read(first, sendKey("s0"))).toBeNull();

      // A record under a key minted from a fresh id needs no list; one under a
      // key that holds anything, a tombstone included, is refused.
      expect(
        writeAs(first, "w2", [
          { kind: "create", key: sendKey("minted"), value: send("minted", {}) },
          {
            kind: "create",
            key: sendKey(`s${sendCount - 1}`),
            value: send(`s${sendCount - 1}`, {}),
          },
        ]),
      ).toEqual(["written", "conflict"]);

      // Once it lists, it decides afresh, and a new send is taken.
      listAs(first, "w2", SENDS);
      expect(
        writeAs(first, "w2", [
          putWrite(sendKey("fresh"), send("fresh", {}), null),
        ]),
      ).toEqual(["written"]);
    });

    it("refuses another window's put of a record a removed store held, until it lists", async () => {
      const first = await launch();
      first.windows.push("w2");
      listAs(first, "w1", SENDS);
      listAs(first, "w2", SENDS);
      const original = send("s1", {});
      writeAs(first, "w1", [putWrite(sendKey("s1"), original, null)]);
      writeAs(first, "w1", [{ kind: "remove-store", name: SENDS }]);

      expect(
        writeAs(first, "w2", [putWrite(sendKey("s1"), original, null)]),
      ).toEqual(["stale"]);
      listAs(first, "w2", SENDS);
      expect(
        writeAs(first, "w2", [putWrite(sendKey("s2"), send("s2", {}), null)]),
      ).toEqual(["written"]);
    });

    it("keeps a held removal over the file's record through the replay, then reclaims it", async () => {
      const first = await launch();
      put(first, sendKey("s1"), send("s1", { text: "before" }), null);

      const ledger = unreadableLedger();
      const second = await launch();
      listAs(second, "w1", SENDS);
      // The held view does not show the file's send: this window takes it as
      // new, then removes it.
      const held = send("s1", { text: "held" });
      writeAs(second, "w1", [putWrite(sendKey("s1"), held, null)]);
      writeAs(second, "w1", [
        putWrite(sendKey("s1"), UNDELIVERED_TOMBSTONE, held),
      ]);

      ledger.recover();
      await second.service.flush();
      // The replayed removal masks the file's send for the window that listed
      // the held view: until it lists the replayed store, it is told to.
      expect(read(second, sendKey("s1"))).toBe(UNDELIVERED_TOMBSTONE);
      expect(
        writeAs(second, "w1", [
          putWrite(sendKey("s1"), send("s1", { text: "before" }), null),
        ]),
      ).toEqual(["stale"]);
      expect(read(second, sendKey("s1"))).toBe(UNDELIVERED_TOMBSTONE);

      listAs(second, "w1", SENDS);
      writeAs(second, "w1", [putWrite(sendKey("s2"), send("s2", {}), null)]);
      expect(await tombstonesOnDisk(SENDS)).toBe(0);
      expect(read(await launch(), sendKey("s1"))).toBeNull();
    });
  });

  describe("while import.json cannot be read", () => {
    it("takes new sends, hides older ones, and keeps both once it reads and after a relaunch", async () => {
      const first = await launch();
      const older = send("older", {});
      put(first, sendKey("older"), older, null);

      const ledger = unreadableLedger();
      const second = await launch();
      expect(listed(second, SENDS)).toEqual({});
      // One send from each window.
      const fromFirst = send("window-1", {});
      const fromSecond = send("window-2", {});
      expect(put(second, sendKey("window-1"), fromFirst, null)).toMatchObject({
        kind: "written",
        outcomes: ["written"],
      });
      expect(put(second, sendKey("window-2"), fromSecond, null)).toMatchObject({
        kind: "written",
        outcomes: ["written"],
      });
      expect(listed(second, SENDS)).toEqual({
        [sendKey("window-1")]: fromFirst,
        [sendKey("window-2")]: fromSecond,
      });

      ledger.recover();
      await second.service.flush();
      const all = {
        [sendKey("older")]: older,
        [sendKey("window-1")]: fromFirst,
        [sendKey("window-2")]: fromSecond,
      };
      expect(listed(second, SENDS)).toEqual(all);
      // Every window reloads the whole set.
      expect(second.changes.at(-1)).toContain(SENDS);
      expect(await heldJournals()).toEqual([]);

      const third = await launch();
      expect(listed(third, SENDS)).toEqual(all);
    });

    it("replays the held sends on the next launch when main stopped before import.json read", async () => {
      await launch();
      const ledger = unreadableLedger();
      const second = await launch();
      const held = send("held", {});
      put(second, sendKey("held"), held, null);
      second.store.dispose();

      ledger.recover();
      const third = await launch();
      expect(read(third, sendKey("held"))).toBe(held);
      expect(await heldJournals()).toEqual([]);
    });

    it("journals no send under a Clear awaiting its proof", async () => {
      await launch();
      let unreadable = true;
      let failSync = false;
      serviceFs = {
        ...nodeDesktopStateFs,
        readFile: async (path) => {
          if (unreadable && basename(path) === "import.json")
            throw ioError("EIO");
          return nodeDesktopStateFs.readFile(path);
        },
        syncDirectory: async (path) => {
          if (failSync) throw ioError("EIO");
          return nodeDesktopStateFs.syncDirectory(path);
        },
      };
      const second = await launch();
      // The ledger reads now; the Clear's rename lands and its sync fails.
      unreadable = false;
      failSync = true;
      const clearing = second.service.clear({ requestId: "clear" });
      await second.service.flush();

      expect(
        second.call({
          kind: "write",
          clearRevision: second.service.liveClearRevision(),
          writes: [
            {
              kind: "put",
              key: sendKey("s1"),
              value: send("s1", {}),
              expected: null,
            },
          ],
        }),
      ).toMatchObject({ kind: "unavailable" });
      expect(await heldJournals()).toEqual([]);

      failSync = false;
      for (let step = 0; step < 5; step += 1) {
        second.clock.advance(60_000);
        await second.service.flush();
      }
      await clearing;
      expect(listed(second, SENDS)).toEqual({});
    });

    it("takes no legacy send in while it reads, and takes them once it does", async () => {
      await launch();
      const ledger = unreadableLedger();
      const second = await launch();
      const legacy = send("s1", {});
      expect(await importSends(second, { [sendKey("s1")]: legacy })).toEqual({
        kind: "unsettled",
      });
      expect(listed(second, SENDS)).toEqual({});

      ledger.recover();
      await second.service.flush();
      expect(await importSends(second, { [sendKey("s1")]: legacy })).toEqual({
        kind: "done",
      });
      expect(listed(second, SENDS)).toEqual({ [sendKey("s1")]: legacy });
    });

    it("replays a held send over the value its key held before", async () => {
      const handoff = undeliveredSendRecordKey(HANDOFFS, "side-chat");
      const first = await launch();
      put(first, handoff, JSON.stringify({ chatId: "earlier" }), null);

      const ledger = unreadableLedger();
      const second = await launch();
      const later = JSON.stringify({ chatId: "later" });
      // The held view does not show the earlier value, so this write expects none.
      expect(put(second, handoff, later, null)).toMatchObject({
        kind: "written",
        outcomes: ["written"],
      });

      ledger.recover();
      await second.service.flush();
      expect(read(second, handoff)).toBe(later);
      expect(read(await launch(), handoff)).toBe(later);
    });

    it("refuses a send its journal could not save, and takes the next", async () => {
      await launch();
      unreadableLedger();
      const second = await launch();
      fs.failWrites = 1;
      expect(put(second, sendKey("s1"), send("s1", {}), null)).toMatchObject({
        kind: "unavailable",
      });
      expect(put(second, sendKey("s1"), send("s1", {}), null)).toMatchObject({
        kind: "written",
        outcomes: ["written"],
      });
    });

    it("removes a held send its journal took after a clear listed the folder, across a crash", async () => {
      await launch();
      const ledger = unreadableLedger();
      let afterList: (() => void) | null = null;
      const readdir = serviceFs.readdir;
      serviceFs.readdir = async (path) => {
        const names = await readdir(path);
        afterList?.();
        afterList = null;
        return names;
      };
      const second = await launch();
      ledger.recover();
      // The journal's first write lands after the clear's listing.
      afterList = () => {
        expect(
          put(second, sendKey("late"), send("late", {}), null),
        ).toMatchObject({ kind: "written", outcomes: ["written"] });
      };
      const unlink = serviceFs.unlink;
      serviceFs.unlink = async (path) => {
        if (basename(path).startsWith("undelivered-sends.held-"))
          throw ioError("EIO");
        return unlink(path);
      };
      await second.service.clear({ requestId: "clear-1" });
      expect(read(second, sendKey("late"))).toBeNull();
      expect(await heldJournals()).toHaveLength(1);
      second.store.dispose();

      serviceFs = nodeDesktopStateFs;
      const third = await launch();
      expect(read(third, sendKey("late"))).toBeNull();
      expect(await heldJournals()).toEqual([]);
    });

    it("answers a held change saved once a second folder sync proves it", async () => {
      await launch();
      const ledger = unreadableLedger();
      const second = await launch();
      const held = send("held", {});
      put(second, sendKey("held"), held, null);
      const stopped = send("held", { stopRequested: true });
      fs.failSyncs = 1;
      expect(put(second, sendKey("held"), stopped, held)).toMatchObject({
        kind: "written",
        outcomes: ["written"],
      });
      second.store.dispose();

      ledger.recover();
      expect(read(await launch(), sendKey("held"))).toBe(stopped);
    });

    it("refuses a held change it cannot prove saved by putting the answered journal back, so a restart keeps the answer", async () => {
      await launch();
      const ledger = unreadableLedger();
      const second = await launch();
      const key = sendKey("held");
      const held = send("held", {});
      expect(put(second, key, held, null)).toMatchObject({ kind: "written" });
      // The rename lands and cannot be synced, and no new bytes can be
      // written; the rename back can be.
      fs.failSyncs = 2;
      const writeOnce = fs.writeFile.bind(fs);
      let writes = 0;
      fs.writeFile = (path, data) => {
        writes += 1;
        if (writes > 1) throw ioError("EIO");
        writeOnce(path, data);
      };
      expect(
        put(second, key, send("held", { stopRequested: true }), held),
      ).toMatchObject({ kind: "unavailable" });
      expect(read(second, key)).toBe(held);
      // Only the app stops; the folder stays as it is.
      second.store.dispose();

      fs = new FailingFs();
      ledger.recover();
      expect(read(await launch(), key)).toBe(held);
    });

    it.each(["forward", "previous"] as const)(
      "answers undecided when the journal is put back but that cannot be synced, and the disk keeps the %s version",
      async (kept) => {
        await launch();
        const ledger = unreadableLedger();
        const second = await launch();
        const key = sendKey("held");
        const held = send("held", {});
        const stopped = send("held", { stopRequested: true });
        put(second, key, held, null);
        const [name] = await heldJournals();
        if (name === undefined) throw new Error("no journal");
        const journalPath = join(directory, name);
        const previousText = await readFile(journalPath, "utf8");
        let forwardText: string | null = null;
        fs.syncDirectory = () => {
          forwardText ??= nodeUndeliveredSendsFs.readFile(journalPath);
          throw ioError("EIO");
        };
        expect(put(second, key, stopped, held)).toMatchObject({
          kind: "undecided",
        });
        expect(second.call({ kind: "get", key })).toMatchObject({
          kind: "undecided",
        });
        second.store.dispose();

        // Power loss: the failed sync may have kept either version.
        if (forwardText === null) throw new Error("no forward journal");
        await writeFile(
          journalPath,
          kept === "forward" ? forwardText : previousText,
        );
        fs = new FailingFs();
        ledger.recover();
        expect(read(await launch(), key)).toBe(
          kept === "forward" ? stopped : held,
        );
      },
    );

    it("answers undecided when the change can be neither proven nor put back, and holds every call until it settles", async () => {
      await launch();
      const ledger = unreadableLedger();
      const second = await launch();
      const key = sendKey("held");
      const held = send("held", {});
      put(second, key, held, null);
      fs.failSyncs = Number.MAX_SAFE_INTEGER;
      const writeOnce = fs.writeFile.bind(fs);
      let writes = 0;
      fs.writeFile = (path, data) => {
        writes += 1;
        if (writes > 1) throw ioError("EIO");
        writeOnce(path, data);
      };
      const rename = fs.rename.bind(fs);
      let renames = 0;
      fs.rename = (from, to) => {
        renames += 1;
        if (renames > 1) throw ioError("EIO");
        rename(from, to);
      };
      expect(
        put(second, key, send("held", { stopRequested: true }), held),
      ).toMatchObject({ kind: "undecided" });
      expect(second.call({ kind: "get", key })).toMatchObject({
        kind: "undecided",
      });

      fs.failSyncs = 0;
      fs.writeFile = writeOnce;
      fs.rename = rename;
      expect(read(second, key)).toBe(held);
      second.store.dispose();
      ledger.recover();
      expect(read(await launch(), key)).toBe(held);
    });

    it("replays held launches in the order they took their sends, across a clock set back", async () => {
      await launch();
      const ledger = unreadableLedger();
      const handoff = undeliveredSendRecordKey(HANDOFFS, "same-epic");
      const earlier = JSON.stringify({ chatId: "earlier" });
      const later = JSON.stringify({ chatId: "later" });
      const firstHeld = await launchAt(
        2_000,
        UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
      );
      expect(put(firstHeld, handoff, earlier, null)).toMatchObject({
        kind: "written",
      });
      firstHeld.store.dispose();
      const secondHeld = await launch();
      expect(put(secondHeld, handoff, later, null)).toMatchObject({
        kind: "written",
      });
      secondHeld.store.dispose();

      ledger.recover();
      expect(read(await launch(), handoff)).toBe(later);
    });

    it("retries removing a replayed journal until it is gone, without a restart", async () => {
      await launch();
      const ledger = unreadableLedger();
      const second = await launch();
      const held = send("held", {});
      put(second, sendKey("held"), held, null);
      fs.failUnlinks = true;
      ledger.recover();
      await second.service.flush();
      expect(read(second, sendKey("held"))).toBe(held);
      expect(await heldJournals()).toHaveLength(1);

      fs.failUnlinks = false;
      second.clock.advance(60_000);
      expect(await heldJournals()).toEqual([]);
    });

    it("retries an earlier launch's merged journal removal, proof sync included, when the first sync on reopen fails", async () => {
      await launch();
      const ledger = unreadableLedger();
      const second = await launch();
      const key = sendKey("held");
      const saved = send("held", {});
      expect(put(second, key, saved, null)).toMatchObject({ kind: "written" });
      fs.failUnlinks = true;
      ledger.recover();
      await second.service.flush();
      expect(await heldJournals()).toHaveLength(1);
      second.store.dispose();

      fs = new FailingFs();
      fs.failSyncs = 1;
      const third = await launch();
      expect(await heldJournals()).toHaveLength(1);
      third.clock.advance(60_000);
      expect(read(third, key)).toBe(saved);
      expect(await heldJournals()).toEqual([]);
    });

    it("keeps retrying an earlier journal's removal when a later replay removes its own", async () => {
      await launch();
      const firstLedger = unreadableLedger();
      const first = await launch();
      put(first, sendKey("older"), send("older", {}), null);
      const [firstName] = await heldJournals();
      if (firstName === undefined) throw new Error("no journal");
      let blockFirst = true;
      fs.unlink = (path) => {
        if (blockFirst && basename(path) === firstName) throw ioError("EIO");
        nodeUndeliveredSendsFs.unlink(path);
      };
      firstLedger.recover();
      await first.service.flush();
      expect(await heldJournals()).toEqual([firstName]);
      first.store.dispose();

      const secondLedger = unreadableLedger();
      const second = await launch();
      const later = send("later", {});
      put(second, sendKey("later"), later, null);
      secondLedger.recover();
      await second.service.flush();
      expect(read(second, sendKey("later"))).toBe(later);
      expect(await heldJournals()).toEqual([firstName]);

      blockFirst = false;
      second.clock.advance(60_000);
      expect(await heldJournals()).toEqual([]);
    });

    it("removes a kept copy an earlier launch left behind, without replaying it, when listing the folder again fails", async () => {
      await launch();
      const ledger = unreadableLedger();
      const second = await launch();
      const key = sendKey("held");
      const held = send("held", {});
      const stopped = send("held", { stopRequested: true });
      put(second, key, held, null);
      const [name] = await heldJournals();
      if (name === undefined) throw new Error("no journal");
      let backupUnlinks = 0;
      fs.unlink = (path) => {
        if (path.endsWith(".prev") && ++backupUnlinks > 1) throw ioError("EIO");
        nodeUndeliveredSendsFs.unlink(path);
      };
      expect(put(second, key, stopped, held)).toMatchObject({
        kind: "written",
      });
      ledger.recover();
      await second.service.flush();
      expect(await heldJournals()).toEqual([`${name}.prev`]);
      second.store.dispose();

      fs = new FailingFs();
      let listings = 0;
      fs.readdir = (path) => {
        listings += 1;
        if (listings === 2) throw ioError("EIO");
        return nodeUndeliveredSendsFs.readdir(path);
      };
      const third = await launch();
      third.clock.advance(60_000);
      expect(read(third, key)).toBe(stopped);
      expect(await heldJournals()).toEqual([]);
    });

    it("keeps the journals while the replayed file is not proven saved", async () => {
      await launch();
      const ledger = unreadableLedger();
      const second = await launch();
      const held = send("held", {});
      put(second, sendKey("held"), held, null);

      fs.failSyncs = 1;
      ledger.recover();
      await second.service.flush();
      expect(await heldJournals()).toHaveLength(1);
      expect(() => [...second.store.rootHashes()]).toThrow();

      // The next call replays again, now proven.
      expect(read(second, sendKey("held"))).toBe(held);
      expect(await heldJournals()).toEqual([]);
    });

    it("does not replay a journal the file already holds when its removal was lost", async () => {
      await launch();
      const ledger = unreadableLedger();
      const handoff = undeliveredSendRecordKey(HANDOFFS, "same-epic");
      const earlier = JSON.stringify({ chatId: "earlier" });
      const later = JSON.stringify({ chatId: "later" });
      const firstHeld = await launch();
      put(firstHeld, handoff, earlier, null);
      const [firstName] = await heldJournals();
      if (firstName === undefined) throw new Error("no journal");
      const firstPath = join(directory, firstName);
      const firstText = await readFile(firstPath, "utf8");
      firstHeld.store.dispose();

      const secondHeld = await launchAt(
        2_000,
        UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
      );
      put(secondHeld, handoff, later, null);
      // The merged file is proven; the folder sync after the removals is not.
      let removed = false;
      fs.unlink = (path) => {
        if (basename(path).startsWith("undelivered-sends.held-"))
          removed = true;
        nodeUndeliveredSendsFs.unlink(path);
      };
      fs.syncDirectory = (path) => {
        if (removed) throw ioError("EIO");
        nodeUndeliveredSendsFs.syncDirectory(path);
      };
      ledger.recover();
      await secondHeld.service.flush();
      expect(removed).toBe(true);
      secondHeld.store.dispose();

      // Power loss brings the older journal back beside the merged file.
      await writeFile(firstPath, firstText);
      fs = new FailingFs();
      expect(read(await launch(), handoff)).toBe(later);
    });

    it("keeps the newest delivered sends across the file and the held sends at the store's limit", async () => {
      // `DELIVERED_KEPT` in the pending sandbox send store.
      const kept = 50;
      const first = await launch();
      for (let index = 0; index < kept; index += 1) {
        put(
          first,
          sendKey(`old-${index}`),
          send(`old-${index}`, { delivery: {}, createdAt: index }),
          null,
        );
      }
      const ledger = unreadableLedger();
      const second = await launch();
      const fresh = send("fresh", { delivery: {}, createdAt: kept });
      expect(
        second.call({
          kind: "write",
          clearRevision: revisionOf(second),
          writes: [
            {
              kind: "put",
              key: sendKey("fresh"),
              value: fresh,
              expected: null,
            },
            { kind: "cap-delivered", name: SENDS, keep: kept },
          ],
        }),
      ).toMatchObject({ kind: "written" });

      ledger.recover();
      await second.service.flush();
      const live = Object.entries(listed(second, SENDS)).filter(
        ([, value]) => value !== UNDELIVERED_TOMBSTONE,
      );
      expect(live).toHaveLength(kept);
      expect(read(second, sendKey("fresh"))).toBe(fresh);
      expect(read(second, sendKey("old-0"))).toBe(UNDELIVERED_TOMBSTONE);
    });

    it("keeps serving the held sends while their replay fails, and a clear accepted meanwhile removes them across a crash", async () => {
      const first = await launch();
      const older = send("older", {});
      put(first, sendKey("older"), older, null);
      const ledger = unreadableLedger();
      const second = await launch();
      const held = send("held", {});
      put(second, sendKey("held"), held, null);

      fs.failWrites = Number.MAX_SAFE_INTEGER;
      ledger.recover();
      await second.service.flush();
      expect(listed(second, SENDS)).toEqual({ [sendKey("held")]: held });
      expect(await heldJournals()).toHaveLength(1);

      // Accepted; main stops before anything removes the journal.
      fs.failUnlinks = true;
      const unlink = serviceFs.unlink;
      serviceFs.unlink = async (path) => {
        if (basename(path).startsWith("undelivered-sends.held-"))
          throw ioError("EIO");
        return unlink(path);
      };
      await second.service.clear({ requestId: "clear-1" });
      expect(await heldJournals()).toHaveLength(1);
      second.store.dispose();

      fs = new FailingFs();
      serviceFs = nodeDesktopStateFs;
      const third = await launch();
      expect(listed(third, SENDS)).toEqual({});
      expect(await heldJournals()).toEqual([]);
    });
  });
});
