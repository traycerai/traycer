import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DesktopStateRecordValue } from "../../../ipc-contracts/desktop-state-types";
import { DraftImageStore } from "../../draft-images/draft-image-store";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  type DesktopStateIndexFault,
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
  readonly faults: DesktopStateIndexFault[];
}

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
    rename: async (from, to) => {
      if (failing.has(basename(to))) throw errno("ENOSPC");
      await tracked.rename(from, to);
    },
  };
  const service = new DesktopStateService({
    directory: folder,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock,
    logger: new RecordingLogger(),
  });
  const faults: DesktopStateIndexFault[] = [];
  service.onIndexFault((reason) => faults.push(reason));
  const images = new DraftImageStore({
    directory: join(folder, "draft-images"),
    logger: new RecordingLogger(),
    ledger: service,
    clock,
  });
  await service.load();
  await images.load();
  const launched = {
    service,
    images,
    clock,
    fs,
    control,
    full: failing,
    faults,
  };
  launches.push(launched);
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
    expect(app.faults).toEqual([]);
    await wait(app, 1);
  }

  it("tells once that a damaged index hides the drafts, and leaves it", async () => {
    await leaveDraft();
    await rm(join(folder, COPY));
    await writeFile(join(folder, INDEX), DAMAGED);

    const app = await launch(readable, []);
    expect(await shownDraft(app)).toBeNull();
    await untilThirdRetry(app);
    expect(app.faults).toEqual(["unreadable"]);
    await wait(app, 30);
    await wait(app, 30);
    expect(app.faults).toEqual(["unreadable"]);
    expect(await textOf(INDEX)).toBe(DAMAGED);
    expect(await readdir(folder)).toContain(DRAFTS_FILE);
  });

  it("leaves a newer version's index alone and does not use the copy", async () => {
    await leaveDraft();
    const saved = await textOf(INDEX);
    const newer = saved.replace('"formatVersion": 1', '"formatVersion": 2');
    await writeFile(join(folder, INDEX), newer);

    const app = await launch(readable, []);
    expect(await shownDraft(app)).toBeNull();
    await untilThirdRetry(app);
    expect(app.faults).toEqual(["newer"]);
    expect(await textOf(INDEX)).toBe(newer);
    expect(await textOf(COPY)).toBe(saved);
  });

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
    expect(app.faults).toEqual([]);
    expect(await shownDraft(app)).toEqual(draft("words"));
  });

  it.each([
    { code: "EBUSY", on: "linux", told: [] },
    { code: "EACCES", on: "win32", told: [] },
    { code: "EACCES", on: "linux", told: ["unreadable"] },
  ])("tells $told for $code on $on", async ({ code, on, told }) => {
    await leaveDraft();
    await rm(join(folder, COPY));
    Object.defineProperty(process, "platform", { ...platform, value: on });
    const app = await launch(
      (name) => (name === INDEX ? errno(code) : null),
      [],
    );
    await untilThirdRetry(app);
    expect(app.faults).toEqual(told);
  });
});
