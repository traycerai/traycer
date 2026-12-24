import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { LandingDraftRetiredState } from "../landing-draft-retirements";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
} from "../desktop-state-service";
import { LandingSendStore } from "../landing-send-store";
import {
  nodeUndeliveredSendsFs,
  type UndeliveredSendsFs,
} from "../undelivered-sends-store";
import { FakeClock, RecordingLogger } from "./desktop-state-test-support";

const FILE = "landing-sends.json";
const COPY = "landing-sends-copy.json";
const DAMAGED = "half the list\0\0\0\0";
const ACCOUNT = "account-a";
const SCOPE = {
  hostId: "host",
  accountId: ACCOUNT,
  epicId: "epic",
  chatId: "chat",
};
const MESSAGE = "message-1";
const WORDS = "words of a message on its way";

let folder: string;
let running: Launch[] = [];

interface Launch {
  readonly service: DesktopStateService;
  readonly store: LandingSendStore;
  readonly clock: FakeClock;
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

async function launch(faults: Partial<UndeliveredSendsFs>): Promise<Launch> {
  const options = {
    directory: folder,
    clock: new FakeClock(1_735_689_600_000),
    logger: new RecordingLogger(),
  };
  const service = new DesktopStateService({
    ...options,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
  });
  await service.load();
  const store = new LandingSendStore({
    ...options,
    fs: { ...nodeUndeliveredSendsFs, ...faults },
    ledger: service,
  });
  store.load();
  service.trackMirroredDraftRetirements(store);
  const app = { service, store, clock: options.clock };
  running.push(app);
  return app;
}

/** The person sends or deletes this draft. */
function retire({ service, store }: Launch, draftId: string): void {
  store.call(
    {
      kind: "retire-draft",
      draftId,
      clearRevision: service.clearFence()?.revision ?? 0,
      deleteTarget: null,
      hostDeleted: false,
    },
    "w1",
    {},
  );
}

function sendMessage({ store }: Launch): void {
  const draftId = "message-draft";
  const row = JSON.stringify({
    draftId,
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: WORDS }] },
      ],
    },
  });
  const sent = store.call(
    {
      kind: "track-chat-draft-send",
      send: {
        ...SCOPE,
        messageId: MESSAGE,
        drafts: [
          {
            draftId,
            target: { hostId: SCOPE.hostId, accountId: ACCOUNT },
            source: {
              address: { kind: "chat-composer", key: "epic:chat" },
              draftId,
              row,
              clearRevision: 0,
              observedEditId: null,
            },
          },
        ],
      },
    },
    "w1",
    {},
  );
  expect(sent.response.kind).toBe("chat-draft-send-tracked");
}

function signOut({ service, store }: Launch): void {
  const fence = service.clearFence();
  if (fence === null) throw new Error("expected a readable Clear fence");
  store.retireAccount(credentialAccountHash(ACCOUNT), fence);
}

const pathOf = (name: string): string => join(folder, name);

/** The file's text, or `null` when it is not there. */
async function textOf(name: string): Promise<string | null> {
  return (await readdir(folder)).includes(name)
    ? readFile(pathOf(name), "utf8")
    : null;
}

async function leaveSent(...draftIds: readonly string[]): Promise<void> {
  const app = await launch({});
  for (const draftId of draftIds) retire(app, draftId);
  await app.service.flush();
}

/** What the next start knows of a draft once the file is damaged. */
async function stateAfterDamage(
  draftId: string,
): Promise<LandingDraftRetiredState> {
  await writeFile(pathOf(FILE), DAMAGED);
  return (await launch({})).store.retiredState(draftId);
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "sent-drafts-copy-"));
  running = [];
});

afterEach(async () => {
  for (const { service, store } of running) {
    store.dispose();
    await service.flush();
  }
  await rm(folder, { recursive: true, force: true });
});

describe("the copy of the list of sent drafts", () => {
  it.each(["damaged", "not a list", "missing", "unreadable"] as const)(
    "keeps them away and shows the others when the file is %s, and puts the file right",
    async (state) => {
      await leaveSent("sent");
      const saved = await textOf(FILE);
      if (state === "damaged") await writeFile(pathOf(FILE), DAMAGED);
      if (state === "not a list")
        await writeFile(pathOf(FILE), '{"formatVersion":2,"body":{}}');
      if (state === "missing") await rm(pathOf(FILE));

      const { store } = await launch({
        readFile: (path) => {
          if (state === "unreadable" && basename(path) === FILE)
            throw errno("EACCES");
          return nodeUndeliveredSendsFs.readFile(path);
        },
      });
      expect(store.retiredState("sent")).toBe("retired");
      expect(store.retiredState("unsent")).toBe("live");
      expect(await textOf(FILE)).toBe(saved);
      expect(await textOf(COPY)).toBe(saved);
    },
  );

  it.each(["no copy", "an older copy"])(
    "is made at the start for a file that has %s",
    async (state) => {
      await leaveSent("sent");
      const older = await textOf(COPY);
      await leaveSent("sent later");
      if (state === "no copy") await rm(pathOf(COPY));
      else await writeFile(pathOf(COPY), older ?? "");

      await launch({});
      expect(await stateAfterDamage("sent later")).toBe("retired");
    },
  );

  /** `stop` counts the steps of one change that touch the disk. */
  it.each([1, 2, 3, 4, 5, 6])(
    "is never older than the file when the app stops at step %i of a change",
    async (stop) => {
      await leaveSent("sent");
      let changing = false;
      let step = 0;
      const upTo =
        <A extends readonly unknown[]>(
          run: (...args: A) => void,
          half: (...args: A) => void,
        ) =>
        (...args: A): void => {
          if (changing) step += 1;
          if (step < stop) run(...args);
          if (step === stop) half(...args);
        };
      const nothing = (): void => undefined;
      const halfOf = (path: string, data: string): void =>
        nodeUndeliveredSendsFs.writeUnforced(
          path,
          data.slice(0, data.length / 2),
        );
      const real = nodeUndeliveredSendsFs;
      const app = await launch({
        writeFile: upTo(real.writeFile, halfOf),
        writeUnforced: upTo(real.writeUnforced, halfOf),
        rename: upTo(real.rename, nothing),
        unlink: upTo(real.unlink, nothing),
        syncDirectory: upTo(real.syncDirectory, nothing),
      });
      changing = true;
      retire(app, "sent later");
      expect(step).toBe(5);

      const inFile = (await textOf(FILE))?.includes("sent later") === true;
      expect([inFile ? "retired" : "live", "unknown"]).toContain(
        await stateAfterDamage("sent later"),
      );
    },
  );

  it("adds no forced write to a change", async () => {
    await leaveSent("sent");
    const forced: string[] = [];
    const app = await launch({
      writeFile: (path, data) => {
        forced.push("file");
        nodeUndeliveredSendsFs.writeFile(path, data);
      },
      syncDirectory: (path) => {
        forced.push("folder");
        nodeUndeliveredSendsFs.syncDirectory(path);
      },
    });
    retire(app, "sent later");
    expect(await textOf(COPY)).toBe(await textOf(FILE));
    expect(forced).toEqual(["file", "folder"]);
  });

  it.each(["written", "put in the file's place"])(
    "holds the old list after a change that could not be %s",
    async (step) => {
      await leaveSent("sent");
      const refused = (): never => {
        throw errno("EPERM");
      };
      const app = await launch(
        step === "written" ? { writeFile: refused } : { rename: refused },
      );
      retire(app, "sent later");
      expect(await textOf(COPY)).toBe(await textOf(FILE));
      expect(await stateAfterDamage("sent")).toBe("retired");
    },
  );

  it("stays while it is the only good text", async () => {
    await leaveSent("sent");
    await writeFile(pathOf(FILE), DAMAGED);
    const app = await launch({
      rename: () => {
        throw errno("EPERM");
      },
    });
    retire(app, "sent later");

    expect((await launch({})).store.retiredState("sent")).toBe("retired");
  });

  it.each(["missing", "damaged"])(
    "shows every draft when it is %s and the file is damaged, and starts a new list",
    async (state) => {
      await leaveSent("sent");
      if (state === "missing") await rm(pathOf(COPY));
      else await writeFile(pathOf(COPY), DAMAGED);
      await writeFile(pathOf(FILE), DAMAGED);

      const app = await launch({});
      expect(app.store.retiredState("sent")).toBe("live");
      expect(await textOf(COPY)).toBe(await textOf(FILE));
      retire(app, "sent later");
      expect(await stateAfterDamage("sent later")).toBe("retired");
    },
  );

  it("is waited for when it can't be opened yet", async () => {
    await leaveSent("sent");
    await rm(pathOf(FILE));
    let locked = true;
    const { store, clock } = await launch({
      readFile: (path) => {
        if (locked && basename(path) === COPY) throw errno("EBUSY");
        return nodeUndeliveredSendsFs.readFile(path);
      },
    });
    expect(store.retiredState("sent")).toBe("unknown");
    locked = false;
    clock.advance(1_000);
    expect(store.retiredState("sent")).toBe("retired");
  });

  it.each(["file", "copy"])(
    "is left alone when a newer version wrote the %s",
    async (which) => {
      await leaveSent("sent");
      const newer = ((await textOf(FILE)) ?? "").replace(
        '"formatVersion":2',
        '"formatVersion":3',
      );
      expect(newer).toContain('"formatVersion":3');
      if (which === "file") await writeFile(pathOf(FILE), newer);
      else {
        await writeFile(pathOf(COPY), newer);
        await writeFile(pathOf(FILE), DAMAGED);
      }
      const before = [await textOf(FILE), await textOf(COPY)];

      const app = await launch({});
      expect(app.store.retiredState("sent")).toBe("unknown");
      retire(app, "sent later");
      expect([await textOf(FILE), await textOf(COPY)]).toEqual(before);
    },
  );

  it("keeps sent drafts away after a Clear", async () => {
    await leaveSent("sent");
    const app = await launch({});
    await app.service.clear({ requestId: "clear" });
    expect(await stateAfterDamage("sent")).toBe("retired");
  });

  it("brings back a message that never arrived", async () => {
    const before = await launch({});
    sendMessage(before);
    await before.service.flush();
    await writeFile(pathOf(FILE), DAMAGED);

    const { service, store } = await launch({});
    store.call(
      { kind: "refuse-chat-draft-send", scope: SCOPE, messageId: MESSAGE },
      "w1",
      {},
    );
    await service.flush();
    expect(await textOf("composer-drafts-by-task.json")).toContain(WORDS);
  });
});

describe("signing out", () => {
  it("takes the words of a message on its way out of the file and its copy", async () => {
    const app = await launch({});
    sendMessage(app);
    retire(app, "sent");
    expect(await textOf(COPY)).toContain(WORDS);

    signOut(app);
    expect(await textOf(FILE)).not.toContain(WORDS);
    expect(await textOf(COPY)).toBe(await textOf(FILE));
  });

  it("is not done while the copy still holds them", async () => {
    let refused = false;
    const app = await launch({
      unlink: (path) => {
        if (refused && basename(path) === COPY) throw errno("EPERM");
        nodeUndeliveredSendsFs.unlink(path);
      },
      writeUnforced: (path, data) => {
        if (refused) throw errno("EPERM");
        nodeUndeliveredSendsFs.writeUnforced(path, data);
      },
    });
    sendMessage(app);
    refused = true;
    expect(() => signOut(app)).toThrow("EPERM");
    expect(await textOf(COPY)).toContain(WORDS);

    refused = false;
    signOut(app);
    expect(await textOf(COPY)).toBe(await textOf(FILE));
    expect(await textOf(COPY)).not.toContain(WORDS);
  });

  it("is not done while the copy is the only good text", async () => {
    await leaveSent("sent");
    await writeFile(pathOf(FILE), DAMAGED);
    let refused = true;
    const app = await launch({
      rename: (from, to) => {
        if (refused) throw errno("EPERM");
        nodeUndeliveredSendsFs.rename(from, to);
      },
    });
    expect(() => signOut(app)).toThrow("landing send retirement is held");
    expect((await launch({})).store.retiredState("sent")).toBe("retired");

    await writeFile(pathOf(FILE), DAMAGED);
    refused = false;
    signOut(app);
    expect(await stateAfterDamage("sent")).toBe("retired");
  });
});
