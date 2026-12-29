/**
 * The device's notes of where a kept edit is placed: every attempt waits for
 * them, and until the device has them the edit goes without its deletions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import type { HeldBodyJournal } from "@/lib/persist/held-body-journal";
import {
  installFakeWebLocks,
  nextFakeWebLocksClient,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  installFaultyIndexedDb,
  type FaultyIndexedDb,
} from "@/lib/persist/test-support/faulty-indexed-db";
import {
  journalHeaders,
  journalPlaces,
} from "@/lib/persist/test-support/held-body-journal-reader";
import type {
  RendererBodyBasis,
  RendererBodyCutRef,
} from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";

const ACCOUNT = "account-first";

let heldBodyJournal: HeldBodyJournal;
const device: { locks: FakeWebLocks | null; faulty: FaultyIndexedDb | null } = {
  locks: null,
  faulty: null,
};

/** The journal of a new run of the app, on the same device. */
async function startJournal(): Promise<HeldBodyJournal> {
  vi.resetModules();
  const module = await import("@/lib/persist/held-body-journal");
  return module.heldBodyJournal;
}

beforeEach(async () => {
  localStorage.clear();
  installFreshIndexedDb();
  device.locks = installFakeWebLocks();
  device.faulty = installFaultyIndexedDb("cuts");
  heldBodyJournal = await startJournal();
});

afterEach(async () => {
  await heldBodyJournal.flush();
  heldBodyJournal.forgetHeld();
  device.faulty?.restore();
  device.locks?.releaseAll();
  device.locks?.restore();
});

function faultyDevice(): FaultyIndexedDb {
  if (device.faulty === null) throw new Error("no device is installed");
  return device.faulty;
}

/** An edit typed in `docGuid`, which the journal has not seen. */
function typedIn(docGuid: string, sequence: number): RendererBodyCutRef {
  const doc = new Y.Doc();
  const base = Y.encodeStateAsUpdate(doc);
  doc.getText("body").insert(0, `word ${String(sequence)}`);
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return cutOf(
    { docGuid, basis: { update: base, previous: null }, update },
    sequence,
  );
}

function cutOf(
  held: {
    readonly docGuid: string;
    readonly basis: RendererBodyBasis;
    readonly update: Uint8Array;
  },
  sequence: number,
): RendererBodyCutRef {
  return {
    artifactId: "spec",
    binding: "binding",
    cutId: `binding:${String(sequence)}`,
    attachment: `at-${held.docGuid}`,
    sequence,
    capture: () => null,
    readHeld: () => held,
    isOwed: () => true,
    state: () => "recoverable",
    workerAttachment: () => null,
    retire: () => undefined,
  };
}

async function keepOneEdit() {
  const body = { epicId: "epic", artifactId: "spec" };
  const cut = typedIn("first", 1);
  heldBodyJournal.hold(ACCOUNT, body.epicId, cut);
  await heldBodyJournal.flush();
  return {
    epicId: body.epicId,
    notes: heldBodyJournal.placements(cut),
    begin: (docGuid: string) =>
      heldBodyJournal.beginPlacing(ACCOUNT, body, docGuid),
  };
}

/** The notes on the device, in words. Bytes read as their numbers. */
async function placesInWords(): Promise<string[][]> {
  const places = await journalPlaces();
  return places.map((edit) =>
    edit.map(({ docGuid, as }) => `${docGuid}: ${String(as)}`),
  );
}

describe("the device's notes of where a kept edit is placed", () => {
  it("recovers an edit when the task closes before a refused lock becomes available", async () => {
    if (!device.locks) throw new Error("no locks installed");
    const cut = typedIn("first", 1);
    const allow = device.locks.refuseRequests();
    try {
      heldBodyJournal.hold(ACCOUNT, "epic", cut);
      await heldBodyJournal.flush();
      heldBodyJournal.abandonCut(cut);
      heldBodyJournal.closeTask(ACCOUNT, "epic", false);
    } finally {
      allow();
    }
    const [reopened] = await heldBodyJournal.take(ACCOUNT, "epic");
    expect(reopened).toBeDefined();
    expect(reopened.edits[0].update).toEqual(cut.readHeld?.()?.update);
  });

  it("reports a refused writer lock and recovers the original placement and both edits after reload", async () => {
    if (!device.locks) throw new Error("no locks installed");
    const cut = typedIn("first", 1);
    const place = { docGuid: "first", as: new Uint8Array([8, 2]) };
    const allow = device.locks.refuseRequests();
    heldBodyJournal.hold(ACCOUNT, "epic", cut);
    const notes = heldBodyJournal.placements(cut);
    notes.add(place);
    const receipt = notes.check?.(place);
    try {
      await receipt?.written;
      await heldBodyJournal.flush();
      expect(heldBodyJournal.isStored(cut)).toBe(false);
      expect.soft(heldBodyJournal.isWriteFailed(cut)).toBe(true);
      expect(receipt?.current()).toBe(false);
    } finally {
      allow();
    }

    const later = typedIn("first", 2);
    heldBodyJournal.hold(ACCOUNT, "epic", later);
    await heldBodyJournal.flush();
    expect.soft(heldBodyJournal.isStored(cut)).toBe(true);
    expect.soft(heldBodyJournal.isStored(later)).toBe(true);
    expect.soft(receipt?.current()).toBe(true);
    heldBodyJournal.closeTask(ACCOUNT, "epic", false);
    expect(receipt?.current()).toBe(false);

    device.locks.releaseAll();
    nextFakeWebLocksClient();
    heldBodyJournal = await startJournal();
    const [claimed] = await heldBodyJournal.take(ACCOUNT, "epic");
    expect(claimed.edits.map((edit) => edit.update)).toEqual([
      cut.readHeld?.()?.update,
      later.readHeld?.()?.update,
    ]);
  });

  it("waits for the exact translation in the original document and checks the claim again", async () => {
    const { notes } = await keepOneEdit();
    const place = { docGuid: "first", as: new Uint8Array([3, 7]) };
    const slow = faultyDevice().holdNextWrite();
    notes.add(place);
    const receipt = notes.check?.({ ...place, as: place.as.slice() });
    try {
      await slow.whenParked;
      expect(receipt?.current()).toBe(false);
    } finally {
      slow.release();
    }
    await receipt?.written;
    expect(receipt?.current()).toBe(true);
    notes.add({ ...place, as: place.as.slice() });
    await heldBodyJournal.flush();
    expect(await placesInWords()).toEqual([["first: 3,7"]]);
    heldBodyJournal.forgetHeld();
    device.locks?.releaseAll();
    nextFakeWebLocksClient();
    heldBodyJournal = await startJournal();
    const [claimed] = await heldBodyJournal.take(ACCOUNT, "epic");
    const copy = typedIn("first", 1);
    claimed.edits[0].bindDeviceCopy?.(copy);
    const next = heldBodyJournal.placements(copy);
    expect(next.check?.(place).current()).toBe(true);
    expect(receipt?.current()).toBe(false);
  });

  it("after 250 ms sends the first bytes from memory without claiming the stalled note is durable", async () => {
    const { notes, begin } = await keepOneEdit();
    await begin("second");
    const slow = faultyDevice().holdNextWrite();
    const place = { docGuid: "second", as: new Uint8Array([3, 7]) };
    notes.add(place);
    const receipt = notes.check?.(place);
    try {
      await slow.whenParked;
      expect(receipt?.current()).toBe(false);
      await receipt?.written;
      expect(receipt?.current()).toBe(true);
      expect(notes.areLost()).toBe(true);
      expect(begin("second")).toBeNull();
    } finally {
      slow.release();
    }
    await heldBodyJournal.flush();
    expect(notes.areLost()).toBe(false);
  });

  it("Every attempt waits for the device, until the app has waited long enough once", async () => {
    const { epicId, notes, begin } = await keepOneEdit();
    const silent = faultyDevice().holdNextWrite();

    const first = begin("second");
    await silent.whenParked;
    const again = begin("second");

    expect(first).not.toBeNull();
    expect(again).not.toBeNull();

    // The device stays silent, and the app places all the same.
    heldBodyJournal.distrustPlaces(ACCOUNT, epicId);
    expect(notes.areLost()).toBe(true);
    expect(begin("second")).toBeNull();

    silent.release();
    await Promise.all([first, again]);
    expect(notes.areLost()).toBe(false);
    expect(await journalPlaces()).toEqual([
      [{ docGuid: "second", as: "announced" }],
    ]);
    expect(begin("second")).toBeNull();
  });

  it("After a failed write the note is missing, and the next attempt asks the device again", async () => {
    const { notes, begin } = await keepOneEdit();
    faultyDevice().arm(() => true);

    await begin("second");
    expect(notes.areLost()).toBe(true);

    faultyDevice().arm(() => false);
    await begin("second");
    expect(notes.areLost()).toBe(false);
    expect(await journalPlaces()).toEqual([
      [{ docGuid: "second", as: "announced" }],
    ]);
  });

  it("A second try in the same document waits for its own note", async () => {
    const { notes, begin } = await keepOneEdit();
    const firstWay = { docGuid: "second", as: new Uint8Array([1]) };
    const secondWay = { docGuid: "second", as: new Uint8Array([2]) };
    await begin("second");
    notes.add(firstWay);
    await heldBodyJournal.flush();
    expect(await placesInWords()).toEqual([["second: 1"]]);

    faultyDevice().arm(() => false);
    const slow = faultyDevice().holdNextWrite();
    const noted = begin("second");
    await slow.whenParked;
    expect(noted).not.toBeNull();
    expect(notes.areLost()).toBe(true);
    expect(faultyDevice().durabilities()).toEqual(["strict"]);

    slow.release();
    await noted;
    expect(notes.areLost()).toBe(false);
    expect(await placesInWords()).toEqual([["second: 1", "second: announced"]]);

    notes.add(secondWay);
    await heldBodyJournal.flush();
    expect(await placesInWords()).toEqual([["second: 1", "second: 2"]]);
  });

  it("An edit is placed only once its note is on the disk, and typing does not wait for the disk", async () => {
    const { epicId, begin } = await keepOneEdit();
    faultyDevice().arm(() => false);
    const slow = faultyDevice().holdNextWrite();
    let placed = false;

    const noted = begin("second")?.then(() => {
      placed = true;
    });
    await slow.whenParked;

    expect(faultyDevice().durabilities()).toEqual(["strict"]);
    expect(placed).toBe(false);

    slow.release();
    await noted;
    expect(await journalPlaces()).toEqual([
      [{ docGuid: "second", as: "announced" }],
    ]);

    faultyDevice().arm(() => false);
    heldBodyJournal.hold(ACCOUNT, epicId, typedIn("first", 2));
    await heldBodyJournal.flush();
    expect(faultyDevice().durabilities()).toEqual(["default"]);
  });

  it("An edit typed while another is being placed is kept with its place", async () => {
    const { epicId, begin } = await keepOneEdit();
    await begin("second");

    heldBodyJournal.hold(ACCOUNT, epicId, typedIn("first", 2));
    heldBodyJournal.hold(ACCOUNT, epicId, typedIn("second", 3));
    await heldBodyJournal.flush();

    const announced = [{ docGuid: "second", as: "announced" }];
    const places = await journalPlaces();
    expect(places).toHaveLength(3);
    expect(places.filter((edit) => edit.length === 0)).toHaveLength(1);
    expect(places).toContainEqual(announced);
  });

  it("Edits read back while the app places join in, and none seems to have been placed before", async () => {
    const body = { epicId: "epic", artifactId: "spec" };
    const typed = typedIn("first", 1);
    const first = typed.readHeld?.();
    if (!first) throw new Error("expected the edit's bytes");
    const basis = { update: first.update, previous: first.basis };
    heldBodyJournal.hold(ACCOUNT, body.epicId, typed);
    heldBodyJournal.hold(ACCOUNT, body.epicId, cutOf({ ...first, basis }, 2));
    await heldBodyJournal.flush();
    // Both are in one record.
    expect(await journalHeaders()).toHaveLength(1);
    device.locks?.releaseAll();
    nextFakeWebLocksClient();

    heldBodyJournal = await startJournal();
    expect(heldBodyJournal.beginPlacing(ACCOUNT, body, "second")).toBeNull();
    const [taken] = await heldBodyJournal.take(ACCOUNT, body.epicId);
    const cuts = taken.edits.map((edit, index) => {
      const cut = cutOf({ ...first, ...edit, docGuid: "first" }, index + 1);
      edit.bindDeviceCopy?.(cut);
      return cut;
    });

    expect(cuts).toHaveLength(2);
    const notes = cuts.map((cut) => heldBodyJournal.placements(cut));
    expect(notes.map(({ earlier }) => earlier)).toEqual([[], []]);
    expect(notes.map((of) => of.areLost())).toEqual([true, true]);
    await heldBodyJournal.beginPlacing(ACCOUNT, body, "second");
    expect(notes.map((of) => of.areLost())).toEqual([false, false]);
  });

  it("An edit whose first places are no longer known counts as unknown", async () => {
    const { begin } = await keepOneEdit();
    for (let place = 0; place <= 16; place += 1)
      await begin(`place-${String(place)}`);

    expect(await journalHeaders()).toMatchObject([{ notesEveryPlace: false }]);
  });
});

/** Two edits typed one after the other, which the device keeps in one record. */
async function keepTwoEdits(): Promise<
  readonly [RendererBodyCutRef, RendererBodyCutRef]
> {
  const first = typedIn("first", 1);
  const held = first.readHeld?.();
  if (!held) throw new Error("expected the edit's bytes");
  const basis = { update: held.update, previous: held.basis };
  const second = cutOf({ ...held, basis }, 2);
  heldBodyJournal.hold(ACCOUNT, "epic", first);
  heldBodyJournal.hold(ACCOUNT, "epic", second);
  await heldBodyJournal.flush();
  expect(await journalHeaders()).toHaveLength(1);
  return [first, second];
}

/** How many edits the journal gives back to an editor. */
async function givenBack(): Promise<number> {
  const taken = await heldBodyJournal.take(ACCOUNT, "epic");
  return taken.reduce((count, { edits }) => count + edits.length, 0);
}

describe("an edit left behind in a record it shares with one that arrived", () => {
  it.each([
    // Only the arrival frees the record by itself. What a fence leaves last
    // is read back when the fence lifts.
    ["before", 0, 1],
    ["after", 1, 0],
  ])(
    "is given back when it was left %s the other arrived",
    async (_label, turn, told) => {
      const [left, arrived] = await keepTwoEdits();
      const freed = vi.fn();
      heldBodyJournal.observe({
        writerReleased: freed,
        stored: () => undefined,
        faulted: () => undefined,
        cleared: () => undefined,
      });
      const steps = [
        () => heldBodyJournal.abandonCut(left),
        () => heldBodyJournal.release(arrived),
      ];
      if (turn === 1) steps.reverse();
      steps[0]();
      expect(await givenBack()).toBe(0);
      expect(freed).not.toHaveBeenCalled();
      steps[1]();
      await heldBodyJournal.flush();

      // An open task that is told need not be closed to show the edit.
      expect(freed.mock.calls).toEqual(
        Array.from({ length: told }, () => [ACCOUNT, "epic"]),
      );
      expect(await givenBack()).toBe(1);
      // It is out once: a second reader gets nothing.
      expect(await givenBack()).toBe(0);
    },
  );

  it.each([
    ["first", 0],
    ["second", 1],
  ])(
    "is given back when it was the %s of two read back and left while they were placed",
    async (_label, leftAt) => {
      await keepTwoEdits();
      device.locks?.releaseAll();
      nextFakeWebLocksClient();
      heldBodyJournal = await startJournal();
      const [taken] = await heldBodyJournal.take(ACCOUNT, "epic");
      const cuts = taken.edits.map((edit, index) => {
        const cut = cutOf({ ...edit, docGuid: "first" }, index + 1);
        edit.bindDeviceCopy?.(cut);
        return cut;
      });
      expect(cuts).toHaveLength(2);
      heldBodyJournal.abandonCut(cuts[leftAt]);
      heldBodyJournal.release(cuts[1 - leftAt]);
      heldBodyJournal.settle(taken.edits, cuts);
      await heldBodyJournal.flush();

      expect(await givenBack()).toBe(1);
    },
  );

  it("is deleted with the task's other edits when the person discards them", async () => {
    const [left, arrived] = await keepTwoEdits();
    heldBodyJournal.abandonCut(left);
    heldBodyJournal.release(arrived);
    heldBodyJournal.releaseEpic(ACCOUNT, "epic");
    await heldBodyJournal.flush();

    expect(await givenBack()).toBe(0);
    expect(await journalHeaders()).toEqual([]);
  });
});
