/**
 * Held edits moved to a computer that could not read which of them arrived.
 * Where asking again may help, the edits wait and the computer is asked again,
 * for as long as the wait for an answer lasts today. Where it does not, and at
 * the end of that wait, they are placed as they are today.
 */
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR } from "@traycer/protocol/host/epic/artifact-subscribe";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { SESSION_RECORDS_WAIT_MS } from "@/stores/epics/open-epic/runtime/session-records";

/** The pause between an answer that says "ask again" and the next question. */
const ASK_AGAIN_MS = 2_000;

let reset: (() => void) | null = null;
let timeouts: CapturedTimeouts | null = null;
beforeEach(() => {
  reset = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  timeouts?.restore();
  timeouts = null;
  reset?.();
  reset = null;
});

const BEFORE = ["alpha zwei one"];
const TYPED = ["alpha zwei one Zug"];

interface Opened {
  readonly epicId: string;
  readonly rig: ReleaseRig;
  /** Answers of the other computer about what arrived, not given yet. */
  readonly answers: (() => void)[];
  /** How many times a server was asked. */
  readonly asked: () => number;
}

/** A window on a computer, with one word typed and sent that nobody confirmed. */
async function openAndType(
  name: string,
  computerMinor: number,
): Promise<Opened> {
  const answers: (() => void)[] = [];
  let asked = 0;
  const fullName = `unread-${name}`;
  const rig = await openReleaseRig({
    name: fullName,
    paragraphs: BEFORE,
    minors: { pool: 7, computer: computerMinor },
    staysOnComputer: true,
    deliverSessionRecords: (deliver) => {
      asked += 1;
      answers.push(deliver);
    },
  });
  rig.serversRecordWhatArrived("answered");
  rig.typeWithoutSending(edits.append(0, "Zug"));
  await rig.send();
  return {
    epicId: `epic-${fullName}`,
    rig,
    answers,
    asked: () => asked,
  };
}

/** Hands the window every answer the server has ready. */
async function answer({ rig, answers }: Opened): Promise<void> {
  await act(async () => {
    for (const deliver of answers.splice(0)) deliver();
    await Promise.resolve();
  });
  await rig.drive();
}

/** The other computer takes over and is asked for the first time. */
async function otherComputerTakesOver(
  opened: Opened,
  paragraphs: readonly string[],
): Promise<void> {
  const { rig, answers } = opened;
  rig.sameComputerAway();
  await rig.otherComputerSeeds({ paragraphs, position: 72 });
  await waitFor(() => expect(answers.length).toBeGreaterThan(0));
}

/** Ends the pause, and waits for the question that follows it. */
async function pauseEnds(opened: Opened): Promise<void> {
  const before = opened.asked();
  await waitFor(() =>
    expect(timeouts?.pending(ASK_AGAIN_MS)).toBeGreaterThan(0),
  );
  act(() => {
    timeouts?.fire(ASK_AGAIN_MS);
  });
  await waitFor(() => expect(opened.asked()).toBe(before + 1));
}

function isHeldForRecords(epicId: string, artifactId: string): boolean {
  const state = __getOpenEpicRegistryForTests().peek(epicId)?.store.getState();
  if (state === undefined) return false;
  const map: unknown = Reflect.get(state, "heldForRecordsByArtifactId");
  if (typeof map !== "object" || map === null) return false;
  return Reflect.get(map, artifactId) === true;
}

/** Whether the person may type in the document they see. */
function writerOf(epicId: string, artifactId: string): string | undefined {
  const registry = __getOpenEpicRegistryForTests();
  const shown =
    registry.heldArtifactBody(epicId, artifactId)?.source ??
    registry.peek(epicId);
  return shown?.store.getState().displayedWriterByArtifactId[artifactId];
}

it("waits and asks again where the computer could not read, then drops the word its record names", async () => {
  const opened = await openAndType(
    "then-record",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig, epicId } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  // The other computer has the word: it arrived before the first one stopped.
  await rig.send();
  rig.serversRecordWhatArrived("sent");
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, TYPED);
  await answer(opened);
  expect(rig.computerWriteUpdates()).toEqual([]);
  expect(rig.snapshot().shown).toEqual(TYPED);
  expect(rig.snapshot().unsynced).toBe(true);
  expect(isHeldForRecords(epicId, rig.artifactId)).toBe(true);

  rig.computerReadsRecordsAgain();
  await pauseEnds(opened);
  await answer(opened);
  await waitFor(async () => {
    await rig.drive();
    expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
  });
  expect(isHeldForRecords(epicId, rig.artifactId)).toBe(false);
  expect(rig.computerSaved()).toEqual(TYPED);
  expect(rig.snapshot().shown).toEqual(TYPED);
}, 15_000);

it("waits and asks again where the computer could not read, then places the word it has no record of", async () => {
  const opened = await openAndType(
    "then-none",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  await answer(opened);
  expect(rig.computerSaved()).toEqual(BEFORE);
  expect(rig.snapshot().shown).toEqual(TYPED);

  rig.computerReadsRecordsAgain();
  await pauseEnds(opened);
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(TYPED);
  });
  expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
}, 15_000);

it("asks every two seconds while the computer cannot read, and places the word when today's wait is over", async () => {
  const opened = await openAndType(
    "for-a-minute",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  for (const question of [1, 2, 3]) {
    expect(opened.asked()).toBe(question);
    await answer(opened);
    expect(rig.computerSaved()).toEqual(BEFORE);
    await pauseEnds(opened);
  }
  expect(opened.asked()).toBe(4);
  expect(rig.snapshot().shown).toEqual(TYPED);

  expect(timeouts.fire(SESSION_RECORDS_WAIT_MS)).toBe(1);
  await waitFor(async () => {
    await rig.drive();
    expect(rig.computerSaved()).toEqual(TYPED);
  });
  expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
  expect(isHeldForRecords(opened.epicId, rig.artifactId)).toBe(false);
  // The wait is over: no pause is left behind, and no question follows.
  expect(timeouts.pending(ASK_AGAIN_MS)).toBe(0);
}, 15_000);

it("places the word at once where the computer could not read and asking again will not help", async () => {
  const opened = await openAndType(
    "at-once",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: false, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(TYPED);
  });
  expect(opened.asked()).toBe(1);
  expect(timeouts.pending(ASK_AGAIN_MS)).toBe(0);
  expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
}, 15_000);

it("places words typed during the hold after the held edits, once and in order", async () => {
  const opened = await openAndType(
    "typing-during-hold",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  await answer(opened);
  expect(rig.computerSaved()).toEqual(BEFORE);

  rig.typeWithoutSending(edits.append(0, "nach"));
  await rig.send();
  expect(rig.snapshot().shown).toEqual(["alpha zwei one Zug nach"]);
  expect(rig.computerSaved()).toEqual(BEFORE);

  rig.computerReadsRecordsAgain();
  await pauseEnds(opened);
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(["alpha zwei one Zug nach"]);
  });
  expect(rig.snapshot()).toMatchObject({
    shown: ["alpha zwei one Zug nach"],
    held: null,
    unsynced: false,
  });
}, 15_000);

/**
 * The person's edits on two earlier computers are held, and a third one is asked
 * about them. It cannot read its records of `of`. Those of the second computer
 * do not name the deletion of "zwei".
 */
async function askThirdComputer(
  name: string,
  of: "first-computer" | "all",
  askAgain: boolean,
): Promise<Opened> {
  const fullName = `unread-${name}`;
  const answers: (() => void)[] = [];
  let asked = 0;
  const rig = await openReleaseRig({
    name: fullName,
    paragraphs: BEFORE,
    minors: { pool: 7, computer: ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR },
    staysOnComputer: true,
    deliverSessionRecords: (deliver) => {
      asked += 1;
      answers.push(deliver);
    },
  });
  // Type a word on the first computer, unanswered, then move to a second
  // computer. Both earlier documents will be asked about on the third.
  rig.serversRecordWhatArrived("answered");
  rig.typeWithoutSending(edits.append(0, "Zug"));
  await rig.send();
  rig.sameComputerAway();

  // Second computer takes the placed word without stating a chain position,
  // then records itself before the person deletes "zwei" and types "noch".
  const firstTakeover = rig.otherComputerSeeds({
    paragraphs: BEFORE,
    position: 72,
  });
  await waitFor(() => expect(answers.length).toBeGreaterThan(0));
  await act(async () => {
    for (const deliver of answers.splice(0)) deliver();
    await Promise.resolve();
  });
  await firstTakeover;
  await waitFor(async () => {
    await rig.drive();
    expect(rig.computerSaved()).toEqual(TYPED);
  });
  rig.serversRecordWhatArrived("answered");
  await rig.type(edits.remove(0, "zwei"));
  await rig.type(edits.append(0, "noch"));
  await rig.drive();
  expect(rig.computerSaved()).toEqual(["alpha one Zug noch"]);

  // Now a third computer takes over. Its record of the second computer's
  // document is from before the deletion of "zwei".
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain, of });
  rig.computerAway();
  const beforeNextDocAsked = asked;
  await rig.anotherComputerSeeds({ paragraphs: TYPED, position: 73 });
  await waitFor(() => expect(asked).toBeGreaterThan(beforeNextDocAsked));
  const lastQuestion = rig.transportSpy.askedSessionRecords.at(-1);
  expect(lastQuestion?.sessions.length).toBeGreaterThanOrEqual(2);
  return { epicId: `epic-${fullName}`, rig, answers, asked: () => asked };
}

it("uses an answer that has a record for one document at once, though another is unread", async () => {
  const opened = await askThirdComputer("mixed-answer", "first-computer", true);
  const { rig } = opened;
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(["alpha one Zug noch"]);
  });
  expect(isHeldForRecords(opened.epicId, rig.artifactId)).toBe(false);
  expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
  expect(timeouts?.pending(ASK_AGAIN_MS)).toBe(0);
}, 20_000);

/** Another person's word, which no answer of the computer knows. */
const OTHERS = edits.append(0, "fremd");

it("keeps every word once when somebody types before an answer that has a record for one document", async () => {
  const opened = await askThirdComputer(
    "mixed-changed",
    "first-computer",
    true,
  );
  const { rig } = opened;
  await rig.computerEdits(OTHERS, undefined, "now");
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(["alpha one Zug fremd noch"]);
  });
  expect(isHeldForRecords(opened.epicId, rig.artifactId)).toBe(false);
  expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
  expect(timeouts?.pending(ASK_AGAIN_MS)).toBe(0);
}, 20_000);

it.each([
  { name: "at once", askAgain: false },
  { name: "at the end of the wait", askAgain: true },
])(
  "places the same text $name where nothing could be read and somebody typed before",
  async ({ name, askAgain }) => {
    const opened = await askThirdComputer(`none-read-${name}`, "all", askAgain);
    const { rig, epicId } = opened;
    // Held once already, where the computer says so.
    if (askAgain) {
      await answer(opened);
      await pauseEnds(opened);
    }
    await rig.computerEdits(OTHERS, undefined, "now");
    await answer(opened);
    if (askAgain) {
      expect(rig.computerSaved()).toEqual(["alpha zwei one Zug fremd"]);
      timeouts?.fire(SESSION_RECORDS_WAIT_MS);
    }
    await waitFor(async () => {
      await answer(opened);
      expect(rig.computerSaved()).toEqual([
        "alpha zwei one Zug fremd",
        "alpha one Zug noch",
      ]);
    });
    expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
    expect(isHeldForRecords(epicId, rig.artifactId)).toBe(false);
  },
  20_000,
);

it.each(["while its question is out", "in the pause"])(
  "asks for itself when an attempt replaces another on the same copy %s",
  async (when) => {
    const opened = await openAndType(
      `replaced-${when}`,
      ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
    );
    const { rig, epicId } = opened;
    timeouts = captureTimeouts(
      [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
      "open-epic/store.ts",
    );
    rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
    await otherComputerTakesOver(opened, BEFORE);
    if (when === "in the pause") await answer(opened);
    const asked = opened.asked();

    // The document is out of reach for a moment and back, with the same copy.
    const store = __getOpenEpicRegistryForTests().peek(epicId)?.store;
    if (store === undefined) throw new Error("expected the open task");
    const inReach = store.getState().artifactRooms;
    act(() => {
      store.setState({
        artifactRooms: {
          ...inReach,
          reconnectingByArtifactId: { [rig.artifactId]: true },
        },
      });
      rig.typeWithoutSending(edits.append(0, "nach"));
    });
    act(() => {
      store.setState({ artifactRooms: inReach });
      rig.typeWithoutSending(edits.append(0, "dann"));
    });
    await rig.send();
    await waitFor(() => expect(opened.asked()).toBe(asked + 1));
    await answer(opened);
    expect(rig.computerWriteUpdates()).toEqual([]);
    expect(rig.computerSaved()).toEqual(BEFORE);

    rig.computerReadsRecordsAgain();
    await pauseEnds(opened);
    const all = [`${TYPED[0]} nach dann`];
    await waitFor(async () => {
      await answer(opened);
      expect(rig.computerSaved()).toEqual(all);
    });
    expect(rig.snapshot()).toMatchObject({
      shown: all,
      held: null,
      unsynced: false,
    });
    expect(isHeldForRecords(epicId, rig.artifactId)).toBe(false);
  },
  20_000,
);

it("places at once on a 1.9 connection where an unread document is left out", async () => {
  const opened = await openAndType("minor-19", 9);
  const { rig } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(TYPED);
  });
  expect(opened.asked()).toBe(1);
  expect(timeouts.pending(ASK_AGAIN_MS)).toBe(0);
  expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
}, 15_000);

it("places nothing into the old document when a new doc frame arrives in the pause, and asks about the new one", async () => {
  const opened = await openAndType(
    "new-doc-in-pause",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  await answer(opened);
  await waitFor(() =>
    expect(timeouts?.pending(ASK_AGAIN_MS)).toBeGreaterThan(0),
  );
  const firstAskedDoc = rig.transportSpy.askedSessionRecords.at(-1)?.docGuid;
  expect(firstAskedDoc).toBeDefined();

  rig.computerReadsRecordsAgain();
  const nextDocGuid = await rig.computerServesNewDocument({
    paragraphs: BEFORE,
    position: 73,
  });
  expect(nextDocGuid).not.toBe(firstAskedDoc);
  // Nothing placed into the old document; a fresh question names the new one
  // without waiting for the old 2 s pause.
  expect(rig.computerWriteUpdates()).toEqual([]);
  await waitFor(() =>
    expect(rig.transportSpy.askedSessionRecords.at(-1)?.docGuid).toBe(
      nextDocGuid,
    ),
  );
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(TYPED);
  });
  expect(rig.snapshot()).toMatchObject({
    shown: TYPED,
    held: null,
    unsynced: false,
  });
}, 15_000);

it("places nothing when the connection drops in the pause, and asks again when it comes back", async () => {
  const opened = await openAndType(
    "drop-in-pause",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  await answer(opened);
  await waitFor(() =>
    expect(timeouts?.pending(ASK_AGAIN_MS)).toBeGreaterThan(0),
  );

  rig.computerAway();
  await rig.drive();
  expect(rig.computerWriteUpdates()).toEqual([]);
  expect(timeouts.pending(ASK_AGAIN_MS)).toBe(0);

  const beforeBack = opened.asked();
  rig.computerReadsRecordsAgain();
  await rig.computerComesBack(73, true);
  await waitFor(() => expect(opened.asked()).toBeGreaterThan(beforeBack));
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(TYPED);
  });
  expect(rig.snapshot()).toMatchObject({
    shown: TYPED,
    held: null,
    unsynced: false,
  });
}, 15_000);

it("stays open for typing and counts as unsaved while the connection is away during the hold", async () => {
  const opened = await openAndType(
    "typing-while-away",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig, epicId } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  await answer(opened);
  await waitFor(() =>
    expect(isHeldForRecords(epicId, rig.artifactId)).toBe(true),
  );
  expect(writerOf(epicId, rig.artifactId)).toBe("writable");

  rig.computerAway();
  await rig.drive();
  expect(writerOf(epicId, rig.artifactId)).toBe("writable");
  expect(isHeldForRecords(epicId, rig.artifactId)).toBe(true);
  rig.typeWithoutSending(edits.append(0, "nach"));
  const both = [`${TYPED[0]} nach`];
  expect(rig.snapshot()).toMatchObject({ shown: both, unsynced: true });

  const beforeBack = opened.asked();
  rig.computerReadsRecordsAgain();
  await rig.computerComesBack(73, true);
  await waitFor(() => expect(opened.asked()).toBeGreaterThan(beforeBack));
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(both);
  });
  expect(rig.snapshot()).toMatchObject({
    shown: both,
    held: null,
    unsynced: false,
  });
  expect(isHeldForRecords(epicId, rig.artifactId)).toBe(false);
}, 15_000);

it("counts as unsaved without a break until the word is placed, though the minute ends while the connection is away", async () => {
  const opened = await openAndType(
    "minute-ends-away",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig, epicId } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  await answer(opened);
  await waitFor(() =>
    expect(isHeldForRecords(epicId, rig.artifactId)).toBe(true),
  );
  const store = __getOpenEpicRegistryForTests().peek(epicId)?.store;
  if (store === undefined) throw new Error("expected the open task");
  const changes: boolean[] = [];
  const stopLooking = store.subscribe(() => {
    const held = isHeldForRecords(epicId, rig.artifactId);
    if (held !== (changes.at(-1) ?? true)) changes.push(held);
  });

  rig.computerAway();
  await rig.drive();
  act(() => {
    timeouts?.fire(SESSION_RECORDS_WAIT_MS);
  });
  await rig.drive();
  expect(changes).toEqual([]);
  expect(rig.computerSaved()).toEqual(BEFORE);

  // The new connection cannot read the records at first either.
  const before = opened.asked();
  await rig.computerComesBack(73, true);
  await waitFor(() => expect(opened.asked()).toBeGreaterThan(before));
  await answer(opened);
  expect(changes).toEqual([]);

  rig.computerReadsRecordsAgain();
  await pauseEnds(opened);
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(TYPED);
  });
  stopLooking();
  expect(changes).toEqual([false]);
  expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
}, 15_000);

it("leaves no timer and asks no further question when the document closes in the pause", async () => {
  const opened = await openAndType(
    "close-in-pause",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  await answer(opened);
  await waitFor(() =>
    expect(timeouts?.pending(ASK_AGAIN_MS)).toBeGreaterThan(0),
  );
  const askedBeforeClose = opened.asked();

  __getOpenEpicRegistryForTests().disposeAll();
  expect(timeouts.pending(ASK_AGAIN_MS)).toBe(0);
  expect(timeouts.pending(SESSION_RECORDS_WAIT_MS)).toBe(0);
  expect(opened.asked()).toBe(askedBeforeClose);
}, 15_000);

it("asks again at once, without waiting two seconds, when the computer states a new position", async () => {
  const opened = await openAndType(
    "position-wakes-pause",
    ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  );
  const { rig } = opened;
  timeouts = captureTimeouts(
    [ASK_AGAIN_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  );
  rig.computerCouldNotReadRecords({ askAgain: true, of: "all" });
  await otherComputerTakesOver(opened, BEFORE);
  await answer(opened);
  await waitFor(() =>
    expect(timeouts?.pending(ASK_AGAIN_MS)).toBeGreaterThan(0),
  );
  expect(opened.asked()).toBe(1);

  rig.computerReadsRecordsAgain();
  await rig.computerStatesPosition(73);
  await waitFor(() => expect(opened.asked()).toBe(2));
  expect(timeouts.pending(ASK_AGAIN_MS)).toBe(0);
  await waitFor(async () => {
    await answer(opened);
    expect(rig.computerSaved()).toEqual(TYPED);
  });
  expect(rig.snapshot()).toMatchObject({ held: null, unsynced: false });
}, 15_000);
