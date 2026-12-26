/**
 * Device copy of words: the app was closed with words and a deletion no server
 * confirmed, and the server takes long to say whether they arrived. The page
 * opens without them after five seconds, and they come into the open page once
 * the server has answered, or a minute after the question.
 *
 * One "world" is one app instance: see `held-body-worlds.ts` and
 * `held-body-journal-suite.ts`.
 */
import "@/lib/registries/__tests__/epic-session-focus-at-switch-test-support";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { nextFakeWebLocksClient } from "@/lib/persist/test-support/fake-web-locks";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import {
  FIRST_ACCOUNT,
  MINORS,
  line,
  startWorld,
  type World,
  type WorldOptions,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  MORE,
  RESTORE_HOLD_MS,
  WORDS,
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
  suite,
} from "@/lib/registries/test-support/held-body-journal-suite";
import type { FocusRig } from "@/lib/registries/test-support/epic-session-focus-at-switch-rig";
import type { RecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import { SESSION_RECORDS_WAIT_MS } from "@/stores/epics/open-epic/runtime/session-records";

installHeldBodyJournalSuiteHooks();

/** What is left of the minute once the page has opened. */
const REST_OF_WAIT_MS = SESSION_RECORDS_WAIT_MS - RESTORE_HOLD_MS;
/** The page's one line with the words and deletion applied. */
const EXACT = ["published vn2b"];

interface SlowServer {
  readonly options: WorldOptions;
  readonly timeouts: CapturedTimeouts;
  /** Questions the server has not answered yet. */
  readonly open: () => number;
  /** The server answers all of them. */
  readonly answer: () => Promise<void>;
}

/**
 * The person deleted "words" and typed `WORDS`, and the app was closed before
 * the server had either. The next run is on a server that keeps its answers.
 */
async function closeWithEdits(): Promise<SlowServer> {
  const name = nextName();
  const first = await startWorld({ name, userId: FIRST_ACCOUNT });
  await first.rig.type(first.edits.remove(0, "words"));
  await first.rig.type(first.edits.append(0, WORDS));
  await waitFor(async () => expect(await journalKeys()).not.toEqual([]));
  first.rig.serversRecordWhatArrived("answered");
  const { sessionRecords } = first.rig.transportSpy;
  endProcess();

  vi.spyOn(performance, "now").mockReturnValue(1_000);
  const timeouts = (suite.timeouts = captureTimeouts(
    [RESTORE_HOLD_MS, REST_OF_WAIT_MS, 2_000],
    "open-epic/",
  ));
  const waiting: (() => void)[] = [];
  return {
    timeouts,
    open: () => waiting.length,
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
      makeBody: (artifactId, paragraphs, clientId) =>
        first.paragraphBodyDoc(artifactId, paragraphs, clientId + 7777),
      sessionRecords,
      deliverSessionRecords: (deliver) => waiting.push(deliver),
    },
  };
}

/** The app starts again, and five seconds pass without an answer. */
async function openWithoutAnswer(
  server: SlowServer,
  options: Partial<WorldOptions>,
): Promise<World> {
  const opening = startWorld({ ...server.options, ...options });
  await waitFor(() => expect(server.open()).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  server.timeouts.fire(RESTORE_HOLD_MS);
  const world = await opening;
  await waitFor(() => expect(world.rig.snapshot().shown).toEqual(line()));
  await waitFor(() =>
    expect(server.timeouts.pending(REST_OF_WAIT_MS)).toBeGreaterThan(0),
  );
  return world;
}

/** The device takes none of its notes until they are released. */
async function holdNotes(): Promise<{
  readonly asked: () => boolean;
  readonly release: () => void;
}> {
  const { heldBodyJournal } = await import("@/lib/persist/held-body-journal");
  const { promise, resolve } = Promise.withResolvers<void>();
  let held = true;
  const beginPlacing = heldBodyJournal.beginPlacing.bind(heldBodyJournal);
  const spy = vi
    .spyOn(heldBodyJournal, "beginPlacing")
    .mockImplementation((...note) => {
      const noted = beginPlacing(...note);
      return held ? promise : noted;
    });
  return {
    asked: () => spy.mock.calls.length > 0,
    release: () => {
      held = false;
      resolve();
    },
  };
}

async function shows(world: World, texts: readonly string[]): Promise<void> {
  await waitFor(() => expect(world.rig.snapshot().shown).toEqual(texts));
  await world.rig.drive();
  expect(world.rig.snapshot().shown).toEqual(texts);
}

it("places the edits exactly in the open page when the answer comes late", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, {});
  expect(world.rig.snapshot().suspensions.at(-1) ?? "").not.toContain("true");

  await server.answer();

  await shows(world, EXACT);
  await world.rig.poolAnswersUntilSettled();
  expect(world.rig.snapshot()).toMatchObject({ pool: EXACT, unsynced: false });
  await waitFor(async () => expect(await journalKeys()).toEqual([]));
}, 20_000);

it("names no saved version for edits kept from an earlier run, as nothing says when they were typed", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, {
    minors: { pool: 8, computer: 8 },
  });
  const { heldSinceAsked } = world.rig.transportSpy;
  expect(heldSinceAsked.length).toBeGreaterThan(0);
  expect(heldSinceAsked.every((version) => version === undefined)).toBe(true);
}, 20_000);

it("saves what the person types meanwhile, and keeps it when the edits come", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, {});

  await world.rig.type(world.edits.append(0, MORE));
  await shows(world, line(MORE));
  await world.rig.poolAnswersUntilSettled();
  expect(world.rig.snapshot().pool).toEqual(line(MORE));
  await server.answer();

  await waitFor(() =>
    expect(world.rig.snapshot().shown?.join()).toContain(WORDS),
  );
  await world.rig.poolAnswersUntilSettled();
  const { shown, pool } = world.rig.snapshot();
  expect(pool).toEqual(shown);
  expect(shown).toHaveLength(1);
  expect(world.occurrences(pool, WORDS)).toBe(1);
  expect(world.occurrences(pool, MORE)).toBe(1);
  expect(world.occurrences(pool, "words")).toBe(0);
}, 20_000);

it("places the words and deletion in an unchanged line a minute after the question without an answer", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, {});

  server.timeouts.fire(REST_OF_WAIT_MS);

  await shows(world, EXACT);
  await world.rig.poolAnswersUntilSettled();
  expect(world.rig.snapshot().pool).toEqual(EXACT);
}, 20_000);

it("asks again while others change the document, and after the minute repeats no deletion", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, {});

  let theirs = "";
  for (let round = 0; round < 5; round += 1) {
    theirs += ".";
    await world.rig.poolEdits((body) => {
      world.edits.append(0, ".")(body);
    });
    await server.answer();
    await waitFor(() => expect(server.open()).toBeGreaterThan(0), {
      timeout: 5_000,
    });
    expect(world.rig.snapshot().shown?.join()).not.toContain(WORDS);
  }
  server.timeouts.fire(REST_OF_WAIT_MS);

  await waitFor(() =>
    expect(world.rig.snapshot().shown?.join()).toContain(WORDS),
  );
  const shown = world.rig.snapshot().shown ?? [];
  expect(world.occurrences(shown, WORDS)).toBe(1);
  expect(world.occurrences(shown, "words")).toBe(1);
  expect(shown.join().split(".").length - 1).toBe(theirs.length);
}, 20_000);

it("asks again after the connection was lost during the wait", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, {});

  world.rig.sameComputerAway();
  await server.answer();
  await shows(world, line());
  await world.rig.sameServerComesBack();
  await waitFor(() => expect(server.open()).toBeGreaterThan(0));
  expect(world.rig.snapshot().shown).toEqual(line());
  expect(world.rig.snapshot().suspensions.at(-1) ?? "").not.toContain("true");

  await server.answer();
  await shows(world, EXACT);
}, 20_000);

it("does not start the minute again after a lost connection", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, {});

  world.rig.sameComputerAway();
  vi.spyOn(performance, "now").mockReturnValue(1_000 + REST_OF_WAIT_MS);
  await world.rig.sameServerComesBack();

  await shows(world, EXACT);
}, 20_000);

/** The answer comes while the person is composing a character. */
async function answerWhileComposing(server: SlowServer): Promise<{
  readonly world: World;
  readonly endComposition: () => void;
}> {
  const composing = { open: true };
  const editors: RecordingBodyEditorHandoff[] = [];
  const world = await openWithoutAnswer(server, {
    editorDrain: () => !composing.open,
    onEditorHandoff: (editor) => editors.push(editor),
  });
  await server.answer();
  await shows(world, line());
  expect(world.rig.snapshot().suspensions.at(-1) ?? "").not.toContain("true");
  return {
    world,
    endComposition: () => {
      composing.open = false;
      act(() => {
        for (const editor of editors) editor.notifyInputSettled();
      });
    },
  };
}

it("waits for the end of a composition before it places the edits", async () => {
  const server = await closeWithEdits();
  const { world, endComposition } = await answerWhileComposing(server);
  endComposition();
  await shows(world, EXACT);
}, 20_000);

it("repeats no deletion when someone changed the document between the answer and the end of a composition", async () => {
  const server = await closeWithEdits();
  const { world, endComposition } = await answerWhileComposing(server);
  await world.rig.poolEdits(world.edits.append(0, "theirs"));
  endComposition();
  await shows(world, [...line("theirs"), `published ${WORDS}`]);
}, 20_000);

it("asks again when the connection was lost between the answer and the end of a composition", async () => {
  const server = await closeWithEdits();
  const { world, endComposition } = await answerWhileComposing(server);
  world.rig.sameComputerAway();
  await world.rig.sameServerComesBack();
  expect(server.open()).toBe(0);
  endComposition();
  await waitFor(() => expect(server.open()).toBeGreaterThan(0));
  await server.answer();
  await shows(world, EXACT);
}, 20_000);

it("goes on waiting when the page is opened a second time meanwhile", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, {});
  const { suspensions } = world.rig.snapshot();

  act(() => {
    onTestFinished(
      world
        .peekHandle()
        ?.store.getState()
        .acquireArtifactBodyLease(world.artifactId) ?? (() => undefined),
    );
  });
  await shows(world, line());
  expect(world.rig.snapshot().suspensions).toEqual(suspensions);

  // The answer comes longer after the second opening than a body may stay
  // closed, and the device takes a moment for its note.
  vi.spyOn(performance, "now").mockReturnValue(1_000 + 2 * RESTORE_HOLD_MS);
  const note = await holdNotes();
  await server.answer();
  await waitFor(() => expect(note.asked()).toBe(true));
  await shows(world, line());
  note.release();
  await shows(world, EXACT);
}, 20_000);

it("keeps the page open while the device hangs with its note, and then places the edits", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, {});
  const note = await holdNotes();

  await server.answer();
  await waitFor(() => expect(note.asked()).toBe(true));
  await shows(world, line());
  expect(world.rig.snapshot().suspensions.at(-1) ?? "").not.toContain("true");
  await world.rig.type(world.edits.append(0, MORE));
  await shows(world, line(MORE));

  // Every limit of five seconds that runs now ends, in the order they began.
  server.timeouts.fire(RESTORE_HOLD_MS);

  await waitFor(() =>
    expect(world.rig.snapshot().shown?.join()).toContain(WORDS),
  );
  await world.rig.poolAnswersUntilSettled();
  const { shown, pool } = world.rig.snapshot();
  expect(pool).toEqual(shown);
  expect(shown).toHaveLength(1);
  expect(world.occurrences(pool, WORDS)).toBe(1);
  expect(world.occurrences(pool, MORE)).toBe(1);
}, 20_000);

/** The app starts again with the document's real tile on screen. */
async function openTile(options: WorldOptions): Promise<FocusRig> {
  nextFakeWebLocksClient();
  vi.resetModules();
  const { prepareHeldBodyReleaseWorld } =
    await import("@/lib/registries/test-support/epic-session-held-body-release-rig");
  const { openFocusRig } =
    await import("@/lib/registries/test-support/epic-session-focus-at-switch-rig");
  onTestFinished(prepareHeldBodyReleaseWorld());
  return openFocusRig({
    ...options,
    paragraphs: line(),
    minors: MINORS,
    staysOnComputer: false,
  });
}

it("leaves the caret where the person has it", async () => {
  const server = await closeWithEdits();
  const opening = openTile(server.options);
  await waitFor(() => expect(server.open()).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  server.timeouts.fire(RESTORE_HOLD_MS);
  const page = await opening;
  await waitFor(() => expect(page.text()).toEqual(line()));

  await page.clickInto(0, "publ".length);
  await page.press("X");
  await server.answer();

  await waitFor(() => expect(page.text()).toEqual(["publXished vn2b"]));
  expect(page.focusOwner()).toBe("editor");
  expect(page.caret()).toEqual({ paragraph: 0, offset: 5, selected: "" });
  await page.press("Y");
  expect(page.text()).toEqual(["publXYished vn2b"]);
}, 20_000);

it.each(["page", "app"])(
  "keeps the edits on the device when the %s is closed before the answer",
  async (closed) => {
    const server = await closeWithEdits();
    const world = await openWithoutAnswer(server, {});
    const kept = await journalKeys();
    expect(kept).not.toEqual([]);

    if (closed === "page") world.closeTab();
    else endProcess();
    await server.answer();
    expect(await journalKeys()).toEqual(kept);

    const next = startWorld({
      ...server.options,
      deliverSessionRecords: queueMicrotask,
    });
    const reopened = await next;
    await waitFor(() =>
      expect(reopened.rig.snapshot().shown?.at(-1)).toBe(EXACT[0]),
    );
    expect(
      reopened.occurrences(reopened.rig.snapshot().shown ?? [], WORDS),
    ).toBe(1);
  },
  20_000,
);

it("opens the page after five seconds when the answer took three and the device takes no note, and trusts no note then", async () => {
  const server = await closeWithEdits();
  const opening = startWorld(server.options);
  await waitFor(() => expect(server.open()).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  const { heldBodyJournal } = await import("@/lib/persist/held-body-journal");
  vi.spyOn(heldBodyJournal, "beginPlacing").mockReturnValue(
    new Promise(() => undefined),
  );
  const distrust = vi.spyOn(heldBodyJournal, "distrustPlaces");

  vi.spyOn(performance, "now").mockReturnValue(4_000);
  await server.answer();
  await waitFor(() =>
    expect(server.timeouts.pending(2_000)).toBeGreaterThan(0),
  );
  expect(distrust).not.toHaveBeenCalled();
  server.timeouts.fire(2_000);

  expect(distrust).toHaveBeenCalled();
  await shows(await opening, EXACT);
}, 20_000);

/** What a mounted page is told about its kept edits, from now on. */
function watchWaiting(world: World, artifactId: string): readonly boolean[] {
  const told: boolean[] = [];
  renderHook(() => {
    told.push(world.registry.useHasWaitingHeldEdits(world.epicId, artifactId));
  });
  return told;
}

it("says that the page's edits wait until they are placed, and says it of no other page", async () => {
  const server = await closeWithEdits();
  const world = await openWithoutAnswer(server, {});
  const page = watchWaiting(world, world.artifactId);
  const other = watchWaiting(world, "another-page");
  expect(page).toEqual([true]);

  await server.answer();
  await shows(world, EXACT);

  await waitFor(() => expect(page.at(-1)).toBe(false));
  expect(other).not.toContain(true);
}, 20_000);

it("says of no page that its edits wait when the device kept none", async () => {
  const world = await startWorld({ name: nextName(), userId: FIRST_ACCOUNT });
  const page = watchWaiting(world, world.artifactId);

  await world.rig.type(world.edits.append(0, WORDS));
  await waitFor(async () => expect(await journalKeys()).not.toEqual([]));
  await world.rig.poolAnswersUntilSettled();

  expect(page).not.toContain(true);
}, 20_000);

const UNSAVED = "Your latest changes aren't saved yet.";

it("tells the person that the edits aren't saved while they wait, until the server has them", async () => {
  const server = await closeWithEdits();
  const opening = openTile(server.options);
  await waitFor(() => expect(server.open()).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  server.timeouts.fire(RESTORE_HOLD_MS);
  const page = await opening;
  await waitFor(() => expect(page.text()).toEqual(line()));
  await screen.findByText(UNSAVED, undefined, { timeout: 5_000 });

  await server.answer();
  await waitFor(() => expect(page.text()).toEqual(EXACT));
  await page.servers.poolAnswersUntilSettled();

  await waitFor(() => expect(screen.queryByText(UNSAVED)).toBeNull());
  expect(page.servers.snapshot()).toMatchObject({
    pool: EXACT,
    unsynced: false,
  });
}, 20_000);
