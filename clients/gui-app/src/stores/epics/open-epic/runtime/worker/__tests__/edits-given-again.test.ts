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
import { type SessionRecords } from "../../session-records";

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
    for (const edit of edits) this.follow(edit);
  }

  follow(edit: KeptEdit): void {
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
    attempt.note();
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

describe.each(["open", "carry"] as const)("replay on %s", (way) => {
  const words = "These published words stand here";
  const a = published(11, words);
  const b = published(12, words);
  function repeat(edit: KeptEdit, base: Uint8Array, peer: Uint8Array) {
    const first = new Run([edit], way, 500);
    const late = first.place([base], false);
    const restored = new Run([{ ...edit, earlier: first.noted[0] }], way, 600);
    const again = restored.place([base, peer], false);
    return { again, late };
  }
  it("leaves a colleague’s identical retype in place even after the original deletion arrives", () => {
    const peer = written(13, [b], (doc) => {
      remove("words ")(doc);
      type("words ", 16)(doc);
    });
    const { again, late } = repeat(inA(a, remove("words stand "), []), b, peer);
    expect(linesOf(b, peer, again)).toEqual(["These published words here"]);
    expect(linesOf(b, peer, again, late)).toEqual([
      "These published words here",
    ]);
    expect(again).toEqual(late);
  });
  it.each([
    "announced",
    "announced again",
    "refused",
    "conflicting",
    "missing history",
  ])(
    "keeps a replacement and its following edit after a crash (%s)",
    (reason) => {
      const edit = inA(
        a,
        (doc) => {
          remove("words ")(doc);
          type("letters ", 16)(doc);
        },
        [],
      );
      const first = new Run([edit], way, 500);
      const late = first.place([b], false);
      const announced: EditPlacement = { docGuid: B, as: "announced" };
      const previous = first.noted[0];
      let earlier: EditPlacement[] = previous;
      if (reason === "announced") earlier = [announced];
      if (reason === "announced again") earlier = [...previous, announced];
      if (reason === "conflicting")
        earlier = [
          ...previous,
          { docGuid: B, as: written(14, [b], remove("stand ")) },
        ];
      const base = [a, edit.update];
      const after = {
        ...edit,
        base,
        update: written(102, base, type(" too", "end")),
      };
      const next = new Run([{ ...edit, earlier }, after], way, 600);
      const target = reason === "missing history" ? published(16, words) : b;
      const again = next.place([target], reason === "refused");
      const shown = linesOf(target, again).join(" ");
      expect(shown).toContain("letters");
      expect(shown).toContain(" too");
      if (reason === "announced again") {
        expect(
          linesOf(target, again, late).join(" ").split("letters"),
        ).toHaveLength(2);
      } else expect(shown).toContain("words");
    },
  );
  it("repeats an independent paragraph just once, even without a neighbouring item", () => {
    const edit = inA(NOTHING, insertLine(0, "mine"), []);
    const peer = written(13, [], insertLine(0, "theirs"));
    const { again, late } = repeat(edit, NOTHING, peer);
    expect(linesOf(peer, again, late).sort()).toEqual(["mine", "theirs"]);
    expect(again).toEqual(late);
  });
});
