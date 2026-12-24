import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type {
  DesktopStateChange,
  DesktopStateRecordValue,
} from "../../../ipc-contracts/desktop-state-types";
import type { PerWindowSnapshot } from "../../../ipc-contracts/window-types";
import { DraftImageStore } from "../../draft-images/draft-image-store";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  type DesktopStateIndexNotice,
} from "../desktop-state-service";
import {
  createTrackedFs,
  FakeClock,
  FsControl,
  RecordingLogger,
  writeLegacyStage,
  type TrackedFs,
} from "./desktop-state-test-support";

const START_MS = 1_735_689_600_000;
const DRAFTS_KEY = "traycer-gui-app:composer-drafts-by-task";
const DRAFTS_FILE = "composer-drafts-by-task.json";
const OLDER_KEY = "traycer-gui-app:new-conversation-drafts";
const INDEX = "import.json";
const COPY = "import-copy.json";
const STAGE = "legacy-drafts.staged.json";
const DAMAGED = "half an index\0\0\0\0";

let folder: string;
let requests = 0;
let launches: Launch[] = [];

interface Launch {
  readonly service: DesktopStateService;
  readonly images: DraftImageStore;
  readonly clock: FakeClock;
  readonly fs: TrackedFs;
  readonly control: FsControl;
  /** Files whose replacement fails while they are listed here. */
  readonly full: Set<string>;
  /** Runs before each change of a file; a rejection refuses it. */
  before: (name: string) => Promise<void>;
  readonly notices: DesktopStateIndexNotice[];
}

const startPage: PerWindowSnapshot = {
  epicTabs: [],
  activeTabId: null,
  canvasByTabId: {},
  landingDrafts: [
    {
      id: "start-page-draft",
      content: { type: "doc" },
      selection: null,
      lastTouchedAt: 0,
      settings: null,
      workspace: null,
      closed: null,
    },
  ],
  activeLandingDraftId: "start-page-draft",
};

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

function requestId(): string {
  requests += 1;
  return `request-${requests}`;
}

function draft(words: string): DesktopStateRecordValue {
  return { version: 1, state: { words } };
}

/** Main's service and picture store over the folder, as startup builds them. */
async function launch(
  unread: (name: string) => NodeJS.ErrnoException | null,
  full: readonly string[],
): Promise<Launch> {
  const clock = new FakeClock(START_MS);
  const control = new FsControl();
  control.readFileError = (path) => unread(basename(path));
  const tracked = createTrackedFs(control);
  const failing = new Set(full);
  const fs: TrackedFs = {
    ...tracked,
    writeFile: async (path, data) => {
      await launched.before(basename(path));
      await tracked.writeFile(path, data);
    },
    rename: async (from, to) => {
      if (failing.has(basename(to))) throw errno("ENOSPC");
      await launched.before(basename(from));
      await tracked.rename(from, to);
    },
    unlink: async (path) => {
      await launched.before(basename(path));
      await tracked.unlink(path);
    },
  };
  const service = new DesktopStateService({
    directory: folder,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock,
    logger: new RecordingLogger(),
  });
  const notices: DesktopStateIndexNotice[] = [];
  service.onIndexNotice((notice) => notices.push(notice));
  const images = new DraftImageStore({
    directory: join(folder, "draft-images"),
    logger: new RecordingLogger(),
    ledger: service,
    clock,
  });
  const launched: Launch = {
    service,
    images,
    clock,
    fs,
    control,
    full: failing,
    before: () => Promise.resolve(),
    notices,
  };
  launches.push(launched);
  await service.load();
  await images.load();
  return launched;
}

const readable = (): null => null;

async function quit({ service, images }: Launch): Promise<void> {
  await service.flush();
  images.dispose();
}

async function shownDraft({
  service,
}: Launch): Promise<DesktopStateRecordValue | null> {
  const snapshot = await service.open({
    requestId: requestId(),
    importReport: { kind: "complete", values: {} },
  });
  return snapshot.records[DRAFTS_KEY].value;
}

async function type({ service }: Launch, words: string): Promise<void> {
  await service.setItem({
    requestId: requestId(),
    id: { key: DRAFTS_KEY, accountId: null },
    value: draft(words),
  });
}

async function reset({ service }: Launch): Promise<void> {
  await service.removeItem({
    requestId: requestId(),
    id: { key: DRAFTS_KEY, accountId: null },
    clearRevision: service.publishedClearRevision(),
  });
}

async function addPicture({ service, images }: Launch): Promise<void> {
  const bytes = new TextEncoder().encode("a picture in the draft");
  await images.put(
    createHash("sha256").update(bytes).digest("hex"),
    bytes,
    service.publishedClearRevision(),
  );
}

async function clear({ service, images }: Launch): Promise<void> {
  await service.clear({ requestId: requestId() });
  await images.clearCompleted();
}

async function pictures(): Promise<readonly string[]> {
  const names = await readdir(join(folder, "draft-images"));
  return names.filter((name) => /^[0-9a-f]{64}$/.test(name));
}

const textOf = (name: string): Promise<string> =>
  readFile(join(folder, name), "utf8");

/** Two Clears long ago, so a Clear found the copy in the folder; then a draft and its picture. */
async function leaveDraft(): Promise<void> {
  const app = await launch(readable, []);
  await shownDraft(app);
  await clear(app);
  await clear(app);
  await type(app, "words");
  await addPicture(app);
  await quit(app);
}

/**
 * An earlier version, which does not write the copy, reset the draft and saved
 * newer words under that deletion's number; then import.json was damaged.
 */
async function leaveCopyBehind(): Promise<void> {
  await leaveDraft();
  const copy = await textOf(COPY);
  const app = await launch(readable, []);
  await shownDraft(app);
  await reset(app);
  await type(app, "typed since");
  await quit(app);
  await writeFile(join(folder, COPY), copy);
  await writeFile(join(folder, INDEX), DAMAGED);
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "import-ledger-copy-"));
  launches = [];
});

afterEach(async () => {
  for (const { images, fs } of launches) {
    images.dispose();
    await fs.settled();
  }
  await rm(folder, { recursive: true, force: true });
});

describe("the import ledger's copy", () => {
  it.each(["damaged", "missing", "unreadable"] as const)(
    "keeps the draft, its picture and earlier Clears when import.json is %s",
    async (state) => {
      await leaveDraft();
      const saved = await textOf(INDEX);
      if (state === "damaged") await writeFile(join(folder, INDEX), DAMAGED);
      if (state === "missing") await rm(join(folder, INDEX));

      const app = await launch(
        (name) =>
          state === "unreadable" && name === INDEX ? errno("EIO") : null,
        [],
      );
      expect(await shownDraft(app)).toEqual(draft("words"));
      await app.images.clearCompleted();
      expect(await pictures()).toHaveLength(1);
      expect(await textOf(INDEX)).toBe(saved);
      const kept = (await readdir(folder)).filter((name) =>
        name.startsWith("import.unreadable-"),
      );
      expect(await Promise.all(kept.map(textOf))).toEqual(
        state === "damaged" ? [DAMAGED] : [],
      );

      await clear(app);
      await quit(app);
      const next = await launch(readable, []);
      expect(await shownDraft(next)).toBeNull();
      expect(await pictures()).toEqual([]);
    },
  );

  it("keeps words typed after a Clear that could not be saved", async () => {
    await leaveDraft();
    const app = await launch(readable, [INDEX]);
    await shownDraft(app);
    await expect(clear(app)).rejects.toThrow("not cleared");
    app.full.clear();
    await type(app, "typed after it");
    await quit(app);
    await writeFile(join(folder, INDEX), DAMAGED);

    const next = await launch(readable, []);
    expect(await shownDraft(next)).toEqual(draft("typed after it"));
    await next.images.clearCompleted();
    expect(await pictures()).toHaveLength(1);
  });

  it("deletes nothing and does not answer a Clear until the copy holds it", async () => {
    await leaveDraft();
    const app = await launch(readable, [COPY]);
    await shownDraft(app);
    let answered = false;
    const cleared = clear(app).then(() => {
      answered = true;
    });
    // Its turn comes after the Clear's.
    expect(await app.service.legacyLandingEligibility("account-a")).toBe(
      "pending",
    );
    expect(answered).toBe(false);
    expect(await shownDraft(app)).toEqual(draft("words"));
    expect(await readdir(folder)).toContain(DRAFTS_FILE);
    expect(await pictures()).toHaveLength(1);

    app.full.clear();
    await app.service.flush();
    await cleared;
    expect(await shownDraft(app)).toBeNull();
    expect(await readdir(folder)).not.toContain(DRAFTS_FILE);
    expect(await pictures()).toEqual([]);
  });

  it("deletes nothing at the next start until the copy holds the Clear", async () => {
    await leaveDraft();
    const stopped = await launch(readable, [COPY]);
    await shownDraft(stopped);
    void clear(stopped);
    await stopped.service.legacyLandingEligibility("account-a");
    await writeLegacyStage(folder, "drafts", 0, { records: [] });

    const app = await launch(readable, [COPY]);
    expect(await shownDraft(app)).toBeNull();
    const deletion = app.images.clearCompleted();
    app.clock.advance(250);
    await expect(deletion).rejects.toThrow("not saved yet");
    const names = await readdir(folder);
    expect(names).toContain(DRAFTS_FILE);
    expect(names).toContain(STAGE);
    expect(await pictures()).toHaveLength(1);

    app.full.clear();
    await quit(app);
    const next = await launch(readable, []);
    await next.images.clearCompleted();
    expect(await readdir(folder)).not.toContain(DRAFTS_FILE);
    expect(await readdir(folder)).not.toContain(STAGE);
    expect(await pictures()).toEqual([]);
  });

  it.each(["the start", "the Clear"])(
    "clears words saved under a number it lacks, first read at %s",
    async (first) => {
      await leaveCopyBehind();
      let locked = first === "the Clear";
      const app = await launch(
        (name) => (locked && name === COPY ? errno("EBUSY") : null),
        [],
      );
      expect(await shownDraft(app)).toEqual(
        locked ? null : draft("typed since"),
      );
      locked = false;
      await clear(app);
      await quit(app);

      expect(await shownDraft(await launch(readable, []))).toBeNull();
      expect(await readdir(folder)).not.toContain(DRAFTS_FILE);
    },
  );

  it("keeps a draft away that was reset under a number it lacks", async () => {
    await leaveCopyBehind();
    const saved = await textOf(DRAFTS_FILE);
    const app = await launch(readable, []);
    await shownDraft(app);
    await reset(app);
    await quit(app);
    // The app stopped before the file was deleted.
    await writeFile(join(folder, DRAFTS_FILE), saved);

    expect(await shownDraft(await launch(readable, []))).toBeNull();
  });

  it("stays when an earlier version's Clear listed it", async () => {
    await leaveDraft();
    const listing = (await textOf(INDEX)).replace(
      /"clearFiles": \[[^\]]*\]/,
      `"clearFiles": ["${COPY}"]`,
    );
    expect(listing).toContain(COPY);
    await writeFile(join(folder, INDEX), listing);

    await quit(await launch(readable, []));
    expect(await textOf(COPY)).toBe(await textOf(INDEX));
  });
});

describe("while neither index file can be used", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");

  afterEach(() => {
    if (platform !== undefined)
      Object.defineProperty(process, "platform", platform);
  });

  async function wait(app: Launch, seconds: number): Promise<void> {
    app.clock.advance(seconds * 1_000);
    await app.fs.settled();
  }

  /** The third retry, 36 seconds after the start. */
  async function untilThirdRetry(app: Launch): Promise<void> {
    await wait(app, 1);
    await wait(app, 5);
    await wait(app, 29);
    expect(app.notices).toEqual([]);
    await wait(app, 1);
  }

  async function damageBoth(): Promise<void> {
    await writeFile(join(folder, INDEX), DAMAGED);
    await writeFile(join(folder, COPY), DAMAGED);
  }

  /** One Clear, and since then a picture that no file with a number names. */
  async function leavePictureAfterClear(): Promise<void> {
    const app = await launch(readable, []);
    await shownDraft(app);
    await clear(app);
    await addPicture(app);
    await quit(app);
  }

  const setAside = async (): Promise<readonly string[]> => {
    const names = (await readdir(folder))
      .filter((name) => name.includes(".unreadable-"))
      .toSorted();
    return Promise.all(names.map(textOf));
  };

  it.each(["both damaged", "one damaged, no copy", "both refused"] as const)(
    "shows the draft and its picture again and says so once: %s",
    async (state) => {
      await leaveDraft();
      if (state !== "both refused") await damageBoth();
      if (state === "one damaged, no copy") await rm(join(folder, COPY));
      const held = [await textOf(INDEX)];
      if (state !== "one damaged, no copy") held.push(await textOf(COPY));
      let refused = state === "both refused";
      const app = await launch(
        (name) =>
          refused && [INDEX, COPY].includes(name) ? errno("EACCES") : null,
        [],
      );
      expect(await shownDraft(app)).toBeNull();
      await untilThirdRetry(app);
      expect(app.notices).toEqual(["rebuilt"]);
      expect(await shownDraft(app)).toEqual(draft("words"));
      await app.images.clearCompleted();
      expect(await pictures()).toHaveLength(1);
      expect(await setAside()).toEqual(held);
      await wait(app, 30);
      expect(app.notices).toEqual(["rebuilt"]);
      await quit(app);
      refused = false;

      const next = await launch(readable, []);
      expect(await shownDraft(next)).toEqual(draft("words"));
      expect(await pictures()).toHaveLength(1);
      await clear(next);
      await quit(next);
      const last = await launch(readable, []);
      expect(await shownDraft(last)).toBeNull();
      expect(await pictures()).toEqual([]);
      expect([...next.notices, ...last.notices]).toEqual([]);
    },
  );

  it("deletes no file, however old its number, and can take in the older storage again", async () => {
    await leaveDraft();
    const leftover = `composer-run-settings.${credentialAccountHash("alice")}.json`;
    await writeFile(
      join(folder, leftover),
      JSON.stringify({ formatVersion: 1, body: draft("before the Clears") }),
    );
    await writeLegacyStage(folder, "drafts", 1, { records: [] });
    const stage = await textOf(STAGE);
    await writeFile(join(folder, "draft-images", "cleared.json"), DAMAGED);
    await damageBoth();
    const app = await launch(readable, []);
    await shownDraft(app);
    await untilThirdRetry(app);

    expect(await textOf(leftover)).toContain("before the Clears");
    expect(await setAside()).toEqual([DAMAGED, DAMAGED, stage]);
    await app.images.clearCompleted();
    expect(await pictures()).toHaveLength(1);
    const record = draft("in the older storage");
    const imported = await app.service.importLegacy({
      family: "drafts",
      scan: {
        kind: "complete",
        batch: {
          records: [
            { key: OLDER_KEY, record, entries: [{ path: ["a"], value: "b" }] },
          ],
        },
      },
    });
    expect(imported).toEqual({ kind: "done" });
    const { records } = await app.service.open({
      requestId: requestId(),
      importReport: { kind: "complete", values: {} },
    });
    expect(records[OLDER_KEY].value).toEqual(record);
    expect(records[DRAFTS_KEY].value).toEqual(draft("words"));
  });

  it.each([0, 1, 2, 3, 4, 5, 6])(
    "loses nothing when the app stops after %i changes of the folder",
    async (changes) => {
      await leaveDraft();
      await damageBoth();
      const stopped = await launch(readable, []);
      let left = changes;
      stopped.before = () => {
        left -= 1;
        return left < 0 ? Promise.reject(errno("EIO")) : Promise.resolve();
      };
      await untilThirdRetry(stopped);
      expect(left).toBeLessThan(0);
      stopped.images.dispose();

      const app = await launch(readable, []);
      if ((await shownDraft(app)) === null) await untilThirdRetry(app);
      expect(await shownDraft(app)).toEqual(draft("words"));
      await app.images.clearCompleted();
      expect(await pictures()).toHaveLength(1);
      expect(await setAside()).toEqual([DAMAGED, DAMAGED]);
      await clear(app);
      await quit(app);
      expect(await shownDraft(await launch(readable, []))).toBeNull();
      expect(await pictures()).toEqual([]);
    },
  );

  it("gives a window that opens in its middle the draft once it is done", async () => {
    await leaveDraft();
    await damageBoth();
    const app = await launch(readable, []);
    const finish = Promise.withResolvers<void>();
    app.before = (name) => (name === COPY ? finish.promise : Promise.resolve());
    const heard: DesktopStateChange[] = [];
    app.service.onChange((change) => heard.push(change));
    await untilThirdRetry(app);
    const opening = app.service.open({
      requestId: requestId(),
      importReport: { kind: "complete", values: {} },
    });
    await app.fs.settled();
    app.clock.advance(2_000);
    const window = await opening;
    expect(window.ledgerHeld).toBe(true);
    expect(window.records[DRAFTS_KEY].value).toBeNull();
    expect(heard).toEqual([]);

    finish.resolve();
    await app.fs.settled();
    expect(heard).toContainEqual({ kind: "ledger-ready" });
    expect(heard).toContainEqual(
      expect.objectContaining({
        kind: "record",
        id: { key: DRAFTS_KEY, accountId: null },
        record: expect.objectContaining({ value: draft("words") }),
      }),
    );
  });

  it("does not bring back an account that signs out meanwhile", async () => {
    const fileOf = (account: string): string =>
      `composer-run-settings.${credentialAccountHash(account)}.json`;
    for (const account of ["alice", "bob"])
      await writeFile(
        join(folder, fileOf(account)),
        JSON.stringify({ formatVersion: 1, generation: 3, body: draft("x") }),
      );
    await damageBoth();
    const app = await launch(readable, []);
    await app.service.retireAccount({
      requestId: requestId(),
      accountId: "alice",
      accepted: () => undefined,
    });
    expect(await readdir(folder)).toContain(fileOf("alice"));
    await untilThirdRetry(app);
    expect(app.notices).toEqual(["rebuilt"]);
    await quit(app);
    const names = await readdir(folder);
    expect(names).not.toContain(fileOf("alice"));
    expect(names).toContain(fileOf("bob"));
  });

  it("starts at once from the saved files when both are gone", async () => {
    await leaveDraft();
    await rm(join(folder, INDEX));
    await rm(join(folder, COPY));
    const app = await launch(readable, []);
    expect(await shownDraft(app)).toEqual(draft("words"));
    await app.images.clearCompleted();
    expect(await pictures()).toHaveLength(1);
    expect(app.notices).toEqual([]);
    await clear(app);
    await quit(app);
    expect(await shownDraft(await launch(readable, []))).toBeNull();
    expect(await pictures()).toEqual([]);
  });

  it.each(["whole", "cut off"] as const)(
    "leaves a newer version's index alone, %s, and does not use the copy",
    async (state) => {
      await leaveDraft();
      const saved = await textOf(INDEX);
      const whole = saved.replace('"formatVersion": 1', '"formatVersion": 2');
      const newer = state === "whole" ? whole : whole.slice(0, 40);
      await writeFile(join(folder, INDEX), newer);

      const app = await launch(readable, []);
      expect(await shownDraft(app)).toBeNull();
      await untilThirdRetry(app);
      expect(app.notices).toEqual(["newer"]);
      await expect(clear(app)).rejects.toThrow("not cleared");
      expect(await textOf(INDEX)).toBe(newer);
      expect(await textOf(COPY)).toBe(saved);
      expect(await setAside()).toEqual([]);
    },
  );

  it("says nothing while the file is still being put back", async () => {
    await leaveDraft();
    const saved = await textOf(INDEX);
    await rm(join(folder, COPY));
    await writeFile(join(folder, INDEX), saved.slice(0, 20));
    const app = await launch(readable, []);
    await shownDraft(app);
    await wait(app, 1);
    await wait(app, 5);
    await writeFile(join(folder, INDEX), saved.slice(0, 40));
    await wait(app, 30);
    await writeFile(join(folder, INDEX), saved);
    await wait(app, 30);
    expect(app.notices).toEqual([]);
    expect(await setAside()).toEqual([]);
    expect(await shownDraft(app)).toEqual(draft("words"));
  });

  it.each([
    { code: "EBUSY", on: "linux", told: [] },
    { code: "EACCES", on: "win32", told: [] },
    { code: "EACCES", on: "linux", told: ["unreadable"] },
  ])(
    "tells $told for $code on $on while the file can't be moved, and rebuilds once it can",
    async ({ code, on, told }) => {
      await leaveDraft();
      await rm(join(folder, COPY));
      Object.defineProperty(process, "platform", { ...platform, value: on });
      const app = await launch(
        (name) => (name === INDEX ? errno(code) : null),
        [],
      );
      app.before = () => Promise.reject(errno(code));
      await untilThirdRetry(app);
      await wait(app, 30);
      expect(app.notices).toEqual(told);
      expect(await shownDraft(app)).toBeNull();

      app.before = () => Promise.resolve();
      await wait(app, 30);
      expect(app.notices).toEqual([...told, "rebuilt"]);
      expect(await shownDraft(app)).toEqual(draft("words"));
    },
  );

  it("clears everything at once, for good and without a notice", async () => {
    await leaveDraft();
    await writeLegacyStage(folder, "drafts", 1, { records: [] });
    await damageBoth();
    const app = await launch(readable, []);
    const ready: boolean[] = [];
    app.service.onRetirementLifetimeChanged(() =>
      ready.push(app.service.sharedAccountRecordsReady()),
    );
    expect(await shownDraft(app)).toBeNull();
    await clear(app);
    expect(ready).toEqual([true]);
    expect((await readdir(folder)).toSorted()).toEqual([
      "draft-images",
      COPY,
      INDEX,
    ]);
    expect(await pictures()).toEqual([]);
    await type(app, "typed after it");
    await quit(app);

    const next = await launch(readable, []);
    expect(await shownDraft(next)).toEqual(draft("typed after it"));
    expect([...app.notices, ...next.notices]).toEqual([]);
  });

  it("clears once the folder can be written again", async () => {
    await leaveDraft();
    await damageBoth();
    const app = await launch(readable, []);
    app.before = () => Promise.reject(errno("EACCES"));
    await expect(clear(app)).rejects.toThrow("not cleared");
    await untilThirdRetry(app);
    expect(app.notices).toEqual(["unreadable"]);
    await expect(clear(app)).rejects.toThrow("not cleared");
    expect(await readdir(folder)).toContain(DRAFTS_FILE);
    expect(await pictures()).toHaveLength(1);

    app.before = () => Promise.resolve();
    await clear(app);
    await quit(app);
    expect(await shownDraft(await launch(readable, []))).toBeNull();
    expect(await pictures()).toEqual([]);
  });

  it("clears over a read that keeps failing, once it has lasted", async () => {
    await leaveDraft();
    const app = await launch(
      (name) => ([INDEX, COPY].includes(name) ? errno("EIO") : null),
      [],
    );
    app.before = () => Promise.reject(errno("EIO"));
    await expect(clear(app)).rejects.toThrow("not cleared");
    await untilThirdRetry(app);
    app.before = () => Promise.resolve();
    await clear(app);
    await quit(app);
    expect(await shownDraft(await launch(readable, []))).toBeNull();
    expect(await pictures()).toEqual([]);
  });

  it("deletes a picture whose folder alone knows the last Clear's number", async () => {
    await leavePictureAfterClear();
    await damageBoth();
    const app = await launch(readable, []);
    await shownDraft(app);
    await clear(app);
    expect(await pictures()).toEqual([]);
  });

  it("keeps a start-page draft away whose file alone knows the last Clear's number", async () => {
    const filePath = join(folder, "..", `${basename(folder)}-windows.json`);
    const openWindows = async ({
      service,
    }: Launch): Promise<DesktopStateStore> => {
      const windows = new DesktopStateStore({
        filePath,
        logger: new RecordingLogger(),
      });
      await windows.load();
      windows.bindClearFence(service);
      return windows;
    };
    try {
      const before = await launch(readable, []);
      await clear(before);
      await clear(before);
      const saved = await openWindows(before);
      await saved.setWindowSnapshots({ "window-1": startPage }, [], null);
      await saved.flush();
      await quit(before);
      const text = await readFile(filePath, "utf8");
      await rm(join(folder, "draft-images", "cleared.json"));
      await damageBoth();

      const app = await launch(readable, []);
      const windows = await openWindows(app);
      await clear(app);
      await windows.flush();
      await quit(app);
      // The app stopped before the window file was written.
      await writeFile(filePath, text);
      const next = await openWindows(await launch(readable, []));
      expect(next.getWindowSnapshots()["window-1"]?.landingDrafts).toEqual([]);
    } finally {
      await rm(filePath, { force: true });
    }
  });
});
