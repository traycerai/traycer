import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  UNDELIVERED_SEND_TOMBSTONE as UNDELIVERED_TOMBSTONE,
  undeliveredSendRecordKey,
  type UndeliveredSendsRequest,
  type UndeliveredSendsResponse,
} from "@traycer-clients/shared/undelivered-sends-operations";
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
  UNDELIVERED_SENDS_IMPORT_KEY,
  UndeliveredSendsStore,
  type UndeliveredSendsFs,
} from "../undelivered-sends-store";
import { FakeClock, RecordingLogger } from "./desktop-state-test-support";

const SENDS = "traycer-gui-app:pending-sandbox-sends";
const STAGES = "traycer-gui-app:staged-sandbox-sends";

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
    nodeUndeliveredSendsFs.unlink(path);
  }

  mkdir(path: string): string | undefined {
    return nodeUndeliveredSendsFs.mkdir(path);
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
}

let directory = "";
let fs = new FailingFs();
let serviceFs: DesktopStateFs = nodeDesktopStateFs;
const launches: Launch[] = [];

/** One process start on `directory`: the real service, then the store. */
async function launch(): Promise<Launch> {
  const clock = new FakeClock(1_000);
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
  const changes: (readonly string[])[] = [];
  store.onChange((keys) => changes.push(keys));
  const started: Launch = {
    service,
    store,
    clock,
    changes,
    call: (request) => store.call(request).response,
  };
  launches.push(started);
  return started;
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

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "traycer-undelivered-sends-"));
  fs = new FailingFs();
  serviceFs = nodeDesktopStateFs;
  launches.length = 0;
});

afterEach(async () => {
  // The folder goes once each launch's ledger writes have landed.
  for (const started of launches) {
    started.store.dispose();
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

  it("imports Local Storage once, whichever window asks first", async () => {
    const first = await launch();
    const imported = send("s1", {});
    expect(
      first.call({ kind: "import", entries: { [sendKey("s1")]: imported } }),
    ).toEqual({ kind: "imported" });
    expect(
      first.call({
        kind: "import",
        entries: { [sendKey("s1")]: send("s1", { ended: true }) },
      }),
    ).toEqual({ kind: "imported" });

    const second = await launch();
    second.call({
      kind: "import",
      entries: { [sendKey("s2")]: send("s2", {}) },
    });
    expect(read(second, sendKey("s1"))).toBe(imported);
    expect(read(second, sendKey("s2"))).toBeNull();
  });

  it("keeps the import in the ledger, so a lost file imports nothing again", async () => {
    const first = await launch();
    first.call({
      kind: "import",
      entries: { [sendKey("s1")]: send("s1", {}) },
    });
    await first.service.flush();
    await rm(join(directory, UNDELIVERED_SENDS_FILE_NAME));

    const second = await launch();
    second.call({
      kind: "import",
      entries: { [sendKey("s2")]: send("s2", {}) },
    });
    expect(read(second, sendKey("s2"))).toBeNull();
  });

  it("takes the import from the file's mark when the ledger missed it", async () => {
    const first = await launch();
    first.store.dispose();
    // The import lands; main stops before the ledger has the key.
    const crashing = new UndeliveredSendsStore({
      directory,
      fs,
      clock: first.clock,
      logger: new RecordingLogger(),
      ledger: {
        clearFence: () => first.service.clearFence(),
        onChange: (listener) => first.service.onChange(listener),
        retireImportKey: () => undefined,
        importKeyRetired: (key) => first.service.importKeyRetired(key),
      },
    });
    crashing.load();
    crashing.call({
      kind: "import",
      entries: { [sendKey("s1")]: send("s1", {}) },
    });
    crashing.dispose();
    await first.service.flush();
    expect(first.service.importKeyRetired(UNDELIVERED_SENDS_IMPORT_KEY)).toBe(
      false,
    );

    const second = await launch();
    second.call({
      kind: "import",
      entries: { [sendKey("s2")]: send("s2", {}) },
    });
    expect(read(second, sendKey("s2"))).toBeNull();
    await second.service.flush();
    await rm(join(directory, UNDELIVERED_SENDS_FILE_NAME));
    const third = await launch();
    third.call({
      kind: "import",
      entries: { [sendKey("s3")]: send("s3", {}) },
    });
    expect(read(third, sendKey("s3"))).toBeNull();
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
    // Local Storage was swept by that clear: nothing more is imported.
    second.call({
      kind: "import",
      entries: { [sendKey("s3")]: send("s3", {}) },
    });
    expect(read(second, sendKey("s3"))).toBeNull();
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

  it("answers written when the rollback also fails and the new value stays", async () => {
    const first = await launch();
    const original = send("s1", {});
    put(first, sendKey("s1"), original, null);
    fs.failSyncs = 1;
    fs.failWrites = 0;
    // The rollback's own write fails, so the new file is what is there.
    const rollbackFails = fs.writeFile.bind(fs);
    let writes = 0;
    fs.writeFile = (path, data) => {
      writes += 1;
      if (writes === 2) throw ioError("EIO");
      rollbackFails(path, data);
    };

    expect(
      put(first, sendKey("s1"), UNDELIVERED_TOMBSTONE, original),
    ).toMatchObject({ kind: "written", outcomes: ["written"] });
    expect(read(first, sendKey("s1"))).toBe(UNDELIVERED_TOMBSTONE);
  });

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
});
