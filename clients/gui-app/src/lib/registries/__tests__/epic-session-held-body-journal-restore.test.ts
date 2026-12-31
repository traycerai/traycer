/**
 * Device copy of words: words kept on the device and restored where they were typed.
 *
 * One "world" is one app instance: fresh modules, so a fresh registry,
 * controller, stores and journal (see `held-body-worlds.ts`). A process end
 * abandons a world without running any of its teardown, keeps the IndexedDB,
 * and lets go of the locks the world held. The shared hooks and helpers are in
 * `held-body-journal-suite.ts`.
 */
import * as Y from "yjs";
import { openCanvasLayout } from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  writesToServers,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  MORE,
  WORDS,
  endProcess,
  nextName,
  sentToPool,
  suite,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { describe, expect, it } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { waitFor } from "@testing-library/react";

installHeldBodyJournalSuiteHooks();

describe("words kept on the device and restored where they were typed", () => {
  it("Words the pool never confirmed come back once after the app is ended", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);

    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(end.shown).toEqual(line(WORDS));
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
  }, 20_000);

  it("Words the final save already stored appear once on the next open", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const sent = sentToPool(first.rig);
    endProcess();

    // The saved document, as the final save left it: every server the next
    // open reaches holds the words.
    const saved = first.paragraphBodyDoc(first.artifactId, line(), 3001);
    Y.applyUpdate(saved, sent);
    const head = Y.encodeStateAsUpdate(saved);
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      makeBody: first.makeBodyFromUpdate(head),
    });

    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.drive();
    const end = second.rig.snapshot();
    expect(end.shown).toEqual(line(WORDS));
    expect(end.pool).toEqual(line(WORDS));
    expect(writesToServers(second.rig)).toBe(0);
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
  }, 20_000);

  it("A stored canvas edit stays on the device and neither holds back nor repeats the words stored beside it", async () => {
    const name = nextName();
    const companionParagraphs = line();
    const first = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      companionParagraphs,
    });
    const canvas = first.companionArtifactId;
    if (canvas === null) throw new Error("expected the second artifact");
    await first.rig.type(first.edits.append(0, WORDS));
    await first.rig.typeCompanion((fragment) => {
      if (fragment.doc === null) throw new Error("expected its document");
      openCanvasLayout(fragment.doc, canvas).root.set("title", "Kept title");
    });
    const storedArtifacts = async () =>
      (await journalKeys()).map((key) => key[2]);
    await waitFor(async () =>
      expect(new Set(await storedArtifacts())).toEqual(
        new Set([first.artifactId, canvas]),
      ),
    );
    endProcess();

    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      companionParagraphs,
    });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    expect(second.rig.snapshot().pool).toEqual(line(WORDS));
    await waitFor(async () =>
      expect(await storedArtifacts()).toEqual([canvas]),
    );
    const saved = second.paragraphBodyDoc(second.artifactId, line(), 3001);
    Y.applyUpdate(saved, sentToPool(second.rig));
    endProcess();

    const third = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      companionParagraphs,
      makeBody: second.makeBodyFromUpdate(Y.encodeStateAsUpdate(saved)),
    });
    await waitFor(() =>
      expect(third.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await third.rig.drive();
    expect(third.rig.snapshot().shown).toEqual(line(WORDS));
    expect(writesToServers(third.rig)).toBe(0);
    expect(await storedArtifacts()).toEqual([canvas]);
  }, 20_000);

  it("Typing before the restored words are placed cannot split the paragraph", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    // The edit is made the moment the pool's body is shown, so the first
    // install must already hold the restored words for it to land after them.
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      typeOnceShown: first.edits.append(0, MORE),
    });
    const together = line(WORDS, MORE);
    await waitFor(() => expect(second.rig.snapshot().shown).toEqual(together));
    // The restored words and the typed word go out as two batches.
    await second.rig.poolAnswers(undefined, undefined);
    await second.rig.poolAnswers(undefined, undefined);
    expect(second.rig.snapshot().pool).toEqual(together);
  }, 20_000);

  it("kept words are in the first install of the body, so typing starts on top of them", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    const release = suite.locks.holdQueries();
    const opening = startWorld({ name, userId: FIRST_ACCOUNT });
    release();
    const second = await opening;
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    // The words were there before any editor could type: nothing was held.
    expect(second.rig.snapshot().suspensions).toEqual([]);

    await second.rig.type(second.edits.append(0, MORE));
    await second.rig.poolAnswers(undefined, undefined);
    await second.rig.poolAnswers(undefined, undefined);
    const together = line(WORDS, MORE);
    expect(second.rig.snapshot().shown).toEqual(together);
    expect(second.rig.snapshot().pool).toEqual(together);
  }, 20_000);
});
