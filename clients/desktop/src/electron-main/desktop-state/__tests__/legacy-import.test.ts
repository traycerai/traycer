import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LegacyImportRequest } from "@traycer-clients/shared/legacy-import";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateFs,
} from "../desktop-state-service";
import { FakeClock, RecordingLogger } from "./desktop-state-test-support";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";
const STAGE = "legacy-drafts.staged.json";

/** The folder's faults: a test turns each on and off. */
const faults = {
  /** The folder sync fails: a rename landed, unproven. */
  sync: false,
  /** The folder sync fails after a write to a file whose name matches. */
  syncAfter: null as RegExp | null,
  /** A write to a file whose name matches fails before its rename. */
  write: null as RegExp | null,
};

let lastWritten = "";

const fs: DesktopStateFs = {
  ...nodeDesktopStateFs,
  writeFile: async (path, data) => {
    if (faults.write?.test(basename(path)) === true) throw new Error("EIO");
    lastWritten = basename(path);
    await nodeDesktopStateFs.writeFile(path, data);
  },
  syncDirectory: async (path) => {
    if (faults.sync || faults.syncAfter?.test(lastWritten) === true)
      throw new Error("EIO");
    await nodeDesktopStateFs.syncDirectory(path);
  },
};

let directory = "";
let clock: FakeClock;

async function launch(): Promise<DesktopStateService> {
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock,
    logger: new RecordingLogger(),
  });
  await service.load();
  await service.recoverLegacy();
  return service;
}

function drafts(text: string): LegacyImportRequest {
  return {
    family: "drafts",
    scan: {
      kind: "complete",
      batch: {
        records: [
          {
            key: COMPOSER_KEY,
            record: { version: 1, state: { drafts: { "epic:chat": text } } },
            entries: [{ path: ["drafts", "epic:chat"], value: text }],
          },
        ],
      },
    },
  };
}

function composerDrafts(service: DesktopStateService): unknown {
  const [record] = service.deviceRecordValues([COMPOSER_KEY]);
  return record === null || record === undefined ? null : record.state;
}

async function marks(): Promise<Record<string, unknown>> {
  const ledger = JSON.parse(
    await readFile(join(directory, "import.json"), "utf8"),
  );
  return ledger.legacyMarks ?? {};
}

/** Runs every retry the clock owes, as time passes, each to its end. */
async function passTime(service: DesktopStateService): Promise<void> {
  for (let step = 0; step < 5; step += 1) {
    clock.advance(60_000);
    await service.flush();
  }
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "legacy-import-"));
  clock = new FakeClock(1_000);
  faults.sync = false;
  faults.syncAfter = null;
  faults.write = null;
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("the legacy import's publication", () => {
  it("deletes unread a stage no mark names, and takes the family in at the next ask", async () => {
    await launch();
    // Main stopped after the stage, before the mark's rename.
    await writeFile(
      join(directory, STAGE),
      JSON.stringify({
        formatVersion: 1,
        generation: 0,
        body: { batch: { records: [] } },
      }),
    );

    const next = await launch();
    expect(await readdir(directory)).not.toContain(STAGE);
    expect(composerDrafts(next)).toBeNull();
    expect(await next.importLegacy(drafts("1.5.x"))).toEqual({ kind: "done" });
    expect(composerDrafts(next)).toEqual({ drafts: { "epic:chat": "1.5.x" } });
  });

  it("applies nothing while the mark's sync is unproven, and finishes once it is", async () => {
    const service = await launch();
    // The stage is proven; the ledger's rename lands unproven.
    faults.syncAfter = /^import\./u;
    expect(await service.importLegacy(drafts("1.5.x"))).toEqual({
      kind: "kept",
      revision: 0,
    });
    expect(composerDrafts(service)).toBeNull();
    expect(await readdir(directory)).toContain(STAGE);

    faults.syncAfter = null;
    await passTime(service);
    expect(composerDrafts(service)).toEqual({
      drafts: { "epic:chat": "1.5.x" },
    });
    expect(
      await service.importLegacy({
        family: "drafts",
        scan: { kind: "status" },
      }),
    ).toEqual({ kind: "done" });
    expect(await readdir(directory)).not.toContain(STAGE);
  });

  it("marks nothing for an empty scan or one that could not be read, and one mark per family after", async () => {
    const service = await launch();
    const empty: LegacyImportRequest = {
      family: "drafts",
      scan: { kind: "complete", batch: { records: [] } },
    };
    expect(await service.importLegacy(empty)).toMatchObject({ kind: "kept" });
    expect(
      await service.importLegacy({
        family: "drafts",
        scan: { kind: "unavailable" },
      }),
    ).toMatchObject({ kind: "kept" });
    expect(service.legacyImageCollection().held).toBe(true);
    expect(await service.importLegacy(drafts("visible later"))).toEqual({
      kind: "done",
    });
    await service.importLegacy(drafts("again"));
    expect(Object.keys(await marks())).toEqual(["drafts"]);
  });

  it("retires a pending family at a Clear, and unlinks its stage only once the Clear's sync is proven", async () => {
    const service = await launch();
    // The record cannot be written: the mark is on disk, the apply owed.
    faults.write = /^composer-drafts/u;
    expect(await service.importLegacy(drafts("1.5.x"))).toMatchObject({
      kind: "kept",
    });
    expect(await readdir(directory)).toContain(STAGE);

    faults.sync = true;
    await service.clear({ requestId: "clear" });
    // The Clear's rename landed, unproven: the stage stays.
    expect(await readdir(directory)).toContain(STAGE);

    faults.sync = false;
    faults.write = null;
    await passTime(service);
    expect(await readdir(directory)).not.toContain(STAGE);
    expect((await marks()).drafts).toMatchObject({ state: "retired" });
    expect(composerDrafts(service)).toBeNull();
    expect(
      await service.importLegacy({
        family: "drafts",
        scan: { kind: "status" },
      }),
    ).toEqual({ kind: "done" });
  });

  it("is consistent after a stop with a mark on disk and a Clear whose sync is unproven", async () => {
    const service = await launch();
    faults.write = /^composer-drafts/u;
    await service.importLegacy(drafts("1.5.x"));
    faults.sync = true;
    await service.clear({ requestId: "clear" });
    // Main stops here.
    faults.sync = false;
    faults.write = null;

    const next = await launch();
    expect(await readdir(directory)).not.toContain(STAGE);
    expect(composerDrafts(next)).toBeNull();
    expect(
      await next.importLegacy({ family: "drafts", scan: { kind: "status" } }),
    ).toEqual({ kind: "done" });
  });

  it("takes in a stage main stopped before applying, before any window is served", async () => {
    const service = await launch();
    faults.write = /^composer-drafts/u;
    await service.importLegacy(drafts("1.5.x"));
    // Main stops with the mark on disk and the apply owed.
    faults.write = null;

    const next = await launch();
    expect(composerDrafts(next)).toEqual({ drafts: { "epic:chat": "1.5.x" } });
    expect(await readdir(directory)).not.toContain(STAGE);
  });
});
