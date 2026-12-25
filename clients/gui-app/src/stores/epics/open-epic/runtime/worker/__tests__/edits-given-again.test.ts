/**
 * The app closes after the server took an edit and before it published it. The
 * next run reads the edit back from the device and opens a copy that does not
 * show it. The document is then given the bytes it was given first: they
 * change the same letters, however often they arrive.
 */
import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  captureRendererBodyCut,
  type RendererBodyCutRef,
} from "../renderer-body-cut";
import {
  BodyCarryAttempt,
  OwedBodyWork,
  type EditPlacement,
} from "../owed-body-work";
import { stageBodyObligation } from "../stage-artifact-body-replay";
import { stageBodyCarries } from "../stage-body-carries";
import { NO_SESSION_RECORDS, type SessionRecords } from "../../session-records";

const artifactId = "given-again";
const bodyName = artifactBodyFragmentName(artifactId);
/** The document the edits were typed in, and the one they are owed to. */
const A = "first-document";
const B = "second-document";
const NOTHING = Y.encodeStateAsUpdate(new Y.Doc());

type Write = (doc: Y.Doc) => void;

function replica(client: number, updates: readonly Uint8Array[]): Y.Doc {
  const doc = new Y.Doc({ guid: B });
  doc.clientID = client;
  onTestFinished(() => doc.destroy());
  for (const update of updates) Y.applyUpdate(doc, update);
  return doc;
}

function insertLine(at: number, text: string): Write {
  return (doc) => {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment(bodyName).insert(at, [paragraph]);
  };
}

function firstLine(doc: Y.Doc): Y.XmlText {
  const paragraph = doc.getXmlFragment(bodyName).get(0);
  const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("expected a line of text");
  return text;
}

const type =
  (text: string, at: number | "end"): Write =>
  (doc) => {
    const line = firstLine(doc);
    line.insert(at === "end" ? line.length : at, text);
  };

const remove =
  (word: string): Write =>
  (doc) => {
    const line = firstLine(doc);
    line.delete(line.toJSON().lastIndexOf(word), word.length);
  };

function linesOf(...updates: readonly Uint8Array[]): string[] {
  const doc = replica(1, updates);
  expect(doc.store.pendingStructs).toBeNull();
  expect(doc.store.pendingDs).toBeNull();
  return doc
    .getXmlFragment(bodyName)
    .toArray()
    .map((line) =>
      line instanceof Y.XmlElement
        ? line
            .toArray()
            .map((text) => (text instanceof Y.XmlText ? text.toJSON() : ""))
            .join("")
        : "",
    );
}

/** What `client` changes in a copy that holds `updates`. */
function written(
  client: number,
  updates: readonly Uint8Array[],
  write: Write,
): Uint8Array {
  const doc = new Y.Doc();
  try {
    doc.clientID = client;
    for (const update of updates) Y.applyUpdate(doc, update);
    const made: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => made.push(update));
    doc.transact(() => write(doc));
    return Y.mergeUpdates(made);
  } finally {
    doc.destroy();
  }
}

/** A document of one line, as the server first published it. */
const published = (client: number, text: string): Uint8Array =>
  written(client, [], insertLine(0, text));

interface KeptEdit {
  readonly docGuid: string;
  readonly base: readonly Uint8Array[];
  readonly update: Uint8Array;
  /** Where an earlier run noted the edit. */
  readonly earlier: readonly EditPlacement[];
}

/** One run of the app that read `edits` back from the device. */
class Run {
  readonly work = new OwedBodyWork();
  /** What this run noted, edit by edit. */
  readonly noted: EditPlacement[][] = [];
  private readonly cuts: { edit: KeptEdit; cut: RendererBodyCutRef }[] = [];
  private client: number;

  /** What the server says of A: that nothing typed there arrived. */
  answer: SessionRecords = new Map([[A, [Y.emptySnapshot]]]);

  constructor(
    edits: readonly KeptEdit[],
    private readonly way: "open" | "carry",
    client: number,
  ) {
    this.client = client;
    for (const edit of edits) this.follow(edit, true);
  }

  follow(edit: KeptEdit, isRestored: boolean): void {
    const sequence = this.cuts.length + 1;
    const noted: EditPlacement[] = [];
    this.noted.push(noted);
    const basis = { previous: null, update: Y.mergeUpdates([...edit.base]) };
    const { docGuid, update, earlier } = edit;
    const cut: RendererBodyCutRef = {
      artifactId,
      binding: "binding",
      attachment: `at-${docGuid}`,
      cutId: `binding:${String(sequence)}`,
      sequence,
      capture: () => captureRendererBodyCut(docGuid, sequence, basis, update),
      readHeld: () => ({ docGuid, basis, update }),
      state: () => "recoverable",
      isOwed: () => true,
      workerAttachment: () => null,
      retire: () => {},
    };
    this.cuts.push({ edit, cut });
    this.work.follow(cut, {
      earlier,
      isRestored,
      areLost: () => false,
      add: (place) => noted.push(place),
    });
  }

  /** What the window sends to B, of which it was served `copy`. */
  place(copy: readonly Uint8Array[], refused: boolean): Uint8Array {
    this.client += 1;
    const fresh = replica(this.client, copy);
    const records = this.answer;
    if (this.way === "open") {
      const staged = stageBodyObligation({
        key: artifactId,
        target: { docGuid: B, attachment: "next", hold: "next-hold" },
        fresh,
        sources: [],
        edits: this.cuts.map(({ edit: { docGuid, update }, cut }) => ({
          source: { docGuid, attachment: cut.attachment },
          sequence: cut.sequence,
          update,
          cut,
        })),
        previous: null,
        work: this.work,
        records,
        refused,
      });
      return staged === null || staged.update.byteLength === 0
        ? NOTHING
        : staged.update;
    }
    if (refused) this.work.refusePlaced(B, Y.snapshot(fresh));
    const attempt = new BodyCarryAttempt();
    const staged = stageBodyCarries(
      artifactId,
      {
        candidate: fresh,
        authority: Y.snapshot(fresh),
        attempt,
        records,
      },
      this.cuts.map(({ cut }) => {
        const source = cut.capture();
        if (source === null) throw new Error("expected the edit");
        return {
          work: this.work,
          sourceBinding: cut.binding,
          source,
          authored: cut,
        };
      }),
    );
    expect(staged.unplacedCarries).toHaveLength(0);
    attempt.offered();
    return staged.update ?? NOTHING;
  }
}

const inA = (
  base: Uint8Array,
  write: Write,
  earlier: readonly EditPlacement[],
): KeptEdit => ({
  docGuid: A,
  base: [base],
  update: written(101, [base], write),
  earlier,
});

const inB = (base: readonly Uint8Array[], write: Write): KeptEdit => ({
  docGuid: B,
  base,
  update: written(102, base, write),
  earlier: [],
});

/** The bytes the first run gave to B for `edit`. */
function givenFirst(
  way: "open" | "carry",
  edit: KeptEdit,
  copy: Uint8Array,
): Uint8Array {
  return new Run([edit], way, 500).place([copy], false);
}

describe.each(["open", "carry"] as const)(
  'an edit read back from the device, on the way in "%s"',
  (way) => {
    const a = published(11, "published words");
    const b = published(12, "published words");

    it("is given to its document again as the same bytes", () => {
      const edit = inA(a, remove("words"), []);
      const first = givenFirst(way, edit, b);
      expect(linesOf(b, first)).toEqual(["published "]);
      // Someone else typed the same word, on a copy without the deletion.
      const theirs = written(13, [b], type(" words", "published".length));

      const next = new Run(
        [{ ...edit, earlier: [{ docGuid: B, as: first }] }],
        way,
        600,
      );
      const again = next.place([b, theirs], false);

      expect(linesOf(b, theirs, again)).toEqual(["published words "]);
      expect(linesOf(b, theirs, first, again)).toEqual(["published words "]);
      // A later start finds one place, however often the edit was given.
      const [noted] = next.noted;
      expect(noted.map(({ as }) => as)).toEqual(noted.map(() => first));
    });

    it("goes as the same bytes when the document could take the typed ones", () => {
      // B lacked something A had, so the edits went there as other bytes.
      const theirs = written(13, [a], type(" theirs", "end"));
      const one = { ...inA(a, () => {}, []), base: [a, theirs] };
      const edits = [
        { ...one, update: written(101, one.base, type(" mine", "end")) },
      ];
      edits.push({
        ...one,
        base: [...one.base, edits[0].update],
        update: written(
          103,
          [...one.base, edits[0].update],
          type(" too", "end"),
        ),
      });
      for (const count of [1, 2]) {
        const kept = edits.slice(0, count);
        const run = new Run(kept, way, 500);
        const first = run.place([a], false);
        const placed = kept.map((edit, index) => ({
          ...edit,
          earlier: run.noted[index],
        }));

        // The server took its part in before the next start.
        const next = new Run(placed, way, 600);
        const again = next.place([a, theirs], false);

        const words = [" mine", " too"].slice(0, count);
        for (const updates of [[again], [first, again]]) {
          const [line] = linesOf(a, theirs, ...updates);
          expect(line).toHaveLength(
            ["published words", " theirs", ...words].join("").length,
          );
          for (const word of words) expect(line).toContain(word);
        }
      }
    });

    it("is announced when its first bytes no longer fit", () => {
      const theirs = written(13, [b], type(" theirs", "end"));
      const first = written(14, [b, theirs], type(" mine", "end"));
      const edit = inA(a, type(" mine", "end"), [{ docGuid: B, as: first }]);
      const run = new Run([edit], way, 600);

      expect(linesOf(b, run.place([b], false))).toEqual([
        "published words mine",
      ]);

      expect(run.noted[0][0]).toEqual({ docGuid: B, as: "announced" });
      expect(run.noted[0]).toHaveLength(2);
    });

    it("typed in the document itself is given to it as it was typed", () => {
      const edit = inB([b], remove("words"));
      const theirs = written(13, [b], type(" words", "published".length));

      const again = new Run([edit], way, 600).place([b, theirs], false);

      expect(linesOf(b, theirs, again)).toEqual(["published words "]);
      expect(linesOf(b, theirs, edit.update, again)).toEqual([
        "published words ",
      ]);
    });

    it("brings what a later one deletes along with it", () => {
      const word = inA(a, type(" mine", "end"), []);
      const first = givenFirst(way, word, b);
      const placed = { ...word, earlier: [{ docGuid: B, as: first }] };
      const deletion = inB([b, first], remove("words mine"));
      expect(linesOf(b, first, deletion.update)).toEqual(["published "]);

      const again = new Run([placed, deletion], way, 600).place([b], false);

      expect(linesOf(b, again)).toEqual(["published "]);
      expect(linesOf(b, first, deletion.update, again)).toEqual(["published "]);
    });

    it("keeps its deletion back while the letters are not served", () => {
      const theirs = written(13, [b], type(" theirs", "end"));
      const edit = inB([b, theirs], remove("published words the"));

      const again = new Run([edit], way, 600).place([b], false);

      expect(linesOf(b, again)).toEqual(["published words"]);
      expect(linesOf(b, theirs, again)).toEqual(["published words theirs"]);
    });

    it("keeps its deletion back while nobody says whether it came from A", () => {
      const edit = inA(a, remove("words"), []);
      const first = givenFirst(way, edit, b);
      const next = new Run(
        [{ ...edit, earlier: [{ docGuid: B, as: first }] }],
        way,
        600,
      );
      next.answer = NO_SESSION_RECORDS;
      expect(linesOf(b, next.place([b], false))).toEqual(["published words"]);
    });

    it("keeps its deletion back when it was announced and nothing more", () => {
      const edit = inA(a, remove("words"), [{ docGuid: B, as: "announced" }]);
      const again = new Run([edit], way, 600).place([b], false);
      expect(linesOf(b, again)).toEqual(["published words"]);
    });

    it("keeps its deletion back when it went there as two different updates", () => {
      const edit = inA(a, remove("words"), []);
      const ways = [remove("words"), remove("published")].map((write) => ({
        docGuid: B,
        as: written(14, [b], write),
      }));
      const again = new Run([{ ...edit, earlier: ways }], way, 600).place(
        [b],
        false,
      );
      expect(linesOf(b, again)).toEqual(["published words"]);
    });

    it("stays deleted when the bytes that delete it no longer fit", () => {
      const word = inA(a, type(" mine", "end"), []);
      const first = givenFirst(way, word, b);
      const placed = { ...word, earlier: [{ docGuid: B, as: first }] };
      const theirs = written(13, [b, first], type(" theirs", "end"));
      const deletion = inB([b, first, theirs], remove(" mine theirs"));

      const again = new Run([placed, deletion], way, 600).place([b], false);

      // The word was typed and deleted again. It must not stand there twice.
      expect(linesOf(b, first, theirs, deletion.update, again)).toEqual([
        "published words",
      ]);
    });

    it("is placed by its text when the document never had it", () => {
      const edit = inA(a, remove("words"), []);
      const update = new Run([edit], way, 600).place([b], false);
      expect(linesOf(b, update)).toEqual(["published "]);
    });

    it("typed into an empty document stands there once", () => {
      const edit = inA(NOTHING, insertLine(0, "mine"), []);
      const first = givenFirst(way, edit, NOTHING);
      const theirs = written(13, [], insertLine(0, "theirs"));

      const again = new Run(
        [{ ...edit, earlier: [{ docGuid: B, as: first }] }],
        way,
        600,
      ).place([theirs], false);

      const lines = linesOf(theirs, again);
      expect(lines).toHaveLength(2);
      expect(lines).toEqual(expect.arrayContaining(["mine", "theirs"]));
    });

    it("refused by the server goes as other bytes, noted before", () => {
      const edit = inA(a, remove("words"), []);
      const first = givenFirst(way, edit, b);
      const next = new Run(
        [{ ...edit, earlier: [{ docGuid: B, as: first }] }],
        way,
        600,
      );
      expect(linesOf(b, next.place([b], false))).toEqual(["published "]);

      const other = next.place([b], true);

      expect(next.noted[0]).toContainEqual({ docGuid: B, as: "announced" });
      expect(linesOf(b, other)).toEqual(["published words"]);
    });

    it("joins this run's own edits while the document is open", () => {
      const own = inA(a, type(" mine", "end"), []);
      const run = new Run([], way, 600);
      run.follow(own, false);
      const before = run.place([b], false);
      expect(linesOf(b, before)).toEqual(["published words mine"]);

      const kept = inB([b], remove("words"));
      const theirs = written(13, [b], type(" words", "published".length));
      run.follow(kept, true);
      const after = run.place([b, theirs, before], false);

      expect(linesOf(b, theirs, before, after)).toEqual([
        "published words  mine",
      ]);
      expect(linesOf(b, theirs, before, kept.update, after)).toEqual([
        "published words  mine",
      ]);
    });
  },
);

describe("an edit of this run", () => {
  it.each(["open", "carry"] as const)(
    'whose deletion the server refused is deleted all the same, on the way in "%s"',
    (way) => {
      const a = published(11, "published words");
      const b = published(12, "published words");
      const run = new Run([], way, 600);
      run.follow(inA(a, remove("words"), []), false);
      run.place([b], false);

      expect(linesOf(b, run.place([b], true))).toEqual(["published "]);
    },
  );
});
