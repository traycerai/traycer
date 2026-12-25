/**
 * Device copy of words: the app closes after a server took what a kept edit
 * became in its document and before it published that. The next run opens the
 * copy published before, which does not show the edit. Meanwhile somebody can
 * have typed the very words that were deleted.
 *
 * The servers here are scripted: `serves` opens a run on the same document,
 * at the copy given. One "world" is one app instance: see
 * `held-body-worlds.ts` and `held-body-journal-suite.ts`.
 */
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { journalPlaces } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  BASE,
  FIRST_ACCOUNT,
  startWorld,
  type World,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
  startWorldWhileJournalHeld,
  suite,
} from "@/lib/registries/test-support/held-body-journal-suite";

installHeldBodyJournalSuiteHooks();

type Edit = Parameters<World["rig"]["type"]>[0];

const bodyWith =
  (texts: readonly string[]) =>
  (artifactId: string, _texts: readonly string[], clientId: number): Y.Doc => {
    const doc = new Y.Doc();
    doc.clientID = clientId;
    const lines = texts.map((text) => {
      const line = new Y.XmlElement("paragraph");
      line.insert(0, [new Y.XmlText(text)]);
      return line;
    });
    doc.getXmlFragment(artifactBodyFragmentName(artifactId)).insert(0, lines);
    return doc;
  };

/** What the world's servers were sent, in order. */
const sentBy = ({ rig }: World): readonly Uint8Array[] =>
  rig.transportSpy.sessions
    .flatMap(({ bodyLanes }) => bodyLanes)
    .flatMap(({ updates }) => updates)
    .map(({ update }) => update);

/** The device has how a kept edit was placed in `docGuid`. */
async function isNotedIn(docGuid: string): Promise<void> {
  await waitFor(async () => {
    const places = (await journalPlaces()).flat();
    expect(
      places.some(
        (place) => place.docGuid === docGuid && place.as !== "announced",
      ),
    ).toBe(true);
  });
}

async function waitForAKeptEdit(): Promise<void> {
  await waitFor(async () =>
    expect((await journalPlaces()).length).toBeGreaterThan(0),
  );
}

/** `edit`, made by somebody else in the document `state`. */
function byAnother(
  artifactId: string,
  state: Uint8Array,
  edit: Edit,
): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 9100;
  try {
    Y.applyUpdate(doc, state);
    edit(doc.getXmlFragment(artifactBodyFragmentName(artifactId)));
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/** The next run opens `published`; then the server publishes all it has. */
async function openAndPublish(
  first: World,
  document: {
    readonly name: string;
    readonly guid: string;
    readonly sessionRecords: ReadonlyMap<string, Y.Snapshot>;
  },
  copies: {
    readonly published: Uint8Array;
    readonly taken: readonly Uint8Array[];
  },
  shown: readonly string[],
): Promise<void> {
  const { published, taken } = copies;
  const next = await startWorld({
    name: document.name,
    userId: FIRST_ACCOUNT,
    startsOnPool: true,
    sessionRecords: document.sessionRecords,
    serves: { guid: document.guid, position: 81 },
    makeBody: first.makeBodyFromUpdate(published),
  });
  await waitFor(async () => {
    await next.rig.drive();
    expect(sentBy(next).length).toBeGreaterThan(0);
    expect(next.rig.snapshot().shown).toEqual(shown);
  });

  const all = Y.mergeUpdates([published, ...taken]);
  await next.rig.poolEdits(next.edits.applyUpdate(all));
  await next.rig.drive();
  expect(next.rig.snapshot().shown).toEqual(shown);
}

describe("the app closes after a server took a placing and before it published it", () => {
  it.each([
    {
      deleted: "a word",
      lines: [BASE],
      remove: (edits: World["edits"]) => edits.remove(0, "words"),
      type: (edits: World["edits"]) => edits.after(0, "published", "words"),
    },
    {
      deleted: "a whole line",
      lines: [BASE, "last"],
      remove: (edits: World["edits"]) => edits.removeParagraph(0),
      type: (edits: World["edits"]) => edits.insertParagraph(0, BASE),
    },
  ])(
    "$deleted that was deleted takes nobody else's with it",
    async ({ lines, remove, type }) => {
      const name = nextName();
      const first = await startWorld({
        name,
        userId: FIRST_ACCOUNT,
        makeBody: bodyWith(lines),
      });
      const { artifactId, edits, rig } = first;
      const base = Y.encodeStateAsUpdate(bodyWith(lines)(artifactId, [], 9001));
      await rig.type(remove(edits));
      await rig.poolLeaves();
      await waitForAKeptEdit();
      rig.serversRecordWhatArrived("answered");
      const sessionRecords = new Map(rig.transportSpy.sessionRecords);
      const before = sentBy(first).length;
      rig.computerStopsAnswering();
      await rig.computerSeeds({
        paragraphs: lines,
        position: 80,
        makeBody: first.makeBodyFromUpdate(base),
      });
      const guid = `${name}-computer-guid`;
      await rig.drive();
      await isNotedIn(guid);
      const taken = sentBy(first).slice(before);
      endProcess();

      const published = byAnother(artifactId, base, type(edits));
      await openAndPublish(
        first,
        { name, guid, sessionRecords },
        { published, taken },
        lines,
      );
    },
    30_000,
  );

  it("a word typed again before the deletion was placed stays, and stands there once", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    const { artifactId, edits, rig } = first;
    const base = Y.encodeStateAsUpdate(bodyWith([BASE])(artifactId, [], 9001));
    await rig.type(edits.remove(0, "words"));
    await rig.poolLeaves();
    await waitForAKeptEdit();
    rig.serversRecordWhatArrived("answered");
    const sessionRecords = new Map(rig.transportSpy.sessionRecords);
    endProcess();

    // The window opens before the device has given back the deletion.
    const guid = `${name}-pool-b`;
    const { world: second, release } = await startWorldWhileJournalHeld(
      {
        name,
        userId: FIRST_ACCOUNT,
        startsOnPool: true,
        sessionRecords,
        serves: { guid, position: 80 },
        makeBody: first.makeBodyFromUpdate(base),
      },
      () => suite.locks.holdQueries(),
    );
    await second.rig.type(edits.after(0, "published", "words"));
    release();
    await second.rig.drive();
    await isNotedIn(guid);
    await second.rig.drive();
    const taken = sentBy(second);
    endProcess();

    await openAndPublish(
      first,
      { name, guid, sessionRecords },
      { published: base, taken },
      [BASE],
    );
  }, 30_000);
});
