import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DesktopStateRecordValue } from "../../../ipc-contracts/desktop-state-types";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  type DesktopStateFs,
} from "../desktop-state-service";
import {
  createTrackedFs,
  FakeClock,
  FsControl,
  isIndexFile,
  RecordingLogger,
  type TrackedFs,
} from "./desktop-state-test-support";

const START_MS = 1_735_689_600_000;
const KEY = "traycer-gui-app:composer-drafts-by-task";
const FILE = "composer-drafts-by-task.json";
const COPY = "composer-drafts-by-task-copy.json";
const DAMAGED = "half the words\0\0\0\0";

let folder: string;
let requests = 0;
let opened: TrackedFs[] = [];

interface Launch {
  readonly service: DesktopStateService;
  readonly clock: FakeClock;
  readonly fs: TrackedFs;
}

type FsFaults = (fs: DesktopStateFs) => Partial<DesktopStateFs>;

const noFaults: FsFaults = () => ({});

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

function requestId(): string {
  requests += 1;
  return `request-${requests}`;
}

/** The unsent words of two chats. */
function words(text: string): DesktopStateRecordValue {
  return { version: 1, state: { one: text, two: `${text}, too` } };
}

async function launch(faults: FsFaults): Promise<Launch> {
  const clock = new FakeClock(START_MS);
  const fs = createTrackedFs(new FsControl());
  opened.push(fs);
  const service = new DesktopStateService({
    directory: folder,
    routes: DESKTOP_STATE_ROUTES,
    fs: { ...fs, ...faults(fs) },
    clock,
    logger: new RecordingLogger(),
  });
  await service.load();
  return { service, clock, fs };
}

async function shown({
  service,
}: Launch): Promise<DesktopStateRecordValue | null> {
  const snapshot = await service.open({
    requestId: requestId(),
    importReport: { kind: "complete", values: {} },
  });
  return snapshot.records[KEY].value;
}

async function type({ service }: Launch, text: string): Promise<void> {
  await service.setItem({
    requestId: requestId(),
    id: { key: KEY, accountId: null },
    value: words(text),
  });
}

async function wait(app: Launch, ms: number): Promise<void> {
  app.clock.advance(ms);
  await app.fs.settled();
}

const pathOf = (name: string): string => join(folder, name);

/** The file's text, or `null` when it is not there. */
async function textOf(name: string): Promise<string | null> {
  return (await readdir(folder)).includes(name)
    ? readFile(pathOf(name), "utf8")
    : null;
}

async function leave(text: string): Promise<void> {
  const app = await launch(noFaults);
  await shown(app);
  await type(app, text);
  await app.service.flush();
}

/** What the next start shows once the file is damaged. */
async function shownAfterDamage(): Promise<DesktopStateRecordValue | null> {
  await writeFile(pathOf(FILE), DAMAGED);
  return shown(await launch(noFaults));
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "unsent-words-copy-"));
  opened = [];
});

afterEach(async () => {
  for (const fs of opened) await fs.settled();
  await rm(folder, { recursive: true, force: true });
});

describe("the copy of every chat's unsent words", () => {
  it.each(["damaged", "not a record", "missing", "unreadable"] as const)(
    "shows them when their file is %s, and puts the file right",
    async (state) => {
      await leave("older words");
      const saved = await textOf(FILE);
      if (state === "damaged") await writeFile(pathOf(FILE), DAMAGED);
      if (state === "not a record")
        await writeFile(
          pathOf(FILE),
          JSON.stringify({ formatVersion: 1, body: [] }),
        );
      if (state === "missing") await rm(pathOf(FILE));

      const app = await launch((fs) => ({
        readFile: (path) =>
          state === "unreadable" && basename(path) === FILE
            ? Promise.reject(errno("EACCES"))
            : fs.readFile(path),
      }));
      expect(await shown(app)).toEqual(words("older words"));
      expect(await textOf(FILE)).toBe(saved);
      expect(await textOf(COPY)).toBe(saved);
    },
  );

  it("shows them once the index is read, and then puts the file right", async () => {
    await leave("older words");
    const saved = await textOf(FILE);
    await writeFile(pathOf(FILE), DAMAGED);
    let locked = true;
    const app = await launch((fs) => ({
      readFile: (path) =>
        locked && isIndexFile(path)
          ? Promise.reject(errno("EBUSY"))
          : fs.readFile(path),
    }));
    expect(await shown(app)).toBeNull();
    locked = false;
    await wait(app, 1_000);
    expect(await shown(app)).toEqual(words("older words"));
    expect(await textOf(FILE)).toBe(saved);
  });

  it.each(["no copy", "an older copy"])(
    "is made at the start for a file that has %s",
    async (state) => {
      await leave("older words");
      const older = await textOf(COPY);
      await leave("newer words");
      if (state === "no copy") await rm(pathOf(COPY));
      else await writeFile(pathOf(COPY), older ?? "");

      await launch(noFaults);
      expect(await shownAfterDamage()).toEqual(words("newer words"));
    },
  );

  /** `stop` counts the steps of one save that change the disk. */
  it.each([1, 2, 3, 4, 5, 6])(
    "is never older than the file when the app stops at step %i of a save",
    async (stop) => {
      await leave("older words");
      const stopped = Promise.withResolvers<void>();
      let saving = false;
      let step = 0;
      const upTo =
        <A extends readonly unknown[], T>(
          run: (...args: A) => Promise<T>,
          half: (...args: A) => Promise<void>,
        ) =>
        async (...args: A): Promise<T> => {
          if (!saving) return run(...args);
          step += 1;
          if (step < stop) return run(...args);
          if (step === stop) await half(...args);
          stopped.resolve();
          return new Promise<T>(() => undefined);
        };
      const nothing = (): Promise<void> => Promise.resolve();
      const halfOf = (path: string, data: string): Promise<void> =>
        writeFile(path, data.slice(0, data.length / 2));
      const app = await launch((fs) => ({
        mkdir: upTo(fs.mkdir, nothing),
        writeFile: upTo(fs.writeFile, halfOf),
        writeUnforced: upTo(fs.writeUnforced, halfOf),
        rename: upTo(fs.rename, nothing),
        unlink: upTo(fs.unlink, nothing),
        syncDirectory: upTo(fs.syncDirectory, nothing),
      }));
      await shown(app);
      saving = true;
      await type(app, "newer words");
      app.clock.advance(100);
      await stopped.promise;

      const { body } = JSON.parse((await textOf(FILE)) ?? "");
      expect([words("older words"), words("newer words")]).toContainEqual(body);
      expect([body, null]).toContainEqual(await shownAfterDamage());
    },
  );

  it("adds no forced write to a save", async () => {
    await leave("older words");
    const forced: string[] = [];
    const app = await launch((fs) => ({
      writeFile: (path, data) => {
        forced.push("file");
        return fs.writeFile(path, data);
      },
      syncDirectory: (path) => {
        forced.push("folder");
        return fs.syncDirectory(path);
      },
    }));
    await shown(app);
    await type(app, "newer words");
    await wait(app, 100);
    expect(await textOf(COPY)).toBe(await textOf(FILE));
    expect(forced).toEqual(["file", "folder"]);
  });

  it("is there again after a save that could not replace the file", async () => {
    await leave("older words");
    const app = await launch((fs) => ({
      rename: (from, to) =>
        basename(to) === FILE
          ? Promise.reject(errno("EPERM"))
          : fs.rename(from, to),
    }));
    await shown(app);
    await type(app, "newer words");
    await app.service.flush();
    expect(await shownAfterDamage()).toEqual(words("older words"));
  });

  it("stays while it is the only good text", async () => {
    await leave("older words");
    await writeFile(pathOf(FILE), DAMAGED);
    const app = await launch((fs) => ({
      rename: (from, to) =>
        from.endsWith(".tmp") || basename(from) === FILE
          ? Promise.reject(errno("EPERM"))
          : fs.rename(from, to),
    }));
    expect(await shown(app)).toEqual(words("older words"));
    await type(app, "newer words");
    await app.service.flush();

    expect(await shown(await launch(noFaults))).toEqual(words("older words"));
  });

  it("is waited for when it can't be opened yet", async () => {
    await leave("older words");
    await writeFile(pathOf(FILE), DAMAGED);
    let locked = true;
    const app = await launch((fs) => ({
      readFile: (path) =>
        locked && basename(path) === COPY
          ? Promise.reject(errno("EBUSY"))
          : fs.readFile(path),
    }));
    expect(await shown(app)).toBeNull();
    locked = false;
    await wait(app, 1_000);
    expect(await shown(app)).toEqual(words("older words"));
  });

  it.each(["file", "copy"])(
    "is left alone when a newer version wrote the %s",
    async (which) => {
      await leave("older words");
      const newer = ((await textOf(FILE)) ?? "").replace(
        '"formatVersion": 1',
        '"formatVersion": 2',
      );
      expect(newer).toContain('"formatVersion": 2');
      if (which === "file") await writeFile(pathOf(FILE), newer);
      else {
        await writeFile(pathOf(COPY), newer);
        await writeFile(pathOf(FILE), DAMAGED);
      }
      const before = [await textOf(FILE), await textOf(COPY)];

      const app = await launch(noFaults);
      expect(await shown(app)).toBeNull();
      await expect(type(app, "newer words")).rejects.toThrow(
        "cannot be saved this launch",
      );
      await app.service.flush();
      expect([await textOf(FILE), await textOf(COPY)]).toEqual(before);
    },
  );
});

describe("deleting every chat's unsent words", () => {
  const deleted = {
    "a Clear": ({ service }: Launch) =>
      service.clear({ requestId: requestId() }),
    "the deletion of the record": ({ service }: Launch) =>
      service.removeItem({
        requestId: requestId(),
        clearRevision: 0,
        id: { key: KEY, accountId: null },
      }),
  };

  it.each(["a Clear", "the deletion of the record"] as const)(
    "takes the copy along with %s, however often it is refused",
    async (by) => {
      await leave("older words");
      let refused = true;
      const app = await launch((fs) => ({
        unlink: (path) =>
          refused && basename(path) === COPY
            ? Promise.reject(errno("EBUSY"))
            : fs.unlink(path),
      }));
      await shown(app);
      await deleted[by](app).catch(() => undefined);
      expect(await textOf(COPY)).not.toBeNull();
      expect(app.service.unsavedStores()).not.toEqual([]);

      refused = false;
      await wait(app, 1_000);
      expect(await textOf(COPY)).toBeNull();
      expect(await textOf(FILE)).toBeNull();
      expect(app.service.unsavedStores()).toEqual([]);
    },
  );

  it.each(["a Clear", "the deletion of the record"] as const)(
    "brings nothing back from a copy that outlived %s",
    async (by) => {
      await leave("older words");
      const outlived = (await textOf(COPY)) ?? "";
      const app = await launch(noFaults);
      await shown(app);
      await deleted[by](app);
      await app.service.flush();
      await writeFile(pathOf(COPY), outlived);

      const next = await launch(noFaults);
      expect(await shown(next)).toBeNull();
      await next.service.flush();
      expect(await textOf(COPY)).toBeNull();
    },
  );
});
