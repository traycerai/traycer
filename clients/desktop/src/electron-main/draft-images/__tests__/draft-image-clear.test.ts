import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESKTOP_STATE_ROUTES } from "../../desktop-state/desktop-state-routes";
import { DesktopStateService } from "../../desktop-state/desktop-state-service";
import {
  createTrackedFs,
  FakeClock,
  FsControl,
  RecordingLogger,
  writeLegacyStage,
} from "../../desktop-state/__tests__/desktop-state-test-support";
import type {
  LegacyImportAnswer,
  LegacyImportRequest,
} from "@traycer-clients/shared/legacy-import";
import {
  imagesLegacyApplier,
  stashLegacyApplier,
} from "../../desktop-state/legacy-appliers";
import { PerWindowState } from "../../windows/per-window-state";
import { DraftImageStore } from "../draft-image-store";

/** The store's own file operations, which a test can hold or fail. */
const storeFs = vi.hoisted(() => ({
  holdOpen: null as ((path: string) => Promise<void> | null) | null,
  /** Holds a read's answer after it has the bytes. */
  holdRead: null as ((path: string) => Promise<void> | null) | null,
  holdUnlink: null as ((path: string) => Promise<void> | null) | null,
  failUnlink: null as ((path: string) => boolean) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const held = storeFs.holdOpen?.(String(args[0])) ?? null;
      if (held !== null) await held;
      return actual.open(...args);
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const found = await actual.readFile(...args);
      const held = storeFs.holdRead?.(String(args[0])) ?? null;
      if (held !== null) await held;
      return found;
    },
    unlink: async (path: Parameters<typeof actual.unlink>[0]) => {
      await storeFs.holdUnlink?.(String(path));
      if (storeFs.failUnlink?.(String(path)) === true) {
        throw Object.assign(new Error("resource busy"), { code: "EBUSY" });
      }
      return actual.unlink(path);
    },
  };
});

function image(text: string): { hash: string; bytes: Uint8Array } {
  const bytes = new TextEncoder().encode(text);
  return { hash: createHash("sha256").update(bytes).digest("hex"), bytes };
}

interface Launch {
  readonly service: DesktopStateService;
  readonly images: DraftImageStore;
}

let root: string;
let clock: FakeClock;
let control: FsControl;
const launches: Launch[] = [];

/** What desktop startup builds over the same folder: the service, then the image store. */
async function launch(): Promise<Launch> {
  const service = new DesktopStateService({
    directory: root,
    routes: DESKTOP_STATE_ROUTES,
    fs: createTrackedFs(control),
    clock,
    logger: new RecordingLogger(),
  });
  await service.load();
  const images = new DraftImageStore({
    directory: join(root, "draft-images"),
    logger: new RecordingLogger(),
    ledger: service,
    clock,
  });
  // Until the store loads, every operation waits for it, retried.
  await images.load().catch(() => undefined);
  service.registerLegacyFamily("images", imagesLegacyApplier(images));
  await service.recoverLegacy();
  const launched = { service, images };
  launches.push(launched);
  return launched;
}

function importImages(
  service: DesktopStateService,
  hashes: readonly string[],
): Promise<LegacyImportAnswer> {
  return service.importLegacy({
    family: "images",
    scan: { kind: "complete", batch: { hashes: [...hashes] } },
  });
}

function revisionOf(service: DesktopStateService): number {
  const fence = service.clearFence();
  if (fence === null) throw new Error("the ledger is not read");
  return fence.revision;
}

/** The ledger as a build whose image store did not follow it left it. */
async function asAnEarlierBuildWroteTheLedger(): Promise<void> {
  const path = join(root, "import.json");
  const { draftImagesFrom: _dropped, ...fields } = JSON.parse(
    await readFile(path, "utf8"),
  );
  await writeFile(path, `${JSON.stringify(fields, null, 2)}\n`);
}

async function folder(): Promise<string[]> {
  return (await readdir(join(root, "draft-images"))).sort();
}

/** Lets every queued file operation and promise turn run. */
async function quiet(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

function settledFlag(promise: Promise<unknown>): { settled: boolean } {
  const flag = { settled: false };
  void promise.then(
    () => {
      flag.settled = true;
    },
    () => {
      flag.settled = true;
    },
  );
  return flag;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "draft-image-clear-"));
  clock = new FakeClock(1_000);
  control = new FsControl();
  storeFs.holdOpen = null;
  storeFs.holdRead = null;
  storeFs.holdUnlink = null;
  storeFs.failUnlink = null;
});

afterEach(async () => {
  await chmod(join(root, "draft-images"), 0o700).catch(() => undefined);
  for (const { service, images } of launches.splice(0)) {
    images.dispose();
    await service.flush();
  }
  await rm(root, { recursive: true, force: true });
});

/** A poll every window answered, rooting nothing. */
const ROOTS_NOTHING = {
  rooted: new Set<string>(),
  current: () => true,
};

describe("draft images across a Clear", () => {
  it("deletes every pre-Clear image and the import record, and a restart serves none of them", async () => {
    const pasted = image("pasted before the clear");
    const first = await launch();
    const before = revisionOf(first.service);
    await first.images.put(pasted.hash, pasted.bytes, before);
    expect(await importImages(first.service, [pasted.hash])).toEqual({
      kind: "done",
    });

    await first.service.clear({ requestId: "clear-1" });
    await first.images.clearCompleted();

    expect(await folder()).toEqual(["cleared.json"]);
    first.images.dispose();
    const second = await launch();
    expect((await second.images.get(pasted.hash)).bytes).toBeNull();
    expect((await second.images.list()).images).toEqual([]);
    // The clear retired every legacy family: nothing stays pinned for them.
    expect(second.service.legacyImageCollection().pinLegacy).toBe(false);
  });

  it("refuses a write held before the Clear, and deletes one already writing when it was accepted", async () => {
    const writing = image("writing when the clear is accepted");
    const queued = image("queued behind it");
    const after = image("pasted after the clear");
    const first = await launch();
    const before = revisionOf(first.service);
    let release: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = false;
    storeFs.holdOpen = (path) => {
      if (!basename(path).startsWith(`${writing.hash}.`)) return null;
      reached = true;
      return holding;
    };

    const inTurn = first.images.put(writing.hash, writing.bytes, before);
    await vi.waitUntil(() => reached);
    const waiting = first.images.put(queued.hash, queued.bytes, before);
    await first.service.clear({ requestId: "clear-1" });
    const cleared = revisionOf(first.service);
    release();

    expect(await inTurn).toEqual({ kind: "stored" });
    expect(await waiting).toEqual({ kind: "fenced", revision: cleared });
    await first.images.clearCompleted();
    expect(await folder()).toEqual(["cleared.json"]);
    expect(await first.images.put(after.hash, after.bytes, cleared)).toEqual({
      kind: "stored",
    });

    first.images.dispose();
    const second = await launch();
    expect((await second.images.get(writing.hash)).bytes).toBeNull();
    expect((await second.images.get(queued.hash)).bytes).toBeNull();
    expect((await second.images.get(after.hash)).bytes).toEqual(
      Buffer.from(after.bytes),
    );
  });

  it("retries a deletion that failed, holding a post-Clear write until it succeeds", async () => {
    const stuck = image("could not be deleted at first");
    const after = image("pasted after the clear");
    const first = await launch();
    await first.images.put(stuck.hash, stuck.bytes, revisionOf(first.service));
    const releaseUnlink = Promise.withResolvers<void>();
    storeFs.holdUnlink = (path) =>
      basename(path) === stuck.hash ? releaseUnlink.promise : null;
    storeFs.failUnlink = (path) => basename(path) === stuck.hash;

    await first.service.clear({ requestId: "clear-1" });
    const deletion = expect(
      first.images.clearCompleted(),
    ).rejects.toMatchObject({
      code: "EBUSY",
      message: "resource busy",
    });
    releaseUnlink.resolve();
    await deletion;
    const write = first.images.put(
      after.hash,
      after.bytes,
      revisionOf(first.service),
    );
    const written = settledFlag(write);
    await quiet();
    expect(written.settled).toBe(false);
    expect(await folder()).toContain(stuck.hash);

    storeFs.failUnlink = null;
    clock.advance(250);

    expect(await write).toEqual({ kind: "stored" });
    expect(await folder()).toEqual(["cleared.json", after.hash].sort());
  });

  it("returns no bytes from a read a clear overtook, though the read began before it", async () => {
    const pasted = image("read across the clear");
    const first = await launch();
    await first.images.put(
      pasted.hash,
      pasted.bytes,
      revisionOf(first.service),
    );
    let release: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = false;
    storeFs.holdRead = (path) => {
      if (basename(path) !== pasted.hash) return null;
      reached = true;
      return holding;
    };

    const reading = first.images.get(pasted.hash);
    await vi.waitUntil(() => reached);
    storeFs.holdRead = null;
    await first.service.clear({ requestId: "clear-1" });
    await first.images.clearCompleted();
    expect(await folder()).toEqual(["cleared.json"]);
    release();

    expect(await reading).toEqual({
      revision: revisionOf(first.service),
      bytes: null,
    });
  });

  it("keeps what an earlier build left after its clear, at the first start with this one", async () => {
    const earlier = await launch();
    await earlier.service.clear({ requestId: "clear-on-the-earlier-build" });
    await earlier.images.clearCompleted();
    earlier.images.dispose();
    await asAnEarlierBuildWroteTheLedger();
    // As the earlier build left the folder: a paste made after its clear, and
    // no record of which clear its images were deleted for.
    const pastedAfter = image("pasted after the earlier build's clear");
    await rm(join(root, "draft-images", "cleared.json"));
    await writeFile(
      join(root, "draft-images", pastedAfter.hash),
      pastedAfter.bytes,
    );

    const upgraded = await launch();

    expect((await upgraded.images.get(pastedAfter.hash)).bytes).toEqual(
      Buffer.from(pastedAfter.bytes),
    );
    expect(
      JSON.parse(
        await readFile(join(root, "draft-images", "cleared.json"), "utf8"),
      ),
    ).toEqual({ cutoff: upgraded.service.clearFence()?.cutoff });
  });

  it("deletes for a clear accepted before the folder had its first record", async () => {
    const pasted = image("pasted before the clear");
    const service = new DesktopStateService({
      directory: root,
      routes: DESKTOP_STATE_ROUTES,
      fs: createTrackedFs(control),
      clock,
      logger: new RecordingLogger(),
    });
    await service.load();
    await mkdir(join(root, "draft-images"), { recursive: true });
    await writeFile(join(root, "draft-images", pasted.hash), pasted.bytes);
    await service.clear({ requestId: "clear-1" });
    const images = new DraftImageStore({
      directory: join(root, "draft-images"),
      logger: new RecordingLogger(),
      ledger: service,
      clock,
    });

    await images.load();
    await images.clearCompleted();

    expect(await folder()).toEqual(["cleared.json"]);
    images.dispose();
  });

  it("deletes after a restart for a clear accepted before the folder's first record could be written", async () => {
    const pasted = image("pasted before the clear");
    await mkdir(join(root, "draft-images"));
    await writeFile(join(root, "draft-images", pasted.hash), pasted.bytes);
    const markerOpened = Promise.withResolvers<undefined>();
    const marker = Promise.withResolvers<undefined>();
    storeFs.holdOpen = (path) => {
      if (!basename(path).startsWith("cleared.json")) return null;
      markerOpened.resolve(undefined);
      return marker.promise;
    };
    const first = await launch();
    await markerOpened.promise;
    const attempt = expect(first.images.clearCompleted()).rejects.toThrow(
      "disk full",
    );
    await first.service.clear({ requestId: "clear-1" });
    marker.reject(new Error("disk full"));
    await attempt;
    expect(await folder()).toEqual([pasted.hash]);
    first.images.dispose();
    storeFs.holdOpen = null;

    const second = await launch();

    expect((await second.images.get(pasted.hash)).bytes).toBeNull();
    expect(await folder()).toEqual(["cleared.json"]);
    second.images.dispose();
  });

  it("deletes after a restart for a clear that read an earlier build's ledger itself, its deletion interrupted", async () => {
    const pasted = image("pasted under the earlier build");
    const earlier = await launch();
    await earlier.service.clear({ requestId: "clear-on-the-earlier-build" });
    await earlier.images.clearCompleted();
    earlier.images.dispose();
    await asAnEarlierBuildWroteTheLedger();
    await rm(join(root, "draft-images", "cleared.json"));
    await writeFile(join(root, "draft-images", pasted.hash), pasted.bytes);
    control.readFileError = (path) =>
      basename(path) === "import.json"
        ? Object.assign(new Error("i/o error"), { code: "EIO" })
        : null;
    const upgraded = await launch();
    expect(upgraded.service.clearFence()).toBeNull();
    control.readFileError = () => null;
    storeFs.failUnlink = (path) => basename(path) === pasted.hash;

    const deletion = expect(upgraded.images.clearCompleted()).rejects.toThrow();
    await upgraded.service.clear({ requestId: "clear-1" });
    await deletion;
    upgraded.images.dispose();
    storeFs.failUnlink = null;
    const next = await launch();

    expect((await next.images.get(pasted.hash)).bytes).toBeNull();
    expect(await folder()).toEqual(["cleared.json"]);
    next.images.dispose();
  });

  it("finishes a deletion a quit interrupted at the next start, before serving anything", async () => {
    const stuck = image("left behind by the quit");
    const first = await launch();
    await first.images.put(stuck.hash, stuck.bytes, revisionOf(first.service));
    const releaseUnlink = Promise.withResolvers<void>();
    storeFs.holdUnlink = (path) =>
      basename(path) === stuck.hash ? releaseUnlink.promise : null;
    storeFs.failUnlink = (path) => basename(path) === stuck.hash;
    await first.service.clear({ requestId: "clear-1" });
    const deletion = expect(
      first.images.clearCompleted(),
    ).rejects.toMatchObject({
      code: "EBUSY",
    });
    releaseUnlink.resolve();
    await deletion;
    first.images.dispose();
    storeFs.failUnlink = null;
    storeFs.holdUnlink = null;

    const second = await launch();

    expect((await second.images.get(stuck.hash)).bytes).toBeNull();
    expect(await folder()).toEqual(["cleared.json"]);
    second.images.dispose();
  });

  it("keeps the legacy import open across a sign-out's scoped delete, and retires it at a Clear", async () => {
    const legacy = image("an earlier build's partition");
    const first = await launch();
    await first.service.retireAccount({
      requestId: "retire-1",
      accountId: "account-1",
      accepted: () => undefined,
    });
    await first.service.flush();

    const status = await first.service.importLegacy({
      family: "images",
      scan: { kind: "status" },
    });
    expect(status).toEqual({
      kind: "kept",
      revision: revisionOf(first.service),
    });

    await first.service.clear({ requestId: "clear-1" });
    expect(
      await first.images.put(
        legacy.hash,
        legacy.bytes,
        status.kind === "kept" ? status.revision : -1,
      ),
    ).toEqual({ kind: "fenced", revision: revisionOf(first.service) });
    expect(await importImages(first.service, [legacy.hash])).toEqual({
      kind: "done",
    });
    first.images.dispose();

    const second = await launch();
    expect(
      await second.service.importLegacy({
        family: "images",
        scan: { kind: "status" },
      }),
    ).toEqual({ kind: "done" });
    expect(await readdir(join(root, "draft-images"))).toEqual(["cleared.json"]);
  });

  it("decides nothing while the ledger is unreadable, and takes the images in once it reads", async () => {
    const legacy = image("an earlier build's partition");
    const first = await launch();
    await first.service.retireAccount({
      requestId: "retire-1",
      accountId: "account-1",
      accepted: () => undefined,
    });
    await first.service.flush();
    first.images.dispose();
    control.readFileError = (path) =>
      basename(path) === "import.json"
        ? Object.assign(new Error("i/o error"), { code: "EIO" })
        : null;

    const second = await launch();
    expect(second.service.clearFence()).toBeNull();
    expect(await importImages(second.service, [legacy.hash])).toEqual({
      kind: "unsettled",
    });

    const ledgerReady = new Promise<void>((resolve) => {
      const stop = second.service.onChange((change) => {
        if (change.kind !== "ledger-ready") return;
        stop();
        resolve();
      });
    });
    control.readFileError = () => null;
    // The unreadable startup read scheduled a retry; one advance fires it.
    clock.advance(60_000);
    await ledgerReady;
    await second.images.put(
      legacy.hash,
      legacy.bytes,
      revisionOf(second.service),
    );
    expect(await importImages(second.service, [legacy.hash])).toEqual({
      kind: "done",
    });
    expect(
      JSON.parse(
        await readFile(join(root, "draft-images", "imported.json"), "utf8"),
      ),
    ).toEqual({ legacyPinned: [legacy.hash] });
  });
});

describe("legacy images between their put and their import", () => {
  it("keeps the source of an image a collection took after its put, and takes it once it is put again", async () => {
    const legacy = image("an earlier build's partition");
    const { service, images } = await launch();
    await images.put(legacy.hash, legacy.bytes, revisionOf(service));
    // Nothing roots it yet: a collection between the put and the import takes it.
    expect(await images.collect(() => Promise.resolve(ROOTS_NOTHING))).toEqual({
      kind: "collected",
      hashes: [legacy.hash],
    });

    expect(await importImages(service, [legacy.hash])).toMatchObject({
      kind: "kept",
    });

    await images.put(legacy.hash, legacy.bytes, revisionOf(service));
    expect(await importImages(service, [legacy.hash])).toEqual({
      kind: "done",
    });
    expect(await images.collect(() => Promise.resolve(ROOTS_NOTHING))).toEqual({
      kind: "collected",
      hashes: [],
    });
    expect((await images.get(legacy.hash)).bytes).not.toBeNull();
  });

  it("collects nothing when a legacy source turns out unreadable while the windows are polled", async () => {
    const pasted = image("pasted");
    const { service, images } = await launch();
    await images.put(pasted.hash, pasted.bytes, revisionOf(service));

    const outcome = await images.collect(async () => {
      await service.importLegacy({
        family: "drafts",
        scan: { kind: "unavailable" },
      });
      return ROOTS_NOTHING;
    });

    expect(outcome).toEqual({
      kind: "held",
      reason: "legacy source unreadable",
    });
    expect((await images.get(pasted.hash)).bytes).not.toBeNull();
  });

  it("starts, and clears, while the image folder cannot be read with the images' import staged", async () => {
    const legacy = image("an earlier build's partition");
    const first = await launch();
    await first.images.put(
      legacy.hash,
      legacy.bytes,
      revisionOf(first.service),
    );
    await importImages(first.service, [legacy.hash]);
    // Main stopped after the images' apply, before its stage's proven removal.
    const ledger = JSON.parse(
      await readFile(join(root, "import.json"), "utf8"),
    );
    await writeLegacyStage(
      root,
      "images",
      ledger.legacyMarks.images.generation,
      {
        hashes: [legacy.hash],
      },
    );
    first.images.dispose();
    await chmod(join(root, "draft-images"), 0o000);

    const second = await launch();
    await second.service.clear({ requestId: "clear-1" });
    expect(
      await second.service.importLegacy({
        family: "images",
        scan: { kind: "status" },
      }),
    ).toEqual({ kind: "done" });
  });

  it("keeps a legacy image while the sends naming it are still staged, after the drafts and the stash are done", async () => {
    const legacy = image("a 1.5.x handoff's only copy");
    const { service, images } = await launch();
    service.registerLegacyFamily(
      "stash",
      stashLegacyApplier(new PerWindowState(null)),
    );
    // The sends file cannot take the batch: it stays staged.
    service.registerLegacyFamily("sends", {
      prepare: (batch) => Promise.resolve(batch),
      apply: () => Promise.reject(new Error("the sends file is not writable")),
    });
    await images.put(legacy.hash, legacy.bytes, revisionOf(service));
    expect(await importImages(service, [legacy.hash])).toEqual({
      kind: "done",
    });
    const decided: LegacyImportRequest[] = [
      {
        family: "drafts",
        scan: {
          kind: "complete",
          batch: {
            records: [
              {
                key: "traycer-gui-app:composer-drafts-by-task",
                record: { version: 1, state: { drafts: { "e:c": "1.5.x" } } },
                entries: [{ path: ["drafts", "e:c"], value: "1.5.x" }],
              },
            ],
          },
        },
      },
      {
        family: "stash",
        scan: { kind: "complete", batch: { windowId: "w1", rows: [{}] } },
      },
    ];
    for (const request of decided) {
      expect(await service.importLegacy(request)).toEqual({ kind: "done" });
    }
    expect(
      await service.importLegacy({
        family: "sends",
        scan: {
          kind: "complete",
          batch: { entries: { "traycer-gui-app:pending-sandbox-sends": "{}" } },
        },
      }),
    ).toEqual({ kind: "unsettled" });

    expect(await images.collect(() => Promise.resolve(ROOTS_NOTHING))).toEqual({
      kind: "collected",
      hashes: [],
    });
  });
});
