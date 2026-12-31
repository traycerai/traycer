/**
 * Device copy of words: accounts, sign-out and Clear local app state.
 *
 * One "world" is one app instance: fresh modules, so a fresh registry,
 * controller, stores and journal (see `held-body-worlds.ts`). A process end
 * abandons a world without running any of its teardown, keeps the IndexedDB,
 * and lets go of the locks the world held. The shared hooks and helpers are in
 * `held-body-journal-suite.ts`.
 */
import {
  FIRST_ACCOUNT,
  SECOND_ACCOUNT,
  line,
  startWorld,
  writesToServers,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  MORE,
  WORDS,
  endProcess,
  nextName,
  startWorldWhileJournalHeld,
  suite,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { act, render, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { deleteDatabaseWhenClosed } from "@/lib/composer/__tests__/fake-idb";
import { describe, expect, it, vi } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";

installHeldBodyJournalSuiteHooks();

describe("accounts, sign-out and Clear local app state", () => {
  /** Clear local app state in another window deletes the journal's database. */
  async function clearJournal(): Promise<void> {
    await deleteDatabaseWhenClosed("traycer-gui-app:held-body-journal");
  }

  it("Another account opening the task neither sees nor saves them; the first account's next open places them", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const recordsBefore = await journalKeys();
    endProcess();

    const other = await startWorld({ name, userId: SECOND_ACCOUNT });
    expect(other.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(other.rig)).toBe(0);
    expect(await journalKeys()).toEqual(recordsBefore);
    endProcess();

    const again = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(again.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await again.rig.poolAnswers(undefined, undefined);
    expect(again.rig.snapshot().pool).toEqual(line(WORDS));
  }, 20_000);

  it("Sign-out keeps the device copy; the same account's next open places it", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const recordsBefore = await journalKeys();

    render(createElement(first.Bridge, { children: null }));
    act(() => first.authStore.getState().setSignedOut());
    await waitFor(() => expect(first.peekSession(first.epicId)).toBeNull());
    expect(await journalKeys()).toEqual(recordsBefore);

    // The same account signs in again in the same app instance.
    const reopened = await first.open();
    await waitFor(() => expect(reopened.snapshot().shown).toEqual(line(WORDS)));
    await reopened.poolAnswers(undefined, undefined);
    const end = reopened.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(first.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("Sign-out forgets where the window placed its edits, and what is typed after it is placed once", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    // Placed on a computer that never confirms it, then on a second pool.
    await first.rig.type(first.edits.append(0, WORDS));
    await first.rig.poolLeaves();
    first.rig.computerStopsAnswering();
    await first.rig.computerSeeds({ paragraphs: line(), position: 72 });
    await first.rig.drive();
    await first.rig.secondPoolSeeds(line(), 73);
    await first.rig.drive();
    await waitFor(async () => expect(await journalKeys()).toEqual([]));

    render(createElement(first.Bridge, { children: null }));
    act(() => first.authStore.getState().setSignedOut());
    await waitFor(() => expect(first.peekSession(first.epicId)).toBeNull());

    const reopened = await first.open();
    await reopened.type(first.edits.append(0, MORE));
    await reopened.poolLeaves();
    reopened.serversRecordWhatArrived("answered");
    const asked = vi.spyOn(reopened.transportSpy.sessionRecords, "get");
    await reopened.computerSeeds({ paragraphs: line(), position: 74 });
    await reopened.drive();
    expect(reopened.computerSaved()).toEqual(line(MORE));
    expect(new Set(asked.mock.calls.flat())).toEqual(
      new Set([`${name}-pool-guid`]),
    );
  }, 20_000);

  it("Words placed twice before sign-out and never confirmed come back once", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await first.rig.type(first.edits.append(0, WORDS));
    await first.rig.poolLeaves();
    first.rig.computerStopsAnswering();
    await first.rig.computerSeeds({ paragraphs: line(), position: 72 });
    await first.rig.drive();
    first.rig.holdSecondPoolAnswer();
    await first.rig.secondPoolSeeds(line(), 73);
    await waitFor(async () => {
      await first.rig.drive();
      expect(first.rig.computerSaved()).toEqual(line(WORDS));
    });

    render(createElement(first.Bridge, { children: null }));
    act(() => first.authStore.getState().setSignedOut());
    await waitFor(() => expect(first.peekSession(first.epicId)).toBeNull());
    expect((await journalKeys()).length).toBeGreaterThan(0);

    const reopened = await first.open();
    await waitFor(() => expect(reopened.snapshot().shown).toEqual(line(WORDS)));
    await reopened.poolLeaves();
    await reopened.computerSeeds({ paragraphs: line(), position: 74 });
    await reopened.drive();
    expect(reopened.computerSaved()).toEqual(line(WORDS));
    expect(reopened.snapshot().shown).toEqual(line(WORDS));
  }, 20_000);

  it("An expired sign-in whose renewal is refused keeps the device copy", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const recordsBefore = await journalKeys();

    // A refused renewal ends the cloud session and holds the stored identity:
    // the auth service moves the store to `unverified` for the same account.
    render(createElement(first.Bridge, { children: null }));
    act(() =>
      first.authStore.getState().setUnverifiedSession(
        {
          userId: FIRST_ACCOUNT,
          userName: FIRST_ACCOUNT,
          email: FIRST_ACCOUNT,
        },
        { userId: FIRST_ACCOUNT, username: FIRST_ACCOUNT },
      ),
    );
    expect(first.authStore.getState().status).toBe("unverified");
    expect(await journalKeys()).toEqual(recordsBefore);
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("a write pending at sign-out is kept for the same account, and another account never sees it", async () => {
    const name = nextName();
    const { world: first, release } = await startWorldWhileJournalHeld(
      { name, userId: FIRST_ACCOUNT },
      () => suite.locks.holdGrants(),
    );
    first.bindAccount(FIRST_ACCOUNT);
    await first.rig.type(first.edits.append(0, WORDS));
    expect(await journalKeys()).toEqual([]);

    render(createElement(first.Bridge, { children: null }));
    act(() => {
      first.authStore.getState().setSignedOut();
      first.bindAccount(null);
    });
    await waitFor(() => expect(first.peekSession(first.epicId)).toBeNull());
    release();
    await waitFor(async () =>
      expect((await journalKeys()).length).toBeGreaterThan(0),
    );

    // The same account signs in again and opens the task.
    first.bindAccount(FIRST_ACCOUNT);
    const reopened = await first.open();
    await waitFor(() => expect(reopened.snapshot().shown).toEqual(line(WORDS)));
    await reopened.poolAnswers(undefined, undefined);
    expect(reopened.snapshot().pool).toEqual(line(WORDS));
    endProcess();

    const other = await startWorld({ name, userId: SECOND_ACCOUNT });
    expect(other.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(other.rig)).toBe(0);
  }, 20_000);

  it("a Clear in another window leaves this window keeping its words: they are on the device and placed once by the next open", async () => {
    const name = nextName();
    const cleared = await startWorld({ name, userId: FIRST_ACCOUNT });
    const kept = await startWorld({ name, userId: FIRST_ACCOUNT });
    await kept.rig.drive();
    await clearJournal();
    expect(cleared.rig.snapshot().shown).toEqual(line());

    await typeAndNeverConfirm(kept);
    endProcess();

    const next = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() => expect(next.rig.snapshot().shown).toEqual(line(WORDS)));
    await next.rig.poolAnswers(undefined, undefined);
    const end = next.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(next.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("a Clear in another window removes a kept cut for good: no record of it comes back, and its words stay in memory unsent", async () => {
    const name = nextName();
    const other = await startWorld({ name, userId: FIRST_ACCOUNT });
    const typing = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(typing);
    await clearJournal();
    await typing.rig.drive();

    expect(await journalKeys()).toEqual([]);
    expect(typing.rig.snapshot().shown).toEqual(line(WORDS));
    expect(typing.rig.poolDelivery()).toMatchObject({ owed: true });
    expect(other.rig.snapshot().shown).toEqual(line());
  }, 20_000);
});
