/**
 * Held edits moved to a server that says that none of them arrived. It says so
 * only where its text is exactly the saved version the app names. Then the
 * deletions are made too, which without an answer stay out.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";

/** The saved version the pool states with its copy in the rig. */
const POOL_VERSION = 70;

let reset: (() => void) | null = null;
beforeEach(() => {
  reset = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  reset?.();
  reset = null;
});

function openOnPool(name: string, computer: number): Promise<ReleaseRig> {
  return openReleaseRig({
    name: `nothing-arrived-${name}`,
    paragraphs: ["published words"],
    minors: { pool: 8, computer },
    staysOnComputer: false,
  });
}

/** The pool is gone, and the computer serves `line`, saved as `version`. */
async function moveTo(
  rig: ReleaseRig,
  version: number,
  line: string,
): Promise<void> {
  rig.transportSpy.savedVersion = version;
  await rig.poolLeaves();
  await rig.computerSeeds({ paragraphs: [line], position: version });
  await rig.drive();
}

it.each([
  { minor: 8, asked: POOL_VERSION, saved: ["published held"] },
  {
    minor: 7,
    asked: undefined,
    saved: ["published words", "published held"],
  },
])(
  "makes a held deletion only where a server at minor $minor can say that nothing arrived",
  async ({ minor, asked, saved }) => {
    const rig = await openOnPool(`minor-${String(minor)}`, minor);
    rig.typeWithoutSending(edits.remove(0, "words"));
    rig.typeWithoutSending(edits.append(0, "held"));
    await moveTo(rig, POOL_VERSION, "published words");

    expect(rig.transportSpy.heldSinceAsked.at(-1)).toBe(asked);
    expect(rig.computerSaved()).toEqual(saved);
    // The server refuses the edits if its text is a later version by then.
    const statements = rig.transportSpy.sessions
      .flatMap(({ bodyLanes }) => bodyLanes)
      .flatMap(({ updates }) => updates)
      .flatMap(({ placed }) => (placed ? [placed.onPublishedSeq] : []));
    expect(statements).toContain(POOL_VERSION);
  },
);

it("names the version from before the first held edit, and leaves a word someone else typed since", async () => {
  const rig = await openOnPool("first-edit", 8);
  // The deletion arrives, but the window never hears of it. Someone else types
  // the word again, which is saved as the next version, and types on.
  rig.typeWithoutSending(edits.remove(0, "words"));
  await rig.poolEdits(edits.append(0, "theirs"), POOL_VERSION + 1);
  await rig.poolEdits(edits.append(0, "too"), POOL_VERSION + 1);
  rig.typeWithoutSending(edits.append(0, "held"));
  await moveTo(rig, POOL_VERSION + 1, "published words theirs too");

  // Had the app named the version its last edit was typed on, the server would
  // say "nothing", and the deletion would take the other person's word.
  expect(rig.transportSpy.heldSinceAsked.at(-1)).toBe(POOL_VERSION);
  expect(rig.computerSaved()).toContain("published words theirs too");
  expect(rig.computerSaved().join()).toContain("held");
});

it("leaves a word someone else typed when edits are placed again that the question did not count", async () => {
  const rig = await openOnPool("refused", 8);
  // The edit arrives, but the window never hears of it. Someone else puts the
  // word back in its place. The window places its edit on that version, without
  // the deletion, and the server refuses it for a still later one.
  rig.typeWithoutSending(edits.replace(0, "words", "held"));
  rig.computerRefusesNextPlacing(edits.append(0, "too"), {
    edit: edits.append(0, "mine"),
    reachesWorker: "after",
    seesNewerVersion: true,
  });
  await rig.poolLeaves();
  rig.transportSpy.savedVersion = POOL_VERSION + 2;
  await rig.computerSeeds({
    paragraphs: ["published words theirs"],
    position: POOL_VERSION + 1,
  });
  await rig.drive();

  // One question counts only the word typed since, and names its version.
  expect(rig.transportSpy.heldSinceAsked).toContain(POOL_VERSION + 2);
  const saved = rig.computerSaved().join();
  for (const word of ["words", "theirs", "too", "held", "mine"])
    expect(saved).toContain(word);
});

it("makes a deletion typed after the edit before it was saved, on the version of that save", async () => {
  const rig = await openOnPool("after-save", 8);
  await rig.type(edits.append(0, "saved"));
  await rig.poolAnswers(POOL_VERSION + 1, undefined);
  // The server then states where its text stands, with nothing new in it.
  await rig.poolEdits(() => undefined, POOL_VERSION + 1);
  rig.typeWithoutSending(edits.remove(0, "words"));
  await moveTo(rig, POOL_VERSION + 1, "published words saved");

  expect(rig.transportSpy.heldSinceAsked.at(-1)).toBe(POOL_VERSION + 1);
  expect(rig.computerSaved()).toEqual(["published saved"]);
});

it("leaves a word someone else typed again when it was deleted while a rebuilt copy was on its way, before a move", async () => {
  const rig = await openOnPool("rebuilt", 8);
  // Someone else took the word out and typed it again, which is saved as the
  // next version, and the pool serves a copy built from that. The window knows
  // its version already, but the person still sees the old copy, and deletes
  // the word there. Then the pool goes away.
  await rig.poolServesRebuiltCopy(
    { paragraphs: ["published words"], position: POOL_VERSION + 1 },
    edits.remove(0, "words"),
  );
  await moveTo(rig, POOL_VERSION + 1, "published words");

  // Had the deletion counted as typed on that version, the server would say
  // "nothing", and the deletion would take the other person's word.
  await rig.reaches({ text: ["published words"], order: "exact" });
  expect(rig.transportSpy.heldSinceAsked).toEqual([undefined]);
});
