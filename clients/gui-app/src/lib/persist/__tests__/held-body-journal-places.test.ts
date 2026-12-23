/**
 * The device's notes of where a kept edit is placed: no attempt places before
 * the device has taken them, or a mark beside them says that it has not.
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
const MARK = "held-body-unnoted:";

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

function isMarked(): boolean {
  return Object.keys(localStorage).some((key) => key.includes(MARK));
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
  heldBodyJournal.hold(ACCOUNT, body.epicId, typedIn("first", 1));
  await heldBodyJournal.flush();
  return {
    epicId: body.epicId,
    begin: (docGuid: string) =>
      heldBodyJournal.beginPlacing(ACCOUNT, body, docGuid),
  };
}

describe("the device's notes of where a kept edit is placed", () => {
  it("Every attempt for one document waits for the device, until its records are marked", async () => {
    const { epicId, begin } = await keepOneEdit();
    const silent = faultyDevice().holdNextWrite();

    const first = begin("second");
    await silent.whenParked;
    const again = begin("second");

    expect(first).not.toBeNull();
    expect(again).not.toBeNull();
    expect(isMarked()).toBe(false);

    // The device stays silent, and the app places all the same.
    heldBodyJournal.distrustPlaces(ACCOUNT, epicId);
    expect(isMarked()).toBe(true);
    expect(begin("second")).toBeNull();

    silent.release();
    await Promise.all([first, again]);
    expect(isMarked()).toBe(false);
    expect(await journalPlaces()).toEqual([
      [{ docGuid: "second", as: "announced" }],
    ]);
    expect(begin("second")).toBeNull();
  });

  it("A failed write marks the records before the edit is placed", async () => {
    const { begin } = await keepOneEdit();
    faultyDevice().arm(() => true);

    await begin("second");

    expect(isMarked()).toBe(true);
    faultyDevice().arm(() => false);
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
    for (const cut of cuts)
      expect(heldBodyJournal.placements(cut).earlier).toEqual([]);
    expect(isMarked()).toBe(true);
  });

  it("An edit whose first places are no longer known counts as unknown", async () => {
    const { begin } = await keepOneEdit();
    for (let place = 0; place <= 16; place += 1)
      await begin(`place-${String(place)}`);

    expect(await journalHeaders()).toMatchObject([{ notesEveryPlace: false }]);
  });
});
