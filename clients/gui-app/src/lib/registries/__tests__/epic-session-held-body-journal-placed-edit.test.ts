/**
 * Device copy of words: the app closes after a kept edit was placed in another
 * document and before a server confirmed it. The device then also knows where
 * the edit was placed, and the server's record of that document shows whether
 * it arrived there.
 *
 * One "world" is one app instance: see `held-body-worlds.ts` and
 * `held-body-journal-suite.ts`.
 */
import { render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";
import {
  editJournalHeaders,
  forgetPlaces,
  journalHeaders,
  journalPlaces,
} from "@/lib/persist/test-support/held-body-journal-reader";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  writesToServers,
  type World,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
  suite,
} from "@/lib/registries/test-support/held-body-journal-suite";

installHeldBodyJournalSuiteHooks();

const WORD_1 = "dw01";
const WORD_2 = "dw02";

type Records = World["rig"]["transportSpy"]["sessionRecords"];

/** Whether the device knows how a kept edit was placed somewhere. */
async function knowsAPlace(): Promise<boolean> {
  return (await journalPlaces()).flat().some(({ as }) => as !== "announced");
}

/** `edits` are typed on the pool, which never answers. */
async function typeOnThePool(
  world: World,
  edits: readonly Parameters<World["rig"]["type"]>[0][],
): Promise<void> {
  for (const edit of edits) await world.rig.type(edit);
  await world.rig.poolLeaves();
}

/** The computer serves a document of its own and never confirms an edit. */
async function seedSilentComputer(
  world: World,
  paragraphs: readonly string[],
  beforeSeed: () => void,
): Promise<void> {
  world.rig.computerStopsAnswering();
  await world.rig.computerSeeds({
    paragraphs,
    position: 72,
    beforeSeed: (context) => {
      beforeSeed();
      return Promise.resolve(context);
    },
  });
  await world.rig.drive();
}

/** The computer takes what the window places in its own document. */
async function placeOnTheComputer(
  world: World,
  shown: readonly string[],
): Promise<void> {
  await seedSilentComputer(world, line(), () => undefined);
  await waitFor(() => expect(world.rig.computerSaved()).toEqual(shown));
  await waitFor(async () => expect(await knowsAPlace()).toBe(true));
}

/** The next run of the app, on a computer with a document of its own. */
function startNext(
  name: string,
  first: World,
  texts: readonly string[],
  sessionRecords: Records,
): Promise<World> {
  return startWorld({
    name,
    userId: FIRST_ACCOUNT,
    afterRestart: true,
    makeBody: (artifactId, _paragraphs, clientId) =>
      first.paragraphBodyDoc(artifactId, texts, clientId + 7777),
    sessionRecords,
  });
}

async function staysAt(world: World, texts: readonly string[]): Promise<void> {
  await waitFor(() => expect(world.rig.snapshot().shown).toEqual(texts));
  await world.rig.drive();
  expect(world.rig.snapshot().shown).toEqual(texts);
}

describe("the app closes after a kept edit was placed in another document", () => {
  it("A word that arrived where it was placed is not placed again", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeOnThePool(first, [first.edits.append(0, WORD_1)]);
    await placeOnTheComputer(first, line(WORD_1));
    first.rig.serversRecordWhatArrived("answered");
    const { sessionRecords } = first.rig.transportSpy;
    const saved = first.rig.computerSaved();
    endProcess();
    // Someone changed the line since: its text alone does not show the word.
    const changed = saved.map((text) => text.replace(WORD_1, "theirs"));

    const second = await startNext(name, first, changed, sessionRecords);

    await staysAt(second, changed);
    expect(writesToServers(second.rig)).toBe(0);
    expect(second.rig.snapshot()).toMatchObject({
      held: null,
      unsynced: false,
    });
  }, 20_000);

  it("A word that was deleted again stays deleted", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeOnThePool(first, [first.edits.append(0, WORD_1)]);
    await placeOnTheComputer(first, line(WORD_1));
    first.rig.serversRecordWhatArrived("answered");
    const { sessionRecords } = first.rig.transportSpy;
    await first.rig.type(first.edits.replace(0, ` ${WORD_1}`, ""));
    endProcess();

    const second = await startNext(name, first, line(WORD_1), sessionRecords);

    await staysAt(second, line());
  }, 20_000);

  it("A word that did not arrive where it was placed is placed again", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeOnThePool(first, [first.edits.append(0, WORD_1)]);
    let sessionRecords: Records = new Map();
    await seedSilentComputer(first, line(), () => {
      first.rig.serversRecordWhatArrived("answered");
      sessionRecords = new Map(first.rig.transportSpy.sessionRecords);
    });
    await waitFor(async () => expect(await knowsAPlace()).toBe(true));
    endProcess();

    const second = await startNext(name, first, line(), sessionRecords);

    await staysAt(second, line(WORD_1));
  }, 20_000);

  it("A deletion that did not arrive is made although an earlier word did arrive", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await first.rig.type(first.edits.append(0, WORD_1));
    first.rig.serversRecordWhatArrived("sent");
    const { sessionRecords } = first.rig.transportSpy;
    const onThePool = new Map(sessionRecords);
    await typeOnThePool(first, [first.edits.remove(0, "words")]);
    await seedSilentComputer(first, line(WORD_1), () => {
      first.rig.serversRecordWhatArrived("answered");
      for (const [docGuid, record] of onThePool)
        sessionRecords.set(docGuid, record);
    });
    await waitFor(async () => expect(await knowsAPlace()).toBe(true));
    endProcess();

    const second = await startNext(name, first, line(WORD_1), sessionRecords);

    await staysAt(second, [`published ${WORD_1}`]);
  }, 20_000);

  it("A record kept by an app without places still brings its words back", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeOnThePool(first, [first.edits.append(0, WORD_1)]);
    await placeOnTheComputer(first, line(WORD_1));
    first.rig.serversRecordWhatArrived("answered");
    const { sessionRecords } = first.rig.transportSpy;
    endProcess();
    await forgetPlaces();
    expect(await knowsAPlace()).toBe(false);

    const second = await startNext(name, first, line(), sessionRecords);

    await staysAt(second, line(WORD_1));
  }, 20_000);

  it("A place that cannot be read does not cost the words", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeOnThePool(first, [first.edits.append(0, WORD_1)]);
    await placeOnTheComputer(first, line(WORD_1));
    endProcess();
    await editJournalHeaders((header) => ({ ...header, placed: "unreadable" }));

    const second = await startNext(name, first, line(), new Map());

    await staysAt(second, line(WORD_1));
  }, 20_000);

  it("A deletion is made at once when the device has taken the note", async () => {
    const world = await startWorld({
      name: nextName(),
      userId: FIRST_ACCOUNT,
    });
    await typeOnThePool(world, [world.edits.remove(0, "words")]);
    await waitFor(async () =>
      expect(await journalHeaders()).toMatchObject([{ pending: [true] }]),
    );
    await seedSilentComputer(world, line(), () =>
      world.rig.serversRecordWhatArrived("answered"),
    );
    await waitFor(async () => {
      await world.rig.drive();
      expect(world.rig.computerSaved()).toEqual(["published"]);
    });
  }, 20_000);

  it.each(["commit", "timeout"])(
    "waits for staged bytes, still sending from memory after a 250 ms storage timeout (%s)",
    async (finish) => {
      const faulty = installFaultyIndexedDb("cuts");
      suite.faulty = faulty;
      const world = await startWorld({
        name: nextName(),
        userId: FIRST_ACCOUNT,
      });
      await typeOnThePool(world, [world.edits.append(0, WORD_1)]);
      await world.journalSettles();
      const parked = Promise.withResolvers<{
        readonly whenParked: Promise<void>;
        readonly release: () => void;
      }>();
      const before = writesToServers(world.rig);
      const seeding = seedSilentComputer(world, line(), () => {
        // The first transaction announces the move. The second carries its bytes.
        faulty.arm((n) => {
          if (n === 2) parked.resolve(faulty.holdNextWrite());
          return false;
        });
      });
      const slow = await parked.promise;
      try {
        await slow.whenParked;
        expect(faulty.durabilities()).toEqual(["strict", "strict"]);
        expect(writesToServers(world.rig)).toBe(before);
        if (finish === "timeout") {
          // Seeding already drives React. Wait for that scope to close before
          // driving again, while the staged write is still held.
          await seeding;
          await waitFor(async () => {
            await world.rig.drive();
            expect(world.rig.computerSaved()).toEqual(line(WORD_1));
          });
        }
      } finally {
        slow.release();
        await seeding;
      }
      await waitFor(async () => {
        await world.rig.drive();
        expect(world.rig.computerSaved()).toEqual(line(WORD_1));
      });
      expect(writesToServers(world.rig)).toBe(before + 1);
      await world.journalSettles();
      expect(await knowsAPlace()).toBe(true);
    },
    20000,
  );

  it("A deletion on an unchanged line applies even when the device cannot keep the note, and settles on the next start", async () => {
    const name = nextName();
    const faulty = installFaultyIndexedDb("cuts");
    suite.faulty = faulty;
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeOnThePool(first, [
      first.edits.append(0, WORD_1),
      first.edits.remove(0, "words"),
    ]);
    await waitFor(async () =>
      expect(await journalHeaders()).toMatchObject([{ pending: [true, true] }]),
    );
    let sessionRecords: Records = new Map();
    await seedSilentComputer(first, line(), () => {
      first.rig.serversRecordWhatArrived("answered");
      sessionRecords = new Map(first.rig.transportSpy.sessionRecords);
      faulty.arm(() => true);
    });
    await waitFor(() =>
      expect(first.rig.computerSaved().join()).toContain(WORD_1),
    );
    await first.rig.drive();

    expect(first.rig.computerSaved()).toEqual([`published ${WORD_1}`]);

    faulty.arm(() => false);
    expect(await journalHeaders()).toMatchObject([
      { notesEveryPlace: true, placed: [[], []] },
    ]);
    endProcess();

    const second = await startNext(name, first, line(), sessionRecords);

    await staysAt(second, [`published ${WORD_1}`]);
  }, 20_000);

  it("Two moves in a row: words placed twice come back once", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeOnThePool(first, [
      first.edits.append(0, WORD_1),
      first.edits.append(0, WORD_2),
    ]);
    // They do not arrive on the computer, and then they do on the new pool.
    await seedSilentComputer(first, line(), () =>
      first.rig.serversRecordWhatArrived("answered"),
    );
    const onTheComputer = new Map(first.rig.transportSpy.sessionRecords);
    first.rig.holdSecondPoolAnswer();
    await first.rig.secondPoolSeeds(line(), undefined);
    await waitFor(async () => {
      await first.rig.drive();
      expect(first.rig.computerSaved()).toEqual(line(WORD_1, WORD_2));
    });
    first.rig.serversRecordWhatArrived("answered");
    const { sessionRecords } = first.rig.transportSpy;
    for (const [docGuid, record] of onTheComputer)
      sessionRecords.set(docGuid, record);
    endProcess();

    const changed = line("theirs");
    const second = await startNext(name, first, changed, sessionRecords);
    await staysAt(second, changed);
    expect(writesToServers(second.rig)).toBe(0);
    expect(second.rig.snapshot()).toMatchObject({
      held: null,
      unsynced: false,
    });
  }, 30_000);
});

/** What the window states with the edits it places: letters by document. */
function statedBy({ rig }: World): Map<string, number> {
  const stated = rig.transportSpy.sessions
    .flatMap(({ bodyLanes }) => bodyLanes)
    .flatMap(({ updates }) => updates)
    .flatMap(({ placed }) => placed?.sessions ?? []);
  return new Map(
    stated.map(({ docGuid, snapshotBase64 }) => {
      const { sv } = Y.decodeSnapshot(
        Uint8Array.from(atob(snapshotBase64), (c) => c.charCodeAt(0)),
      );
      return [docGuid, [...sv.values()].reduce((sum, end) => sum + end, 0)];
    }),
  );
}

/** What a document at `base` holds once it took in `update`. */
function holding(base: Uint8Array, update: Uint8Array): Y.Snapshot {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, base);
    Y.applyUpdate(doc, update);
    return Y.snapshot(doc);
  } finally {
    doc.destroy();
  }
}

describe("the app closes after a placing and before the server has its statement", () => {
  it.each([
    { arrived: [], letters: ` ${WORD_1} ${WORD_2}`.length },
    // Nothing the window did shows that the first word is here, so the
    // letters after it are not named either.
    { arrived: [WORD_1], letters: undefined },
  ])(
    "names only what stands in the next document, with $arrived arrived",
    async ({ arrived, letters }) => {
      const name = nextName();
      const first = await startWorld({ name, userId: FIRST_ACCOUNT });
      await typeOnThePool(first, [
        first.edits.append(0, WORD_1),
        first.edits.append(0, WORD_2),
      ]);
      let sessionRecords: Records = new Map();
      let base = new Uint8Array();
      await seedSilentComputer(first, line(), () => {
        first.rig.serversRecordWhatArrived("answered");
        sessionRecords = new Map(first.rig.transportSpy.sessionRecords);
        base = Uint8Array.from(first.rig.computerSavedUpdate());
      });
      await waitFor(async () => expect(await knowsAPlace()).toBe(true));
      const [[{ docGuid, as }]] = await journalPlaces();
      if (!ArrayBuffer.isView(as)) throw new Error("expected its bytes");
      if (arrived.length > 0)
        sessionRecords.set(
          docGuid,
          holding(
            base,
            new Uint8Array(as.buffer, as.byteOffset, as.byteLength),
          ),
        );
      endProcess();

      const second = await startNext(
        name,
        first,
        line(...arrived),
        sessionRecords,
      );

      await staysAt(second, line(WORD_1, WORD_2));
      const stated = statedBy(second);
      expect(stated.get(`${name}-pool-guid`)).toBe(letters);
      // Placed there before the app closed, which shows nothing of now.
      expect(stated.has(docGuid)).toBe(false);
    },
    20_000,
  );
});

// A leaked act scope would keep the next file's render from committing.
it("leaves React able to render after the held writes", () => {
  render(createElement("p", null, "rendered after placement"));
  expect(screen.getByText("rendered after placement")).toBeTruthy();
});
