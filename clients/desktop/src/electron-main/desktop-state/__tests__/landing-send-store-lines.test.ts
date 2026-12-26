import { basename } from "node:path";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type { LandingSendsRequest } from "@traycer-clients/shared/landing-send-operations";
import { describe, expect, it } from "vitest";
import {
  LANDING_SENDS_CHANGES_FILE_NAME as LINES,
  LANDING_SENDS_FILE_NAME as LIST,
  LandingSendStore,
  type LandingSendsLedger,
} from "../landing-send-store";
import type {
  UndeliveredSendsFs,
  WriteAtEnd,
} from "../undelivered-sends-store";
import type { DesktopStateLogger } from "../desktop-state-service";
import { FakeClock } from "./desktop-state-test-support";

const ACCOUNT = "account-a";
const SCOPE = {
  hostId: "host",
  accountId: ACCOUNT,
  epicId: "epic",
  chatId: "chat",
};
const TARGET = { hostId: "owner-host", accountId: ACCOUNT };
const NOW = 1_735_689_600_000;
/** Heavier than the list may let its lines become. */
const LONG_TEXT = "long words ".repeat(30_000);

interface StoredFile {
  readonly written: Buffer;
  /** What the drive says it holds. */
  readonly forced: Buffer;
}

const NOTHING = Buffer.alloc(0);

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

/**
 * How the app ends. After a power failure nothing that was not forced has to
 * be there: it is gone, or its place is there and holds zeros.
 */
const ENDS = ["killed", "power lost", "power lost, zeros left"] as const;
type End = (typeof ENDS)[number];

/** A folder on a drive that knows what was forced, and can stop at any step. */
class Drive implements UndeliveredSendsFs {
  steps = 0;
  stopAt = Number.POSITIVE_INFINITY;
  /** The steps the caller waited for the drive in. */
  waits = 0;
  startedForces = 0;
  bytes = 0;
  refuses: (path: string, access: "read" | "write") => boolean = () => false;
  private inFolder = new Map<string, StoredFile>();
  private folderForced = new Map<string, string>();
  /** A renamed file is the same file, forced or not, under another name. */
  private files = new Map<string, string>();
  private nextId = 0;

  static holding(files: Readonly<Record<string, string>>): Drive {
    const drive = new Drive();
    for (const [name, text] of Object.entries(files))
      drive.writeFile(name, text);
    drive.syncDirectory("");
    drive.steps = 0;
    drive.forget();
    return drive;
  }

  forget(): void {
    this.waits = 0;
    this.startedForces = 0;
    this.bytes = 0;
  }

  text(name: string): string | null {
    const file = this.fileAt(name);
    return file === null ? null : file.written.toString("utf8");
  }

  after(end: End): Drive {
    const names = end === "power lost" ? this.folderForced : this.files;
    const next = new Drive();
    for (const [name, id] of names) {
      const file = this.inFolder.get(id);
      if (file === undefined) continue;
      const left = leftOf(file, end);
      next.put(name, { written: left, forced: left });
    }
    next.syncDirectory("");
    next.steps = 0;
    next.forget();
    return next;
  }

  readFile(path: string): string {
    if (this.refuses(path, "read")) throw errno("EACCES");
    const text = this.text(basename(path));
    if (text === null) throw errno("ENOENT");
    return text;
  }

  writeFile(path: string, data: string): void {
    this.write(path, data, true);
  }

  writeUnforced(path: string, data: string): void {
    this.write(path, data, false);
  }

  writeAt(path: string, at: number, data: string, end: WriteAtEnd): void {
    if (this.refuses(path, "write")) throw errno("EACCES");
    const name = basename(path);
    const file = this.fileAt(name);
    if (file === null) throw errno("ENOENT");
    if (file.written.length < at) throw new Error("the file is shorter");
    const place = (bytes: Buffer): Buffer =>
      Buffer.concat([
        file.written.subarray(0, at),
        bytes,
        end.kind === "keep"
          ? file.written.subarray(at + bytes.length)
          : NOTHING,
      ]);
    const bytes = Buffer.from(data);
    if (end.kind === "start-force") this.startedForces += 1;
    if (end.kind === "force") this.waits += 1;
    this.bytes += bytes.length;
    this.step(
      () => {
        const written = place(bytes);
        this.put(name, {
          written,
          forced: end.kind === "force" ? written : file.forced,
        });
      },
      () =>
        this.put(name, {
          written: place(bytes.subarray(0, bytes.length / 2)),
          forced: file.forced,
        }),
    );
  }

  rename(from: string, to: string): void {
    if (this.refuses(to, "write")) throw errno("EACCES");
    this.step(
      () => {
        const id = this.files.get(basename(from));
        if (id === undefined) throw errno("ENOENT");
        this.files.set(basename(to), id);
        this.files.delete(basename(from));
      },
      () => undefined,
    );
  }

  syncDirectory(_path: string): void {
    this.waits += 1;
    this.step(
      () => {
        this.folderForced = new Map(this.files);
      },
      () => undefined,
    );
  }

  unlink(path: string): void {
    if (!this.files.has(basename(path))) throw errno("ENOENT");
    this.step(
      () => {
        this.files.delete(basename(path));
      },
      () => undefined,
    );
  }

  mkdir(_path: string): string | undefined {
    return undefined;
  }

  readdir(_path: string): readonly string[] {
    return [...this.files.keys()];
  }

  private write(path: string, data: string, forced: boolean): void {
    if (this.refuses(path, "write")) throw errno("EACCES");
    const name = basename(path);
    const bytes = Buffer.from(data);
    const before = this.fileAt(name)?.forced ?? NOTHING;
    if (forced) this.waits += 1;
    this.bytes += bytes.length;
    this.step(
      () => this.put(name, { written: bytes, forced: forced ? bytes : before }),
      () =>
        this.put(name, {
          written: bytes.subarray(0, bytes.length / 2),
          forced: before,
        }),
    );
  }

  private step(run: () => void, half: () => void): void {
    this.steps += 1;
    if (this.steps < this.stopAt) run();
    if (this.steps === this.stopAt) half();
  }

  private fileAt(name: string): StoredFile | null {
    const id = this.files.get(name);
    return id === undefined ? null : (this.inFolder.get(id) ?? null);
  }

  private put(name: string, file: StoredFile): void {
    let id = this.files.get(name);
    if (id === undefined) {
      id = `file-${(this.nextId += 1)}`;
      this.files.set(name, id);
    }
    this.inFolder.set(id, file);
  }
}

function leftOf({ written, forced }: StoredFile, end: End): Buffer {
  if (end === "killed") return written;
  if (end === "power lost") return forced;
  return Buffer.from(
    written.map((byte, index) => (forced[index] === byte ? byte : 0)),
  );
}

class Lines implements DesktopStateLogger {
  readonly messages: string[] = [];

  info(message: string, _meta: unknown): void {
    this.messages.push(message);
  }

  warn(message: string, _meta: unknown): void {
    this.messages.push(message);
  }

  error(message: string, _meta: unknown): void {
    this.messages.push(message);
  }
}

/** The clear state main reads its fence from, and the notice of a Clear. */
class Ledger implements LandingSendsLedger {
  private fence = { revision: 1, generation: 1, cutoff: 0 };
  private readonly listeners = new Set<
    (change: { readonly kind: string }) => void
  >();

  clearFence(): {
    readonly revision: number;
    readonly generation: number;
    readonly cutoff: number;
  } {
    return this.fence;
  }

  onChange(listener: (change: { readonly kind: string }) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  prepareChatDraftTake(
    source: Parameters<
      NonNullable<LandingSendsLedger["prepareChatDraftTake"]>
    >[0],
  ) {
    return {
      address: source.address,
      draftId: source.draftId,
      freshId: `${source.draftId}-next`,
      clearRevision: source.clearRevision,
      clearGeneration: this.fence.generation,
      submitted: source.row,
      kept: null,
    };
  }

  /** The Clear is on the disk; the stores have not heard of it yet. */
  noteClear(): void {
    const next = this.fence.generation + 1;
    this.fence = { revision: next, generation: next, cutoff: next };
  }

  clear(): void {
    this.noteClear();
    for (const listener of this.listeners) listener({ kind: "cleared" });
  }
}

interface App {
  readonly drive: Drive;
  readonly ledger: Ledger;
  readonly store: LandingSendStore;
  readonly logger: Lines;
}

function launch(drive: Drive, ledger: Ledger): App {
  const logger = new Lines();
  const store = new LandingSendStore({
    directory: "folder",
    fs: drive,
    clock: new FakeClock(NOW),
    logger,
    ledger,
  });
  store.attachWindows(() => ["w1"]);
  store.load();
  return { drive, ledger, store, logger };
}

/** An app that has written its list whole once, as after any first change. */
function started(): App {
  const app = launch(new Drive(), new Ledger());
  retire(app, "first");
  app.drive.forget();
  return app;
}

function call({ store }: App, request: LandingSendsRequest): string {
  return store.call(request, "w1", {}).response.kind;
}

function retire(app: App, draftId: string): string {
  return call(app, {
    kind: "retire-draft",
    draftId,
    clearRevision: app.ledger.clearFence().revision,
    deleteTarget: TARGET,
    hostDeleted: false,
  });
}

function enter(app: App, messageId: string, text: string): string {
  const draftId = `draft of ${messageId}`;
  return call(app, {
    kind: "track-chat-draft-send",
    send: {
      ...SCOPE,
      messageId,
      drafts: [
        {
          draftId,
          target: TARGET,
          source: {
            address: { kind: "chat-composer", key: "epic:chat" },
            draftId,
            row: JSON.stringify({ draftId, content: text }),
            clearRevision: app.ledger.clearFence().revision,
            observedEditId: null,
          },
        },
      ],
    },
  });
}

function arrived(app: App, messageId: string): string {
  return call(app, {
    kind: "confirm-chat-draft-sends",
    scope: SCOPE,
    messageIds: [messageId],
  });
}

function deleted(app: App, draftId: string): string {
  const view = app.store.view();
  const revision = view?.deliveries.find(
    (row) => row.draftId === draftId,
  )?.revision;
  if (revision === undefined) throw new Error(`${draftId} was never retired`);
  call(app, { kind: "ack", revision });
  return call(app, {
    kind: "confirm-delete",
    draftId,
    ...TARGET,
    revision,
  });
}

function signOut({ store, ledger }: App): void {
  store.retireAccount(credentialAccountHash(ACCOUNT), ledger.clearFence());
}

/**
 * What the drive holds, as the next start reads it: the list it then writes
 * whole, without the mark that tells this writing from every other.
 */
function nextStart(drive: Drive, ledger: Ledger): unknown {
  const app = launch(drive, ledger);
  app.store.dispose();
  return JSON.parse(drive.text(LIST) ?? "null", (key, value: unknown) =>
    key === "written" ? undefined : value,
  );
}

function sentIds(list: unknown): readonly string[] {
  const text = JSON.stringify(list);
  return [
    "first",
    "a",
    "b",
    "c",
    "draft of 1",
    "draft of 2",
    "draft of 3",
  ].filter((id) => text.includes(`"${id}":{`));
}

/** Which drafts the next start no longer shows. */
function sentAfter(drive: Drive, ledger: Ledger): readonly string[] {
  return sentIds(nextStart(drive.after("killed"), ledger));
}

/** Nothing of these words in any file of the folder. */
function expectNoWords(drive: Drive, words: string): void {
  for (const name of drive.readdir(""))
    expect(drive.text(name), name).not.toContain(words);
}

const EACH_KIND: readonly (readonly [string, (app: App) => void])[] = [
  ["a draft sent or deleted", (app) => void retire(app, "a")],
  ["Enter", (app) => void enter(app, "1", "words of 1")],
  ["another Enter meanwhile", (app) => void enter(app, "2", "words of 2")],
  ["the first has arrived", (app) => void arrived(app, "1")],
  [
    "the second was refused",
    (app) =>
      void call(app, {
        kind: "refuse-chat-draft-send",
        scope: SCOPE,
        messageId: "2",
      }),
  ],
  [
    "a deletion without a computer",
    (app) =>
      void call(app, {
        kind: "retire-draft",
        draftId: "b",
        clearRevision: app.ledger.clearFence().revision,
        deleteTarget: null,
        hostDeleted: false,
      }),
  ],
  [
    "it gets its computer",
    (app) =>
      void call(app, {
        kind: "resolve-delete-target",
        draftId: "b",
        ...TARGET,
      }),
  ],
  ["a deletion is confirmed", (app) => void deleted(app, "a")],
  [
    "the deleted ones are tidied",
    (app) => {
      app.store.removalsWritten(Number.MAX_SAFE_INTEGER);
    },
  ],
];

describe("one line per change", () => {
  it("gives the next start what a whole list would have given it", () => {
    const app = started();
    const list = app.drive.text(LIST);
    // Without its second file the store writes the whole list each time.
    const whole = launch(new Drive(), new Ledger());
    whole.drive.refuses = (path) => basename(path) === LINES;
    retire(whole, "first");
    for (const [name, change] of EACH_KIND) {
      const lines = app.drive.text(LINES);
      change(app);
      change(whole);
      expect(app.drive.text(LIST), name).toBe(list);
      expect(app.drive.text(LINES), name).not.toBe(lines);
      expect(nextStart(app.drive.after("killed"), app.ledger), name).toEqual(
        nextStart(whole.drive.after("killed"), whole.ledger),
      );
    }
  });

  it("writes little and waits for the drive once, however long the list is", () => {
    const ids = Array.from({ length: 5_000 }, (_, index) => `old-${index}`);
    const app = launch(Drive.holding({ [LIST]: listOf(ids) }), new Ledger());
    retire(app, "first");
    const spent = (change: () => void) => {
      app.drive.forget();
      change();
      const { waits, startedForces, bytes } = app.drive;
      expect(bytes).toBeLessThan(20_000);
      return { waits, startedForces };
    };

    expect(spent(() => enter(app, "1", "words"))).toEqual({
      waits: 1,
      startedForces: 0,
    });
    expect(spent(() => arrived(app, "1"))).toEqual({
      waits: 1,
      startedForces: 0,
    });
    expect(spent(() => deleted(app, "first"))).toMatchObject({ waits: 0 });
    expect(app.drive.startedForces).toBeGreaterThan(0);
    expect(app.store.retiredState("old-4999")).toBe("retired");
  });

  it.each(ENDS)(
    "loses nothing and doubles nothing when the app is %s at any step",
    async (end) => {
      const acts: readonly ((app: App) => void)[] = [
        (app) => void retire(app, "first"),
        (app) => void retire(app, "a"),
        (app) => void enter(app, "1", "words of 1"),
        (app) => void arrived(app, "1"),
        // Its line outweighs the list, which is written whole after the answer.
        (app) => void enter(app, "2", LONG_TEXT),
        (app) => void retire(app, "b"),
        // The list still holds its words, so it is written whole again.
        (app) => void arrived(app, "2"),
        (app) => void enter(app, "3", "words of 3"),
        (app) => app.ledger.clear(),
        (app) => void retire(app, "c"),
        (app) => signOut(app),
      ];
      const run = async (
        stopAt: number,
      ): Promise<{
        readonly app: App;
        readonly done: number;
        readonly after: readonly unknown[];
      }> => {
        const app = launch(new Drive(), new Ledger());
        app.drive.stopAt = stopAt;
        const after: unknown[] = [
          contentsOf(nextStart(app.drive.after("killed"), app.ledger)),
        ];
        let done = 0;
        for (const act of acts) {
          act(app);
          // The queued whole list runs now, as after an answer.
          await Promise.resolve();
          if (app.drive.steps >= stopAt) break;
          done += 1;
          after.push(
            contentsOf(nextStart(app.drive.after("killed"), app.ledger)),
          );
        }
        return { app, done, after };
      };
      const uninterrupted = await run(Number.POSITIVE_INFINITY);
      expect(uninterrupted.done).toBe(acts.length);
      expect(uninterrupted.app.drive.steps).toBeGreaterThan(acts.length);

      for (let stop = 1; stop <= uninterrupted.app.drive.steps; stop += 1) {
        const { app, done } = await run(stop);
        const found = contentsOf(nextStart(app.drive.after(end), app.ledger));
        expect(
          [uninterrupted.after[done], uninterrupted.after[done + 1]],
          `stopped at step ${stop}, during change ${done + 1}`,
        ).toContainEqual(found);
      }
    },
  );

  it("does not count a last line that is torn, at whichever byte", () => {
    const app = started();
    retire(app, "a");
    const whole = app.drive.text(LINES) ?? "";
    retire(app, "b");
    const both = app.drive.text(LINES) ?? "";
    for (let length = whole.length; length < both.length; length += 1) {
      const torn = Drive.holding({
        [LIST]: app.drive.text(LIST) ?? "",
        [LINES]: both.slice(0, length),
      });
      const next = launch(torn, app.ledger);
      expect(next.store.retiredState("b")).toBe("live");
      expect(retire(next, "c")).toBe("draft-retired");
      expect(sentIds(nextStart(torn.after("killed"), app.ledger))).toEqual([
        "first",
        "a",
        "c",
      ]);
    }
  });

  it.each(["zeros", "words torn while they were blanked"])(
    "costs no other change when one in the middle holds %s",
    (damage) => {
      const app = started();
      retire(app, "a");
      enter(app, "1", "words of 1");
      arrived(app, "1");
      retire(app, "b");
      const rows = (app.drive.text(LINES) ?? "").split("\n");
      const [head] = rows[2].split("\t");
      rows[2] =
        damage === "zeros" ? "\0".repeat(rows[2].length) : `${head}\t  half"`;
      const drive = Drive.holding({
        [LIST]: app.drive.text(LIST) ?? "",
        [LINES]: rows.join("\n"),
      });

      const next = launch(drive, app.ledger);
      expect(next.logger.messages).toContain(
        "[landing-sends] skipped damaged changes",
      );
      expect(sentIds(nextStart(drive.after("power lost"), app.ledger))).toEqual(
        ["first", "a", "b", "draft of 1"],
      );
    },
  );

  it.each([
    ["words that were being blanked", "power lost"],
    ["words on their way", "killed"],
  ] as const)(
    "loses no later change behind a letter cut through in %s",
    (words, end) => {
      const app = started();
      retire(app, "a");
      enter(app, "1", "ü".repeat(50));
      if (words === "words that were being blanked") arrived(app, "1");
      const before = sentAfter(app.drive, app.ledger);
      const drive = app.drive.after(end);
      const text = drive.text(LINES) ?? "";
      const cut = Buffer.byteLength(text.slice(0, text.indexOf("üü"))) + 1;
      drive.writeAt(LINES, cut, " ".repeat(20), { kind: "keep" });
      // The app died in the next line, and nobody was told it is saved.
      drive.writeAt(LINES, Buffer.byteLength(text), '{"generation":1,"del', {
        kind: "keep",
      });

      const next = launch(drive, app.ledger);
      expect(retire(next, "b")).toBe("draft-retired");
      expect(sentAfter(drive, app.ledger).toSorted()).toEqual(
        [...before, "b"].toSorted(),
      );
    },
  );

  it("does not blank words at the start while the line that replaces them may not be on the drive", () => {
    const app = started();
    enter(app, "1", "words of 1");
    const forced = app.drive.text(LINES) ?? "";
    enter(app, "2", "words of 2");
    // The app was killed while the drive was still asked to keep the second line.
    const drive = Drive.holding({
      [LIST]: app.drive.text(LIST) ?? "",
      [LINES]: forced + (app.drive.text(LINES) ?? "").slice(forced.length),
    });
    launch(drive, app.ledger);
    const left = Drive.holding({
      [LIST]: drive.after("power lost").text(LIST) ?? "",
      [LINES]: (drive.text(LINES) ?? "").slice(0, forced.length),
    });
    expect(contentsOf(nextStart(left, app.ledger))).toMatchObject({
      words: ["words of 1"],
    });
  });

  it.each([
    [
      "a field's name is wrong",
      '"hostDeleteConfirmedAt"',
      '"hostDeleteConfirmedAx"',
    ],
    [
      "its number is taken",
      '{"sequence":2,"hostDelete',
      '{"sequence":1,"hostDelete',
    ],
    [
      "its number is too high",
      '{"sequence":2,"hostDelete',
      '{"sequence":9,"hostDelete',
    ],
  ])("costs no other change when one can be read but %s", (_, right, wrong) => {
    const app = started();
    retire(app, "a");
    retire(app, "b");
    enter(app, "1", "words of 1");
    retire(app, "c");
    const rows = (app.drive.text(LINES) ?? "").split("\n");
    expect(rows[1]).toContain(right);
    rows[1] = rows[1].replace(right, wrong);
    const drive = Drive.holding({
      [LIST]: app.drive.text(LIST) ?? "",
      [LINES]: rows.join("\n"),
    });

    // The draft of the damaged line is known from its open deletion.
    expect(
      contentsOf(nextStart(drive.after("power lost"), app.ledger)),
    ).toEqual({ sent: ["first", "a", "b", "c"], words: ["words of 1"] });
  });

  it("brings a sent draft back into the list from its open deletion when its own line is damaged", () => {
    const app = started();
    retire(app, "a");
    retire(app, "b");
    const rows = (app.drive.text(LINES) ?? "").split("\n");
    expect(rows[1]).toContain('"a"');
    rows[1] = "\0".repeat(rows[1].length);
    const drive = Drive.holding({
      [LIST]: app.drive.text(LIST) ?? "",
      [LINES]: rows.join("\n"),
    });
    expect(sentIds(nextStart(drive, app.ledger))).toEqual(["first", "a", "b"]);
  });

  it.each(["the list can't be opened", "the list is damaged", "they can't be"])(
    "are left alone while %s, and count again once both read",
    (fault) => {
      const app = started();
      retire(app, "a");
      const list = app.drive.text(LIST) ?? "";
      const lines = app.drive.text(LINES) ?? "";
      const damaged = fault === "the list is damaged";
      const closed = fault === "they can't be" ? LINES : LIST;
      const drive = Drive.holding({
        [LIST]: damaged ? "half a list" : list,
        [LINES]: lines,
      });
      drive.refuses = (path, access) =>
        !damaged && access === "read" && basename(path) === closed;

      const held = launch(drive, app.ledger);
      expect(held.store.retiredState("a")).toBe("unknown");
      expect(retire(held, "b")).not.toBe("draft-retired");
      held.store.dispose();
      expect(drive.text(LINES)).toBe(lines);

      drive.refuses = () => false;
      drive.writeFile(LIST, list);
      expect(sentIds(nextStart(drive, app.ledger))).toEqual(["first", "a"]);
    },
  );

  it("does not count behind a list an older version has written, and leaves no words", () => {
    const app = started();
    retire(app, "a");
    enter(app, "1", "words of 1");
    const drive = Drive.holding({
      [LIST]: listOf(["c"]),
      [LINES]: app.drive.text(LINES) ?? "",
    });
    const next = launch(drive, app.ledger);
    expect(next.store.retiredState("a")).toBe("live");
    expect(next.store.retiredState("c")).toBe("retired");
    expectNoWords(drive, "words of 1");
  });

  it("is in the list itself once the app has quit", () => {
    const app = started();
    retire(app, "a");
    app.store.dispose();
    expect(
      sentIds(
        nextStart(
          Drive.holding({ [LIST]: app.drive.text(LIST) ?? "" }),
          app.ledger,
        ),
      ),
    ).toEqual(["first", "a"]);
  });
});

describe("a line that can't be saved", () => {
  it("is made up for by a whole list", () => {
    const app = started();
    app.drive.refuses = (path) => basename(path) === LINES;
    expect(enter(app, "1", "words of 1")).toBe("chat-draft-send-tracked");
    expect(retire(app, "a")).toBe("draft-retired");
    app.drive.refuses = () => false;
    const next = nextStart(app.drive.after("power lost"), app.ledger);
    expect(contentsOf(next)).toEqual({
      sent: ["first", "a"],
      words: ["words of 1"],
    });
  });

  it.each(["at once", "after it was written"])(
    "does not count when the list is refused too, %s",
    (when) => {
      const app = started();
      let writes = 0;
      const { writeAt } = app.drive;
      app.drive.writeAt = (path, at, data, end) => {
        writes += 1;
        if (writes > 1) return writeAt.call(app.drive, path, at, data, end);
        if (when === "after it was written")
          writeAt.call(app.drive, path, at, data, { kind: "keep" });
        throw errno("EIO");
      };
      app.drive.refuses = (path) => basename(path) !== LINES;
      expect(retire(app, "a")).not.toBe("draft-retired");
      app.drive.refuses = () => false;

      expect(sentIds(nextStart(app.drive.after("killed"), app.ledger))).toEqual(
        ["first"],
      );
      // What was saved before is still served, and the next change is saved.
      expect(app.store.retiredState("first")).toBe("retired");
      expect(retire(app, "b")).toBe("draft-retired");
      expect(
        sentIds(nextStart(app.drive.after("killed"), app.ledger)),
      ).toContain("b");
    },
  );

  describe("because the drive refuses it after the answer", () => {
    /** "a" is confirmed as deleted, and its line has not reached the drive. */
    function confirmed(): App & { readonly refuseLine: () => void } {
      const app = started();
      retire(app, "a");
      const refusals: ((error: Error) => void)[] = [];
      const { writeAt } = app.drive;
      app.drive.writeAt = (path, at, data, end) => {
        writeAt.call(app.drive, path, at, data, end);
        if (end.kind === "start-force") refusals.push(end.failed);
      };
      expect(deleted(app, "a")).toBe("delete-confirmed");
      expect(refusals).toHaveLength(1);
      return {
        ...app,
        refuseLine: () => refusals.forEach((refuse) => refuse(errno("EIO"))),
      };
    }

    const isConfirmed = ({ drive, ledger }: App): boolean =>
      JSON.stringify(nextStart(drive.after("power lost"), ledger)).includes(
        `"hostDeleteConfirmedAt":${NOW}`,
      );

    it("is made up for by a whole list at once", () => {
      const app = confirmed();
      expect(isConfirmed(app)).toBe(false);
      app.refuseLine();
      expect(isConfirmed(app)).toBe(true);
      expect(app.logger.messages).toContain("[landing-sends] could not save");
    });

    it("is made up for once a held list is read again, and never by an empty one", () => {
      const app = confirmed();
      const { syncDirectory } = app.drive;
      app.drive.syncDirectory = () => {
        throw errno("EIO");
      };
      app.ledger.clear();
      expect(app.store.view()).toBeNull();
      const held = app.drive.text(LIST);
      app.refuseLine();
      expect(app.drive.text(LIST)).toBe(held);

      app.drive.syncDirectory = syncDirectory;
      app.drive.forget();
      app.store.load();
      expect(app.drive.text(LIST)).not.toBe(held);
      expect(isConfirmed(app)).toBe(true);
    });

    it("is in the list already once the app has quit", () => {
      const app = confirmed();
      app.store.dispose();
      const { steps } = app.drive;
      app.refuseLine();
      expect(app.drive.steps).toBe(steps);
      expect(isConfirmed(app)).toBe(true);
    });
  });

  it("still serves the list while every write is refused", () => {
    const app = started();
    app.drive.refuses = (_path, access) => access === "write";
    expect(retire(app, "a")).not.toBe("draft-retired");
    expect(app.store.retiredState("first")).toBe("retired");
    expect(app.store.retiredState("unsent")).toBe("live");
  });
});

describe("words that have arrived", () => {
  it("stay in no file", () => {
    const app = started();
    enter(app, "1", "words of 1");
    expect(app.drive.text(LINES)).toContain("words of 1");
    enter(app, "2", "words of 2");
    arrived(app, "1");
    expectNoWords(app.drive, "words of 1");
    expect(app.drive.text(LINES)).toContain("words of 2");
    arrived(app, "2");
    expectNoWords(app.drive, "words of 2");
  });

  it("stay in no file when the list was written while they were on their way", async () => {
    const app = started();
    enter(app, "1", LONG_TEXT);
    await Promise.resolve();
    expect(app.drive.text(LIST)).toContain(LONG_TEXT);
    arrived(app, "1");
    await Promise.resolve();
    expectNoWords(app.drive, LONG_TEXT);
  });

  it.each(["Clear", "signing out"])(
    "are gone from a drive that keeps only what is forced, after %s",
    (what) => {
      const app = started();
      enter(app, "1", "words of 1");
      // The blanking is not forced: until the next force they are there.
      arrived(app, "1");
      expect(app.drive.after("power lost").text(LINES)).toContain("words of 1");
      if (what === "Clear") app.ledger.clear();
      else signOut(app);
      const left = app.drive.after("power lost");
      expectNoWords(left, "words of 1");
      expect(sentIds(nextStart(left, app.ledger))).toEqual([
        "first",
        "draft of 1",
      ]);
    },
  );

  it("are not on their way again when signing out could not empty the lines", () => {
    const app = started();
    enter(app, "1", "words of 1");
    // The list is then what it was before Enter, and the lines still stand.
    app.drive.refuses = (path, access) =>
      access === "write" && basename(path) === LINES;
    expect(() => signOut(app)).toThrow("held");
    app.drive.refuses = () => false;
    const drive = app.drive.after("killed");
    expect(contentsOf(nextStart(drive, app.ledger))).toMatchObject({
      words: [],
    });
    expectNoWords(drive, "words of 1");
  });

  it("are gone after signing out when the app died in the middle of their line", () => {
    const app = started();
    enter(app, "1", "words of 1");
    const next = launch(
      Drive.holding({
        [LIST]: app.drive.text(LIST) ?? "",
        [LINES]: (app.drive.text(LINES) ?? "").slice(0, -20),
      }),
      app.ledger,
    );
    expect(next.drive.text(LINES)).toContain("words of 1");
    signOut(next);
    expectNoWords(next.drive, "words of 1");
  });

  it("are gone at the next start when the app died in the middle of writing the list", () => {
    const app = started();
    enter(app, "1", "words of 1");
    const drive = Drive.holding({
      [LIST]: app.drive.text(LIST) ?? "",
      "landing-sends.json.tmp": app.drive.text(LINES) ?? "",
    });
    launch(drive, app.ledger);
    expectNoWords(drive, "words of 1");
  });

  it("are gone at the next start when their blanking did not reach the drive", () => {
    const app = started();
    enter(app, "1", "words of 1");
    arrived(app, "1");
    const drive = app.drive.after("power lost");
    expect(drive.text(LINES)).toContain("words of 1");
    launch(drive, app.ledger);
    expectNoWords(drive, "words of 1");
  });

  it("are gone at the next start when the app died between a Clear and writing the list", () => {
    const app = started();
    enter(app, "1", "words of 1");
    // Half of their line, which no start counts and no later line has covered.
    const drive = Drive.holding({
      [LIST]: app.drive.text(LIST) ?? "",
      [LINES]: (app.drive.text(LINES) ?? "").slice(0, -20),
    });
    app.ledger.noteClear();
    launch(drive, app.ledger);
    expectNoWords(drive.after("power lost"), "words of 1");
  });
});

it("keeps a send of this run its own while the drive refuses to save it", () => {
  const app = started();
  enter(app, "1", "words of 1");
  app.drive.refuses = (_path, access) => access === "write";
  enter(app, "2", "words of 2");
  app.drive.refuses = () => false;
  enter(app, "3", "words of 3");
  app.store.flushHeldChatSends();

  const { response } = app.store.call(
    { kind: "read-chat-draft-takes", accountId: ACCOUNT },
    "w1",
    {},
  );
  if (response.kind !== "chat-draft-takes") throw new Error(response.kind);
  expect(
    response.takes.map(({ messageId, resumed }) => [messageId, resumed]),
  ).toEqual([
    ["1", false],
    ["3", false],
    ["2", false],
  ]);
});

function listOf(ids: readonly string[]): string {
  return `${JSON.stringify({
    formatVersion: 2,
    generation: 1,
    body: {
      chatSends: [],
      restoreReceipts: [],
      deliveries: [],
      deliveryRevision: 0,
      retirements: {
        sequence: ids.length,
        hardCapActive: false,
        entries: Object.fromEntries(
          ids.map((id, index) => [
            id,
            { sequence: index + 1, hostDeleteConfirmedAt: NOW },
          ]),
        ),
      },
    },
  })}\n`;
}

/** The numbers in a list, and the words of the messages on their way. */
function contentsOf(list: unknown): unknown {
  const text = JSON.stringify(list);
  return {
    sent: sentIds(list),
    words: ["words of 1", LONG_TEXT, "words of 3"].filter((words) =>
      text.includes(words),
    ),
  };
}
