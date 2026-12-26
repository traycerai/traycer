/** Pool access loss and task deletion purge the device copy. */
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  writesToServers,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  endProcess,
  nextName,
  suite,
  startWorldWhileJournalHeld,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { describe, expect, it } from "vitest";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { waitFor } from "@testing-library/react";

installHeldBodyJournalSuiteHooks();

describe("pool access loss and task deletion", () => {
  it.each([
    ["pool access loss", { accessLost: true }],
    [
      "task deletion",
      {
        epicDeleted: {
          deletedByDisplayName: null,
          deletedByTraycerUserId: null,
        },
      },
    ],
  ] as const)(
    "%s purges an unplaced recovery before the next open",
    async (_label, terminalState) => {
      const name = nextName();
      const faulty = (suite.faulty = installFaultyIndexedDb("cuts"));
      const first = await startWorld({ name, userId: FIRST_ACCOUNT });
      await typeAndNeverConfirm(first);
      endProcess();

      const { world: recovering, release } = await startWorldWhileJournalHeld(
        { name, userId: FIRST_ACCOUNT, startsOnPool: true },
        () => suite.locks.holdQueries(),
      );
      const handle = recovering.peekHandle();
      if (handle === null) throw new Error("expected the recovery session");
      if ("accessLost" in terminalState) faulty.arm((write) => write === 1);
      handle.store.setState(terminalState);
      if ("accessLost" in terminalState)
        handle.store.setState({ accessLost: false });
      await waitFor(async () => expect(await journalKeys()).toEqual([]));
      if ("accessLost" in terminalState)
        expect(faulty.writes()).toBeGreaterThan(1);
      release();
      await recovering.rig.drive();
      expect(recovering.rig.snapshot().shown).toEqual(line());
      endProcess();

      const reopened = await startWorld({ name, userId: FIRST_ACCOUNT });
      await reopened.rig.drive();
      expect(reopened.rig.snapshot().shown).toEqual(line());
      expect(writesToServers(reopened.rig)).toBe(0);
      expect(await journalKeys()).toEqual([]);
    },
    20_000,
  );
});
