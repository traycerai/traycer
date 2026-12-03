/**
 * The answers of `judgeSuccessorBody`, one row each. The window-level cases are
 * in `registries/__tests__/epic-session-controller.successor-body.test.tsx`;
 * this table pins the rule.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { createConfirmedBodyReader } from "../confirmed-body-changes";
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
// after it), against a copy that also holds other people's changes. No side
// states a position unless a row says so. Each negative row has a positive twin
// that differs in one thing, and an unrelated change in the copy, so that the
// equality of the whole body cannot answer for it.
describe("judgeSuccessorBody: the confirmed changes of mine are in the copy", () => {
  const fragmentOf = (doc: Y.Doc) =>
    doc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID));

  const el = (name: string, ...children: Y.XmlElement[]) => {
    const element = new Y.XmlElement(name);
    element.insert(0, children);
    return element;
  };
  const paragraphOf = (text: string) => {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(text)]);
    return paragraph;
  };
  const itemOf = (...texts: string[]) =>
    el("listItem", ...texts.map(paragraphOf));
  const listOf = (...items: (readonly string[])[]) =>
    el("bulletList", ...items.map((texts) => itemOf(...texts)));

  const documentOf = (...blocks: Y.XmlElement[]) => {
    const doc = new Y.Doc();
    doc.clientID = 1;
    fragmentOf(doc).insert(0, blocks);
    return doc;
  };
  const paragraphsOf = (...texts: string[]) =>
    documentOf(...texts.map(paragraphOf));

  const fork = (doc: Y.Doc, clientId: number): Y.Doc => {
    const copy = new Y.Doc();
    copy.clientID = clientId;
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    return copy;
  };

  const elementAt = (doc: Y.Doc, path: readonly number[]): Y.XmlElement => {
    let node: Y.XmlFragment | Y.XmlElement = fragmentOf(doc);
    for (const index of path) {
      const child: unknown = node.get(index);
      if (!(child instanceof Y.XmlElement))
        throw new Error("expected an element");
      node = child;
    }
    if (!(node instanceof Y.XmlElement)) throw new Error("expected an element");
    return node;
  };
  const textAt = (doc: Y.Doc, path: readonly number[]): Y.XmlText => {
    const text = elementAt(doc, path).get(0);
    if (!(text instanceof Y.XmlText))
      throw new Error("expected paragraph text");
    return text;
  };

  // What a person does to a body.
  const type = (doc: Y.Doc, path: readonly number[], word: string) => {
    const text = textAt(doc, path);
    text.insert(text.length, ` ${word}`);
  };
  const removeAt = (doc: Y.Doc, index: number) =>
    fragmentOf(doc).delete(index, 1);
  const insertAt = (doc: Y.Doc, index: number, block: Y.XmlElement) =>
    fragmentOf(doc).insert(index, [block]);
  const bold = (doc: Y.Doc, index: number, on: boolean) => {
    const text = textAt(doc, [index]);
    text.format(0, text.length, { bold: on ? true : null });
  };
  const insertBold = (doc: Y.Doc, index: number, text: string) => {
    insertAt(doc, index, paragraphOf(text));
    bold(doc, index, true);
  };
  const rewrite = (doc: Y.Doc, index: number, text: string) => {
    const run = textAt(doc, [index]);
    run.delete(0, run.length);
    run.insert(0, text);
  };

  interface Twin {
    readonly label: string;
    readonly answer: Answer;
    /** The copy has my change, or is the document before it. */
    readonly withMine: boolean;
    /** What the copy holds besides: other people's changes. */
    readonly others: (doc: Y.Doc) => void;
    readonly confirmedSeq: number | null;
    readonly successorSeq: number | null;
    /** The changes of mine are given to the judge. */
    readonly reads: boolean;
  }
  const twin = (
    label: string,
    answer: Answer,
    withMine: boolean,
    others: (doc: Y.Doc) => void,
  ): Twin => ({
    label,
    answer,
    withMine,
    others,
    confirmedSeq: null,
    successorSeq: null,
    reads: true,
  });
  interface Scenario {
    readonly name: string;
    readonly base: () => Y.Doc;
    readonly mine: (doc: Y.Doc) => void;
    readonly twins: readonly Twin[];
  }

  const FIVE = () => paragraphsOf("alpha", "beta", "gamma", "delta", "omega");
  const typeInBeta = (doc: Y.Doc) => type(doc, [1], "vm");
  const nothing = () => undefined;
  /** A block, then `omega` and `tail`: somebody types in the tail. */
  const withTail = (block: Y.XmlElement) =>
    documentOf(block, paragraphOf("omega"), paragraphOf("tail"));
  const typeInTail = (doc: Y.Doc) => type(doc, [2], "vx");

  const scenarios: readonly Scenario[] = [
    {
      name: "I type in the second of five paragraphs",
      base: FIVE,
      mine: typeInBeta,
      twins: [
        twin(
          "somebody else types in the last paragraph, with fixed blocks between us",
          "holds",
          true,
          (doc) => type(doc, [4], "vx"),
        ),
        twin("the copy reads as the body", "holds", true, nothing),
        twin("somebody else types in the next block", "behind", true, (doc) => {
          type(doc, [2], "vx");
          type(doc, [4], "vx");
        }),
        twin(
          "somebody else types in the block before",
          "behind",
          true,
          (doc) => {
            type(doc, [0], "vx");
            type(doc, [4], "vx");
          },
        ),
        twin("somebody else types in my paragraph", "behind", true, (doc) => {
          type(doc, [1], "vo");
          type(doc, [4], "vx");
        }),
        twin("the copy lacks my change", "behind", false, (doc) =>
          type(doc, [4], "vx"),
        ),
        twin(
          "the copy has my words with another mark",
          "behind",
          true,
          (doc) => {
            bold(doc, 1, true);
            type(doc, [4], "vx");
          },
        ),
        twin(
          "my word stands only in another paragraph of the copy",
          "behind",
          false,
          (doc) => {
            type(doc, [0], "vm");
            type(doc, [4], "vx");
          },
        ),
      ],
    },
    {
      name: "I add a paragraph after the second of five",
      base: FIVE,
      mine: (doc) => insertAt(doc, 2, paragraphOf("new")),
      twins: [
        twin(
          "the copy has it, somebody else types in the last paragraph",
          "holds",
          true,
          (doc) => type(doc, [5], "vx"),
        ),
        twin("the copy lacks it", "behind", false, (doc) =>
          type(doc, [4], "vx"),
        ),
      ],
    },
    {
      name: "I delete the second of five paragraphs",
      base: FIVE,
      mine: (doc) => removeAt(doc, 1),
      twins: [
        twin(
          "the copy lost it, somebody else types in the last paragraph",
          "holds",
          true,
          (doc) => type(doc, [3], "vx"),
        ),
        twin("it is still there in the copy", "behind", false, (doc) =>
          type(doc, [4], "vx"),
        ),
        twin(
          "somebody else changed the block beside it",
          "behind",
          true,
          (doc) => {
            type(doc, [1], "vx");
            type(doc, [3], "vy");
          },
        ),
        twin(
          "the copy has it rewritten in its place",
          "behind",
          false,
          (doc) => {
            rewrite(doc, 1, "beta2");
            type(doc, [4], "vx");
          },
        ),
        twin(
          "the copy has it moved past its neighbour, with words added",
          "behind",
          true,
          (doc) => {
            insertAt(doc, 2, paragraphOf("beta more"));
            type(doc, [4], "vx");
          },
        ),
        twin(
          "the copy has it moved past its neighbour, as it was",
          "behind",
          true,
          (doc) => {
            insertAt(doc, 2, paragraphOf("beta"));
            type(doc, [4], "vx");
          },
        ),
      ],
    },
    {
      name: "I delete a divider",
      base: () =>
        documentOf(
          paragraphOf("alpha"),
          el("horizontalRule"),
          paragraphOf("omega"),
          paragraphOf("tail"),
        ),
      mine: (doc) => removeAt(doc, 1),
      twins: [
        twin(
          "the copy lost it, somebody else types in the tail",
          "holds",
          true,
          (doc) => type(doc, [2], "vx"),
        ),
        twin("the copy has it after omega", "behind", true, (doc) => {
          insertAt(doc, 2, el("horizontalRule"));
          type(doc, [3], "vx");
        }),
      ],
    },
    {
      name: "I delete an empty paragraph",
      base: () => paragraphsOf("alpha", "", "omega", "tail"),
      mine: (doc) => removeAt(doc, 1),
      twins: [
        twin(
          "the copy lost it, somebody else types in the tail",
          "holds",
          true,
          (doc) => type(doc, [2], "vx"),
        ),
        twin(
          "the copy has an empty paragraph after omega",
          "behind",
          true,
          (doc) => {
            insertAt(doc, 2, paragraphOf(""));
            type(doc, [3], "vx");
          },
        ),
      ],
    },
    {
      name: "I take the bold off a paragraph",
      base: () => {
        const doc = paragraphsOf("alpha", "beta", "omega", "tail");
        bold(doc, 1, true);
        return doc;
      },
      mine: (doc) => bold(doc, 1, false),
      twins: [
        twin(
          "the copy has it plain, somebody else types in the tail",
          "holds",
          true,
          (doc) => type(doc, [3], "vx"),
        ),
        twin(
          "the copy has the bold paragraph after omega and a plain one in its place",
          "behind",
          true,
          (doc) => {
            insertBold(doc, 3, "beta");
            type(doc, [4], "vx");
          },
        ),
      ],
    },
    {
      name: "I change Ready? to Ready",
      base: () => paragraphsOf("alpha", "Ready?", "omega", "tail"),
      mine: (doc) => textAt(doc, [1]).delete(5, 1),
      twins: [
        twin(
          "the copy has Ready at its place, somebody else types in the tail",
          "holds",
          true,
          (doc) => type(doc, [3], "vx"),
        ),
        twin(
          "the copy has Ready at its place and Ready? after omega",
          "behind",
          true,
          (doc) => {
            insertAt(doc, 3, paragraphOf("Ready?"));
            type(doc, [4], "vx");
          },
        ),
      ],
    },
    {
      name: "I split a list item of two paragraphs",
      base: () => withTail(listOf(["alpha", "beta"])),
      mine: (doc) => {
        elementAt(doc, [0, 0]).delete(1, 1);
        elementAt(doc, [0]).insert(1, [itemOf("beta")]);
      },
      twins: [
        twin(
          "the copy has two items, somebody else types in the tail",
          "holds",
          true,
          typeInTail,
        ),
        twin("the copy has one item", "behind", false, typeInTail),
        twin(
          "the copy has the old list after omega and the new one in its place",
          "behind",
          true,
          (doc) => {
            insertAt(doc, 2, listOf(["alpha", "beta"]));
            type(doc, [3], "vx");
          },
        ),
      ],
    },
    {
      name: "I join two items",
      base: () => withTail(listOf(["alpha"], ["beta"])),
      mine: (doc) => {
        elementAt(doc, [0]).delete(1, 1);
        elementAt(doc, [0, 0]).insert(1, [paragraphOf("beta")]);
      },
      twins: [
        twin(
          "the copy has one item, somebody else types in the tail",
          "holds",
          true,
          typeInTail,
        ),
        twin("the copy has two items", "behind", false, typeInTail),
      ],
    },
    {
      name: "I split a list into two lists",
      base: () => withTail(listOf(["alpha"], ["beta"])),
      mine: (doc) => {
        elementAt(doc, [0]).delete(1, 1);
        insertAt(doc, 1, listOf(["beta"]));
      },
      twins: [
        twin(
          "the copy has two lists, somebody else types in the tail",
          "holds",
          true,
          (doc) => type(doc, [3], "vx"),
        ),
        twin("the copy has one list", "behind", false, typeInTail),
      ],
    },
    {
      name: "I change the first cell of a table",
      base: () =>
        withTail(
          el(
            "table",
            el(
              "tableRow",
              el("tableCell", paragraphOf("cell one")),
              el("tableCell", paragraphOf("cell two")),
            ),
          ),
        ),
      mine: (doc) => type(doc, [0, 0, 0, 0], "vm"),
      twins: [
        twin("somebody else types in the tail", "holds", true, typeInTail),
        twin("somebody else changes the second cell", "behind", true, (doc) => {
          type(doc, [0, 0, 1, 0], "vx");
          typeInTail(doc);
        }),
        twin("the copy lacks my change", "behind", false, typeInTail),
      ],
    },
    {
      name: "I change the inner item of a list in a list item",
      base: () =>
        withTail(
          el(
            "bulletList",
            el(
              "listItem",
              paragraphOf("outer"),
              el("bulletList", itemOf("inner")),
            ),
          ),
        ),
      mine: (doc) => type(doc, [0, 0, 1, 0, 0], "vm"),
      twins: [
        twin("somebody else types in the tail", "holds", true, typeInTail),
        twin("somebody else changes the outer item", "behind", true, (doc) => {
          type(doc, [0, 0, 0], "vx");
          typeInTail(doc);
        }),
      ],
    },
    {
      name: "I change the first item of a plain list of two",
      base: () => withTail(listOf(["one"], ["two"])),
      mine: (doc) => type(doc, [0, 0, 0], "vm"),
      twins: [
        twin("somebody else types in the tail", "holds", true, typeInTail),
        twin("somebody else changes the second item", "behind", true, (doc) => {
          type(doc, [0, 1, 0], "vx");
          typeInTail(doc);
        }),
      ],
    },
    {
      name: "I change the first paragraph of a quote",
      base: () =>
        withTail(el("blockquote", paragraphOf("one"), paragraphOf("two"))),
      mine: (doc) => type(doc, [0, 0], "vm"),
      twins: [
        twin("somebody else types in the tail", "holds", true, typeInTail),
        twin(
          "somebody else changes the second paragraph of the quote",
          "behind",
          true,
          (doc) => {
            type(doc, [0, 1], "vx");
            typeInTail(doc);
          },
        ),
      ],
    },
    {
      name: "I add an item to the end of the first of two lists",
      base: () =>
        documentOf(
          listOf(["alpha"]),
          listOf(["beta"]),
          paragraphOf("mid"),
          paragraphOf("omega"),
        ),
      mine: (doc) => elementAt(doc, [0]).insert(1, [itemOf("mine")]),
      twins: [
        twin(
          "the copy has it there, somebody else types in the last paragraph",
          "holds",
          true,
          (doc) => type(doc, [3], "vx"),
        ),
        twin("the copy has it in the second list", "behind", false, (doc) => {
          elementAt(doc, [1]).insert(0, [itemOf("mine")]);
          type(doc, [3], "vx");
        }),
        twin(
          "somebody else added an item after mine in the same list",
          "behind",
          true,
          (doc) => {
            elementAt(doc, [0]).insert(2, [itemOf("theirs")]);
            type(doc, [3], "vx");
          },
        ),
        twin("somebody else changed the second list", "behind", true, (doc) => {
          type(doc, [1, 0, 0], "more");
          type(doc, [3], "vx");
        }),
      ],
    },
    {
      name: "I add an item to the start of the second of two lists",
      base: () =>
        documentOf(
          listOf(["alpha"]),
          listOf(["beta"]),
          paragraphOf("mid"),
          paragraphOf("omega"),
        ),
      mine: (doc) => elementAt(doc, [1]).insert(0, [itemOf("mine")]),
      twins: [
        twin(
          "the copy has it there, somebody else types in the last paragraph",
          "holds",
          true,
          (doc) => type(doc, [3], "vx"),
        ),
        twin("the copy has it in the first list", "behind", false, (doc) => {
          elementAt(doc, [0]).insert(1, [itemOf("mine")]);
          type(doc, [3], "vx");
        }),
      ],
    },
    {
      name: "I delete the first of two equal paragraphs",
      base: () => paragraphsOf("alpha", "same", "same", "tail", "omega"),
      mine: (doc) => removeAt(doc, 1),
      twins: [
        twin(
          "the copy lost the second one, somebody else types in the last paragraph",
          "holds",
          false,
          (doc) => {
            removeAt(doc, 2);
            type(doc, [3], "vx");
          },
        ),
        twin(
          "the copy lost the first one, somebody else types in the last paragraph",
          "holds",
          true,
          (doc) => type(doc, [3], "vx"),
        ),
        twin("the copy still has both", "behind", false, (doc) =>
          type(doc, [4], "vx"),
        ),
      ],
    },
    {
      name: "I change the second of two equal paragraphs",
      base: () => paragraphsOf("same", "same", "tail", "end"),
      mine: (doc) => type(doc, [1], "vm"),
      twins: [
        twin(
          "the copy has it, somebody else types in the last paragraph",
          "holds",
          true,
          (doc) => type(doc, [3], "vx"),
        ),
        twin("the copy has only the first changed", "behind", false, (doc) => {
          type(doc, [0], "vm");
          type(doc, [3], "vx");
        }),
      ],
    },
    {
      name: "blank lines between all paragraphs, I type in a",
      base: () => paragraphsOf("a", "", "b", "", "c"),
      mine: (doc) => type(doc, [0], "vm"),
      twins: [
        twin("somebody else types in b", "behind", true, (doc) =>
          type(doc, [2], "vx"),
        ),
        twin(
          "b is unchanged and somebody else types in c",
          "holds",
          true,
          (doc) => type(doc, [4], "vx"),
        ),
      ],
    },
    {
      name: "blank lines between all paragraphs, I type in b",
      base: () => paragraphsOf("a", "", "b", "", "c"),
      mine: (doc) => type(doc, [2], "vm"),
      twins: [
        twin("somebody else types in a and c", "behind", true, (doc) => {
          type(doc, [0], "vx");
          type(doc, [4], "vy");
        }),
        twin("the copy reads as the body", "holds", true, nothing),
      ],
    },
    {
      name: "I delete b among blank lines",
      base: () => paragraphsOf("", "b", "", "d", "", "f"),
      mine: (doc) => removeAt(doc, 1),
      twins: [
        twin(
          "the copy lacks it, where somebody else added words to b and deleted d",
          "behind",
          false,
          (doc) => {
            type(doc, [1], "more");
            removeAt(doc, 3);
          },
        ),
        twin(
          "the copy lost it, somebody else types in the last paragraph",
          "holds",
          true,
          (doc) => type(doc, [4], "vx"),
        ),
      ],
    },
    {
      name: "I delete a blank line while somebody types further away",
      base: () =>
        paragraphsOf("alpha", "", "beta", "", "gamma", "mid", "omega"),
      mine: (doc) => removeAt(doc, 1),
      twins: [
        twin(
          "the copy lost it, somebody else types in the last paragraph",
          "holds",
          true,
          (doc) => type(doc, [5], "vx"),
        ),
        twin("the copy still has it", "behind", false, (doc) =>
          type(doc, [6], "vx"),
        ),
      ],
    },
    {
      name: "both sides state positions",
      base: () => paragraphsOf("alpha", "beta", "gamma"),
      mine: typeInBeta,
      twins: [
        {
          ...twin(
            "the copy's is earlier, with my change in it",
            "behind",
            true,
            (doc) => type(doc, [0], "vx"),
          ),
          confirmedSeq: 12,
          successorSeq: 11,
        },
        {
          ...twin(
            "the copy's is later, without my change in it",
            "holds",
            false,
            (doc) => type(doc, [0], "vx"),
          ),
          confirmedSeq: 12,
          successorSeq: 13,
        },
      ],
    },
    {
      name: "no changes of mine are given",
      base: FIVE,
      mine: typeInBeta,
      twins: [
        {
          ...twin(
            "the copy has them, with another change far away, but not the body",
            "behind",
            true,
            (doc) => type(doc, [4], "vx"),
          ),
          reads: false,
        },
        {
          ...twin("the copy reads as the body", "holds", true, nothing),
          reads: false,
        },
      ],
    },
  ];

  /** A scenario in which each confirmed edit of mine is a step of its own. */
  interface SteppedScenario {
    readonly name: string;
    readonly base: () => Y.Doc;
    readonly steps: readonly ((doc: Y.Doc) => void)[];
    readonly twins: readonly Twin[];
  }

  /**
   * Text the same in one Unicode form but not in another, an emoji, and a
   * question mark: a piece that I removed is found in a copy by what it is.
   */
  /** A reference: a node without content, whose label is its only text. */
  const referenceTo = (label: string) => {
    const reference = new Y.XmlElement("mention");
    reference.setAttribute("label", label);
    return reference;
  };
  /** The accent as one character (U+00E9). */
  const COMBINED = `caf${String.fromCharCode(0xe9)}`;
  /** The accent as a letter and a combining accent (U+0301). */
  const DECOMPOSED = `cafe${String.fromCharCode(0x301)}`;
  /** The copy has not taken my deletion, but lost the paragraph on its own. */
  const withAfter = (text: string) => (doc: Y.Doc) => {
    removeAt(doc, 1);
    insertAt(doc, 2, paragraphOf(text));
    type(doc, [3], "vx");
  };
  const steppedScenarios: readonly SteppedScenario[] = [
    {
      name: "I delete a paragraph with an accent, composed in one character",
      base: () => paragraphsOf("alpha", COMBINED, "omega", "tail"),
      steps: [(doc) => removeAt(doc, 1)],
      twins: [
        twin(
          "the copy has it later, the accent as a letter and a combining mark",
          "behind",
          false,
          withAfter(`${DECOMPOSED} later`),
        ),
        twin(
          "the copy has another word later",
          "holds",
          false,
          withAfter("coffee later"),
        ),
      ],
    },
    {
      name: "I change coffee to café and then delete the paragraph",
      base: () => paragraphsOf("alpha", "coffee", "omega", "tail"),
      steps: [(doc) => rewrite(doc, 1, COMBINED), (doc) => removeAt(doc, 1)],
      twins: [
        twin(
          "the copy has café later, the accent as a letter and a combining mark",
          "behind",
          false,
          withAfter(`${DECOMPOSED} later`),
        ),
        twin(
          "the copy has coffee later, which I also removed",
          "behind",
          false,
          withAfter("coffee later"),
        ),
        twin(
          "the copy has another word later",
          "holds",
          false,
          withAfter("tea later"),
        ),
      ],
    },
    {
      name: "I delete a paragraph that is only an emoji",
      base: () => paragraphsOf("alpha", "\u{1F389}", "omega", "tail"),
      steps: [(doc) => removeAt(doc, 1)],
      twins: [
        twin(
          "the copy has the emoji later",
          "behind",
          false,
          withAfter("\u{1F389} later"),
        ),
        twin(
          "the copy has another emoji later",
          "holds",
          false,
          withAfter("\u{1F38A} later"),
        ),
      ],
    },
    {
      name: "I delete a paragraph that is only question marks",
      base: () => paragraphsOf("alpha", "???", "omega", "tail"),
      steps: [(doc) => removeAt(doc, 1)],
      twins: [
        twin(
          "the copy has question marks later",
          "behind",
          false,
          withAfter("??? later"),
        ),
        twin(
          "the copy has no question mark later",
          "holds",
          false,
          withAfter("later"),
        ),
      ],
    },
    {
      name: "I delete a paragraph that holds only a reference",
      base: () =>
        documentOf(
          paragraphOf("alpha"),
          el("paragraph", referenceTo("Atlas")),
          paragraphOf("omega"),
          paragraphOf("tail"),
        ),
      steps: [(doc) => removeAt(doc, 1)],
      twins: [
        twin(
          "the copy has its label later as plain text",
          "behind",
          false,
          withAfter("Atlas later"),
        ),
        twin(
          "the copy has another label later",
          "holds",
          false,
          withAfter("Orion later"),
        ),
      ],
    },
  ];

  /**
   * A scenario in which each key of mine is its own update, as the old server
   * confirmed them one by one: a key that adds a letter, one that takes one
   * away, one that opens or closes a paragraph.
   */
  interface KeyedScenario {
    readonly name: string;
    readonly base: () => Y.Doc;
    readonly keys: readonly ((doc: Y.Doc) => void)[];
    readonly twins: readonly Twin[];
  }

  /** Typing `text` at the end of a paragraph, one letter a key. */
  const typingKeys = (path: readonly number[], text: string) =>
    [...text].map((letter) => (doc: Y.Doc) => {
      const run = textAt(doc, path);
      run.insert(run.length, letter);
    });
  /** Backspace, `count` keys, at the end of a paragraph. */
  const backspaceKeys = (path: readonly number[], count: number) =>
    Array.from({ length: count }, () => (doc: Y.Doc) => {
      const run = textAt(doc, path);
      run.delete(run.length - 1, 1);
    });
  /** A paragraph of another person's, with `text` in it, far from mine. */
  const farWith = (text: string) => (doc: Y.Doc) => type(doc, [4], text);

  const keyedScenarios: readonly KeyedScenario[] = [
    {
      name: "I type there behind beta, so that it reads the for a moment",
      base: FIVE,
      keys: typingKeys([1], " there"),
      twins: [
        twin(
          "somebody else's changed paragraph has the in it",
          "holds",
          true,
          farWith("the"),
        ),
        twin(
          "somebody else's changed paragraph has blue in it",
          "holds",
          true,
          farWith("blue"),
        ),
      ],
    },
    {
      name: "I type red behind beta and delete it again",
      base: FIVE,
      keys: [...typingKeys([1], " red"), ...backspaceKeys([1], 4)],
      twins: [
        twin(
          "somebody else's changed paragraph has red in it",
          "behind",
          true,
          farWith("red"),
        ),
        twin(
          "somebody else's changed paragraph has blue in it",
          "holds",
          true,
          farWith("blue"),
        ),
      ],
    },
    {
      name: "I type teh, go back two letters and type he",
      base: FIVE,
      keys: [
        ...typingKeys([1], " teh"),
        ...backspaceKeys([1], 2),
        ...typingKeys([1], "he"),
      ],
      twins: [
        twin(
          "somebody else's changed paragraph has the in it",
          "holds",
          true,
          farWith("the"),
        ),
        twin(
          "somebody else's changed paragraph has teh in it",
          "behind",
          true,
          farWith("teh"),
        ),
      ],
    },
    {
      name: "I type a new paragraph key by key and delete it, so the body reads as before",
      base: FIVE,
      keys: [
        (doc) => insertAt(doc, 2, paragraphOf("")),
        ...typingKeys([2], "hello"),
        (doc) => removeAt(doc, 2),
      ],
      twins: [
        twin(
          "the copy still has it, moved and with a word added",
          "behind",
          true,
          (doc) => {
            insertAt(doc, 4, paragraphOf("hello later"));
            type(doc, [5], "vx");
          },
        ),
        twin(
          "the copy has only half of the word, moved, with later behind it",
          "behind",
          true,
          (doc) => {
            insertAt(doc, 4, paragraphOf("hel later"));
            type(doc, [5], "vx");
          },
        ),
        twin(
          "the copy does not have it, somebody else typed elsewhere",
          "holds",
          true,
          farWith("vx"),
        ),
      ],
    },
  ];

  interface Update {
    readonly update: Uint8Array;
    readonly own: boolean;
  }
  /** Each step is an edit that the old server confirmed: its base, then its own state. */
  const playSteps = (
    mine: Y.Doc,
    steps: readonly ((doc: Y.Doc) => void)[],
  ): Update[] =>
    steps.flatMap((step) => {
      const before = Y.encodeStateAsUpdate(mine);
      step(mine);
      return [
        { update: before, own: false },
        { update: Y.encodeStateAsUpdate(mine), own: true },
      ];
    });
  /** The base once, then one update of mine for every key. */
  const playKeys = (
    mine: Y.Doc,
    keys: readonly ((doc: Y.Doc) => void)[],
  ): Update[] => {
    const updates: Update[] = [
      { update: Y.encodeStateAsUpdate(mine), own: false },
    ];
    const record = (update: Uint8Array) => updates.push({ update, own: true });
    mine.on("update", record);
    for (const key of keys) key(mine);
    mine.off("update", record);
    return updates;
  };

  const everyScenario: readonly {
    readonly name: string;
    readonly base: () => Y.Doc;
    readonly play: (mine: Y.Doc) => Update[];
    readonly twins: readonly Twin[];
  }[] = [
    ...scenarios.map((scenario) => ({
      name: scenario.name,
      base: scenario.base,
      play: (mine: Y.Doc) => playSteps(mine, [scenario.mine]),
      twins: scenario.twins,
    })),
    ...steppedScenarios.map((scenario) => ({
      name: scenario.name,
      base: scenario.base,
      play: (mine: Y.Doc) => playSteps(mine, scenario.steps),
      twins: scenario.twins,
    })),
    ...keyedScenarios.map((scenario) => ({
      name: scenario.name,
      base: scenario.base,
      play: (mine: Y.Doc) => playKeys(mine, scenario.keys),
      twins: scenario.twins,
    })),
  ];

  describe.each(everyScenario)("$name", (scenario) => {
    it.each(scenario.twins)("$label: $answer", async (entry) => {
      const base = scenario.base();
      const mine = fork(base, 2);
      const updates = scenario.play(mine);
      const copy = fork(base, 3);
      if (entry.withMine)
        Y.applyUpdate(
          copy,
          Y.encodeStateAsUpdate(mine, Y.encodeStateVector(base)),
        );
      entry.others(copy);
      const whole = Y.encodeStateAsUpdate(mine);
      const ownChanges = entry.reads
        ? await createConfirmedBodyReader(ARTIFACT_ID)(
            { updates, whole },
            () => true,
          )
        : null;
      expect(
        judgeSuccessorBody({
          artifactId: ARTIFACT_ID,
          onChain: false,
          confirmed: {
            hostId: POOL_HOST_ID,
            publishedSeq: entry.confirmedSeq,
            body: whole,
            ownChanges,
          },
          successor: {
            hostId: COMPUTER,
            documentMinor: 5,
            publishedSeq: entry.successorSeq,
            body: Y.encodeStateAsUpdate(copy),
          },
        }),
      ).toBe(entry.answer);
    });
  });
});
