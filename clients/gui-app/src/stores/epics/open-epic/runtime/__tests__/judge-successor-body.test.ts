/**
 * The answers of `judgeSuccessorBody`, one row each. The window-level cases are
 * in `registries/__tests__/epic-session-controller.successor-body.test.tsx`;
 * this table pins the rule.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { readBodyChanges } from "../body-change-in-copy";
import { judgeSuccessorBody } from "../judge-successor-body";

type Answer = "holds" | "holds-own-copy" | "behind" | "never";

const ARTIFACT_ID = "artifact-judged";
const COMPUTER = "host-a";
const OTHER_COMPUTER = "host-b";

/** A whole history of a document with one paragraph, optionally bold on its first word. */
function body(text: string, bold: boolean): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 1;
  const paragraph = new Y.XmlElement("paragraph");
  const run = new Y.XmlText(text);
  paragraph.insert(0, [run]);
  doc
    .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
    .insert(0, [paragraph]);
  if (bold) run.format(0, 9, { bold: true });
  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return bytes;
}

interface Row {
  readonly name: string;
  readonly onChain: boolean;
  /** The old server, its last confirmed edit's position, and the confirmed text; null when nothing is owed. */
  readonly confirmed: {
    readonly hostId: string;
    readonly publishedSeq: number | null;
    readonly text: string;
    readonly bold: boolean;
  } | null;
  readonly successor: {
    readonly hostId: string;
    readonly documentMinor: number | "unknown" | "unsupported";
    readonly publishedSeq: number | null;
    readonly text: string;
    readonly bold: boolean;
  };
  readonly answer: Answer;
}

const WORDS = "published words vb";
const OTHER_WORDS = "published words vq";
const MERGED = "published words vb vu";

function confirmed(
  hostId: string,
  publishedSeq: number | null,
  text: string,
): NonNullable<Row["confirmed"]> {
  return { hostId, publishedSeq, text, bold: false };
}

function successor(
  hostId: string,
  documentMinor: number | "unknown" | "unsupported",
  publishedSeq: number | null,
  text: string,
): Row["successor"] {
  return { hostId, documentMinor, publishedSeq, text, bold: false };
}

const rows: readonly Row[] = [
  // never: asked before every other row
  {
    name: "a chain document on a computer at minor 1 is never, though position and text agree",
    onChain: true,
    confirmed: confirmed(POOL_HOST_ID, 12, WORDS),
    successor: successor(COMPUTER, 1, 12, WORDS),
    answer: "never",
  },
  {
    name: "a chain document on a server with no document stream is never",
    onChain: true,
    confirmed: null,
    successor: successor(COMPUTER, "unsupported", null, WORDS),
    answer: "never",
  },
  {
    name: "a chain document on a computer at minor 1 is never when nothing is owed",
    onChain: true,
    confirmed: null,
    successor: successor(COMPUTER, 1, null, WORDS),
    answer: "never",
  },
  {
    name: "a chain document on a computer at minor 1 is never, also for the computer that confirmed",
    onChain: true,
    confirmed: confirmed(COMPUTER, null, WORDS),
    successor: successor(COMPUTER, 1, null, MERGED),
    answer: "never",
  },
  {
    name: "a document not on the chain on a computer at minor 1 holds by same text",
    onChain: false,
    confirmed: confirmed(POOL_HOST_ID, null, WORDS),
    successor: successor(COMPUTER, 1, null, WORDS),
    answer: "holds",
  },
  {
    name: "a document not on the chain on a computer at minor 1 is behind when the text differs",
    onChain: false,
    confirmed: confirmed(POOL_HOST_ID, null, WORDS),
    successor: successor(COMPUTER, 1, null, OTHER_WORDS),
    answer: "behind",
  },
  {
    name: "a chain document whose minor is not known yet is behind, even with the same text",
    onChain: true,
    confirmed: confirmed(POOL_HOST_ID, null, WORDS),
    successor: successor(COMPUTER, "unknown", null, WORDS),
    answer: "behind",
  },
  {
    name: "a chain document on a computer at minor 2 holds when nothing is owed",
    onChain: true,
    confirmed: null,
    successor: successor(COMPUTER, 2, null, OTHER_WORDS),
    answer: "holds",
  },
  // both sides state a position: the position alone decides
  {
    name: "the same position holds, whatever the text",
    onChain: true,
    confirmed: confirmed(POOL_HOST_ID, 12, WORDS),
    successor: successor(COMPUTER, 5, 12, OTHER_WORDS),
    answer: "holds",
  },
  {
    name: "a later position holds, whatever the text",
    onChain: true,
    confirmed: confirmed(POOL_HOST_ID, 12, WORDS),
    successor: successor(COMPUTER, 5, 13, OTHER_WORDS),
    answer: "holds",
  },
  {
    name: "an earlier position is behind, even with the same text",
    onChain: true,
    confirmed: confirmed(POOL_HOST_ID, 12, WORDS),
    successor: successor(COMPUTER, 5, 11, WORDS),
    answer: "behind",
  },
  // one side states none: same text
  {
    name: "the confirmed edit has no position and the copy states one: the same text holds",
    onChain: true,
    confirmed: confirmed(POOL_HOST_ID, null, WORDS),
    successor: successor(COMPUTER, 5, 11, WORDS),
    answer: "holds",
  },
  {
    name: "the confirmed edit has no position and the copy states one: other text is behind",
    onChain: true,
    confirmed: confirmed(POOL_HOST_ID, null, WORDS),
    successor: successor(COMPUTER, 5, 11, OTHER_WORDS),
    answer: "behind",
  },
  {
    name: "the copy states no position and the confirmed edit has one: the same text holds",
    onChain: true,
    confirmed: confirmed(POOL_HOST_ID, 12, WORDS),
    successor: successor(COMPUTER, 3, null, WORDS),
    answer: "holds",
  },
  {
    name: "the copy states no position and the confirmed edit has one: other text is behind",
    onChain: true,
    confirmed: confirmed(POOL_HOST_ID, 12, WORDS),
    successor: successor(COMPUTER, 3, null, OTHER_WORDS),
    answer: "behind",
  },
  {
    name: "neither states a position: the same text holds",
    onChain: false,
    confirmed: confirmed(POOL_HOST_ID, null, WORDS),
    successor: successor(COMPUTER, 5, null, WORDS),
    answer: "holds",
  },
  {
    name: "the same characters with other marks are not the same text",
    onChain: false,
    confirmed: confirmed(POOL_HOST_ID, null, WORDS),
    successor: { ...successor(COMPUTER, 5, null, WORDS), bold: true },
    answer: "behind",
  },
  // the same computer's own copy
  {
    name: "the computer that confirmed serves its own copy: holds-own-copy",
    onChain: true,
    confirmed: confirmed(COMPUTER, null, WORDS),
    successor: successor(COMPUTER, 5, null, MERGED),
    answer: "holds-own-copy",
  },
  {
    name: "the same computer, with a copy that lacks the confirmed word: holds-own-copy",
    onChain: true,
    confirmed: confirmed(COMPUTER, null, WORDS),
    successor: successor(COMPUTER, 5, null, "published words"),
    answer: "holds-own-copy",
  },
  {
    name: "another computer with the same copy is behind",
    onChain: true,
    confirmed: confirmed(COMPUTER, null, WORDS),
    successor: successor(OTHER_COMPUTER, 5, null, MERGED),
    answer: "behind",
  },
  {
    name: "a pool is never its own copy",
    onChain: true,
    confirmed: confirmed(POOL_HOST_ID, null, WORDS),
    successor: successor(POOL_HOST_ID, 5, null, MERGED),
    answer: "behind",
  },
  {
    name: "a document not on the chain has no own-copy proof",
    onChain: false,
    confirmed: confirmed(COMPUTER, null, WORDS),
    successor: successor(COMPUTER, 5, null, MERGED),
    answer: "behind",
  },
  {
    name: "the same computer with the same text holds by text",
    onChain: true,
    confirmed: confirmed(COMPUTER, null, WORDS),
    successor: successor(COMPUTER, 5, null, WORDS),
    answer: "holds",
  },
];

describe("judgeSuccessorBody", () => {
  it.each(rows)("$name", (row) => {
    expect(
      judgeSuccessorBody({
        artifactId: ARTIFACT_ID,
        onChain: row.onChain,
        confirmed:
          row.confirmed === null
            ? null
            : {
                hostId: row.confirmed.hostId,
                publishedSeq: row.confirmed.publishedSeq,
                body: body(row.confirmed.text, row.confirmed.bold),
                ownChanges: null,
              },
        successor: {
          hostId: row.successor.hostId,
          documentMinor: row.successor.documentMinor,
          publishedSeq: row.successor.publishedSeq,
          body: body(row.successor.text, row.successor.bold),
        },
      }),
    ).toBe(row.answer);
  });
});

// The words I changed, each as two whole histories (the document before it and
// after it), against a copy that also holds other people's changes.
describe("judgeSuccessorBody: the confirmed changes of mine are in the copy", () => {
  const fragmentOf = (doc: Y.Doc) =>
    doc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID));

  function documentOf(texts: readonly string[], clientId: number): Y.Doc {
    const doc = new Y.Doc();
    doc.clientID = clientId;
    fragmentOf(doc).insert(
      0,
      texts.map((text) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText(text)]);
        return paragraph;
      }),
    );
    return doc;
  }

  function fork(doc: Y.Doc, clientId: number): Y.Doc {
    const copy = new Y.Doc();
    copy.clientID = clientId;
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    return copy;
  }

  function textAt(doc: Y.Doc, index: number): Y.XmlText {
    const paragraph = fragmentOf(doc).get(index);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("expected a paragraph");
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText))
      throw new Error("expected paragraph text");
    return text;
  }

  function type(doc: Y.Doc, index: number, word: string): void {
    const text = textAt(doc, index);
    text.insert(text.length, ` ${word}`);
  }

  interface OwnRow {
    readonly name: string;
    readonly answer: Answer;
    readonly confirmedSeq: number | null;
    readonly successorSeq: number | null;
    /** The ownChanges the old server's confirmation gives, or null for none. */
    readonly reads: boolean;
    /** The document before my change, my change on it, and what the copy holds besides. */
    readonly paragraphs: readonly string[];
    readonly edit: (doc: Y.Doc) => void;
    /** The copy: from the base, with my change when `withMine`, then by `others`. */
    readonly withMine: boolean;
    readonly others: (doc: Y.Doc) => void;
  }

  const THREE = ["alpha", "beta", "gamma"];
  const typeInSecond = (doc: Y.Doc) => type(doc, 1, "vm");
  const rows: readonly OwnRow[] = [
    {
      name: "my changed paragraph is in the copy and another paragraph differs: holds",
      answer: "holds",
      confirmedSeq: null,
      successorSeq: null,
      reads: true,
      paragraphs: THREE,
      edit: typeInSecond,
      withMine: true,
      others: (doc) => type(doc, 0, "vx"),
    },
    {
      name: "my new paragraph is there and another differs: holds",
      answer: "holds",
      confirmedSeq: null,
      successorSeq: null,
      reads: true,
      paragraphs: THREE,
      edit: (doc) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText("delta")]);
        fragmentOf(doc).insert(3, [paragraph]);
      },
      withMine: true,
      others: (doc) => type(doc, 0, "vx"),
    },
    {
      name: "my deleted paragraph is gone and another differs: holds",
      answer: "holds",
      confirmedSeq: null,
      successorSeq: null,
      reads: true,
      paragraphs: THREE,
      edit: (doc) => fragmentOf(doc).delete(1, 1),
      withMine: true,
      others: (doc) => type(doc, 1, "vz"),
    },
    {
      name: "my deleted paragraph is still there: behind",
      answer: "behind",
      confirmedSeq: null,
      successorSeq: null,
      reads: true,
      paragraphs: THREE,
      edit: (doc) => fragmentOf(doc).delete(1, 1),
      withMine: false,
      others: (doc) => type(doc, 2, "vz"),
    },
    {
      name: "my paragraph has the same characters and another mark: behind",
      answer: "behind",
      confirmedSeq: null,
      successorSeq: null,
      reads: true,
      paragraphs: THREE,
      edit: typeInSecond,
      withMine: true,
      others: (doc) => textAt(doc, 1).format(0, 4, { bold: true }),
    },
    {
      name: "somebody else changed my paragraph in the copy: behind",
      answer: "behind",
      confirmedSeq: null,
      successorSeq: null,
      reads: true,
      paragraphs: THREE,
      edit: typeInSecond,
      withMine: true,
      others: (doc) => type(doc, 1, "vo"),
    },
    {
      name: "my word stands only in another paragraph of the copy: behind",
      answer: "behind",
      confirmedSeq: null,
      successorSeq: null,
      reads: true,
      paragraphs: THREE,
      edit: typeInSecond,
      withMine: false,
      others: (doc) => type(doc, 0, "vm"),
    },
    {
      name: "two equal paragraphs, I changed the second, and the copy has the second changed: holds",
      answer: "holds",
      confirmedSeq: null,
      successorSeq: null,
      reads: true,
      paragraphs: ["same", "same", "tail"],
      edit: typeInSecond,
      withMine: true,
      others: (doc) => type(doc, 2, "vx"),
    },
    {
      name: "two equal paragraphs, I changed the second, and the copy has only the first changed: behind",
      answer: "behind",
      confirmedSeq: null,
      successorSeq: null,
      reads: true,
      paragraphs: ["same", "same", "tail"],
      edit: typeInSecond,
      withMine: false,
      others: (doc) => type(doc, 0, "vm"),
    },
    {
      name: "both sides state positions and the copy's is earlier, with my change in it: behind",
      answer: "behind",
      confirmedSeq: 12,
      successorSeq: 11,
      reads: true,
      paragraphs: THREE,
      edit: typeInSecond,
      withMine: true,
      others: (doc) => type(doc, 0, "vx"),
    },
    {
      name: "the same copy as in the first row, with no changes of mine given: behind",
      answer: "behind",
      confirmedSeq: null,
      successorSeq: null,
      reads: false,
      paragraphs: THREE,
      edit: typeInSecond,
      withMine: true,
      others: (doc) => type(doc, 0, "vx"),
    },
  ];

  it.each(rows)("$name", (row) => {
    const base = documentOf(row.paragraphs, 1);
    const mine = fork(base, 2);
    row.edit(mine);
    const copy = fork(base, 3);
    if (row.withMine)
      Y.applyUpdate(
        copy,
        Y.encodeStateAsUpdate(mine, Y.encodeStateVector(base)),
      );
    row.others(copy);
    const whole = Y.encodeStateAsUpdate(mine);
    expect(
      judgeSuccessorBody({
        artifactId: ARTIFACT_ID,
        onChain: false,
        confirmed: {
          hostId: POOL_HOST_ID,
          publishedSeq: row.confirmedSeq,
          body: whole,
          ownChanges: row.reads
            ? readBodyChanges({
                artifactId: ARTIFACT_ID,
                edits: [
                  {
                    baseUpdate: Y.encodeStateAsUpdate(base),
                    localUpdate: Y.encodeStateAsUpdate(mine),
                  },
                ],
                whole,
              })
            : null,
        },
        successor: {
          hostId: COMPUTER,
          documentMinor: 5,
          publishedSeq: row.successorSeq,
          body: Y.encodeStateAsUpdate(copy),
        },
      }),
    ).toBe(row.answer);
  });
});
