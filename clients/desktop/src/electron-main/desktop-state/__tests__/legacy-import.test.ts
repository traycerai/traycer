import { readFileSync } from "node:fs";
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
import type {
  LegacyBatch,
  LegacyFamily,
  LegacyImportRequest,
} from "@traycer-clients/shared/legacy-import";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type { PerWindowLandingDraft } from "../../../ipc-contracts/window-types";
import { parseJsonValue } from "../../../ipc-contracts/window-state-parsers";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import {
  PerWindowState,
  type PerWindowStateChange,
} from "../../windows/per-window-state";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import { DesktopStateAdmissions } from "../desktop-state-admissions";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { stashLegacyApplier } from "../legacy-appliers";
import {
  LANDING_SENDS_FILE_NAME,
  LandingSendStore,
} from "../landing-send-store";
import { nodeUndeliveredSendsFs } from "../undelivered-sends-store";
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

const heldWindowWrite = vi.hoisted(() => ({
  target: null as string | null,
  pause: null as Promise<void> | null,
  entered: null as (() => void) | null,
}));

const heldServiceUnlink = {
  target: null as string | null,
  pause: null as Promise<void> | null,
  entered: null as (() => void) | null,
};

vi.mock("../../app/durable-file-write", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../app/durable-file-write")>();
  return {
    ...actual,
    writeFileDurably: async (
      ...args: Parameters<typeof actual.writeFileDurably>
    ) => {
      if (
        heldWindowWrite.target !== null &&
        heldWindowWrite.pause !== null &&
        String(args[0]).startsWith(`${heldWindowWrite.target}.`)
      ) {
        heldWindowWrite.entered?.();
        await heldWindowWrite.pause;
      }
      return actual.writeFileDurably(...args);
    },
  };
});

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
};

let lastWritten = "";

const fs: DesktopStateFs = {
  ...nodeDesktopStateFs,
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
    if (path === heldServiceUnlink.target && heldServiceUnlink.pause !== null) {
      heldServiceUnlink.entered?.();
      await heldServiceUnlink.pause;
    }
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
  openedWindowFiles.push({ folder: windowsFolder, file: windows });
  await windows.load();
  const perWindow = new PerWindowState(windows);
  service.registerLegacyFamily("stash", stashLegacyApplier(perWindow));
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
  /** Every change the windows heard, from before the legacy recovery on. */
  readonly changes: PerWindowStateChange[];
  /** The deliveries read from the next try on. */
  readable(): void;
}

const openedDeliveries: LandingSendStore[] = [];
const openedWindowFiles: Array<{
  readonly folder: string;
  readonly file: DesktopStateStore;
}> = [];

/**
 * As desktop startup builds it, the landing deliveries bound before the
 * stash's applier, their file unreadable until `readable`.
 */
async function launchWithHeldDeliveries(): Promise<HeldDeliveriesLaunch> {
  const windows = new DesktopStateStore({
    filePath: join(windowsDirectory, "desktop-windows.json"),
    logger: new RecordingLogger(),
  });
  openedWindowFiles.push({ folder: windowsDirectory, file: windows });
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
  perWindow.followAcceptedClear(() => service.publishedClearRevision());
  deliveries.attachWindows(() => ["w1"]);
  const changes: PerWindowStateChange[] = [];
  perWindow.on("change", (change) => changes.push(change));
  // As the desktop state's channel hears a proven Clear.
  service.onChange((change) => {
    if (change.kind === "cleared")
      void perWindow.clearLandingDrafts(change.revision);
  });
  service.registerLegacyFamily("stash", stashLegacyApplier(perWindow));
  await service.recoverLegacy();
  return {
    service,
    windows,
    perWindow,
    deliveries,
    changes,
    readable: () => {
      unread = false;
    },
  };
}

/**
 * `landing-sends.json` as an earlier launch left it: a landing delivery for
 * `draftId` at revision 1. The reader drops that row and does not retire the
 * draft. `decidedAt` records the old unread `retiring` object, which mints
 * no retirement entry.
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

function confirmLegacyDraftDelivery(
  deliveries: LandingSendStore,
  draftId: string,
  clearRevision: number,
) {
  return deliveries.call(
    {
      kind: "retire-draft",
      draftId,
      clearRevision,
      deleteTarget: null,
      hostDeleted: true,
      legacy: { confirmedAt: clock.now() },
    },
    null,
    {},
  );
}

/** The draft ids each landing restore told a window of, in order. */
function restoredIds(changes: readonly PerWindowStateChange[]): unknown[] {
  return changes
    .filter(({ origin }) => origin === "landing-restore")
    .map(({ snapshot }) => snapshot.landingDraftsRestored);
}

function shownIds(perWindow: PerWindowState): string[] {
  return perWindow.landingProjection("w1").landingDrafts.map(({ id }) => id);
}

type StashRow = LegacyBatch<"stash">["rows"][number];

interface PersistedLandingDraft {
  readonly id: string;
  readonly content?: unknown;
  readonly retainedEdit?: boolean;
}

interface PersistedLandingWindow {
  readonly landingDrafts?: readonly PersistedLandingDraft[];
  readonly activeLandingDraftId?: string | null;
  readonly activeRoute?: string | null;
}

interface PersistedWindowImage {
  readonly windows?: Readonly<Record<string, PersistedLandingWindow>>;
  readonly landingByAccount?: Readonly<
    Record<
      string,
      {
        readonly windows?: Readonly<Record<string, PersistedLandingWindow>>;
        readonly pendingLandingWrites?: Readonly<Record<string, string>>;
      }
    >
  >;
  readonly landingClearGeneration?: number;
}

function persistedWindowImage(text: string): PersistedWindowImage {
  const image: PersistedWindowImage = JSON.parse(text);
  return image;
}

function persistedAccountWindow(
  image: PersistedWindowImage,
  accountId: string,
  windowId: string,
): PersistedLandingWindow | undefined {
  return image.landingByAccount?.[credentialAccountHash(accountId)]?.windows?.[
    windowId
  ];
}

function persistedDraftIds(
  window: PersistedLandingWindow | undefined,
): string[] {
  return window?.landingDrafts?.map(({ id }) => id) ?? [];
}

function landingRow(id: string, content: StashRow): StashRow {
  return {
    ...windowDraft(id, content),
    runSettingsKey: null,
    composerMode: null,
  };
}

function windowDraft(id: string, content: StashRow) {
  return {
    id,
    content,
    selection: null,
    lastTouchedAt: 0,
    settings: null,
    workspace: null,
    closed: null,
  } satisfies PerWindowLandingDraft;
}

const SYNTHETIC_ACCOUNT_A = "synthetic-account-a";

function signInSyntheticAccount(
  session: DesktopAuthSession,
  accountId: string,
  token: string,
): void {
  session.setVerified(
    {
      status: "signed-in",
      token,
      profile: {
        userId: accountId,
        userName: "Synthetic account",
        email: "synthetic test identity",
      },
      credentialVersion: 0,
    },
    session.beginSet(),
  );
}

async function bindSyntheticLandingAccount(
  perWindow: PerWindowState,
  admissions: DesktopStateAdmissions,
  windowId: string,
  accountId: string,
): Promise<number> {
  const admission = admissions.current();
  expect(
    admissions.bind(
      windowId,
      admission.admissionId,
      accountId,
      admission.clearRevision ?? 0,
    ),
  ).toBe(true);
  expect(
    await perWindow.bindLandingAccount(
      windowId,
      accountId,
      admission.admissionId,
    ),
  ).toBe(true);
  return admission.admissionId;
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
  heldServiceUnlink.target = null;
  heldServiceUnlink.pause = null;
  heldServiceUnlink.entered = null;
});

afterEach(async () => {
  for (const deliveries of openedDeliveries.splice(0)) deliveries.dispose();
  await chmod(windowsDirectory, 0o700);
  // A window file retries an unsaved write on a real timer: let it save.
  for (const { folder, file } of openedWindowFiles.splice(0)) {
    await chmod(folder, 0o700);
    await file.flush();
  }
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
    await rm(join(directory, "import-copy.json"), { force: true });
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
    await next.recoverLegacy();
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

  it("takes in no stash row until main has read its deliveries, then every row a dropped landing delivery left live", async () => {
    // An earlier launch left a landing delivery for "stash-sent". That row
    // retires nothing, so the draft stays live once the file can be read.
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
    expect(await savedStashIds()).toEqual(["stash-kept", "stash-sent"]);
    expect(restoredIds(changes)).toEqual([["stash-kept", "stash-sent"]]);
    expect(await service.importLegacy(status("stash"))).toEqual({
      kind: "done",
    });
  });

  it("gives a window none of a pending stash's saved rows while main cannot read its deliveries, then every row a dropped landing delivery left live", async () => {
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
    // A landing delivery for "stash-sent" retires nothing, so the saved row stays.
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
    expect(shownIds(perWindow)).toEqual(["stash-kept", "stash-sent"]);
    expect(restoredIds(changes)).toEqual([["stash-kept", "stash-sent"]]);
    await windows.flush();
    expect(await savedStashIds()).toEqual(["stash-kept", "stash-sent"]);
    expect(await service.importLegacy(status("stash"))).toEqual({
      kind: "done",
    });
  });

  it("shows no row a Clear retires while main cannot read its deliveries, before or after it empties the windows", async () => {
    await saveStashKeepingStage([
      landingRow("stash-kept", { type: "doc" }),
      landingRow("stash-sent", { type: "doc" }),
    ]);
    await writeDelivered("stash-sent", null);
    const { service, windows, perWindow, changes, readable } =
      await launchWithHeldDeliveries();

    // The deliveries read again at the Clear's proof, before their retry.
    readable();
    await service.clear({ requestId: "clear" });
    await passTime(service);
    expect(restoredIds(changes)).toEqual([]);
    expect(shownIds(perWindow)).toEqual([]);
    // The Clear's own write of the window file finishes inside the test.
    await windows.flush();
  });

  it("takes back an unreadable stage's mark, and a later scan brings back a draft a dropped landing delivery left live", async () => {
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

    // The window file's real write timer survives the simulated stop.
    await next.windows.flush();
    stopMain();
    const relaunched = await launchWithHeldDeliveries();
    relaunched.readable();
    await passTime(relaunched.service);
    expect(
      await relaunched.service.importLegacy(
        stash([
          landingRow("stash-sent", { type: "doc" }),
          landingRow("stash-kept", { type: "doc" }),
        ]),
      ),
    ).toEqual({ kind: "done" });
    expect(await savedStashIds()).toEqual(["stash-sent", "stash-kept"]);
  });

  it("keeps a saved stash row from renderers through a ledger unreadable at launch, while the deliveries stay unread", async () => {
    await saveStashKeepingStage([
      landingRow("stash-kept", { type: "doc" }),
      landingRow("stash-sent", { type: "doc" }),
    ]);
    await writeDelivered("stash-sent", null);
    faults.read = /^import(-copy)?\.json$/u;
    const { service, perWindow, changes } = await launchWithHeldDeliveries();
    expect(shownIds(perWindow)).toEqual([]);

    faults.read = null;
    await passTime(service);
    // The ledger read; the stage still waits on the deliveries.
    expect(await readdir(directory)).toContain("legacy-stash.staged.json");
    expect(shownIds(perWindow)).toEqual([]);
    expect(restoredIds(changes)).toEqual([]);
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

  it("uses a late window-file receipt before retrying an applied stash stage", async () => {
    const content: StashRow = {
      type: "doc",
      content: [{ type: "paragraph", text: "recovered once" }],
    };
    await saveStashKeepingStage([landingRow("stash-late-read", content)]);
    expect(await savedStashIds()).toEqual(["stash-late-read"]);
    expect(await readdir(directory)).toContain("legacy-stash.staged.json");

    const windowFile = join(windowsDirectory, "desktop-windows.json");
    const savedWindowFile = await readFile(windowFile, "utf8");
    await rm(windowFile);
    await mkdir(windowFile);

    faults.unlink = /^legacy-stash/u;
    const { service, windows, perWindow } = await launchWithWindows();
    expect(windows.loadedAuthoritatively()).toBe(false);
    expect(await service.importLegacy(status("stash"))).toEqual({
      kind: "unsettled",
    });

    await rm(windowFile, { recursive: true });
    await writeFile(windowFile, savedWindowFile);
    const writeEntered = Promise.withResolvers<void>();
    const releaseWrite = Promise.withResolvers<void>();
    heldWindowWrite.target = windowFile;
    heldWindowWrite.pause = releaseWrite.promise;
    heldWindowWrite.entered = () => writeEntered.resolve();

    const update = perWindow.update("w2", { activeRoute: "/settings/general" });
    update.catch(() => undefined);
    const flush = windows.flush();
    try {
      await writeEntered.promise;
      const changesBeforeRetry = windows.changeCount();
      clock.advance(60_000);
      await service.flush();
      expect(windows.changeCount()).toBe(changesBeforeRetry);
      expect(await service.importLegacy(status("stash"))).toEqual({
        kind: "unsettled",
      });
    } finally {
      releaseWrite.resolve();
      heldWindowWrite.target = null;
      heldWindowWrite.pause = null;
      heldWindowWrite.entered = null;
    }

    await Promise.all([flush, update]);
    faults.unlink = null;
    await passTime(service);
    expect(await service.importLegacy(status("stash"))).toEqual({
      kind: "done",
    });
    expect(await savedStashIds()).toEqual(["stash-late-read"]);
    const savedWindow = JSON.parse(await readFile(windowFile, "utf8"));
    expect(savedWindow.windows.w1.landingDrafts).toEqual([
      expect.objectContaining({ id: "stash-late-read", content }),
    ]);
  });

  it("removes a confirmed draft and keeps a current-marker create through held judgment", async () => {
    const accountId = SYNTHETIC_ACCOUNT_A;
    const oldId = "draft-archived-before-clear";
    const postClearId = "draft-saved-after-clear";
    const freshId = "draft-created-before-clear-judgment";
    const old = windowDraft(oldId, { type: "doc" });
    const postClearContent: StashRow = {
      type: "doc",
      content: [{ type: "paragraph", text: "saved after clear" }],
    };
    const freshContent: StashRow = {
      type: "doc",
      content: [{ type: "paragraph", text: "created during recovery" }],
    };
    let confirmedDeliveryRevision = 0;
    const windowFile = join(windowsDirectory, "desktop-windows.json");

    const seeded = await launch();
    const seedStore = new DesktopStateStore({
      filePath: windowFile,
      logger: new RecordingLogger(),
    });
    openedWindowFiles.push({ folder: windowsDirectory, file: seedStore });
    await seedStore.load();
    seedStore.bindClearFence(seeded);
    const seedSession = new DesktopAuthSession();
    signInSyntheticAccount(seedSession, accountId, "synthetic-token-a");
    const seedAdmissions = new DesktopStateAdmissions(seedSession);
    const seedPerWindow = new PerWindowState(seedStore);
    const stopSeedAccounts = seedPerWindow.followAccounts(seedAdmissions);
    seedPerWindow.followAcceptedClear(() => seeded.publishedClearRevision());
    let clearApplied = Promise.resolve();
    const stopSeedClear = seeded.onChange((change) => {
      if (change.kind !== "cleared") return;
      clearApplied = seedPerWindow.clearLandingDrafts(change.revision);
      seedAdmissions.renew(change.revision);
    });
    let stopRecoveryAccounts: (() => void) | null = null;
    let stopRecoveryClear: (() => void) | null = null;
    let recoveryAdmissions: DesktopStateAdmissions | null = null;
    let recoveryWindows: DesktopStateStore | null = null;
    let recoveryDeliveries: LandingSendStore | null = null;
    let relaunchedService: DesktopStateService | null = null;
    let restoreRemovalSpy: (() => void) | null = null;
    let stopFreshMarkerSave: (() => void) | null = null;
    try {
      const initialAdmission = await bindSyntheticLandingAccount(
        seedPerWindow,
        seedAdmissions,
        "w1",
        accountId,
      );
      await seedPerWindow.update("w1", {
        landingAdmissionId: initialAdmission,
        landingDrafts: [old],
        activeLandingDraftId: oldId,
        activeRoute: `/draft/${oldId}`,
      });
      await seedStore.flush();

      await seeded.clear({ requestId: "accept-clear-before-reopen" });
      await clearApplied;
      await seedStore.flush();
      const postClearAdmission = await bindSyntheticLandingAccount(
        seedPerWindow,
        seedAdmissions,
        "w1",
        accountId,
      );
      const postClearDraft = {
        ...windowDraft(postClearId, postClearContent),
        lastTouchedAt: 2,
      };
      await seedPerWindow.update("w1", {
        landingAdmissionId: postClearAdmission,
        landingDraftEdits: [
          {
            kind: "create",
            draft: postClearDraft,
            clearRevision: seeded.publishedClearRevision(),
          },
        ],
        landingLineageEdits: [
          {
            kind: "link",
            predecessor: oldId,
            draftId: postClearId,
            ownershipEpoch: null,
          },
        ],
        activeLandingDraftId: postClearId,
        activeRoute: `/draft/${postClearId}`,
      });
      await seedStore.flush();
      const seededClearFence = seeded.clearFence();
      if (seededClearFence === null)
        throw new Error("expected the accepted Clear fence before reopen");
      expect(seededClearFence.generation).toBeGreaterThan(0);
      expect(seedPerWindow.get("w1").landingDrafts.map(({ id }) => id)).toEqual(
        [postClearId],
      );
      expect(await readFile(windowFile, "utf8")).toContain("saved after clear");
      const seededDeliveries = new LandingSendStore({
        directory,
        fs: nodeUndeliveredSendsFs,
        clock,
        logger: new RecordingLogger(),
        ledger: seeded,
      });
      openedDeliveries.push(seededDeliveries);
      seededDeliveries.load();
      expect(seededDeliveries.retirementReady()).toBe(true);
      expect(
        confirmLegacyDraftDelivery(
          seededDeliveries,
          postClearId,
          seeded.publishedClearRevision(),
        ).response,
      ).toMatchObject({ kind: "draft-retired" });
      confirmedDeliveryRevision = seededDeliveries.deliveryRevision();
      expect(confirmedDeliveryRevision).toBeGreaterThan(0);
      expect(seededDeliveries.retiredState(postClearId)).toBe("retired");
      stopSeedAccounts();
      stopSeedClear();
      seedAdmissions.dispose();
      stopMain();

      faults.read = /^import(-copy)?\.json$/u;
      const windows = new DesktopStateStore({
        filePath: windowFile,
        logger: new RecordingLogger(),
      });
      openedWindowFiles.push({ folder: windowsDirectory, file: windows });
      await windows.load();
      const savedBeforeRecovery = persistedWindowImage(
        await readFile(windowFile, "utf8"),
      );
      expect(
        persistedDraftIds(
          persistedAccountWindow(savedBeforeRecovery, accountId, "w1"),
        ),
      ).toEqual([postClearId]);
      expect(persistedDraftIds(savedBeforeRecovery.windows?.w1)).not.toContain(
        postClearId,
      );
      const service = new DesktopStateService({
        directory,
        // No device record can judge the window before ledger-ready in this
        // deliberate no-earlier-record recovery branch.
        routes: DESKTOP_STATE_ROUTES.filter(({ scope }) => scope === "account"),
        fs,
        clock,
        logger: new RecordingLogger(),
      });
      const deliveries = new LandingSendStore({
        directory,
        fs: nodeUndeliveredSendsFs,
        clock,
        logger: new RecordingLogger(),
        ledger: service,
      });
      openedDeliveries.push(deliveries);
      const removalProofs: Array<{
        readonly revision: number;
        readonly sendReady: boolean;
        readonly windowReady: boolean;
        readonly image: PersistedWindowImage;
      }> = [];
      const removalsWritten = deliveries.removalsWritten.bind(deliveries);
      const removalSpy = vi
        .spyOn(deliveries, "removalsWritten")
        .mockImplementation((revision) => {
          if (removalProofs.length === 0) {
            removalProofs.push({
              revision,
              sendReady: deliveries.retirementReady(),
              windowReady: windows.landingSweepReady(),
              image: persistedWindowImage(readFileSync(windowFile, "utf8")),
            });
          }
          removalsWritten(revision);
        });
      restoreRemovalSpy = () => removalSpy.mockRestore();
      await service.load();
      windows.bindClearFence(service);
      const recoveryEvents: string[] = [];
      const stopRecoveryEvents = service.onChange((change) => {
        recoveryEvents.push(change.kind);
      });
      const session = new DesktopAuthSession();
      signInSyntheticAccount(session, accountId, "synthetic-token-a-reopened");
      const admissions = new DesktopStateAdmissions(session);
      recoveryAdmissions = admissions;
      const perWindow = new PerWindowState(windows);
      const stopAccounts = perWindow.followAccounts(admissions);
      stopRecoveryAccounts = stopAccounts;
      perWindow.followAcceptedClear(() => service.publishedClearRevision());
      deliveries.load();
      perWindow.bindDeliveredLandingDrafts(deliveries);
      deliveries.attachWindows(() => ["w1"]);
      service.registerLegacyFamily("stash", stashLegacyApplier(perWindow));
      let clearWrite = Promise.resolve();
      const stopClear = service.onChange((change) => {
        if (change.kind !== "cleared") return;
        clearWrite = perWindow.clearLandingDrafts(change.revision);
        admissions.renew(change.revision);
      });
      stopRecoveryClear = stopClear;
      const admissionId = await bindSyntheticLandingAccount(
        perWindow,
        admissions,
        "w1",
        accountId,
      );
      expect(admissions.canWrite("w1", accountId, admissionId)).toBe(true);
      expect(windows.landingSweepReady()).toBe(false);
      expect(perWindow.landingProjection("w1")).toMatchObject({
        landingDrafts: [],
        activeLandingDraftId: null,
        landingRoutePending: true,
      });

      const refreshFinished = Promise.withResolvers<void>();
      const onRefresh = (change: PerWindowStateChange): void => {
        if (change.windowId === "w1" && change.origin === "landing-restore")
          refreshFinished.resolve();
      };
      perWindow.on("change", onRefresh);
      perWindow.refreshLandingAccounts();
      await refreshFinished.promise;
      perWindow.off("change", onRefresh);
      expect(windows.landingSweepReady()).toBe(false);
      expect(perWindow.landingProjection("w1")).toMatchObject({
        landingDrafts: [],
        activeLandingDraftId: null,
        landingRoutePending: true,
      });

      let createDuringRecovery: Promise<unknown> | null = null;
      let sweepWasHeldAtCreate = false;
      let rowsBeforeClearJudgment: string[] | null = null;
      let routeBeforeClearJudgment: string | null | undefined;
      let activeBeforeClearJudgment: string | null = null;
      await windows.flush();
      const freshUnreadyImageSaved =
        Promise.withResolvers<PersistedWindowImage>();
      let freshUnreadyImageCaptured = false;
      stopFreshMarkerSave = windows.onWindowFileSaved(
        (_changeCount, sweepReady) => {
          if (
            sweepReady ||
            createDuringRecovery === null ||
            freshUnreadyImageCaptured
          )
            return;
          freshUnreadyImageCaptured = true;
          freshUnreadyImageSaved.resolve(
            persistedWindowImage(readFileSync(windowFile, "utf8")),
          );
        },
      );
      deliveries.onRetirementChange(() => {
        if (!deliveries.retirementReady() || createDuringRecovery !== null)
          return;
        const current = admissions.current();
        createDuringRecovery = perWindow.update("w1", {
          landingAdmissionId: current.writeAdmissionId ?? current.admissionId,
          landingDraftEdits: [
            {
              kind: "create",
              draft: {
                ...windowDraft(freshId, freshContent),
                lastTouchedAt: 3,
              },
              clearRevision: service.publishedClearRevision(),
            },
          ],
          activeLandingDraftId: freshId,
          activeRoute: `/draft/${freshId}`,
        });
        void createDuringRecovery.catch(() => undefined);
        void windows.flush().catch(() => undefined);
        sweepWasHeldAtCreate = !windows.landingSweepReady();
        const projection = perWindow.get("w1");
        rowsBeforeClearJudgment = projection.landingDrafts.map(({ id }) => id);
        routeBeforeClearJudgment = projection.activeRoute;
        activeBeforeClearJudgment = projection.activeLandingDraftId;
      });
      await service.recoverLegacy();

      faults.read = null;
      await passTime(service);
      const freshUnreadyImage = await freshUnreadyImageSaved.promise;
      expect(sweepWasHeldAtCreate).toBe(true);
      expect(rowsBeforeClearJudgment).toEqual([freshId]);
      expect(rowsBeforeClearJudgment).not.toContain(oldId);
      expect(rowsBeforeClearJudgment).not.toContain(postClearId);
      expect(routeBeforeClearJudgment).not.toBe(`/draft/${postClearId}`);
      expect(activeBeforeClearJudgment).not.toBe(postClearId);
      expect(routeBeforeClearJudgment).toBe(`/draft/${freshId}`);
      expect(activeBeforeClearJudgment).toBe(freshId);
      const recoveredClearFence = service.clearFence();
      if (recoveredClearFence === null)
        throw new Error("expected a readable Clear fence after recovery");
      expect(recoveredClearFence.generation).toBe(seededClearFence.generation);
      expect(freshUnreadyImage.landingClearGeneration).toBe(
        seededClearFence.generation,
      );
      expect(
        persistedAccountWindow(freshUnreadyImage, accountId, "w1")
          ?.landingDrafts,
      ).toHaveLength(2);
      expect(
        persistedAccountWindow(freshUnreadyImage, accountId, "w1")
          ?.landingDrafts,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: postClearId,
            content: postClearContent,
          }),
          expect.objectContaining({ id: freshId, content: freshContent }),
        ]),
      );
      expect(
        persistedAccountWindow(freshUnreadyImage, accountId, "w1"),
      ).toMatchObject({
        activeLandingDraftId: freshId,
        activeRoute: `/draft/${freshId}`,
      });
      expect(
        Object.hasOwn(
          freshUnreadyImage.landingByAccount?.[credentialAccountHash(accountId)]
            ?.pendingLandingWrites ?? {},
          freshId,
        ),
      ).toBe(true);
      await windows.flush();
      const createAcknowledgement = await createDuringRecovery;
      expect(createAcknowledgement).not.toHaveProperty("landingRejected");
      await clearWrite;
      expect(windows.landingSweepReady()).toBe(true);
      expect(perWindow.get("w1")).toMatchObject({
        landingDrafts: [
          expect.objectContaining({ id: freshId, content: freshContent }),
        ],
        activeLandingDraftId: freshId,
        activeRoute: `/draft/${freshId}`,
      });
      expect(deliveries.retiredState(freshId)).toBe("live");
      expect(
        perWindow.get("w1").landingDrafts.map(({ id }) => id),
      ).not.toContain(postClearId);
      expect(removalProofs.length).toBeGreaterThan(0);
      const firstRemovalProof = removalProofs[0];
      if (firstRemovalProof === undefined)
        throw new Error("expected the first removal acknowledgement");
      expect(firstRemovalProof).toMatchObject({
        sendReady: true,
        windowReady: true,
      });
      expect(firstRemovalProof.revision).toBe(confirmedDeliveryRevision);
      const firstRemovalImage = firstRemovalProof.image;
      const firstRemovalAccountWindow = persistedAccountWindow(
        firstRemovalImage,
        accountId,
        "w1",
      );
      expect(firstRemovalAccountWindow?.landingDrafts).toEqual([
        expect.objectContaining({ id: freshId, content: freshContent }),
      ]);
      expect(firstRemovalAccountWindow).toMatchObject({
        activeLandingDraftId: freshId,
        activeRoute: `/draft/${freshId}`,
      });
      expect(
        Object.hasOwn(
          firstRemovalImage.landingByAccount?.[credentialAccountHash(accountId)]
            ?.pendingLandingWrites ?? {},
          freshId,
        ),
      ).toBe(false);
      expect(persistedDraftIds(firstRemovalImage.windows?.w1)).toEqual([]);
      expect(recoveryEvents).not.toContain("record");
      expect(recoveryEvents).toContain("ledger-ready");
      stopRecoveryEvents();

      stopAccounts();
      stopRecoveryAccounts = null;
      stopClear();
      stopRecoveryClear = null;
      admissions.dispose();
      recoveryAdmissions = null;
      recoveryWindows = windows;
      recoveryDeliveries = deliveries;

      stopMain();
      const relaunched = await launch();
      relaunchedService = relaunched;
      const reopened = new DesktopStateStore({
        filePath: windowFile,
        logger: new RecordingLogger(),
      });
      openedWindowFiles.push({ folder: windowsDirectory, file: reopened });
      await reopened.load();
      reopened.bindClearFence(relaunched);
      const reopenedSession = new DesktopAuthSession();
      signInSyntheticAccount(
        reopenedSession,
        accountId,
        "synthetic-token-a-final-reopen",
      );
      const reopenedAdmissions = new DesktopStateAdmissions(reopenedSession);
      const reopenedPerWindow = new PerWindowState(reopened);
      reopenedPerWindow.followAccounts(reopenedAdmissions);
      reopenedPerWindow.followAcceptedClear(() =>
        relaunched.publishedClearRevision(),
      );
      const reopenedDeliveries = new LandingSendStore({
        directory,
        fs: nodeUndeliveredSendsFs,
        clock,
        logger: new RecordingLogger(),
        ledger: relaunched,
      });
      openedDeliveries.push(reopenedDeliveries);
      reopenedDeliveries.load();
      reopenedPerWindow.bindDeliveredLandingDrafts(reopenedDeliveries);
      reopenedDeliveries.attachWindows(() => ["w1"]);
      try {
        await bindSyntheticLandingAccount(
          reopenedPerWindow,
          reopenedAdmissions,
          "w1",
          accountId,
        );
        expect(reopenedPerWindow.get("w1")).toMatchObject({
          landingDrafts: [
            expect.objectContaining({ id: freshId, content: freshContent }),
          ],
          activeLandingDraftId: freshId,
          activeRoute: `/draft/${freshId}`,
        });
        expect(reopenedDeliveries.retiredState(postClearId)).toBe("retired");
        expect(reopenedDeliveries.retiredState(freshId)).toBe("live");
        expect(
          reopenedPerWindow.get("w1").landingDrafts.map(({ id }) => id),
        ).not.toContain(oldId);
        expect(
          reopenedPerWindow.get("w1").landingDrafts.map(({ id }) => id),
        ).not.toContain(postClearId);
      } finally {
        reopenedAdmissions.dispose();
      }
    } finally {
      restoreRemovalSpy?.();
      stopFreshMarkerSave?.();
      stopSeedAccounts();
      stopSeedClear();
      seedAdmissions.dispose();
      stopRecoveryAccounts?.();
      stopRecoveryClear?.();
      recoveryAdmissions?.dispose();
      if (recoveryWindows !== null) await recoveryWindows.flush();
      recoveryDeliveries?.dispose();
      await relaunchedService?.flush();
    }
  });

  it("waits for Send readiness before acknowledging a record-first window Clear judgment", async () => {
    const accountId = SYNTHETIC_ACCOUNT_A;
    const draftId = "draft-removed-by-record-first-clear";
    const receiptId = "receipt-kept-by-record-first-clear";
    const content: StashRow = {
      type: "doc",
      content: [{ type: "paragraph", text: "pre-clear draft" }],
    };
    const windowFile = join(windowsDirectory, "desktop-windows.json");
    let accountRecordName: string | null = null;

    const seededService = await launch();
    const seededWindows = new DesktopStateStore({
      filePath: windowFile,
      logger: new RecordingLogger(),
    });
    openedWindowFiles.push({ folder: windowsDirectory, file: seededWindows });
    await seededWindows.load();
    const seedSession = new DesktopAuthSession();
    signInSyntheticAccount(seedSession, accountId, "synthetic-record-token-a");
    const seedAdmissions = new DesktopStateAdmissions(seedSession);
    const seedPerWindow = new PerWindowState(seededWindows);
    const stopSeedAccounts = seedPerWindow.followAccounts(seedAdmissions);
    try {
      const admissionId = await bindSyntheticLandingAccount(
        seedPerWindow,
        seedAdmissions,
        "w1",
        accountId,
      );
      await seedPerWindow.update("w1", {
        landingAdmissionId: admissionId,
        landingDrafts: [windowDraft(draftId, content)],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      await expect(
        seededService.setItem({
          requestId: "seed-record-for-recovery-barrier",
          id: {
            key: "traycer-gui-app:composer-run-settings",
            accountId,
          },
          value: { version: 2, state: {} },
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await seededService.flush();
      const expectedAccountRecordName = `composer-run-settings.${credentialAccountHash(accountId)}.json`;
      expect(await readdir(directory)).toContain(expectedAccountRecordName);
      accountRecordName = expectedAccountRecordName;
      await seededWindows.flush();
      await writeFile(
        join(directory, LANDING_SENDS_FILE_NAME),
        `${JSON.stringify({
          formatVersion: 1,
          generation: 0,
          body: {
            deliveries: [
              {
                draftId: receiptId,
                epicId: null,
                revision: 1,
                deleteTarget: { hostId: "host-a", accountId },
              },
            ],
            deliveryRevision: 1,
          },
        })}\n`,
      );
      faults.unlink = /^composer-run-settings\./u;
      await seededService.clear({ requestId: "record-first-clear" });
      faults.unlink = null;
      await seededWindows.flush();
      const savedClear = JSON.parse(
        await readFile(join(directory, "import.json"), "utf8"),
      );
      expect(savedClear.clearFiles).toContain(accountRecordName);
      stopMain();
    } finally {
      stopSeedAccounts();
      seedAdmissions.dispose();
    }

    faults.read = /^import(-copy)?\.json$/u;
    const windows = new DesktopStateStore({
      filePath: windowFile,
      logger: new RecordingLogger(),
    });
    openedWindowFiles.push({ folder: windowsDirectory, file: windows });
    await windows.load();
    const savedBeforeRecovery = persistedWindowImage(
      await readFile(windowFile, "utf8"),
    );
    expect(
      persistedDraftIds(
        persistedAccountWindow(savedBeforeRecovery, accountId, "w1"),
      ),
    ).toEqual([draftId]);
    expect(savedBeforeRecovery.landingClearGeneration ?? 0).toBe(0);
    expect(persistedDraftIds(savedBeforeRecovery.windows?.w1)).not.toContain(
      draftId,
    );
    const service = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs,
      clock,
      logger: new RecordingLogger(),
    });
    const deliveries = new LandingSendStore({
      directory,
      fs: nodeUndeliveredSendsFs,
      clock,
      logger: new RecordingLogger(),
      ledger: service,
    });
    openedDeliveries.push(deliveries);

    const serviceChanges: string[] = [];
    let currentServiceChange: string | null = null;
    const stopServiceChanges = service.onChange((change) => {
      currentServiceChange = change.kind;
      serviceChanges.push(change.kind);
      queueMicrotask(() => {
        if (currentServiceChange === change.kind) currentServiceChange = null;
      });
    });
    const recoveryUnlinkEntered = Promise.withResolvers<void>();
    const releaseRecoveryUnlink = Promise.withResolvers<void>();
    let recordJudgedBeforeSendReady = false;
    let acknowledgementsAtRecordJudgment = -1;
    let windowFileSavedBeforeSendReady = false;
    let firstImageBeforeSendReady: unknown = null;
    let sendReadyEvent = -1;
    let acknowledgementEvent = -1;
    let firstAcknowledgementWasReady = false;
    let firstAcknowledgementWindowWasReady = false;
    let firstAcknowledgedImage: unknown = null;
    let knownDeliveryRevision = 0;
    const eventOrder: string[] = [];
    const acknowledgements: number[] = [];
    const sendReady = Promise.withResolvers<void>();
    let recovery: Promise<void> | null = null;
    const originalRemovalsWritten = deliveries.removalsWritten.bind(deliveries);
    const removalsWritten = vi
      .spyOn(deliveries, "removalsWritten")
      .mockImplementation((revision) => {
        if (acknowledgements.length === 0) {
          firstAcknowledgementWasReady = deliveries.retirementReady();
          firstAcknowledgementWindowWasReady = windows.landingSweepReady();
          firstAcknowledgedImage = JSON.parse(readFileSync(windowFile, "utf8"));
        }
        acknowledgements.push(revision);
        if (acknowledgementEvent === -1)
          acknowledgementEvent = eventOrder.push("removals-written") - 1;
        originalRemovalsWritten(revision);
      });

    let stopWindowRestored: (() => void) | null = null;
    let stopWindowSaved: (() => void) | null = null;
    let stopSendReady: (() => void) | null = null;
    let stopAccounts: (() => void) | null = null;
    let admissions: DesktopStateAdmissions | null = null;
    try {
      await service.load();
      windows.bindClearFence(service);
      const session = new DesktopAuthSession();
      signInSyntheticAccount(
        session,
        accountId,
        "synthetic-record-token-a-reopen",
      );
      admissions = new DesktopStateAdmissions(session);
      const perWindow = new PerWindowState(windows);
      stopAccounts = perWindow.followAccounts(admissions);
      perWindow.followAcceptedClear(() => service.publishedClearRevision());
      deliveries.load();
      knownDeliveryRevision = deliveries.deliveryRevision();
      expect(knownDeliveryRevision).toBeGreaterThan(0);
      perWindow.bindDeliveredLandingDrafts(deliveries);
      deliveries.attachWindows(() => ["w1"]);
      const admissionId = await bindSyntheticLandingAccount(
        perWindow,
        admissions,
        "w1",
        accountId,
      );
      expect(admissions.canWrite("w1", accountId, admissionId)).toBe(true);
      await windows.flush();

      stopWindowRestored = windows.onLandingRowsRestored((_rows, durable) => {
        if (durable || currentServiceChange !== "record") return;
        recordJudgedBeforeSendReady = !deliveries.retirementReady();
        acknowledgementsAtRecordJudgment = acknowledgements.length;
        eventOrder.push("window-judged-on-record");
      });
      stopWindowSaved = windows.onWindowFileSaved((_count, sweepReady) => {
        if (
          sweepReady &&
          recordJudgedBeforeSendReady &&
          !deliveries.retirementReady()
        ) {
          windowFileSavedBeforeSendReady = true;
          if (firstImageBeforeSendReady === null)
            firstImageBeforeSendReady = JSON.parse(
              readFileSync(windowFile, "utf8"),
            );
        }
      });
      stopSendReady = deliveries.onRetirementChange(() => {
        if (!deliveries.retirementReady()) return;
        if (sendReadyEvent === -1)
          sendReadyEvent = eventOrder.push("send-ready") - 1;
        sendReady.resolve();
      });

      if (accountRecordName === null)
        throw new Error("the recovery barrier record was not seeded");
      heldServiceUnlink.target = join(directory, accountRecordName);
      heldServiceUnlink.pause = releaseRecoveryUnlink.promise;
      heldServiceUnlink.entered = recoveryUnlinkEntered.resolve;
      await service.recoverLegacy();
      faults.read = null;
      recovery = passTime(service);
      const firstRecoverySignal = await Promise.race([
        recoveryUnlinkEntered.promise.then(() => "unlink-entered"),
        recovery.then(() => "recovery-finished"),
      ]);
      expect(firstRecoverySignal).toBe("unlink-entered");
      expect(recordJudgedBeforeSendReady).toBe(true);
      expect(acknowledgementsAtRecordJudgment).toBe(0);
      await windows.flush();
      expect(deliveries.retirementReady()).toBe(false);
      expect(acknowledgements).toEqual([]);
      expect(windows.landingSweepReady()).toBe(true);
      if (firstImageBeforeSendReady === null)
        throw new Error("expected the first judged window image");
      const judgedImage = persistedWindowImage(
        JSON.stringify(firstImageBeforeSendReady),
      );
      expect(
        persistedDraftIds(persistedAccountWindow(judgedImage, accountId, "w1")),
      ).not.toContain(draftId);
      expect(persistedDraftIds(judgedImage.windows?.w1)).not.toContain(draftId);
      releaseRecoveryUnlink.resolve();
      await recovery;
      await sendReady.promise;
      await windows.flush();

      const recordEvent = serviceChanges.indexOf("record");
      const ledgerReadyEvent = serviceChanges.indexOf("ledger-ready");
      expect(recordEvent).toBeGreaterThanOrEqual(0);
      expect(ledgerReadyEvent).toBeGreaterThan(recordEvent);
      expect(recordJudgedBeforeSendReady).toBe(true);
      expect(acknowledgementsAtRecordJudgment).toBe(0);
      expect(windowFileSavedBeforeSendReady).toBe(true);
      expect(firstImageBeforeSendReady).not.toBeNull();
      expect(firstAcknowledgementWasReady).toBe(true);
      expect(firstAcknowledgementWindowWasReady).toBe(true);
      if (firstAcknowledgedImage === null)
        throw new Error("expected the first acknowledged window image");
      const firstAckImage = persistedWindowImage(
        JSON.stringify(firstAcknowledgedImage),
      );
      expect(
        persistedDraftIds(
          persistedAccountWindow(firstAckImage, accountId, "w1"),
        ),
      ).not.toContain(draftId);
      expect(persistedDraftIds(firstAckImage.windows?.w1)).not.toContain(
        draftId,
      );
      expect(acknowledgements.length).toBeGreaterThan(0);
      expect(acknowledgements[0]).toBe(knownDeliveryRevision);
      expect(acknowledgementEvent).toBeGreaterThan(sendReadyEvent);
      expect(deliveries.retiredState(receiptId)).toBe("retired");
      expect(deliveries.view()?.deliveries).toMatchObject([
        { draftId: receiptId, deleteTarget: { hostId: "host-a", accountId } },
      ]);
    } finally {
      releaseRecoveryUnlink.resolve();
      await recovery?.catch(() => undefined);
      heldServiceUnlink.target = null;
      heldServiceUnlink.pause = null;
      heldServiceUnlink.entered = null;
      stopWindowRestored?.();
      stopWindowSaved?.();
      stopSendReady?.();
      stopServiceChanges();
      stopAccounts?.();
      admissions?.dispose();
      removalsWritten.mockRestore();
      await windows.flush();
    }
  });

  it("keeps a live allocated retained edit through a held window judgment and empty update", async () => {
    const accountId = SYNTHETIC_ACCOUNT_A;
    const windowFile = join(windowsDirectory, "desktop-windows.json");
    const content: StashRow = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "allocated retained edit content" }],
        },
      ],
    };
    const seedService = await launch();
    const seedWindows = new DesktopStateStore({
      filePath: windowFile,
      logger: new RecordingLogger(),
    });
    openedWindowFiles.push({ folder: windowsDirectory, file: seedWindows });
    await seedWindows.load();
    seedWindows.bindClearFence(seedService);
    const seedPerWindow = new PerWindowState(seedWindows);
    let seedClearWrite = Promise.resolve();
    const stopSeedClear = seedService.onChange((change) => {
      if (change.kind === "cleared")
        seedClearWrite = seedPerWindow.clearLandingDrafts(change.revision);
    });
    let seedFence: {
      readonly revision: number;
      readonly generation: number;
    } | null = null;
    try {
      await seedService.clear({ requestId: "seed-retained-edit-clear-cutoff" });
      await seedClearWrite;
      seedFence = seedService.clearFence();
      if (seedFence === null)
        throw new Error("expected the accepted Clear fence before held launch");
      expect(seedFence.generation).toBeGreaterThan(0);
      await seedWindows.flush();
      expect(
        persistedWindowImage(await readFile(windowFile, "utf8"))
          .landingClearGeneration,
      ).toBe(seedFence.generation);
    } finally {
      stopSeedClear();
      await seedClearWrite.catch(() => undefined);
      await seedWindows.flush();
      await seedService.flush();
    }
    if (seedFence === null)
      throw new Error("expected the accepted Clear fence before held launch");
    stopMain();

    faults.read = /^import(-copy)?\.json$/u;
    let windows: DesktopStateStore | null = null;
    let perWindow: PerWindowState | null = null;
    let service: DesktopStateService | null = null;
    let deliveries: LandingSendStore | null = null;
    let admissions: DesktopStateAdmissions | null = null;
    let stopAccounts: (() => void) | null = null;
    let stopClear: (() => void) | null = null;
    let stopRestore: (() => void) | null = null;
    let recovery: Promise<void> | null = null;
    let restoredWindow: DesktopStateStore | null = null;
    let restoredService: DesktopStateService | null = null;
    let restoredDeliveries: LandingSendStore | null = null;
    let restoredAdmissions: DesktopStateAdmissions | null = null;
    let stopRestoredAccounts: (() => void) | null = null;
    let emptyUpdate: Promise<unknown> | null = null;
    let currentUpdate: Promise<unknown> | null = null;
    let clearWrite: Promise<void> = Promise.resolve();
    try {
      windows = new DesktopStateStore({
        filePath: windowFile,
        logger: new RecordingLogger(),
      });
      openedWindowFiles.push({ folder: windowsDirectory, file: windows });
      await windows.load();
      service = new DesktopStateService({
        directory,
        routes: DESKTOP_STATE_ROUTES,
        fs,
        clock,
        logger: new RecordingLogger(),
      });
      await service.load();
      windows.bindClearFence(service);
      expect(service.unreadIndexRevision()).not.toBeNull();
      expect(windows.landingSweepReady()).toBe(false);

      const session = new DesktopAuthSession();
      signInSyntheticAccount(
        session,
        accountId,
        "synthetic-live-retained-held",
      );
      admissions = new DesktopStateAdmissions(session);
      perWindow = new PerWindowState(windows);
      stopAccounts = perWindow.followAccounts(admissions);
      perWindow.followAcceptedClear(
        () => service?.publishedClearRevision() ?? 0,
      );
      stopClear = service.onChange((change) => {
        if (change.kind !== "cleared") return;
        clearWrite =
          perWindow?.clearLandingDrafts(change.revision) ?? Promise.resolve();
        admissions?.renew(change.revision);
      });
      deliveries = new LandingSendStore({
        directory,
        fs: nodeUndeliveredSendsFs,
        clock,
        logger: new RecordingLogger(),
        ledger: service,
      });
      openedDeliveries.push(deliveries);
      deliveries.load();
      perWindow.bindDeliveredLandingDrafts(deliveries);
      deliveries.attachWindows(() => ["w1"]);
      const admissionId = await bindSyntheticLandingAccount(
        perWindow,
        admissions,
        "w1",
        accountId,
      );
      expect(admissions.canWrite("w1", accountId, admissionId)).toBe(true);
      const writeAdmissionId =
        admissions.current().writeAdmissionId ??
        admissions.current().admissionId;
      expect(admissions.canWrite("w1", accountId, writeAdmissionId)).toBe(true);
      expect(service.unreadIndexRevision()).not.toBeNull();
      expect(windows.landingSweepReady()).toBe(false);

      const allocated = deliveries.call(
        { kind: "allocate-draft" },
        "w1",
        {},
      ).response;
      if (allocated.kind !== "draft-allocated")
        throw new Error(
          "expected LandingSendStore to allocate a held draft id",
        );
      const draftId = allocated.draftId;
      expect(deliveries.retiredState(draftId)).toBe("live");
      const draft: PerWindowLandingDraft = {
        ...windowDraft(draftId, content),
        lastTouchedAt: 1,
        retainedEdit: true,
        localContentEdit: true,
      };
      currentUpdate = perWindow.update("w1", {
        landingAdmissionId: writeAdmissionId,
        landingDraftEdits: [
          {
            kind: "create",
            draft,
            clearRevision: seedFence.revision,
          },
        ],
        activeLandingDraftId: draftId,
        activeRoute: "/draft/" + draftId,
      });
      await windows.flush();
      const createAcknowledgement = await currentUpdate;
      expect(createAcknowledgement).not.toHaveProperty("landingRejected");
      await clearWrite;
      expect(deliveries.retiredState(draftId)).toBe("live");
      expect(windows.landingSweepReady()).toBe(false);
      const heldProjection = perWindow.landingProjection("w1");
      expect(heldProjection.landingDrafts).toEqual([]);
      expect(heldProjection.activeLandingDraftId).toBeNull();
      expect(JSON.stringify(heldProjection)).not.toContain(
        "allocated retained edit content",
      );

      emptyUpdate = perWindow.update("w1", {
        landingAdmissionId: writeAdmissionId,
        landingDrafts: [],
      });
      await windows.flush();
      const emptyAcknowledgement = await emptyUpdate;
      expect(emptyAcknowledgement).not.toHaveProperty("landingRejected");
      expect(perWindow.landingProjection("w1").landingDrafts).toEqual([]);
      const heldImage = persistedWindowImage(
        await readFile(windowFile, "utf8"),
      );
      expect(heldImage.landingClearGeneration).toBe(seedFence.generation);
      expect(
        persistedAccountWindow(heldImage, accountId, "w1")?.landingDrafts,
      ).toEqual([
        expect.objectContaining({
          id: draftId,
          content,
          retainedEdit: true,
        }),
      ]);

      let restoreChange: PerWindowStateChange | null = null;
      const onRestore = (change: PerWindowStateChange): void => {
        if (
          change.windowId === "w1" &&
          change.origin === "landing-restore" &&
          change.snapshot.landingAdmissionId === writeAdmissionId &&
          change.snapshot.landingDraftsRestored?.includes(draftId) &&
          change.snapshot.landingDrafts.some(({ id }) => id === draftId)
        )
          restoreChange = change;
      };
      perWindow.on("change", onRestore);
      stopRestore = () => perWindow?.off("change", onRestore);
      recovery = service.recoverLegacy();
      faults.read = null;
      await passTime(service);
      await recovery;
      await clearWrite;
      await windows.flush();
      expect(restoreChange).toMatchObject({
        snapshot: {
          landingAdmissionId: writeAdmissionId,
          landingDraftsRestored: expect.arrayContaining([draftId]),
        },
      });
      expect(windows.landingSweepReady()).toBe(true);
      expect(deliveries.retiredState(draftId)).toBe("live");
      expect(perWindow.landingProjection("w1")).toMatchObject({
        landingDrafts: [
          expect.objectContaining({ id: draftId, content, retainedEdit: true }),
        ],
        activeLandingDraftId: draftId,
        activeRoute: "/draft/" + draftId,
      });
      const judgedImage = persistedWindowImage(
        await readFile(windowFile, "utf8"),
      );
      expect(
        persistedAccountWindow(judgedImage, accountId, "w1")?.landingDrafts,
      ).toEqual([
        expect.objectContaining({ id: draftId, content, retainedEdit: true }),
      ]);

      stopRestore?.();
      stopRestore = null;
      stopAccounts();
      stopAccounts = null;
      admissions.dispose();
      admissions = null;
      stopMain();
      restoredService = await launch();
      restoredWindow = new DesktopStateStore({
        filePath: windowFile,
        logger: new RecordingLogger(),
      });
      openedWindowFiles.push({
        folder: windowsDirectory,
        file: restoredWindow,
      });
      await restoredWindow.load();
      restoredWindow.bindClearFence(restoredService);
      const restoredSession = new DesktopAuthSession();
      signInSyntheticAccount(
        restoredSession,
        accountId,
        "synthetic-live-retained-reopen",
      );
      restoredAdmissions = new DesktopStateAdmissions(restoredSession);
      const restoredPerWindow = new PerWindowState(restoredWindow);
      stopRestoredAccounts =
        restoredPerWindow.followAccounts(restoredAdmissions);
      restoredPerWindow.followAcceptedClear(
        () => restoredService?.publishedClearRevision() ?? 0,
      );
      restoredDeliveries = new LandingSendStore({
        directory,
        fs: nodeUndeliveredSendsFs,
        clock,
        logger: new RecordingLogger(),
        ledger: restoredService,
      });
      openedDeliveries.push(restoredDeliveries);
      restoredDeliveries.load();
      restoredPerWindow.bindDeliveredLandingDrafts(restoredDeliveries);
      restoredDeliveries.attachWindows(() => ["w1"]);
      await bindSyntheticLandingAccount(
        restoredPerWindow,
        restoredAdmissions,
        "w1",
        accountId,
      );
      expect(restoredDeliveries.retiredState(draftId)).toBe("live");
      expect(restoredPerWindow.landingProjection("w1")).toMatchObject({
        landingDrafts: [
          expect.objectContaining({ id: draftId, content, retainedEdit: true }),
        ],
        activeLandingDraftId: draftId,
        activeRoute: "/draft/" + draftId,
      });
    } finally {
      faults.read = null;
      stopRestore?.();
      stopClear?.();
      stopAccounts?.();
      stopRestoredAccounts?.();
      admissions?.dispose();
      restoredAdmissions?.dispose();
      await currentUpdate?.catch(() => undefined);
      await emptyUpdate?.catch(() => undefined);
      await recovery?.catch(() => undefined);
      await clearWrite.catch(() => undefined);
      await windows?.flush();
      await restoredWindow?.flush();
      await service?.flush();
      await restoredService?.flush();
    }
  });

  it("preserves a live retained edit through an empty update while Clear judgment is held", async () => {
    const accountId = SYNTHETIC_ACCOUNT_A;
    const draftId = "retained-edit-during-clear-judgment";
    const content: StashRow = {
      type: "doc",
      content: [{ type: "paragraph", text: "edited after the send" }],
    };
    const windowFile = join(windowsDirectory, "desktop-windows.json");

    const seededService = await launch();
    const seededWindows = new DesktopStateStore({
      filePath: windowFile,
      logger: new RecordingLogger(),
    });
    openedWindowFiles.push({ folder: windowsDirectory, file: seededWindows });
    await seededWindows.load();
    seededWindows.bindClearFence(seededService);
    const seedSession = new DesktopAuthSession();
    signInSyntheticAccount(seedSession, accountId, "synthetic-retained-seed");
    const seedAdmissions = new DesktopStateAdmissions(seedSession);
    const seedPerWindow = new PerWindowState(seededWindows);
    const stopSeedAccounts = seedPerWindow.followAccounts(seedAdmissions);
    let clearApplied = Promise.resolve();
    let seedClearGeneration = 0;
    const stopSeedClear = seededService.onChange((change) => {
      if (change.kind !== "cleared") return;
      clearApplied = seedPerWindow.clearLandingDrafts(change.revision);
      seedAdmissions.renew(change.revision);
    });
    let service: DesktopStateService | null = null;
    let windows: DesktopStateStore | null = null;
    let deliveries: LandingSendStore | null = null;
    let admissions: DesktopStateAdmissions | null = null;
    let stopAccounts: (() => void) | null = null;
    let reopenedService: DesktopStateService | null = null;
    let reopenedDeliveries: LandingSendStore | null = null;
    let reopenedAdmissions: DesktopStateAdmissions | null = null;
    try {
      await seededService.clear({
        requestId: "accept-clear-before-retained-edit",
      });
      await clearApplied;
      const seedFence = seededService.clearFence();
      if (seedFence === null)
        throw new Error(
          "expected the accepted Clear fence before retained edit",
        );
      seedClearGeneration = seedFence.generation;
      expect(seedClearGeneration).toBeGreaterThan(0);
      const admissionId = await bindSyntheticLandingAccount(
        seedPerWindow,
        seedAdmissions,
        "w1",
        accountId,
      );
      const retainedEdit = {
        ...windowDraft(draftId, content),
        lastTouchedAt: 2,
        retainedEdit: true as const,
      };
      const retainedCreate = seedPerWindow.update("w1", {
        landingAdmissionId: admissionId,
        landingDraftEdits: [
          {
            kind: "create",
            draft: retainedEdit,
            clearRevision: seededService.publishedClearRevision(),
          },
        ],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      await seededWindows.flush();
      await retainedCreate;
      expect(seedPerWindow.get("w1")).toMatchObject({
        landingDrafts: [
          expect.objectContaining({ id: draftId, content, retainedEdit: true }),
        ],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      const seededImage = persistedWindowImage(
        await readFile(windowFile, "utf8"),
      );
      expect(seededImage.landingClearGeneration).toBe(seedClearGeneration);
      expect(
        persistedAccountWindow(seededImage, accountId, "w1")?.landingDrafts,
      ).toEqual([
        expect.objectContaining({ id: draftId, content, retainedEdit: true }),
      ]);
      stopSeedAccounts();
      stopSeedClear();
      seedAdmissions.dispose();
      stopMain();

      faults.read = /^import(-copy)?\.json$/u;
      windows = new DesktopStateStore({
        filePath: windowFile,
        logger: new RecordingLogger(),
      });
      openedWindowFiles.push({ folder: windowsDirectory, file: windows });
      await windows.load();
      service = new DesktopStateService({
        directory,
        routes: DESKTOP_STATE_ROUTES,
        fs,
        clock,
        logger: new RecordingLogger(),
      });
      await service.load();
      windows.bindClearFence(service);
      const session = new DesktopAuthSession();
      signInSyntheticAccount(session, accountId, "synthetic-retained-held");
      admissions = new DesktopStateAdmissions(session);
      const perWindow = new PerWindowState(windows);
      stopAccounts = perWindow.followAccounts(admissions);
      perWindow.followAcceptedClear(
        () => service?.publishedClearRevision() ?? 0,
      );
      deliveries = new LandingSendStore({
        directory,
        fs: nodeUndeliveredSendsFs,
        clock,
        logger: new RecordingLogger(),
        ledger: service,
      });
      openedDeliveries.push(deliveries);
      deliveries.load();
      perWindow.bindDeliveredLandingDrafts(deliveries);
      deliveries.attachWindows(() => ["w1"]);
      const retainedAdmissionId = await bindSyntheticLandingAccount(
        perWindow,
        admissions,
        "w1",
        accountId,
      );
      expect(deliveries.retiredState(draftId)).toBe("unknown");
      expect(perWindow.get("w1").landingDrafts).toEqual([]);

      const current = admissions.current();
      const emptyUpdate = perWindow.update("w1", {
        landingAdmissionId: current.writeAdmissionId ?? current.admissionId,
        landingDrafts: [],
      });
      await windows.flush();
      await emptyUpdate;
      expect(perWindow.get("w1").landingDrafts).toEqual([]);
      const heldImage = persistedWindowImage(
        await readFile(windowFile, "utf8"),
      );
      expect(heldImage.landingClearGeneration).toBe(seedClearGeneration);
      expect(
        persistedAccountWindow(heldImage, accountId, "w1")?.landingDrafts,
      ).toEqual([
        expect.objectContaining({ id: draftId, content, retainedEdit: true }),
      ]);

      const sendReady = Promise.withResolvers<void>();
      const retainedPublication = Promise.withResolvers<void>();
      const onRetainedPublication = (change: PerWindowStateChange): void => {
        if (
          change.windowId === "w1" &&
          change.origin === "landing-restore" &&
          change.snapshot.landingAdmissionId === retainedAdmissionId &&
          change.snapshot.landingDraftsRestored?.includes(draftId) &&
          change.snapshot.landingDrafts.some(({ id }) => id === draftId)
        )
          retainedPublication.resolve();
      };
      perWindow.on("change", onRetainedPublication);
      const stopReady = deliveries.onRetirementChange(() => {
        if (deliveries?.retirementReady()) sendReady.resolve();
      });
      await service.recoverLegacy();
      faults.read = null;
      await passTime(service);
      await sendReady.promise;
      await retainedPublication.promise;
      await windows.flush();
      expect(windows.landingSweepReady()).toBe(true);
      const recoveredFence = service.clearFence();
      if (recoveredFence === null)
        throw new Error("expected the Clear fence after recovery");
      expect(deliveries.retiredState(draftId)).toBe("live");
      expect(perWindow.get("w1")).toMatchObject({
        landingDrafts: [
          expect.objectContaining({ id: draftId, content, retainedEdit: true }),
        ],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      const judgedImage = persistedWindowImage(
        await readFile(windowFile, "utf8"),
      );
      expect(judgedImage.landingClearGeneration).toBe(
        recoveredFence.generation,
      );
      expect(
        persistedAccountWindow(judgedImage, accountId, "w1")?.landingDrafts,
      ).toEqual([
        expect.objectContaining({ id: draftId, content, retainedEdit: true }),
      ]);
      stopReady();
      perWindow.off("change", onRetainedPublication);

      reopenedService = await launch();
      const reopened = new DesktopStateStore({
        filePath: windowFile,
        logger: new RecordingLogger(),
      });
      openedWindowFiles.push({ folder: windowsDirectory, file: reopened });
      await reopened.load();
      reopened.bindClearFence(reopenedService);
      const reopenedSession = new DesktopAuthSession();
      signInSyntheticAccount(
        reopenedSession,
        accountId,
        "synthetic-retained-reopen",
      );
      reopenedAdmissions = new DesktopStateAdmissions(reopenedSession);
      const reopenedPerWindow = new PerWindowState(reopened);
      reopenedPerWindow.followAccounts(reopenedAdmissions);
      reopenedPerWindow.followAcceptedClear(
        () => reopenedService?.publishedClearRevision() ?? 0,
      );
      reopenedDeliveries = new LandingSendStore({
        directory,
        fs: nodeUndeliveredSendsFs,
        clock,
        logger: new RecordingLogger(),
        ledger: reopenedService,
      });
      openedDeliveries.push(reopenedDeliveries);
      reopenedDeliveries.load();
      reopenedPerWindow.bindDeliveredLandingDrafts(reopenedDeliveries);
      reopenedDeliveries.attachWindows(() => ["w1"]);
      const reopenedAdmission = reopenedAdmissions.current();
      const expectedReopenedWriteAdmissionId =
        reopenedAdmission.writeAdmissionId ?? reopenedAdmission.admissionId;
      const observedAccountChange: {
        change: PerWindowStateChange | null;
      } = { change: null };
      const onRestored = (change: PerWindowStateChange): void => {
        if (
          change.windowId === "w1" &&
          change.snapshot.landingAccountChanged === true &&
          change.snapshot.landingAdmissionId ===
            expectedReopenedWriteAdmissionId &&
          change.snapshot.landingDrafts.some(({ id }) => id === draftId)
        )
          observedAccountChange.change = change;
      };
      reopenedPerWindow.on("change", onRestored);
      try {
        const reopenedAdmissionId = await bindSyntheticLandingAccount(
          reopenedPerWindow,
          reopenedAdmissions,
          "w1",
          accountId,
        );
        expect(reopenedAdmissionId).toBe(expectedReopenedWriteAdmissionId);
        expect(
          reopenedAdmissions.canWrite("w1", accountId, reopenedAdmissionId),
        ).toBe(true);
        expect(observedAccountChange.change).not.toBeNull();
        const reopenedAccountChange = observedAccountChange.change;
        if (reopenedAccountChange === null)
          throw new Error("expected the admitted account-change projection");
        expect(reopenedAccountChange.snapshot).toMatchObject({
          landingAccountChanged: true,
          landingAdmissionId: reopenedAdmissionId,
          landingDrafts: [
            expect.objectContaining({
              id: draftId,
              content,
              retainedEdit: true,
            }),
          ],
        });
      } finally {
        reopenedPerWindow.off("change", onRestored);
      }
      expect(reopenedDeliveries.retiredState(draftId)).toBe("live");
      expect(reopenedPerWindow.get("w1")).toMatchObject({
        landingDrafts: [
          expect.objectContaining({ id: draftId, content, retainedEdit: true }),
        ],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
    } finally {
      stopSeedAccounts();
      stopSeedClear();
      seedAdmissions.dispose();
      stopAccounts?.();
      admissions?.dispose();
      reopenedAdmissions?.dispose();
      await windows?.flush();
      await service?.flush();
      await reopenedService?.flush();
    }
  });

  it("keeps a same-account draft created after Clear when the window file was quarantined", async () => {
    const accountId = SYNTHETIC_ACCOUNT_A;
    const draftId = "draft-after-quarantine-clear";
    const content: StashRow = {
      type: "doc",
      content: [
        { type: "paragraph", text: "saved after quarantined-file clear" },
      ],
    };
    const windowFile = join(windowsDirectory, "desktop-windows.json");
    await writeFile(windowFile, "{invalid synthetic window snapshot");

    const windows = new DesktopStateStore({
      filePath: windowFile,
      logger: new RecordingLogger(),
    });
    openedWindowFiles.push({ folder: windowsDirectory, file: windows });
    await windows.load();
    expect(windows.loadedAuthoritatively()).toBe(false);
    const service = await launch();
    windows.bindClearFence(service);

    const session = new DesktopAuthSession();
    signInSyntheticAccount(session, accountId, "synthetic-quarantine-token-a");
    const admissions = new DesktopStateAdmissions(session);
    const perWindow = new PerWindowState(windows);
    const stopAccounts = perWindow.followAccounts(admissions);
    perWindow.followAcceptedClear(() => service.publishedClearRevision());
    let clearApplied = Promise.resolve();
    const stopClear = service.onChange((change) => {
      if (change.kind !== "cleared") return;
      clearApplied = perWindow.clearLandingDrafts(change.revision);
      admissions.renew(change.revision);
    });
    let reopenedAdmissions: DesktopStateAdmissions | null = null;
    let reopenedService: DesktopStateService | null = null;
    try {
      await bindSyntheticLandingAccount(perWindow, admissions, "w1", accountId);
      await service.clear({ requestId: "clear-quarantined-window-file" });
      await clearApplied;
      await windows.flush();

      const admissionId = await bindSyntheticLandingAccount(
        perWindow,
        admissions,
        "w1",
        accountId,
      );
      await perWindow.update("w1", {
        landingAdmissionId: admissionId,
        landingDraftEdits: [
          {
            kind: "create",
            draft: {
              ...windowDraft(draftId, content),
              lastTouchedAt: 1,
            },
            clearRevision: service.publishedClearRevision(),
          },
        ],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      expect(perWindow.get("w1")).toMatchObject({
        landingDrafts: [expect.objectContaining({ id: draftId, content })],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      await windows.flush();

      const reopened = new DesktopStateStore({
        filePath: windowFile,
        logger: new RecordingLogger(),
      });
      openedWindowFiles.push({ folder: windowsDirectory, file: reopened });
      await reopened.load();
      const relaunchedService = new DesktopStateService({
        directory,
        routes: DESKTOP_STATE_ROUTES,
        fs,
        clock,
        logger: new RecordingLogger(),
      });
      reopenedService = relaunchedService;
      await relaunchedService.load();
      reopened.bindClearFence(relaunchedService);
      await relaunchedService.recoverLegacy();
      expect(reopened.loadedAuthoritatively()).toBe(true);
      const reopenedSession = new DesktopAuthSession();
      signInSyntheticAccount(
        reopenedSession,
        accountId,
        "synthetic-quarantine-token-a-reopened",
      );
      reopenedAdmissions = new DesktopStateAdmissions(reopenedSession);
      const reopenedPerWindow = new PerWindowState(reopened);
      reopenedPerWindow.followAccounts(reopenedAdmissions);
      reopenedPerWindow.followAcceptedClear(() =>
        relaunchedService.publishedClearRevision(),
      );
      await bindSyntheticLandingAccount(
        reopenedPerWindow,
        reopenedAdmissions,
        "w1",
        accountId,
      );
      expect(reopenedPerWindow.get("w1")).toMatchObject({
        landingDrafts: [expect.objectContaining({ id: draftId, content })],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
    } finally {
      stopAccounts();
      stopClear();
      admissions.dispose();
      reopenedAdmissions?.dispose();
      await windows.flush();
      await reopenedService?.flush();
    }
  });

  it("keeps a held ownerless row in the root while an unverified account selects its own draft", async () => {
    const legacyId = "legacy-row-before-account-bind";
    const accountDraftId = "unverified-account-draft";
    const legacyContent: StashRow = {
      type: "doc",
      content: [{ type: "paragraph", text: "ownerless legacy content" }],
    };
    const accountContent: StashRow = {
      type: "doc",
      content: [{ type: "paragraph", text: "current account content" }],
    };
    const windowFile = join(windowsDirectory, "desktop-windows.json");

    const seed = new DesktopStateStore({
      filePath: windowFile,
      logger: new RecordingLogger(),
    });
    openedWindowFiles.push({ folder: windowsDirectory, file: seed });
    await seed.load();
    await seed.setWindowSnapshot("w1", {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [windowDraft(legacyId, legacyContent)],
      activeLandingDraftId: null,
      activeRoute: `/draft/${legacyId}`,
    });
    await seed.flush();

    faults.read = /^import(-copy)?\.json$/u;
    const service = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs,
      clock,
      logger: new RecordingLogger(),
    });
    await service.load();
    const windows = new DesktopStateStore({
      filePath: windowFile,
      logger: new RecordingLogger(),
    });
    openedWindowFiles.push({ folder: windowsDirectory, file: windows });
    await windows.load();
    windows.bindClearFence(service);

    const session = new DesktopAuthSession();
    const unverifiedToken = "synthetic-offline-token";
    expect(
      session.setLocal(
        {
          status: "unverified",
          token: unverifiedToken,
          profile: {
            userId: "synthetic-unverified-account",
            userName: "Synthetic account",
            email: "Synthetic identity",
          },
          credentialVersion: 0,
        },
        session.beginSet(),
      ),
    ).toBe(true);
    expect(session.get()).toMatchObject({
      status: "unverified",
      token: unverifiedToken,
      profile: { userId: "synthetic-unverified-account" },
      verified: false,
    });
    const admissions = new DesktopStateAdmissions(session);
    const perWindow = new PerWindowState(windows);
    const stopAccounts = perWindow.followAccounts(admissions);
    let accountsActive = true;
    try {
      const admissionId = await bindSyntheticLandingAccount(
        perWindow,
        admissions,
        "w1",
        "synthetic-unverified-account",
      );
      expect(admissions.isVerified("synthetic-unverified-account")).toBe(false);
      expect(windows.landingRowsJudged()).toBe(false);

      const update = perWindow.update("w1", {
        landingAdmissionId: admissionId,
        landingDraftEdits: [
          {
            kind: "create",
            draft: {
              ...windowDraft(accountDraftId, accountContent),
              lastTouchedAt: 1,
            },
            clearRevision: service.publishedClearRevision(),
          },
        ],
        activeLandingDraftId: accountDraftId,
        activeRoute: `/draft/${accountDraftId}`,
      });
      update.catch(() => undefined);
      await windows.flush();
      await update;

      expect(perWindow.get("w1")).toMatchObject({
        landingDrafts: [
          expect.objectContaining({
            id: accountDraftId,
            content: accountContent,
          }),
        ],
        activeLandingDraftId: accountDraftId,
        activeRoute: `/draft/${accountDraftId}`,
      });
      const written = JSON.parse(await readFile(windowFile, "utf8"));
      expect(written.windows.w1.landingDrafts).toEqual([
        expect.objectContaining({ id: legacyId, content: legacyContent }),
      ]);
      expect(written.windows.w1.activeLandingDraftId).not.toBe(accountDraftId);
      expect(written.windows.w1.activeRoute).not.toBe(
        `/draft/${accountDraftId}`,
      );

      faults.read = null;
      await passTime(service);
      await windows.flush();
      stopAccounts();
      accountsActive = false;
      admissions.dispose();

      const reopened = new DesktopStateStore({
        filePath: windowFile,
        logger: new RecordingLogger(),
      });
      openedWindowFiles.push({ folder: windowsDirectory, file: reopened });
      const reopenedService = new DesktopStateService({
        directory,
        routes: DESKTOP_STATE_ROUTES,
        fs,
        clock,
        logger: new RecordingLogger(),
      });
      await reopenedService.load();
      await reopened.load();
      reopened.bindClearFence(reopenedService);
      await reopenedService.recoverLegacy();
      const nextSession = new DesktopAuthSession();
      signInSyntheticAccount(
        nextSession,
        "synthetic-first-verified-account",
        "synthetic-first-account-token",
      );
      const nextAdmissions = new DesktopStateAdmissions(nextSession);
      const nextPerWindow = new PerWindowState(reopened);
      const stopNextAccounts = nextPerWindow.followAccounts(nextAdmissions);
      try {
        await bindSyntheticLandingAccount(
          nextPerWindow,
          nextAdmissions,
          "w1",
          "synthetic-first-verified-account",
        );
        expect(nextPerWindow.get("w1").landingDrafts).toEqual([
          expect.objectContaining({ id: legacyId, content: legacyContent }),
        ]);
        expect(nextPerWindow.get("w1").landingDrafts).not.toContainEqual(
          expect.objectContaining({ id: accountDraftId }),
        );
      } finally {
        stopNextAccounts();
        nextAdmissions.dispose();
        await reopenedService.flush();
      }
    } finally {
      if (accountsActive) {
        stopAccounts();
        admissions.dispose();
      }
      await service.flush();
      await windows.flush();
    }
  });
});
