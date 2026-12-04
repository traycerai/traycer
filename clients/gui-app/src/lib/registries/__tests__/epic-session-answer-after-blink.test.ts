/**
 * A window types a word, its connection to the computer blinks before the
 * answer arrives, and the window comes back to the same computer, which answers
 * on the same document with only what the window lacks. If the computer holds
 * the word, the window has to read synced and the word has to be there once. If
 * it does not, the word is sent again. Every test checks what the window shows,
 * what the computer was sent and what the computer holds in the end.
 *
 * The suite covers what comes after the offer. The rig computes the offer
 * itself, from the document the window shows; what the window really offers
 * the computer on a return is not exercised here.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  edits,
  occurrences,
  openConnectionBlinkRig,
  prepareConnectionBlinkWorld,
} from "@/lib/registries/test-support/epic-session-connection-blink-rig";

const BASE = "published words";

let restoreWorld: (() => void) | null = null;
let serial = 0;

beforeEach(() => {
  restoreWorld = prepareConnectionBlinkWorld();
});

afterEach(() => {
  restoreWorld?.();
  restoreWorld = null;
});

// A document in its room states no position; one on the chain states one.
describe.each([
  { label: "in its room", position: undefined },
  { label: "on the chain", position: 70 },
])("a short break of the connection, the document $label", ({ position }) => {
  async function openWindow(paragraphs: readonly string[]) {
    serial += 1;
    return openConnectionBlinkRig({
      name: `blink-${String(serial)}`,
      paragraphs,
      position,
    });
  }

  it("reads synced when the computer holds the word, and the word is there once", async () => {
    const rig = await openWindow([BASE]);
    await rig.type(edits.append(0, "vda"));
    await rig.computerTakes(undefined);
    rig.connectionBlinks();
    await rig.connectionReturns();
    await rig.settle();

    await rig.reaches([`${BASE} vda`]);
    expect(rig.snapshot().writes, "nothing was sent again").toBe(1);
    expect(rig.snapshot().owedCuts, "the window owes nothing").toBe(0);
    expect(rig.snapshot().awaiting, "the window waits for nothing").toBeNull();
  }, 20_000);

  it("reads synced with one more word typed during the break", async () => {
    const rig = await openWindow([BASE]);
    await rig.type(edits.append(0, "vda"));
    await rig.computerTakes(undefined);
    rig.connectionBlinks();
    await rig.type(edits.append(0, "vdb"));
    await rig.connectionReturns();
    await rig.settle();

    await rig.reaches([`${BASE} vda vdb`]);
    expect(rig.snapshot().writes, "vda was not sent again").toBe(2);
  }, 20_000);

  it("reads synced with one more word typed after the break, and answered", async () => {
    const rig = await openWindow([BASE]);
    await rig.type(edits.append(0, "vda"));
    await rig.computerTakes(undefined);
    rig.connectionBlinks();
    await rig.connectionReturns();
    await rig.type(edits.append(0, "vdb"));
    await rig.settle();

    await rig.reaches([`${BASE} vda vdb`]);
    expect(rig.snapshot().writes, "vda was not sent again").toBe(2);
  }, 20_000);

  it("sends the word again when the computer did not get it, and reads unsynced until the answer", async () => {
    const rig = await openWindow([BASE]);
    await rig.type(edits.append(0, "vda"));
    await rig.computerNeverReceives(undefined);
    rig.connectionBlinks();
    await rig.connectionReturns();

    expect(rig.snapshot().unsynced, "unsaved until it is answered").toBe(true);
    expect(rig.snapshot().writes, "sent again").toBe(2);
    await rig.settle();
    await rig.reaches([`${BASE} vda`]);
    expect(occurrences(rig.snapshot().computer, "vda")).toBe(1);
  }, 20_000);

  it("sends only the second word when the computer got the first and the second waited behind it", async () => {
    const rig = await openWindow([BASE]);
    await rig.type(edits.append(0, "vda"));
    await rig.type(edits.append(0, "vdb"));
    await rig.computerTakes(1);
    rig.connectionBlinks();
    await rig.connectionReturns();

    expect(rig.snapshot().unsynced, "vdb is owed").toBe(true);
    expect(rig.pendingSend(), "only vdb goes again").toEqual({
      textTheComputerHas: 0,
      textTheComputerLacks: 1,
    });
    await rig.settle();
    await rig.reaches([`${BASE} vda vdb`]);
    expect(occurrences(rig.snapshot().computer, "vda")).toBe(1);
    expect(occurrences(rig.snapshot().computer, "vdb")).toBe(1);
  }, 20_000);

  it("reads synced and sends nothing twice when the computer holds the word and another person typed right behind it", async () => {
    const rig = await openWindow([BASE]);
    await rig.type(edits.append(0, "vda"));
    await rig.computerTakes(undefined);
    rig.otherChanges(edits.append(0, "other"));
    rig.connectionBlinks();
    await rig.connectionReturns();
    await rig.settle();

    await rig.reaches([`${BASE} vda other`]);
    expect(rig.snapshot().writes, "nothing was sent twice").toBe(1);
  }, 20_000);

  it("reads synced after two breaks, with a word in flight in each", async () => {
    const rig = await openWindow([BASE]);
    await rig.type(edits.append(0, "vda"));
    await rig.computerTakes(undefined);
    rig.connectionBlinks();
    await rig.connectionReturns();
    await rig.type(edits.append(0, "vdb"));
    await rig.computerTakes(undefined);
    rig.connectionBlinks();
    await rig.connectionReturns();
    await rig.settle();

    await rig.reaches([`${BASE} vda vdb`]);
    expect(rig.snapshot().writes, "each word was sent once").toBe(2);
  }, 20_000);

  // A delete changes no state vector, so the vector the computer answers with
  // is the same whether or not it applied the deletion.
  it.each([
    { label: "the computer applied the first deletion", applied: true },
    {
      label: "the computer never received the first deletion",
      applied: false,
    },
  ])(
    "ends with both words deleted, and reads synced only then, $label",
    async ({ applied }) => {
      const rig = await openWindow(["keep red blue"]);
      await rig.type(edits.remove(0, "red"));
      if (applied) await rig.computerTakes(undefined);
      else await rig.computerNeverReceives(undefined);
      rig.connectionBlinks();
      await rig.type(edits.remove(0, "blue"));
      await rig.connectionReturns();
      // Before the computer answers: the deletion it applied is settled and
      // only the second is owed; one it never received is still owed beside it.
      expect(
        rig.snapshot().owedCuts,
        "the deletions the window still owes",
      ).toBe(applied ? 1 : 2);
      expect(
        rig.snapshot().unsynced,
        "the deletions are not all answered",
      ).toBe(true);
      await rig.settle();

      await rig.reaches(["keep"]);
    },
    20_000,
  );

  it("does not put back a word the computer took and another window then deleted", async () => {
    const rig = await openWindow([BASE]);
    await rig.type(edits.append(0, "vda"));
    await rig.computerTakes(undefined);
    rig.otherChanges(edits.remove(0, "vda"));
    rig.connectionBlinks();
    await rig.connectionReturns();
    await rig.settle();

    await rig.reaches([BASE]);
    expect(rig.snapshot().textWrites, "vda was not sent again").toBe(1);
  }, 20_000);

  it("guard: a word answered before the break reads synced after it", async () => {
    const rig = await openWindow([BASE]);
    await rig.type(edits.append(0, "vda"));
    await rig.computerAnswers();
    rig.connectionBlinks();
    await rig.connectionReturns();

    await rig.reaches([`${BASE} vda`]);
    expect(rig.snapshot().writes).toBe(1);
  }, 20_000);
});
