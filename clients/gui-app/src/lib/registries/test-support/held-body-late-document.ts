/** Start a fresh app with unconfirmed edits and control when its document arrives. */
import { waitFor } from "@testing-library/react";
import { expect, onTestFinished, vi } from "vitest";
import type { ClaimedBody } from "@/lib/persist/held-body-journal";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import type { FirstServer } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  FIRST_ACCOUNT,
  startWorld,
  type World,
  type WorldOptions,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  RESTORE_HOLD_MS,
  WORDS,
  endProcess,
  nextName,
  suite,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { SESSION_RECORDS_WAIT_MS } from "@/stores/epics/open-epic/runtime/session-records";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

export const STARTED_AT = 1_000;
/** What is left of the minute for the answer once the page has opened. */
export const REST_OF_WAIT_MS = SESSION_RECORDS_WAIT_MS - RESTORE_HOLD_MS;
/** How long a task stays loaded after its last tab was closed. */
export const CLOSED_TASK_MS = 30_000;
/** The line with "words" deleted and `WORDS` typed. */
export const EXACT = [`published ${WORDS}`];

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
export async function closeWith(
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

export async function deleteAndType(first: World): Promise<void> {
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
  const taking = Promise.withResolvers<readonly ClaimedBody[]>();
  const opening = startWorld({
    ...kept.options,
    seedGate: document.promise,
    observeHeldBodyTake: taking.resolve,
  });
  const { __getOpenEpicRegistryForTests } =
    await import("@/lib/registries/epic-session-registry");
  const { paragraphTexts } =
    await import("@/lib/registries/test-support/epic-session-held-body-release-rig");
  expect(await taking.promise).toHaveLength(1);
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
export async function openWithoutDocument(
  kept: KeptEdits,
): Promise<LateOpening> {
  return openDocument(kept, "passed");
}

/** The same, with the first server before it has served its document. */
export async function openBeforeServer(
  kept: KeptEdits,
  limit: "passed" | "running",
): Promise<{ opening: LateOpening; server: FirstServer }> {
  const serving = Promise.withResolvers<FirstServer>();
  const opening = await openDocument(
    {
      ...kept,
      options: {
        ...kept.options,
        beforeFirstDocument: serving.resolve,
      },
    },
    limit,
  );
  return { opening, server: await serving.promise };
}

export async function staysAt(
  world: World,
  texts: readonly string[],
): Promise<void> {
  await waitFor(() => expect(world.rig.snapshot().shown).toEqual(texts));
  await world.rig.drive();
  expect(world.rig.snapshot().shown).toEqual(texts);
}

export async function isSaved(
  world: World,
  texts: readonly string[],
): Promise<void> {
  await world.rig.poolAnswersUntilSettled();
  expect(world.rig.snapshot()).toMatchObject({
    shown: texts,
    pool: texts,
    unsynced: false,
  });
  await waitFor(async () => expect(await journalKeys()).toEqual([]));
}
