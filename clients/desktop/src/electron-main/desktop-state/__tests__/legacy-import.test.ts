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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  LegacyBatch,
  LegacyFamily,
  LegacyImportRequest,
} from "@traycer-clients/shared/legacy-import";
import { parseJsonValue } from "../../../ipc-contracts/window-state-parsers";
import type { PerWindowLandingDraft } from "../../../ipc-contracts/window-types";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import {
  PerWindowState,
  type PerWindowStateChange,
} from "../../windows/per-window-state";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { stashLegacyApplier } from "../legacy-appliers";
import type { LandingSendsRequest } from "@traycer-clients/shared/landing-send-operations";
import {
  LANDING_SENDS_FILE_NAME,
  LandingSendStore,
  type LandingDraftCopies,
} from "../landing-send-store";
import { nodeUndeliveredSendsFs } from "../undelivered-sends-store";
import { registerLandingSendsIpc } from "../../ipc/landing-sends-ipc";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateFs,
} from "../desktop-state-service";
import {
  FakeClock,
  RecordingLogger,
  writeLegacyStage,
} from "./desktop-state-test-support";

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
  /** An unlink of a file whose name matches fails. */
  unlink: null as RegExp | null,
  /** A read of a file whose name matches fails. */
  read: null as RegExp | null,
  /** The folder cannot be listed. */
  list: false,
};

let lastWritten = "";

const fs: DesktopStateFs = {
  ...nodeDesktopStateFs,
  readdir: async (path) => {
    if (faults.list) throw new Error("EIO");
    return nodeDesktopStateFs.readdir(path);
  },
  readFile: async (path) => {
    if (faults.read?.test(basename(path)) === true) throw new Error("EIO");
    return nodeDesktopStateFs.readFile(path);
  },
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
  unlink: async (path) => {
    if (faults.unlink?.test(basename(path)) === true) throw new Error("EBUSY");
    await nodeDesktopStateFs.unlink(path);
  },
};

let directory = "";
let windowsDirectory = "";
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

interface WindowsLaunch {
  readonly service: DesktopStateService;
  readonly windows: DesktopStateStore;
  readonly perWindow: PerWindowState;
}

/** As desktop startup builds it: the service, then the windows' file and the stash's applier. */
function launchWithWindows(): Promise<WindowsLaunch> {
  return launchWithWindowsIn(windowsDirectory);
}

async function launchWithWindowsIn(
  windowsFolder: string,
): Promise<WindowsLaunch> {
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock,
    logger: new RecordingLogger(),
  });
  await service.load();
  const windows = new DesktopStateStore({
    filePath: join(windowsFolder, "desktop-windows.json"),
    logger: new RecordingLogger(),
  });
  await windows.load();
  const perWindow = new PerWindowState(windows);
  service.registerLegacyFamily("stash", stashLegacyApplier(perWindow, service));
  await service.recoverLegacy();
  return { service, windows, perWindow };
}

/**
 * An earlier launch saved `rows` in `w1` with their stash receipt, and
 * stopped before removing the stage.
 */
async function saveStashKeepingStage(rows: readonly StashRow[]): Promise<void> {
  const first = await launchWithWindows();
  faults.unlink = /^legacy-stash/u;
  await first.service.importLegacy(stash(rows));
  faults.unlink = null;
  stopMain();
}

/**
 * An earlier launch staged `rows` under a durable mark and stopped before any
 * window file took them. Its window store retries its write on a real timer,
 * so that file is one nothing else reads, and stays unwritable.
 */
async function stageUnappliedStash(rows: readonly StashRow[]): Promise<void> {
  const stopped = join(directory, "stopped-windows");
  await mkdir(stopped, { mode: 0o500 });
  const first = await launchWithWindowsIn(stopped);
  expect(await first.service.importLegacy(stash(rows))).toEqual({
    kind: "unsettled",
  });
  stopMain();
}

interface HeldDeliveriesLaunch extends WindowsLaunch {
  readonly deliveries: LandingSendStore;
  /** Main's copies, as the landing sends' channel judges a call by them. */
  readonly copies: LandingDraftCopies;
  /** Every change the windows heard, from before the legacy recovery on. */
  readonly changes: PerWindowStateChange[];
  /** The deliveries read from the next try on. */
  readable(): void;
}

const openedDeliveries: LandingSendStore[] = [];

/**
 * As desktop startup builds it, the landing deliveries bound before the
 * stash's applier, their file unreadable until `readable`.
 */
async function launchWithHeldDeliveries(): Promise<HeldDeliveriesLaunch> {
  const windows = new DesktopStateStore({
    filePath: join(windowsDirectory, "desktop-windows.json"),
    logger: new RecordingLogger(),
  });
  await windows.load();
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock,
    logger: new RecordingLogger(),
  });
  await service.load();
  let unread = true;
  const deliveries = new LandingSendStore({
    directory,
    fs: {
      ...nodeUndeliveredSendsFs,
      readFile: (path) => {
        if (unread && basename(path) === LANDING_SENDS_FILE_NAME)
          throw Object.assign(new Error("EIO"), { code: "EIO" });
        return nodeUndeliveredSendsFs.readFile(path);
      },
    },
    clock,
    logger: new RecordingLogger(),
    ledger: service,
  });
  openedDeliveries.push(deliveries);
  deliveries.load();
  const perWindow = new PerWindowState(windows);
  perWindow.bindDeliveredLandingDrafts(deliveries);
  const copies: LandingDraftCopies = {
    fingerprint: () => null,
    kept: (draftId) => perWindow.holdsLandingDraft(draftId),
  };
  deliveries.attachWindows(() => ["w1"], copies);
  const changes: PerWindowStateChange[] = [];
  perWindow.on("change", (change) => changes.push(change));
  // As the desktop state's channel hears a proven Clear.
  service.onChange((change) => {
    if (change.kind === "cleared")
      void perWindow.clearLandingDrafts(change.revision);
  });
  service.registerLegacyFamily("stash", stashLegacyApplier(perWindow, service));
  await service.recoverLegacy();
  return {
    service,
    windows,
    perWindow,
    deliveries,
    copies,
    changes,
    readable: () => {
      unread = false;
    },
  };
}

/**
 * `landing-sends.json` as an earlier launch left it: `draftId` delivered as
 * an empty doc at revision 1, and its retirement decided at `decidedAt`
 * where not `null`.
 */
async function writeDelivered(
  draftId: string,
  decidedAt: number | null,
): Promise<void> {
  await writeFile(
    join(directory, LANDING_SENDS_FILE_NAME),
    `${JSON.stringify({
      formatVersion: 1,
      generation: 0,
      body: {
        stamps: {},
        deliveries: [
          {
            draftId,
            epicId: "epic-1",
            fingerprint: landingDraftContentFingerprint({ type: "doc" }),
            revision: 1,
          },
        ],
        deliveryRevision: decidedAt ?? 1,
        retiring:
          decidedAt === null ? {} : { [draftId]: { revision: 1, decidedAt } },
      },
    })}\n`,
  );
}

/** The draft ids each landing restore told a window of, in order. */
function restoredIds(changes: readonly PerWindowStateChange[]): unknown[] {
  return changes
    .filter(({ origin }) => origin === "landing-restore")
    .map(({ snapshot }) => snapshot.landingDraftsRestored);
}

/** A landing draft the window wrote itself, as an empty doc. */
function ownDraft(id: string): PerWindowLandingDraft {
  return {
    id,
    content: { type: "doc" },
    selection: null,
    lastTouchedAt: 0,
    settings: null,
    composerMode: null,
    workspace: null,
    closed: null,
  };
}

function shownIds(perWindow: PerWindowState): string[] {
  return perWindow.landingProjection("w1").landingDrafts.map(({ id }) => id);
}

type StashRow = LegacyBatch<"stash">["rows"][number];

function landingRow(id: string, content: StashRow): StashRow {
  return {
    id,
    content,
    selection: null,
    lastTouchedAt: 0,
    settings: null,
    runSettingsKey: null,
    composerMode: null,
    workspace: null,
    closed: null,
  };
}

function stash(rows: readonly StashRow[]): LegacyImportRequest {
  return {
    family: "stash",
    scan: { kind: "complete", batch: { windowId: "w1", rows: [...rows] } },
  };
}

function status(family: LegacyFamily): LegacyImportRequest {
  return { family, scan: { kind: "status" } };
}

/** The ids of `w1`'s saved landing drafts, as the file on disk holds them. */
async function savedStashIds(): Promise<string[]> {
  const file = JSON.parse(
    await readFile(join(windowsDirectory, "desktop-windows.json"), "utf8"),
  );
  return (file.windows?.w1?.landingDrafts ?? []).map(
    (row: { id: string }) => row.id,
  );
}

/** Content as deep as a stash batch the import admits may carry. */
function deepestAdmittedContent(): StashRow {
  let content: StashRow = { type: "doc" };
  for (;;) {
    const deeper: StashRow = { type: "doc", content: [content] };
    if (parseJsonValue(stash([landingRow("deep", deeper)]).scan) === undefined)
      return content;
    content = deeper;
  }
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

/** Main stops: no retry it owed runs again. */
function stopMain(): void {
  clock = new FakeClock(clock.now());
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
  windowsDirectory = join(directory, "windows");
  await mkdir(windowsDirectory);
  clock = new FakeClock(1_000);
  faults.sync = false;
  faults.syncAfter = null;
  faults.write = null;
  faults.unlink = null;
  faults.read = null;
  faults.list = false;
});

afterEach(async () => {
  for (const deliveries of openedDeliveries.splice(0)) deliveries.dispose();
  await chmod(windowsDirectory, 0o700);
  await rm(directory, { recursive: true, force: true });
});

describe("the legacy import's publication", () => {
  it("deletes unread a stage no mark names, and takes the family in at the next ask", async () => {
    await launch();
    // Main stopped after the stage, before the mark's rename.
    await writeLegacyStage(directory, "drafts", 0, { records: [] });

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
      kind: "unsettled",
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
    // A degraded first launch reads nothing of any family.
    const empty: readonly LegacyImportRequest[] = [
      { family: "drafts", scan: { kind: "complete", batch: { records: [] } } },
      { family: "sends", scan: { kind: "complete", batch: { entries: {} } } },
      { family: "images", scan: { kind: "complete", batch: { hashes: [] } } },
      stash([]),
    ];
    for (const request of empty) {
      expect(await service.importLegacy(request)).toMatchObject({
        kind: "kept",
      });
      expect(
        await service.importLegacy({
          family: request.family,
          scan: { kind: "unavailable" },
        }),
      ).toMatchObject({ kind: "kept" });
    }
    expect(await readdir(directory)).not.toContain("import.json");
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
    expect(await service.importLegacy(drafts("1.5.x"))).toEqual({
      kind: "unsettled",
    });
    expect(await readdir(directory)).toContain(STAGE);

    faults.sync = true;
    const clearing = service.clear({ requestId: "clear" });
    await service.flush();
    // The Clear's rename landed, unproven: the stage stays.
    expect(await readdir(directory)).toContain(STAGE);

    faults.sync = false;
    faults.write = null;
    await passTime(service);
    await clearing;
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
    void service.clear({ requestId: "clear" });
    await service.flush();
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

describe("the legacy import's destinations and cutoffs", () => {
  it("gives no window authority over a Clear until its sync is proven, so a power loss before it loses nothing", async () => {
    const service = await launch();
    // A first launch: no ledger yet.
    expect(await readdir(directory)).not.toContain("import.json");
    // The Clear's ledger rename lands; its folder sync fails.
    faults.syncAfter = /^import\./u;
    const clearing = service.clear({ requestId: "clear" });
    let replied = false;
    void clearing.then(() => {
      replied = true;
    });
    await service.flush();
    // The reply is what lets Settings sweep Chromium: it waits.
    expect(replied).toBe(false);
    expect(await service.importLegacy(status("drafts"))).toEqual({
      kind: "unsettled",
    });
    expect(await service.importLegacy(drafts("1.5.x"))).toEqual({
      kind: "unsettled",
    });

    // Power is lost: the folder is as it was before the Clear, with no ledger.
    faults.syncAfter = null;
    await rm(join(directory, "import.json"));
    const next = await launch();
    expect(await next.importLegacy(drafts("1.5.x"))).toEqual({ kind: "done" });
    expect(composerDrafts(next)).toEqual({ drafts: { "epic:chat": "1.5.x" } });
  });

  it("takes none of a scan in for a record removed whole before its publication, even one that held nothing", async () => {
    const service = await launch();
    // The renderer's scan is read; the whole record is removed before it
    // reaches main.
    const scanned = drafts("1.5.x");
    await service.removeItem({
      requestId: "remove-composer",
      id: { key: COMPOSER_KEY, accountId: null },
      clearRevision: service.publishedClearRevision(),
    });
    expect(await service.importLegacy(scanned)).toEqual({ kind: "done" });
    expect(composerDrafts(service)).toBeNull();

    const next = await launch();
    expect(composerDrafts(next)).toBeNull();
  });

  it("keeps the stash staged and its source kept while its window file cannot be saved, however many tries fail", async () => {
    const { service } = await launchWithWindows();
    await chmod(windowsDirectory, 0o500);
    expect(
      await service.importLegacy(
        stash([landingRow("stash-a", { type: "doc" })]),
      ),
    ).toEqual({ kind: "unsettled" });
    await passTime(service);
    expect(await service.importLegacy(status("stash"))).toEqual({
      kind: "unsettled",
    });
    expect(await readdir(directory)).toContain("legacy-stash.staged.json");

    await chmod(windowsDirectory, 0o700);
    await passTime(service);
    expect(await service.importLegacy(status("stash"))).toEqual({
      kind: "done",
    });
    expect(await savedStashIds()).toEqual(["stash-a"]);
  });

  it("recovers a staged stash row as deep as the import admits after main stopped before applying it", async () => {
    const { service } = await launchWithWindows();
    await chmod(windowsDirectory, 0o500);
    await service.importLegacy(
      stash([
        landingRow("deep", deepestAdmittedContent()),
        landingRow("plain", { type: "doc" }),
      ]),
    );
    // Main stops with the mark on disk and the apply owed.
    await chmod(windowsDirectory, 0o700);

    const next = await launchWithWindows();
    expect(await savedStashIds()).toEqual(["deep", "plain"]);
    expect(await next.service.importLegacy(status("stash"))).toEqual({
      kind: "done",
    });
  });

  it("takes back the mark of a stage it cannot read, keeping the source for the next ask", async () => {
    const service = await launch();
    faults.write = /^composer-drafts/u;
    await service.importLegacy(drafts("1.5.x"));
    faults.write = null;
    // The marked stage holds bytes this build cannot read as a batch.
    const mark = (await marks()).drafts as { generation: number };
    await writeLegacyStage(directory, "drafts", mark.generation, {
      records: "not records",
    });

    const next = await launch();
    expect(composerDrafts(next)).toBeNull();
    expect(await next.importLegacy(status("drafts"))).toMatchObject({
      kind: "kept",
    });
    expect(await next.importLegacy(drafts("1.5.x"))).toEqual({ kind: "done" });
    expect(composerDrafts(next)).toEqual({ drafts: { "epic:chat": "1.5.x" } });
  });

  it("answers no status from a stage recovery has not finished, and never takes a mark back inside one", async () => {
    const service = await launch();
    faults.write = /^composer-drafts/u;
    await service.importLegacy(drafts("1.5.x"));
    faults.write = null;
    const mark = (await marks()).drafts as { generation: number };
    await writeLegacyStage(directory, "drafts", mark.generation, {
      records: "not records",
    });
    // The next launch cannot write the ledger that takes the mark back.
    faults.write = /^import\./u;
    const next = await launch();
    faults.write = null;

    expect(await next.importLegacy(status("drafts"))).toEqual({
      kind: "unsettled",
    });
    await passTime(next);
    expect(await next.importLegacy(drafts("1.5.x"))).toEqual({ kind: "done" });
    expect(composerDrafts(next)).toEqual({ drafts: { "epic:chat": "1.5.x" } });
  });

  it("keeps a record removed whole before the publication out of it, whatever scoped delete came after", async () => {
    const service = await launch();
    const scanned = drafts("1.5.x");
    await service.removeItem({
      requestId: "remove-composer",
      id: { key: COMPOSER_KEY, accountId: null },
      clearRevision: service.publishedClearRevision(),
    });
    await service.removeItem({
      requestId: "remove-interviews",
      id: { key: "traycer-gui-app:interview-drafts-by-task", accountId: null },
      clearRevision: service.publishedClearRevision(),
    });
    expect(await service.importLegacy(scanned)).toEqual({ kind: "done" });
    expect(composerDrafts(service)).toBeNull();
  });

  it("takes in no stash row until main has read its deliveries, then none it delivered", async () => {
    // An earlier send delivered "stash-sent" as the stash holds it.
    await writeDelivered("stash-sent", null);
    const { service, perWindow, changes, readable } =
      await launchWithHeldDeliveries();
    expect(
      await service.importLegacy(
        stash([
          landingRow("stash-kept", { type: "doc" }),
          landingRow("stash-sent", { type: "doc" }),
        ]),
      ),
    ).toEqual({ kind: "unsettled" });
    expect(perWindow.get("w1").landingDrafts).toEqual([]);
    expect(restoredIds(changes)).toEqual([]);
    expect(await readdir(directory)).toContain("legacy-stash.staged.json");

    readable();
    await passTime(service);
    expect(await savedStashIds()).toEqual(["stash-kept"]);
    expect(restoredIds(changes)).toEqual([["stash-kept"]]);
    expect(await service.importLegacy(status("stash"))).toEqual({
      kind: "done",
    });
  });

  it("gives a window none of a pending stash's saved rows while main cannot read its deliveries, then none it delivered", async () => {
    // An earlier launch saved the rows and their receipt, and stopped before
    // removing the stage.
    const first = await launchWithWindows();
    faults.unlink = /^legacy-stash/u;
    await first.service.importLegacy(
      stash([
        landingRow("stash-kept", { type: "doc" }),
        landingRow("stash-sent", { type: "doc" }),
      ]),
    );
    faults.unlink = null;
    stopMain();
    expect(await savedStashIds()).toEqual(["stash-kept", "stash-sent"]);
    // A send of "stash-sent" landed; its removal from the window file did not.
    await writeDelivered("stash-sent", null);

    const { service, windows, perWindow, changes, readable } =
      await launchWithHeldDeliveries();
    // The first snapshot a window is given, by its ask or the ready push.
    expect(shownIds(perWindow)).toEqual([]);
    expect(restoredIds(changes)).toEqual([]);
    // The window's own write names no row it was never shown, and drops none.
    await perWindow.update("w1", { landingDrafts: [] });
    expect(shownIds(perWindow)).toEqual([]);

    readable();
    await passTime(service);
    expect(shownIds(perWindow)).toEqual(["stash-kept"]);
    expect(restoredIds(changes)).toEqual([["stash-kept"]]);
    await windows.flush();
    expect(await savedStashIds()).toEqual(["stash-kept"]);
    expect(await service.importLegacy(status("stash"))).toEqual({
      kind: "done",
    });
  });

  it("keeps a delivery a pending stash could still present, through acknowledgements and a retire, until the stash is applied", async () => {
    await stageUnappliedStash([
      landingRow("stash-kept", { type: "doc" }),
      landingRow("stash-sent", { type: "doc" }),
    ]);
    await writeDelivered("stash-sent", null);

    // The deliveries read; the stash's retry still cannot write the window file.
    await chmod(windowsDirectory, 0o500);
    const { service, deliveries, copies, changes, readable } =
      await launchWithHeldDeliveries();
    readable();
    await passTime(service);
    expect(deliveries.deliveriesRead()).toBe(true);
    expect(await readdir(directory)).toContain("legacy-stash.staged.json");

    // The window hears every revision and asks to retire the draft, as its
    // channel asks.
    const ask = (request: LandingSendsRequest): string =>
      deliveries.call(request, "w1", copies).response.kind;
    expect(ask({ kind: "ack", revision: 1 })).toBe("acknowledged");
    expect(ask({ kind: "retire", draftId: "stash-sent", revision: 1 })).toBe(
      "kept",
    );
    expect(ask({ kind: "ack", revision: 2 })).toBe("acknowledged");
    expect(ask({ kind: "retired", draftId: "stash-sent", revision: 1 })).toBe(
      "retired",
    );
    expect(deliveries.deliveredFingerprints("stash-sent").size).toBe(1);

    await chmod(windowsDirectory, 0o700);
    await passTime(service);
    expect(await savedStashIds()).toEqual(["stash-kept"]);
    expect(restoredIds(changes)).toEqual([["stash-kept"]]);
  });

  it("keeps every delivery while a pending stash's stage cannot be read, and none it delivered is taken in once it reads", async () => {
    await stageUnappliedStash([
      landingRow("stash-kept", { type: "doc" }),
      landingRow("stash-sent", { type: "doc" }),
    ]);
    await writeDelivered("stash-sent", null);

    faults.read = /^legacy-stash/u;
    const { service, deliveries, copies, changes, readable } =
      await launchWithHeldDeliveries();
    readable();
    await passTime(service);
    expect(deliveries.deliveriesRead()).toBe(true);
    // Any draft may be one of the stage's rows.
    deliveries.call({ kind: "ack", revision: 1 }, "w1", copies);
    expect(
      deliveries.call(
        { kind: "retire", draftId: "stash-sent", revision: 1 },
        "w1",
        copies,
      ).response.kind,
    ).toBe("kept");

    faults.read = null;
    await passTime(service);
    expect(await savedStashIds()).toEqual(["stash-kept"]);
    expect(restoredIds(changes)).toEqual([["stash-kept"]]);
  });

  it("shows a window its own drafts while an unreadable stash stage has saved none of its rows and the deliveries are unread", async () => {
    const first = await launchWithWindows();
    await first.perWindow.update("w1", { landingDrafts: [ownDraft("own")] });
    stopMain();
    await stageUnappliedStash([landingRow("stash-sent", { type: "doc" })]);
    await writeDelivered("stash-sent", null);

    faults.read = /^legacy-stash/u;
    const { perWindow } = await launchWithHeldDeliveries();
    expect(shownIds(perWindow)).toEqual(["own"]);
  });

  it("shows no row while an unreadable stash stage's receipt is saved and the deliveries are unread, then all but the delivered", async () => {
    const first = await launchWithWindows();
    await first.perWindow.update("w1", { landingDrafts: [ownDraft("own")] });
    faults.unlink = /^legacy-stash/u;
    await first.service.importLegacy(
      stash([
        landingRow("stash-kept", { type: "doc" }),
        landingRow("stash-sent", { type: "doc" }),
      ]),
    );
    faults.unlink = null;
    stopMain();
    await writeDelivered("stash-sent", null);

    faults.read = /^legacy-stash/u;
    const { service, perWindow, readable } = await launchWithHeldDeliveries();
    // Any of the window's rows may be the stage's.
    expect(shownIds(perWindow)).toEqual([]);

    faults.read = null;
    readable();
    await passTime(service);
    expect(shownIds(perWindow)).toEqual(["own", "stash-kept"]);
  });

  it("shows no row a Clear retires while main cannot read its deliveries, before or after it empties the windows", async () => {
    await saveStashKeepingStage([
      landingRow("stash-kept", { type: "doc" }),
      landingRow("stash-sent", { type: "doc" }),
    ]);
    await writeDelivered("stash-sent", null);
    const { service, perWindow, changes } = await launchWithHeldDeliveries();

    await service.clear({ requestId: "clear" });
    await passTime(service);
    expect(restoredIds(changes)).toEqual([]);
    expect(shownIds(perWindow)).toEqual([]);
  });

  it("keeps a saved stash row from renderers through a ledger unreadable at launch, while the deliveries stay unread", async () => {
    await saveStashKeepingStage([
      landingRow("stash-kept", { type: "doc" }),
      landingRow("stash-sent", { type: "doc" }),
    ]);
    await writeDelivered("stash-sent", null);
    faults.read = /^import\.json$/u;
    const { service, perWindow, changes } = await launchWithHeldDeliveries();
    expect(shownIds(perWindow)).toEqual([]);

    faults.read = null;
    await passTime(service);
    // The ledger read; the stage still waits on the deliveries.
    expect(await readdir(directory)).toContain("legacy-stash.staged.json");
    expect(shownIds(perWindow)).toEqual([]);
    expect(restoredIds(changes)).toEqual([]);
  });

  it("keeps no delivery for a stage the folder could not list once its ledger reads and no stage is found", async () => {
    await writeDelivered("draft-a", null);
    faults.list = true;
    faults.read = /^import\.json$/u;
    const { service, perWindow } = await launchWithHeldDeliveries();
    expect(perWindow.holdsLandingDraft("draft-a")).toBe(true);

    faults.list = false;
    faults.read = null;
    await passTime(service);
    expect(perWindow.holdsLandingDraft("draft-a")).toBe(false);
  });

  it("keeps every delivery while a stage taken back unread leaves its source to be taken in again, across a relaunch, until a scan finds it empty", async () => {
    await stageUnappliedStash([landingRow("stash-sent", { type: "doc" })]);
    // The stage holds bytes this build cannot read as a batch.
    const mark = (await marks()).stash as { generation: number };
    await writeLegacyStage(directory, "stash", mark.generation, {
      rows: "not rows",
    });
    await writeDelivered("stash-sent", null);

    const next = await launchWithHeldDeliveries();
    next.readable();
    await passTime(next.service);
    expect(await marks()).not.toHaveProperty("stash");
    next.deliveries.call({ kind: "ack", revision: 1 }, "w1", next.copies);
    expect(
      next.deliveries.call(
        { kind: "retire", draftId: "stash-sent", revision: 1 },
        "w1",
        next.copies,
      ).response.kind,
    ).toBe("kept");

    stopMain();
    const relaunched = await launchWithHeldDeliveries();
    relaunched.readable();
    await passTime(relaunched.service);
    expect(relaunched.perWindow.holdsLandingDraft("stash-sent")).toBe(true);
    // The source, intact, is taken in again: the row it delivered is not.
    expect(
      await relaunched.service.importLegacy(
        stash([landingRow("stash-sent", { type: "doc" })]),
      ),
    ).toEqual({ kind: "done" });
    expect(await savedStashIds()).toEqual([]);
  });

  it("forgets a stage taken back unread once a complete scan finds its source empty", async () => {
    await stageUnappliedStash([landingRow("stash-sent", { type: "doc" })]);
    const mark = (await marks()).stash as { generation: number };
    await writeLegacyStage(directory, "stash", mark.generation, {
      rows: "not rows",
    });
    const { service, perWindow, readable } = await launchWithHeldDeliveries();
    readable();
    await passTime(service);
    expect(perWindow.holdsLandingDraft("stash-sent")).toBe(true);

    expect(await service.importLegacy(stash([]))).toMatchObject({
      kind: "kept",
    });
    expect(perWindow.holdsLandingDraft("stash-sent")).toBe(false);
  });

  it("tells the windows a delivery is no longer kept once the stash stage that held it settles", async () => {
    await stageUnappliedStash([landingRow("stash-sent", { type: "doc" })]);
    await writeDelivered("stash-sent", null);
    await chmod(windowsDirectory, 0o500);
    const { service, perWindow, deliveries, readable } =
      await launchWithHeldDeliveries();
    const views: unknown[] = [];
    registerLandingSendsIpc(
      {
        disposeFns: [],
        windowRegistry: {
          records: () => [{ windowId: "w1" }],
          on: () => undefined,
          off: () => undefined,
          getRecordByWebContentsId: () => ({ windowId: "w1" }),
        },
        handleSync: () => undefined,
        fanOut: (_channel, view) => views.push(view),
      },
      deliveries,
      perWindow,
    );
    readable();
    await passTime(service);
    expect(views.at(-1)).toMatchObject({
      deliveries: [{ draftId: "stash-sent", kept: true }],
    });

    // The stage applies with nothing left to put in the window.
    await chmod(windowsDirectory, 0o700);
    await passTime(service);
    expect(await readdir(directory)).not.toContain("legacy-stash.staged.json");
    expect(views.at(-1)).toMatchObject({
      deliveries: [{ draftId: "stash-sent", kept: false }],
    });
  });

  it("keeps a delivery and the retirement an earlier launch decided while a pending stash could present its draft", async () => {
    await stageUnappliedStash([
      landingRow("stash-kept", { type: "doc" }),
      landingRow("stash-sent", { type: "doc" }),
    ]);
    await writeDelivered("stash-sent", 2);

    // The stash's retry cannot write the window file while the window answers.
    await chmod(windowsDirectory, 0o500);
    const { service, deliveries, copies, changes, readable } =
      await launchWithHeldDeliveries();
    readable();
    await passTime(service);
    // The window hears the decision and stores its receipt.
    for (const request of [
      { kind: "ack", revision: 2 },
      { kind: "retired", draftId: "stash-sent", revision: 1 },
    ] as const)
      deliveries.call(request, "w1", copies);
    expect(deliveries.retiringDraft("stash-sent")).toBe(true);

    await chmod(windowsDirectory, 0o700);
    await passTime(service);
    expect(await savedStashIds()).toEqual(["stash-kept"]);
    expect(restoredIds(changes)).toEqual([["stash-kept"]]);
  });

  it("tells the window of stash rows another write saved after the apply's own write failed", async () => {
    const { service, perWindow } = await launchWithWindows();
    const changes: PerWindowStateChange[] = [];
    perWindow.on("change", (change) => changes.push(change));
    await chmod(windowsDirectory, 0o500);
    await service.importLegacy(stash([landingRow("stash-a", { type: "doc" })]));
    await chmod(windowsDirectory, 0o700);
    // Another window's write saves the file, the stash's rows and receipt with it.
    await perWindow.update("w2", { activeRoute: "/settings/general" });

    await passTime(service);
    expect(
      changes
        .filter(({ origin }) => origin === "landing-restore")
        .map(({ windowId, snapshot }) => [
          windowId,
          snapshot.landingDraftsRestored,
        ]),
    ).toEqual([["w1", ["stash-a"]]]);
    expect(await service.importLegacy(status("stash"))).toEqual({
      kind: "done",
    });
  });

  it("lets no family a proven Clear retired be copied again while another ledger write is unproven", async () => {
    const service = await launch();
    await service.clear({ requestId: "clear" });
    // A later scoped delete's rename lands; its sync fails.
    faults.syncAfter = /^import\./u;
    await expect(
      service.removeItem({
        requestId: "remove-composer",
        id: { key: COMPOSER_KEY, accountId: null },
        clearRevision: service.publishedClearRevision(),
      }),
    ).rejects.toThrow(/could not save the retired keys/u);

    for (const family of ["images", "stash", "drafts", "sends"] as const) {
      expect(await service.importLegacy(status(family))).toEqual({
        kind: "unsettled",
      });
    }
    faults.syncAfter = null;
    await passTime(service);
    expect(await service.importLegacy(status("images"))).toEqual({
      kind: "done",
    });
  });

  it("tells the window of a stash import once, however often its stage's removal is retried", async () => {
    const { service, perWindow } = await launchWithWindows();
    const changes: PerWindowStateChange[] = [];
    perWindow.on("change", (change) => changes.push(change));
    faults.unlink = /^legacy-stash/u;
    await service.importLegacy(stash([landingRow("stash-a", { type: "doc" })]));
    await passTime(service);
    faults.unlink = null;
    await passTime(service);

    expect(
      changes.filter(({ origin }) => origin === "landing-restore"),
    ).toHaveLength(1);
    expect(await service.importLegacy(status("stash"))).toEqual({
      kind: "done",
    });
  });
});
