/**
 * Device copy of words: the app was closed with words no server confirmed, and
 * after the next start the document itself takes longer than the five seconds a
 * body may stay closed. The words wait on the device for as long as that takes,
 * and the document is shown with them in it.
 *
 * One "world" is one app instance: see `held-body-worlds.ts` and
 * `held-body-journal-suite.ts`.
 */
import "@/lib/registries/__tests__/epic-session-focus-at-switch-test-support";
import { act, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ClaimedBody } from "@/lib/persist/held-body-journal";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import type { FirstServer } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  writesToServers,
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
import { SESSION_RECORDS_WAIT_MS } from "@/stores/epics/open-epic/runtime/session-records";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

installHeldBodyJournalSuiteHooks();

const STARTED_AT = 1_000;
/** What is left of the minute for the answer once the page has opened. */
const REST_OF_WAIT_MS = SESSION_RECORDS_WAIT_MS - RESTORE_HOLD_MS;
/** How long a task stays loaded after its last tab was closed. */
const CLOSED_TASK_MS = 30_000;
/** The line with "words" deleted and `WORDS` typed. */
const EXACT = [`published ${WORDS}`];

interface KeptEdits {
  readonly options: WorldOptions;
  readonly timeouts: CapturedTimeouts;
  /** A word at the end of the line. */
  readonly append: (word: string) => Edit;
}

type Edit = Parameters<World["rig"]["type"]>[0];

/**
 * `typed` is typed in the window and stays on the device when the app is
 * closed. The next run's servers serve documents of their own, with `served`.
 */
async function closeWith(
  typed: (first: World) => Promise<void>,
  recorded: "answered" | "sent" | "nothing",
  served: readonly string[],
): Promise<KeptEdits> {
  const name = nextName();
  const first = await startWorld({ name, userId: FIRST_ACCOUNT });
  await typed(first);
  await waitFor(async () => expect(await journalKeys()).not.toEqual([]));
  if (recorded !== "nothing") first.rig.serversRecordWhatArrived(recorded);
  const { sessionRecords } = first.rig.transportSpy;
  endProcess();

  vi.spyOn(performance, "now").mockReturnValue(STARTED_AT);
  const timeouts = (suite.timeouts = captureTimeouts(
    [RESTORE_HOLD_MS, REST_OF_WAIT_MS, CLOSED_TASK_MS],
    "open-epic/",
  ));
  return {
    timeouts,
    append: (word) => first.edits.append(0, word),
    options: {
      name,
      userId: FIRST_ACCOUNT,
      startsOnPool: true,
      afterRestart: true,
      makeBody: (artifactId, _paragraphs, clientId) =>
        first.paragraphBodyDoc(artifactId, served, clientId + 7777),
      ...(recorded === "nothing" ? {} : { sessionRecords }),
    },
  };
}

async function deleteAndType(first: World): Promise<void> {
  await first.rig.type(first.edits.remove(0, "words"));
  await first.rig.type(first.edits.append(0, WORDS));
}

/** The text of the body at one moment, and whether it takes typing then. */
interface Moment {
  readonly text: readonly string[];
  readonly readOnly: boolean;
}

interface LateOpening {
  readonly handle: OpenEpicStoreHandle;
  /** Every state of the body the person could have seen, from its first. */
  readonly moments: readonly Moment[];
  /** Typed the first moment the body takes typing. */
  readonly pressOnceEditable: (edit: Edit) => void;
  /** The document is served, `afterMs` after the app was started. */
  readonly documentArrives: (afterMs: number) => Promise<World>;
}

/**
 * The app starts again without the document. Five seconds pass, unless the
 * limit for placing the kept edits is left `running`.
 */
async function openDocument(
  kept: KeptEdits,
  limit: "passed" | "running",
): Promise<LateOpening> {
  const { name } = kept.options;
  const artifactId = `spec-${name}`;
  const document = Promise.withResolvers<void>();
  const takes: Promise<readonly ClaimedBody[]>[] = [];
  const opening = startWorld({
    ...kept.options,
    seedGate: document.promise,
    observeHeldBodyTake: (take) => takes.push(take),
  });
  const { __getOpenEpicRegistryForTests } =
    await import("@/lib/registries/epic-session-registry");
  const { paragraphTexts } =
    await import("@/lib/registries/test-support/epic-session-held-body-release-rig");
  await waitFor(() => expect(takes).toHaveLength(1), { timeout: 5_000 });
  expect(await takes[0]).toHaveLength(1);
  // The device has answered; what still runs is the limit for placing.
  await waitFor(() => expect(kept.timeouts.pending(RESTORE_HOLD_MS)).toBe(1));
  const handle = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  if (handle === null) throw new Error("expected the task's session");

  const moments: Moment[] = [];
  let readOnly = false;
  let press: Edit | null = null;
  const look = () => {
    const body = handle.store.getState().getArtifactFragment(artifactId);
    if (body === null) return;
    moments.push({ text: paragraphTexts(body), readOnly });
    if (readOnly || press === null) return;
    const edit = press;
    press = null;
    edit(body);
  };
  const stopWriter = handle.registerBodyWriter?.(artifactId, (suspended) => {
    readOnly = suspended;
    look();
  });
  const stopLooking = handle.store.subscribe(look);
  onTestFinished(() => {
    stopWriter?.();
    stopLooking();
  });

  if (limit === "passed") {
    kept.timeouts.fire(RESTORE_HOLD_MS);
    expect(moments).toEqual([]);
  }
  return {
    handle,
    moments,
    pressOnceEditable: (edit) => {
      press = edit;
    },
    documentArrives: async (afterMs) => {
      vi.spyOn(performance, "now").mockReturnValue(STARTED_AT + afterMs);
      document.resolve();
      return opening;
    },
  };
}

/** The app starts again, and five seconds pass without the document. */
async function openWithoutDocument(kept: KeptEdits): Promise<LateOpening> {
  return openDocument(kept, "passed");
}

/** The same, with the first server before it has served its document. */
async function openBeforeServer(
  kept: KeptEdits,
  limit: "passed" | "running",
): Promise<{ opening: LateOpening; server: FirstServer }> {
  const servers: FirstServer[] = [];
  const opening = await openDocument(
    {
      ...kept,
      options: {
        ...kept.options,
        beforeFirstDocument: (server) => servers.push(server),
      },
    },
    limit,
  );
  await waitFor(() => expect(servers).toHaveLength(1), { timeout: 5_000 });
  const [server] = servers;
  return { opening, server };
}

/** The servers' answers about what arrived, asked for so far, are delivered. */
async function deliverAll(answers: (() => void)[]): Promise<void> {
  await act(async () => {
    for (const deliver of answers.splice(0)) deliver();
    await Promise.resolve();
  });
}

async function staysAt(world: World, texts: readonly string[]): Promise<void> {
  await waitFor(() => expect(world.rig.snapshot().shown).toEqual(texts));
  await world.rig.drive();
  expect(world.rig.snapshot().shown).toEqual(texts);
}

async function isSaved(world: World, texts: readonly string[]): Promise<void> {
  await world.rig.poolAnswersUntilSettled();
  expect(world.rig.snapshot()).toMatchObject({
    shown: texts,
    pool: texts,
    unsynced: false,
  });
  await waitFor(async () => expect(await journalKeys()).toEqual([]));
}

describe("the document comes after the five seconds", () => {
  it.each([12_000, 60_000])(
    "is shown with the kept edits from its first moment when it comes after %i ms",
    async (afterMs) => {
      const kept = await closeWith(deleteAndType, "answered", line());
      const opening = await openWithoutDocument(kept);

      const world = await opening.documentArrives(afterMs);

      await staysAt(world, EXACT);
      expect(opening.moments[0]?.text).toEqual(EXACT);
      expect(
        opening.moments.filter(({ text }) => text[0] !== EXACT[0]),
      ).toEqual([]);
      await isSaved(world, EXACT);
    },
    20_000,
  );

  it("takes the first key only when the kept edits are in it", async () => {
    const kept = await closeWith(deleteAndType, "answered", line());
    const opening = await openWithoutDocument(kept);
    const textAtKey: string[] = [];
    opening.pressOnceEditable((body) => {
      textAtKey.push(opening.moments.at(-1)?.text.join() ?? "");
      kept.append(MORE)(body);
    });

    const world = await opening.documentArrives(12_000);

    const both = [`published ${WORDS} ${MORE}`];
    await staysAt(world, both);
    expect(textAtKey).toEqual(EXACT);
    await isSaved(world, both);
  }, 20_000);

  it.each(["answered", "nothing"] as const)(
    "puts the last letter back into its word when the server states %s",
    async (recorded) => {
      const kept = await closeWith(
        async (first) => {
          await first.rig.type(first.edits.append(0, "Zu"));
          await first.rig.poolAnswersUntilSettled();
          await waitFor(async () => expect(await journalKeys()).toEqual([]));
          await first.rig.type(first.edits.suffix(0, "g"));
        },
        recorded,
        line("Zu"),
      );
      const opening = await openWithoutDocument(kept);

      const world = await opening.documentArrives(12_000);

      await staysAt(world, line("Zug"));
      expect(opening.moments[0]?.text).toEqual(line("Zug"));
      await isSaved(world, line("Zug"));
    },
    20_000,
  );

  it("doubles nothing when the edits had reached the server after all", async () => {
    const kept = await closeWith(
      (first) => first.rig.type(first.edits.append(0, WORDS)),
      "sent",
      line(WORDS),
    );
    const opening = await openWithoutDocument(kept);

    const world = await opening.documentArrives(12_000);

    await staysAt(world, line(WORDS));
    expect(writesToServers(world.rig)).toBe(0);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
  }, 20_000);

  it("opens after five more seconds when the server then does not say what arrived, and gets the edits with the answer", async () => {
    const kept = await closeWith(deleteAndType, "answered", line());
    const answers: (() => void)[] = [];
    const opening = await openWithoutDocument({
      ...kept,
      options: {
        ...kept.options,
        deliverSessionRecords: (deliver) => answers.push(deliver),
      },
    });

    const arriving = opening.documentArrives(12_000);
    await waitFor(() => expect(answers.length).toBeGreaterThan(0));
    expect(opening.moments).toEqual([]);
    kept.timeouts.fire(RESTORE_HOLD_MS);
    const world = await arriving;
    await staysAt(world, line());
    await waitFor(() =>
      expect(kept.timeouts.pending(REST_OF_WAIT_MS)).toBeGreaterThan(0),
    );
    await act(async () => {
      for (const deliver of answers.splice(0)) deliver();
      await Promise.resolve();
    });

    await staysAt(world, EXACT);
    await isSaved(world, EXACT);
  }, 20_000);
});

describe("a document that came is given up before it is shown", () => {
  it("does not take an answer its request was too late for as the document's arrival", async () => {
    const kept = await closeWith(deleteAndType, "answered", line());
    const { opening, server } = await openBeforeServer(kept, "passed");

    // The server serves the document and withdraws it while the app's request
    // for it is still on its way.
    const release = server.holdRequests();
    await server.serve();
    await server.withdraw();
    await release();
    expect(opening.moments).toEqual([]);
    // Nothing came that the kept edits could be placed in: no new limit runs.
    expect(kept.timeouts.pending(RESTORE_HOLD_MS)).toBe(0);

    const world = await opening.documentArrives(12_000);

    await staysAt(world, EXACT);
    expect(opening.moments[0]?.text).toEqual(EXACT);
    await isSaved(world, EXACT);
  }, 20_000);

  it.each([
    ["after", "passed"],
    ["within", "running"],
  ] as const)(
    "is shown with the kept edits when it came %s the five seconds, was withdrawn while the server was asked what arrived, and comes again",
    async (_when, limit) => {
      const kept = await closeWith(deleteAndType, "answered", line());
      const answers: (() => void)[] = [];
      const { opening, server } = await openBeforeServer(
        {
          ...kept,
          options: {
            ...kept.options,
            deliverSessionRecords: (deliver) => answers.push(deliver),
          },
        },
        limit,
      );

      await server.serve();
      await waitFor(() => expect(answers.length).toBeGreaterThan(0));
      await server.withdraw();
      kept.timeouts.fire(RESTORE_HOLD_MS);
      await deliverAll(answers);
      expect(opening.moments).toEqual([]);

      const arriving = opening.documentArrives(12_000);
      await waitFor(() => expect(answers.length).toBeGreaterThan(0));
      await deliverAll(answers);
      const world = await arriving;

      await staysAt(world, EXACT);
      expect(opening.moments[0]?.text).toEqual(EXACT);
      await isSaved(world, EXACT);
    },
    20_000,
  );
});

describe("the document has not come yet", () => {
  it("keeps the edits on the device without an end, and the next start places them", async () => {
    const kept = await closeWith(deleteAndType, "answered", line());
    const onDevice = await journalKeys();
    const opening = await openWithoutDocument(kept);

    vi.spyOn(performance, "now").mockReturnValue(STARTED_AT + 3_600_000);
    expect(kept.timeouts.pending(RESTORE_HOLD_MS)).toBe(0);
    expect(opening.moments).toEqual([]);
    expect(opening.handle.hasUnsyncableBodyWork?.()).toBe(false);
    expect(await journalKeys()).toEqual(onDevice);
    endProcess();

    const next = await startWorld(kept.options);
    await staysAt(next, EXACT);
    await isSaved(next, EXACT);
  }, 20_000);

  it("keeps the edits on the device when the person closes the task, and the next opening places them", async () => {
    const kept = await closeWith(deleteAndType, "answered", line());
    const onDevice = await journalKeys();
    const opening = await openWithoutDocument(kept);
    const { closeTestEpicTab } =
      await import("@/lib/registries/test-support/epic-session-controller-test-support");
    const { __getOpenEpicRegistryForTests } =
      await import("@/lib/registries/epic-session-registry");

    act(() => closeTestEpicTab(`tab-${kept.options.name}`));
    act(() => {
      kept.timeouts.fire(CLOSED_TASK_MS);
    });
    expect(
      __getOpenEpicRegistryForTests().peek(opening.handle.epicId),
    ).toBeNull();
    expect(await journalKeys()).toEqual(onDevice);

    const next = await startWorld(kept.options);
    await staysAt(next, EXACT);
    await isSaved(next, EXACT);
  }, 20_000);
});
