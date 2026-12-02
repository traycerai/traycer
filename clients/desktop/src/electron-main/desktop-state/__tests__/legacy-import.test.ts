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
import { DesktopStateStore } from "../../windows/desktop-state-store";
import {
  PerWindowState,
  type PerWindowStateChange,
} from "../../windows/per-window-state";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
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
async function launchWithWindows(): Promise<WindowsLaunch> {
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock,
    logger: new RecordingLogger(),
  });
  await service.load();
  const windows = new DesktopStateStore({
    filePath: join(windowsDirectory, "desktop-windows.json"),
    logger: new RecordingLogger(),
  });
  await windows.load();
  const perWindow = new PerWindowState(windows);
  service.registerLegacyFamily("stash", stashLegacyApplier(perWindow));
  await service.recoverLegacy();
  return { service, windows, perWindow };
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
});

afterEach(async () => {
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
    const { service, perWindow } = await launchWithWindows();
    // An earlier send delivered "stash-sent" as the stash holds it.
    await writeFile(
      join(directory, LANDING_SENDS_FILE_NAME),
      `${JSON.stringify({
        formatVersion: 1,
        generation: 0,
        body: {
          stamps: {},
          deliveries: [
            {
              draftId: "stash-sent",
              epicId: "epic-1",
              fingerprint: landingDraftContentFingerprint({ type: "doc" }),
              revision: 1,
            },
          ],
          deliveryRevision: 1,
          retiring: {},
        },
      })}\n`,
    );
    let deliveriesUnread = true;
    const deliveries = new LandingSendStore({
      directory,
      fs: {
        ...nodeUndeliveredSendsFs,
        readFile: (path) => {
          if (deliveriesUnread && basename(path) === LANDING_SENDS_FILE_NAME)
            throw Object.assign(new Error("EIO"), { code: "EIO" });
          return nodeUndeliveredSendsFs.readFile(path);
        },
      },
      clock,
      logger: new RecordingLogger(),
      ledger: service,
    });
    deliveries.load();
    // As startup binds it, before any stash is applied.
    perWindow.bindDeliveredLandingDrafts(deliveries);
    const changes: PerWindowStateChange[] = [];
    perWindow.on("change", (change) => changes.push(change));
    const restored = (): unknown[] =>
      changes
        .filter(({ origin }) => origin === "landing-restore")
        .map(({ snapshot }) => snapshot.landingDraftsRestored);
    try {
      expect(
        await service.importLegacy(
          stash([
            landingRow("stash-kept", { type: "doc" }),
            landingRow("stash-sent", { type: "doc" }),
          ]),
        ),
      ).toEqual({ kind: "unsettled" });
      expect(perWindow.get("w1").landingDrafts).toEqual([]);
      expect(restored()).toEqual([]);
      expect(await readdir(directory)).toContain("legacy-stash.staged.json");

      deliveriesUnread = false;
      await passTime(service);
      expect(await savedStashIds()).toEqual(["stash-kept"]);
      expect(restored()).toEqual([["stash-kept"]]);
      expect(await service.importLegacy(status("stash"))).toEqual({
        kind: "done",
      });
    } finally {
      deliveries.dispose();
    }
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
