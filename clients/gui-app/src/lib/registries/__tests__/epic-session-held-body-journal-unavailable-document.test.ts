/**
 * The device keeps edits when the server withdraws the document before it
 * can be shown or the task closes before the document arrives.
 */
import "@/lib/registries/__tests__/epic-session-focus-at-switch-test-support";
import { act, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  line,
  startWorld,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  RESTORE_HOLD_MS,
  endProcess,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import {
  CLOSED_TASK_MS,
  EXACT,
  STARTED_AT,
  closeWith,
  deleteAndType,
  isSaved,
  openBeforeServer,
  openWithoutDocument,
  staysAt,
} from "@/lib/registries/test-support/held-body-late-document";

installHeldBodyJournalSuiteHooks();

/** The servers' answers about what arrived, asked for so far, are delivered. */
async function deliverAll(answers: (() => void)[]): Promise<void> {
  await act(async () => {
    for (const deliver of answers.splice(0)) deliver();
    await Promise.resolve();
  });
}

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
