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
import { describe, expect, it } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  line,
  writesToServers,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  MORE,
  RESTORE_HOLD_MS,
  WORDS,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import {
  EXACT,
  REST_OF_WAIT_MS,
  closeWith,
  deleteAndType,
  isSaved,
  openWithoutDocument,
  staysAt,
} from "@/lib/registries/test-support/held-body-late-document";

installHeldBodyJournalSuiteHooks();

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
