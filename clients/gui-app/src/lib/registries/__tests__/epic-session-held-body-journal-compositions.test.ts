/**
 * Device copy of words: hand-offs and takes that meet a composition.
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
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  RESTORE_HOLD_MS,
  MORE,
  WORDS,
  holdInstalls,
  nextName,
  suite,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { type RecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import { act, waitFor } from "@testing-library/react";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import { describe, expect, it } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { paragraphTexts } from "@/lib/registries/test-support/epic-session-held-body-release-rig";

installHeldBodyJournalSuiteHooks();

describe("hand-offs and takes that meet a composition", () => {
  it("a hand-off that arrives during a composition stays editable and takes nothing until it ends, then goes read-only once and places the words", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const composing = { open: true };
    const handoffs: RecordingBodyEditorHandoff[] = [];
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      editorDrain: () => !composing.open,
      onEditorHandoff: (editor) => handoffs.push(editor),
    });

    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(async () => expect(await journalKeys()).toHaveLength(1));
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(second.rig.snapshot().suspensions).toEqual([]);
    expect(await journalKeys()).toHaveLength(1);

    composing.open = false;
    act(() => {
      for (const editor of handoffs) editor.notifyInputSettled();
    });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    expect(second.rig.snapshot().suspensions).toEqual([
      `${POOL_HOST_ID}:true`,
      `${POOL_HOST_ID}:false`,
    ]);
    await second.rig.poolAnswers(undefined, undefined);
    expect(second.rig.snapshot().pool).toEqual(line(WORDS));
  }, 20_000);

  it("a window re-armed after a composition gave the records back gives them back again at its bound if no install places them", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const held = (suite.timeouts ??= captureTimeouts(
      [RESTORE_HOLD_MS],
      "open-epic/session-registry.ts",
    ));
    const composing = { open: false };
    const handoffs: RecordingBodyEditorHandoff[] = [];
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      editorDrain: () => !composing.open,
      onEditorHandoff: (editor) => handoffs.push(editor),
    });

    const release = suite.locks.holdQueries();
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(async () => expect(await journalKeys()).toHaveLength(1));
    await second.rig.drive();
    composing.open = true;
    release();
    await second.rig.drive();
    expect(second.rig.snapshot().suspensions).toEqual([]);
    // The records are back with the journal and the first take's bound is over.
    await waitFor(() => expect(held.pending(RESTORE_HOLD_MS)).toBe(0));

    // The composition ends and the take runs again, but no install lands.
    const answer = holdInstalls(second);
    composing.open = false;
    act(() => {
      for (const editor of handoffs) editor.notifyInputSettled();
    });
    await waitFor(() =>
      expect(second.rig.snapshot().suspensions).toEqual([
        `${POOL_HOST_ID}:true`,
      ]),
    );
    await waitFor(() =>
      expect(held.pending(RESTORE_HOLD_MS)).toBeGreaterThan(0),
    );

    held.fire(RESTORE_HOLD_MS);
    await waitFor(() =>
      expect(second.rig.snapshot().suspensions).toEqual([
        `${POOL_HOST_ID}:true`,
        `${POOL_HOST_ID}:false`,
      ]),
    );
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(await journalKeys()).toHaveLength(1);
    answer();
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
  }, 20_000);

  it("a document that expires while composing restores when that editor remounts, keeping the other document's claim", async () => {
    const name = nextName();
    const composing = { open: true };
    const first = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      companionParagraphs: line(),
    });
    await first.rig.type(first.edits.append(0, WORDS));
    await first.rig.typeCompanion(first.edits.append(0, MORE));
    await waitFor(async () => expect(await journalKeys()).toHaveLength(2));

    const held = (suite.timeouts ??= captureTimeouts(
      [RESTORE_HOLD_MS],
      "open-epic/session-registry.ts",
    ));
    const handoffs: RecordingBodyEditorHandoff[] = [];
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      companionParagraphs: line(),
      editorDrain: () => !composing.open,
      onEditorHandoff: (editor) => handoffs.push(editor),
    });
    const companion = second.companionArtifactId;
    if (companion === null) throw new Error("expected the second document");
    const handle = second.peekHandle();
    if (handle === null) throw new Error("expected the open task");
    const companionText = () => {
      const fragment = handle.store.getState().getArtifactFragment(companion);
      if (fragment === null) throw new Error("expected the mounted editor");
      return paragraphTexts(fragment);
    };
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(companionText()).toEqual(line());

    const queriesBefore = suite.locks.queryCalls();
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() =>
      expect(suite.locks.queryCalls()).toBeGreaterThan(queriesBefore),
    );
    const releaseInstalls = holdInstalls(second);
    composing.open = false;
    act(() => {
      for (const editor of handoffs) editor.notifyInputSettled();
    });
    await waitFor(() =>
      expect(second.rig.snapshot().suspensions).toContain(
        `${POOL_HOST_ID}:true`,
      ),
    );
    await waitFor(() =>
      expect(held.pending(RESTORE_HOLD_MS)).toBeGreaterThan(0),
    );
    held.fire(RESTORE_HOLD_MS);

    expect(second.rig.snapshot().shown).toEqual(line());
    expect(companionText()).toEqual(line());
    releaseInstalls();
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(companionText()).toEqual(line());

    second.rig.releaseCompanionLease();
    second.rig.acquireCompanionLease();
    act(() => {
      for (const editor of handoffs) editor.notifyInputSettled();
    });
    await waitFor(() => expect(companionText()).toEqual(line(MORE)));
    expect(second.occurrences(companionText(), MORE)).toBe(1);
    expect(second.rig.snapshot().shown).toEqual(line());
  }, 20_000);
});
