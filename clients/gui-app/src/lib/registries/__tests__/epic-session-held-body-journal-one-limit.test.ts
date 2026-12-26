/**
 * Device copy of words: the app was closed with words and a deletion no server
 * confirmed, and the server takes long to say whether they arrived. The page
 * is closed to typing for five seconds in all while that is waited for, however
 * many sessions replace each other meanwhile, and for one more second at most
 * to put the edits in. After that they stay on the device.
 *
 * One "world" is one app instance: see `held-body-worlds.ts` and
 * `held-body-journal-suite.ts`.
 */
import "@/lib/registries/__tests__/epic-session-focus-at-switch-test-support";
import { act, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  type World,
  type WorldOptions,
} from "@/lib/registries/test-support/held-body-worlds";
import { SESSION_RECORDS_WAIT_MS } from "@/stores/epics/open-epic/runtime/session-records";
import {
  MORE,
  RESTORE_HOLD_MS,
  WORDS,
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
  startWorldWhileJournalHeld,
  suite,
} from "@/lib/registries/test-support/held-body-journal-suite";

installHeldBodyJournalSuiteHooks();

const STARTED_AT = 1_000;
/** How long putting the edits in may keep the page closed after a late answer. */
const PLACING_MS = 1_000;
/** What is left of the five seconds after three. */
const REST_OF_HOLD_MS = 2_000;
/** The page's one line with the words and deletion applied. */
const EXACT = [`published ${WORDS}`];
const STAGING =
  "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";

interface SlowServer {
  readonly options: WorldOptions;
  readonly timeouts: CapturedTimeouts;
  readonly passes: (ms: number) => void;
  /** Questions the server has not answered yet. */
  readonly open: () => number;
  /** The questions so far are never answered. */
  readonly lose: () => void;
  /** The server answers all of them. */
  readonly answer: () => Promise<void>;
}

/** The app is closed with edits, and the next run's server keeps its answers. */
async function closeWithEdits(): Promise<SlowServer> {
  return closeWith(
    async (first) => {
      await first.rig.type(first.edits.remove(0, "words"));
      await first.rig.type(first.edits.append(0, WORDS));
    },
    "answered",
    line(),
  );
}

/** The same with a word that did reach the server, which serves it since. */
async function closeWithArrivedWord(): Promise<SlowServer> {
  return closeWith(
    (first) => first.rig.type(first.edits.append(0, WORDS)),
    "sent",
    line(WORDS),
  );
}

async function closeWith(
  typed: (first: World) => Promise<void>,
  recorded: "answered" | "sent",
  served: readonly string[],
): Promise<SlowServer> {
  const name = nextName();
  const first = await startWorld({ name, userId: FIRST_ACCOUNT });
  await typed(first);
  await waitFor(async () => expect(await journalKeys()).not.toEqual([]));
  first.rig.serversRecordWhatArrived(recorded);
  const { sessionRecords } = first.rig.transportSpy;
  endProcess();

  let now = STARTED_AT;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const timeouts = (suite.timeouts = captureTimeouts(
    [RESTORE_HOLD_MS, REST_OF_HOLD_MS, PLACING_MS],
    "open-epic/",
  ));
  const waiting: (() => void)[] = [];
  return {
    timeouts,
    passes: (ms) => {
      now += ms;
    },
    open: () => waiting.length,
    lose: () => {
      waiting.length = 0;
    },
    answer: async () => {
      await act(async () => {
        for (const deliver of waiting.splice(0)) deliver();
        await Promise.resolve();
      });
    },
    options: {
      name,
      userId: FIRST_ACCOUNT,
      startsOnPool: true,
      afterRestart: true,
      tapWorkerFatals: true,
      makeBody: (artifactId, _paragraphs, clientId) =>
        first.paragraphBodyDoc(artifactId, served, clientId + 7777),
      sessionRecords,
      deliverSessionRecords: (deliver) => waiting.push(deliver),
    },
  };
}

/** The app starts again, and the five seconds pass without an answer. */
async function openWithoutAnswer(
  server: SlowServer,
  shown: readonly string[],
): Promise<World> {
  const opening = startWorld(server.options);
  await waitFor(() => expect(server.open()).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  server.passes(RESTORE_HOLD_MS);
  server.timeouts.fire(RESTORE_HOLD_MS);
  const world = await opening;
  await showsAndTakesTyping(world, shown);
  return world;
}

/** The window's session ends, and the person's Retry builds the next one. */
async function newSessionTakesOver(world: World): Promise<void> {
  const documentArrives = await newSessionStarts(world);
  await documentArrives(line());
}

/** The same up to the moment the new session waits for its document. */
async function newSessionStarts(
  world: World,
): Promise<(paragraphs: readonly string[]) => Promise<void>> {
  const sessionsBefore = world.rig.transportSpy.sessions.length;
  const fatal = world.rig.workerFatals.at(-1);
  if (fatal === undefined) throw new Error("expected the window's worker");
  await act(async () => {
    fatal();
    await Promise.resolve();
  });
  act(() => world.retryTask());
  const seeds = await world.rig.replacementPoolOpens(sessionsBefore);
  return (paragraphs) => seeds(paragraphs, undefined);
}

function isClosedToTyping(world: World): boolean {
  return (world.rig.snapshot().suspensions.at(-1) ?? "").includes("true");
}

async function showsAndTakesTyping(
  world: World,
  texts: readonly string[],
): Promise<void> {
  await waitFor(() => expect(world.rig.snapshot().shown).toEqual(texts));
  await world.rig.drive();
  expect(world.rig.snapshot().shown).toEqual(texts);
  expect(isClosedToTyping(world)).toBe(false);
}

it("does not close the page again when a new session takes over after the five seconds, and places the edits once the answer is there", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, line());

  await newSessionTakesOver(world);

  await showsAndTakesTyping(world, line());
  expect(server.timeouts.pending(RESTORE_HOLD_MS)).toBe(0);
  // The new session asks about the edits too, while the person types.
  await waitFor(() => expect(server.open()).toBeGreaterThan(0));
  await world.rig.type(world.edits.append(0, MORE));
  await showsAndTakesTyping(world, line(MORE));

  await server.answer();
  await waitFor(() =>
    expect(world.rig.snapshot().shown?.join()).toContain(WORDS),
  );
  await world.rig.drive();
  const shown = world.rig.snapshot().shown ?? [];
  expect(world.occurrences(shown, WORDS)).toBe(1);
  expect(world.occurrences(shown, MORE)).toBe(1);
  expect(isClosedToTyping(world)).toBe(false);
}, 20_000);

it("closes the page no further for a third session", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, line());

  await newSessionTakesOver(world);
  await showsAndTakesTyping(world, line());
  await newSessionTakesOver(world);
  await showsAndTakesTyping(world, line());
  expect(server.timeouts.pending(RESTORE_HOLD_MS)).toBe(0);

  await waitFor(() => expect(server.open()).toBeGreaterThan(0));
  await server.answer();
  await showsAndTakesTyping(world, EXACT);
}, 20_000);

it("doubles no word that had arrived when the new session's document takes longer than the wait for the answer", async () => {
  const server = await closeWithArrivedWord();
  const world = await openWithoutAnswer(server, line(WORDS));
  server.lose();

  const documentArrives = await newSessionStarts(world);
  server.passes(SESSION_RECORDS_WAIT_MS);
  await documentArrives(line(WORDS));
  await waitFor(() => expect(server.open()).toBeGreaterThan(0));
  await showsAndTakesTyping(world, line(WORDS));

  await server.answer();
  await showsAndTakesTyping(world, line(WORDS));
  await waitFor(async () => expect(await journalKeys()).toEqual([]));
}, 20_000);

it("gives a session that takes over after three seconds the two that are left", async () => {
  const server = await closeWithEdits();
  const { world, release } = await startWorldWhileJournalHeld(
    server.options,
    () => suite.locks.holdQueries(),
  );
  await showsAndTakesTyping(world, line());
  release();
  await waitFor(() => expect(isClosedToTyping(world)).toBe(true));
  expect(server.timeouts.pending(RESTORE_HOLD_MS)).toBeGreaterThan(0);

  server.passes(RESTORE_HOLD_MS - REST_OF_HOLD_MS);
  const askedBefore = server.open();
  await newSessionTakesOver(world);
  await waitFor(() =>
    expect(server.timeouts.pending(REST_OF_HOLD_MS)).toBeGreaterThan(0),
  );
  // Its document is there once it asks about the edits.
  await waitFor(() => expect(server.open()).toBeGreaterThan(askedBefore), {
    timeout: 5_000,
  });
  expect(server.timeouts.pending(RESTORE_HOLD_MS)).toBe(0);
  server.passes(REST_OF_HOLD_MS);
  server.timeouts.fire(REST_OF_HOLD_MS);

  await showsAndTakesTyping(world, line());
}, 20_000);

it("asks again when the session is replaced between the answer and the end of a composition", async () => {
  const server = await closeWithEdits();
  const composing = { open: true };
  const world = await openWithoutAnswer(
    {
      ...server,
      options: { ...server.options, editorDrain: () => !composing.open },
    },
    line(),
  );
  await server.answer();
  expect(world.rig.snapshot().shown).toEqual(line());

  composing.open = false;
  await newSessionTakesOver(world);
  await showsAndTakesTyping(world, line());
  expect(server.timeouts.pending(PLACING_MS)).toBe(0);

  await waitFor(() => expect(server.open()).toBeGreaterThan(0));
  await server.answer();
  await showsAndTakesTyping(world, EXACT);
}, 20_000);

it("keeps the edits on the device when putting them in takes more than a second", async () => {
  const server = await closeWithEdits();
  const refusing = { now: false };
  let refusals = 0;
  vi.doMock(STAGING, async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay")
      >();
    return {
      ...actual,
      stageBodyObligation: (
        input: Parameters<typeof actual.stageBodyObligation>[0],
      ) => {
        if (refusing.now && input.edits.length > 0) {
          refusals += 1;
          throw new Error("test refuses the placement");
        }
        return actual.stageBodyObligation(input);
      },
    };
  });
  onTestFinished(() => {
    vi.doUnmock(STAGING);
  });
  const world = await openWithoutAnswer(server, line());
  const kept = await journalKeys();
  expect(kept).not.toEqual([]);

  refusing.now = true;
  await server.answer();
  await waitFor(() => expect(refusals).toBeGreaterThan(0));
  await waitFor(() =>
    expect(server.timeouts.pending(PLACING_MS)).toBeGreaterThan(0),
  );
  expect(isClosedToTyping(world)).toBe(true);
  server.passes(PLACING_MS);
  server.timeouts.fire(PLACING_MS);
  await showsAndTakesTyping(world, line());
  expect(await journalKeys()).toEqual(kept);

  // Their time is used up, so no later session closes the page for them.
  await newSessionTakesOver(world);
  await showsAndTakesTyping(world, line());
  expect(await journalKeys()).toEqual(kept);
}, 20_000);
