/**
 * Device copy of words: records given back unplaced: at a leave, and into a replaced session.
 *
 * One "world" is one app instance: fresh modules, so a fresh registry,
 * controller, stores and journal (see `held-body-worlds.ts`). A process end
 * abandons a world without running any of its teardown, keeps the IndexedDB,
 * and lets go of the locks the world held. The shared hooks and helpers are in
 * `held-body-journal-suite.ts`.
 */
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  MORE,
  WORDS,
  endProcess,
  holdInstalls,
  nextName,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { paragraphTexts } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { act, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";

installHeldBodyJournalSuiteHooks();

describe("records given back unplaced: at a leave, and into a replaced session", () => {
  it("saves new offline words after reopening with a peer’s placed edit still owed", async () => {
    const options = {
      name: nextName(),
      userId: FIRST_ACCOUNT,
      companionParagraphs: line(),
    };
    const writer = await startWorld(options);
    await typeAndNeverConfirm(writer);
    await writer.rig.poolAnswers(undefined, undefined);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));

    const peer = await startWorld(options);
    await peer.rig.typeCompanion(peer.edits.append(0, MORE));
    await waitFor(async () => expect(await journalKeys()).toHaveLength(1));
    peer.registry.releaseOpenEpicSession(peer.epicId);
    const companion = writer.companionArtifactId;
    if (!companion) throw new Error("expected the peer’s document");
    await waitFor(() => {
      const fragment = writer
        .peekHandle()
        ?.store.getState()
        .getArtifactFragment(companion);
      expect(fragment && paragraphTexts(fragment)).toEqual(line(MORE));
    });

    const registry = writer.registry.__getOpenEpicRegistryForTests();
    registry.release(writer.epicId, "keep", null);
    expect(registry.hasUnsyncedEdits(writer.epicId)).toBe(true);
    const reopened = await writer.open();
    await reopened.poolLeaves();
    await reopened.type(writer.edits.append(0, "later"));
    expect(reopened.poolDelivery().owed).toBe(true);
    await waitFor(async () => expect(await journalKeys()).toHaveLength(2));
    endProcess();

    const afterRestart = await startWorld(options);
    await waitFor(() =>
      expect(afterRestart.rig.snapshot().shown).toEqual(line("later")),
    );
  }, 20_000);

  it("a give-back at an involuntary leave of a task whose own words are still unsent hands off only the given-back words, so the window's discard reaches its own", async () => {
    const name = nextName();
    // A holds its own words W unsent.
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const ownRecords = (await journalKeys()).length;
    // C types its own words and closes the task: they are handed off to A,
    // whose install of them never lands, so their placement is pending.
    const sender = await startWorld({ name, userId: FIRST_ACCOUNT });
    await sender.rig.type(sender.edits.append(0, MORE));
    await waitFor(async () =>
      expect((await journalKeys()).length).toBeGreaterThan(ownRecords),
    );
    const answer = holdInstalls(first);
    sender.registry.releaseOpenEpicSession(sender.epicId);
    await waitFor(() =>
      expect(first.rig.snapshot().suspensions).toEqual([
        `${POOL_HOST_ID}:true`,
      ]),
    );
    // B has the task open and takes nothing while A holds its words.
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    const heldRecords = (await journalKeys()).length;

    // A's ownership claim is denied: the controller's involuntary leave
    // (epic-session-controller.ts) releases the session with "keep".
    const registry = first.registry.__getOpenEpicRegistryForTests();
    registry.release(first.epicId, "keep", null);
    expect(registry.peek(first.epicId)).toBeNull();
    expect(registry.hasUnsyncedEdits(first.epicId)).toBe(true);
    // The session's disposal ended the pending placement unplaced, and its
    // give-back handed off C's records only: A's stay A's.
    expect(await journalKeys()).toHaveLength(heldRecords);

    // B places C's words once and never shows W.
    answer();
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(MORE)),
    );
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line(MORE));

    // A's discard takes W with it: only C's words are left on the device.
    first.registry.discardEpicDeviceCopy(first.epicId);
    first.registry.drainEpicUnsyncedEdits(first.epicId);
    await second.rig.drive();
    endProcess();
    const next = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() => expect(next.rig.snapshot().shown).toEqual(line(MORE)));
    await next.rig.poolAnswers(undefined, undefined);
    const end = next.rig.snapshot();
    expect(next.occurrences(end.shown ?? [], MORE)).toBe(1);
    expect(next.occurrences(end.shown ?? [], WORDS)).toBe(0);
  }, 20_000);

  it("words handed to a window whose tile is not open go to the session that replaces its server, and the tile shows them once", async () => {
    const name = nextName();
    // A has the task open with its tile closed; C's words are handed to it.
    const closed = await startWorld({ name, userId: FIRST_ACCOUNT });
    closed.rig.closeTile();
    // Its first install of the handed-off words never lands.
    holdInstalls(closed);
    const sender = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(sender);
    sender.registry.releaseOpenEpicSession(sender.epicId);
    await closed.rig.drive();

    // The task moves to another server before the tile opens.
    await closed.rig.poolLeaves();
    await closed.rig.computerSeeds({ paragraphs: line(), position: 72 });
    await closed.rig.openTile();
    await waitFor(() =>
      expect(closed.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await closed.rig.answerCurrentServer();
    await waitFor(() =>
      expect(closed.rig.computerSaved()).toEqual(line(WORDS)),
    );
    const end = closed.rig.snapshot();
    expect(closed.occurrences(end.computer, WORDS)).toBe(1);
    expect(closed.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("kept words pending for a document whose tile is not open, when the runtime worker is lost, are taken by the session that replaces it and shown once", async () => {
    const name = nextName();
    const closed = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      tapWorkerFatals: true,
    });
    closed.rig.closeTile();
    // The first install of the handed-off words never lands.
    holdInstalls(closed);
    const sender = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(sender);
    sender.registry.releaseOpenEpicSession(sender.epicId);
    await closed.rig.drive();

    // The worker dies, and the task is acquired again.
    const sessionsBefore = closed.rig.transportSpy.sessions.length;
    const fatal = closed.rig.workerFatals.at(-1);
    if (fatal === undefined) throw new Error("expected the window's worker");
    act(() => fatal());
    act(() => closed.retryTask());
    await closed.rig.replacementPoolSeeds(sessionsBefore, line(), undefined);
    await closed.rig.openTile();
    await waitFor(() =>
      expect(closed.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await closed.rig.answerCurrentServer();
    await waitFor(() =>
      expect(closed.rig.computerSaved()).toEqual(line(WORDS)),
    );
    const end = closed.rig.snapshot();
    expect(closed.occurrences(end.computer, WORDS)).toBe(1);
    expect(closed.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);
});
