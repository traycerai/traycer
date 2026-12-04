import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import * as Y from "yjs";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  proveAcknowledgedArchive,
  seedCoversOutgoingBody,
} from "../../artifact-seed-coverage";
import {
  assertOwedBodyCandidateCanInstall,
  readArtifactBodyReplayProof,
  readMarkdownBodyProof,
  stageArtifactBodyReplay,
} from "../stage-artifact-body-replay";

const ARTIFACT_ID = "artifact-with-host-reference";
const BODY = artifactBodyFragmentName(ARTIFACT_ID);

/**
 * The attributes the host writes on the element for a raw
 * `execution:epic-1/exec-1` reference in agent-written Markdown. The host
 * renders that element back to the file as the same raw reference, so it
 * stays in the body across the host's write-back.
 */
const HOST_REFERENCE = {
  contextType: "execution",
  id: "exec-1",
  epicId: "epic-1",
  label: "epic-1/exec-1",
} as const;

/**
 * That element inside a paragraph next to text. The editor declares it from
 * the host contract and shows it as the reference's text.
 */
function referenceBody(clientId: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  onTestFinished(() => doc.destroy());
  const mention = new Y.XmlElement("mention");
  for (const [name, value] of Object.entries(HOST_REFERENCE))
    mention.setAttribute(name, value);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [
    new Y.XmlText("See "),
    mention,
    new Y.XmlText(" for details."),
  ]);
  doc.getXmlFragment(BODY).insert(0, [paragraph]);
  return doc;
}

function appendParagraph(doc: Y.Doc, text: string): void {
  const fragment = doc.getXmlFragment(BODY);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  fragment.insert(fragment.length, [paragraph]);
}

function cloneFromUpdate(update: Uint8Array, clientId: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  onTestFinished(() => doc.destroy());
  Y.applyUpdate(doc, update);
  return doc;
}

function referenceOf(doc: Y.Doc): Y.XmlElement {
  const paragraph = doc.getXmlFragment(BODY).get(0);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error("expected the reference paragraph");
  const mention = paragraph.get(1);
  if (!(mention instanceof Y.XmlElement) || mention.nodeName !== "mention")
    throw new Error("expected the reference element beside the text");
  return mention;
}

describe("replay reads a body holding a host reference", () => {
  it("proves the body without writing to it", () => {
    const doc = referenceBody(701);
    const before = Y.encodeStateAsUpdate(doc);

    const markdown = readMarkdownBodyProof(doc, BODY);
    const replay = readArtifactBodyReplayProof(doc, ARTIFACT_ID);

    expect(markdown?.body.textContent).toBe(
      "See execution:epic-1/exec-1 for details.",
    );
    expect(markdown?.body.firstChild?.child(1).type.name).toBe("mention");
    expect(markdown?.body.firstChild?.child(1).attrs).toMatchObject(
      HOST_REFERENCE,
    );
    if (markdown === null) throw new Error("expected a Markdown body proof");
    expect(replay?.body?.eq(markdown.body)).toBe(true);
    expect(() => {
      assertOwedBodyCandidateCanInstall(ARTIFACT_ID, doc);
    }).not.toThrow();
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  it("places an owed edit on a new lineage and keeps the reference", () => {
    const source = referenceBody(702);
    const baseUpdate = Y.encodeStateAsUpdate(source);
    appendParagraph(source, "authored word");
    // The successor's own copy of the same document, written by another
    // client: a new GUID with no shared Yjs history.
    const fresh = referenceBody(703);
    const recipient = cloneFromUpdate(Y.encodeStateAsUpdate(fresh), 704);
    const reference = referenceOf(fresh);

    const placement = stageArtifactBodyReplay(
      ARTIFACT_ID,
      fresh,
      {
        sourceDocGuid: "source-guid",
        baseUpdate,
        localUpdate: Y.encodeStateAsUpdate(source),
        includedLocalSequence: 1,
      },
      [],
    );

    if (placement.kind !== "placed" || placement.update === null)
      throw new Error("expected the owed edit to be placed");
    expect(referenceOf(fresh)).toBe(reference);
    expect(reference.getAttributes()).toEqual(HOST_REFERENCE);
    Y.applyUpdate(recipient, placement.update);
    expect(referenceOf(recipient).getAttributes()).toEqual(
      reference.getAttributes(),
    );
    expect(recipient.getXmlFragment(BODY).length).toBe(2);
    expect(readMarkdownBodyProof(recipient, BODY)?.body.textContent).toBe(
      "See execution:epic-1/exec-1 for details.authored word",
    );
    expect(() => {
      assertOwedBodyCandidateCanInstall(ARTIFACT_ID, fresh);
    }).not.toThrow();
  });

  it("finds an equal successor body covers the outgoing one across GUIDs", () => {
    const outgoing = referenceBody(705);
    const seed = referenceBody(706);
    const seedUpdate = Y.encodeStateAsUpdate(seed);

    expect(
      seedCoversOutgoingBody(
        {
          artifactId: ARTIFACT_ID,
          sourceDocGuid: "outgoing-guid",
          receipt: null,
          coveredUpdate: Y.encodeStateAsUpdate(outgoing),
        },
        undefined,
        seedUpdate,
      ),
    ).toBe(true);
    expect(Y.encodeStateAsUpdate(seed)).toEqual(seedUpdate);
  });

  it("proves an acknowledged edit's archive against a seed that holds it", () => {
    const source = referenceBody(707);
    const baseUpdate = Y.encodeStateAsUpdate(source);
    const baseVector = Y.encodeStateVector(source);
    appendParagraph(source, "acknowledged word");
    const archive = [
      {
        artifactId: ARTIFACT_ID,
        binding: "binding-a",
        attachment: "attachment-a",
        cutId: "cut-a",
        publishedSeq: null,
        source: {
          sourceDocGuid: "source-guid",
          includedLocalSequence: 1,
          baseUpdate,
          localUpdate: Y.encodeStateAsUpdate(source),
          rawUpdate: Y.encodeStateAsUpdate(source, baseVector),
        },
      },
    ];
    const seedBefore = referenceBody(708);
    const seedAfter = referenceBody(709);
    appendParagraph(seedAfter, "acknowledged word");

    expect(
      proveAcknowledgedArchive(ARTIFACT_ID, archive, {
        update: Y.encodeStateAsUpdate(seedBefore),
        receipt: undefined,
      })?.cuts.get("cut-a"),
    ).toBe(false);
    expect(
      proveAcknowledgedArchive(ARTIFACT_ID, archive, {
        update: Y.encodeStateAsUpdate(seedAfter),
        receipt: undefined,
      })?.cuts.get("cut-a"),
    ).toBe(true);
  });
});

/**
 * A wireframe block. The host declares `isCompleteHtml` with the default
 * `true` and writes every attribute whose value is not null, so its copy of a
 * block carries the attribute. The editor does not declare it, so a block made
 * in the app lacks it (`"absent"`).
 */
function previewBody(
  clientId: number,
  isCompleteHtml: boolean | "absent",
): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  onTestFinished(() => doc.destroy());
  const preview = new Y.XmlElement("uiPreviewBlock");
  preview.setAttribute("htmlContent", "<p>Preview</p>");
  preview.setAttribute("title", "UI Preview");
  // The host writes this attribute as a boolean.
  const hostAttributes: Y.XmlElement<Record<string, string | boolean>> =
    preview;
  if (isCompleteHtml !== "absent")
    hostAttributes.setAttribute("isCompleteHtml", isCompleteHtml);
  doc.getXmlFragment(BODY).insert(0, [preview]);
  return doc;
}

function previewOf(doc: Y.Doc): Y.XmlElement {
  const preview = doc.getXmlFragment(BODY).get(0);
  if (
    !(preview instanceof Y.XmlElement) ||
    preview.nodeName !== "uiPreviewBlock"
  )
    throw new Error("expected the wireframe block");
  return preview;
}

function outgoingRequirement(outgoing: Y.Doc) {
  return {
    artifactId: ARTIFACT_ID,
    sourceDocGuid: "outgoing-guid",
    receipt: null,
    coveredUpdate: Y.encodeStateAsUpdate(outgoing),
  };
}

describe("replay reads a wireframe block as the host does", () => {
  it("compares a host attribute the editor does not declare", () => {
    const partial = previewBody(710, false);
    const requirement = outgoingRequirement(partial);

    expect(
      readMarkdownBodyProof(partial, BODY)?.body.firstChild?.attrs
        .isCompleteHtml,
    ).toBe(false);
    expect(
      seedCoversOutgoingBody(
        requirement,
        undefined,
        Y.encodeStateAsUpdate(previewBody(711, true)),
      ),
    ).toBe(false);
    expect(
      seedCoversOutgoingBody(
        requirement,
        undefined,
        Y.encodeStateAsUpdate(previewBody(712, false)),
      ),
    ).toBe(true);
  });

  it("finds the host's copy of a block made in the app covers it", () => {
    const made = previewBody(713, "absent");
    const requirement = outgoingRequirement(made);

    expect(
      readMarkdownBodyProof(made, BODY)?.body.firstChild?.attrs.isCompleteHtml,
    ).toBe(true);
    expect(
      seedCoversOutgoingBody(
        requirement,
        undefined,
        Y.encodeStateAsUpdate(previewBody(714, true)),
      ),
    ).toBe(true);
    expect(
      seedCoversOutgoingBody(
        requirement,
        undefined,
        Y.encodeStateAsUpdate(previewBody(715, false)),
      ),
    ).toBe(false);
  });

  it("places an owed edit beside a block made in the app onto the host's copy", () => {
    const source = previewBody(716, "absent");
    const baseUpdate = Y.encodeStateAsUpdate(source);
    appendParagraph(source, "authored word");
    // The successor's copy, written by the host: a new GUID with no shared
    // Yjs history, and the attribute set.
    const fresh = previewBody(717, true);
    const recipient = cloneFromUpdate(Y.encodeStateAsUpdate(fresh), 718);
    const preview = previewOf(fresh);

    const placement = stageArtifactBodyReplay(
      ARTIFACT_ID,
      fresh,
      {
        sourceDocGuid: "source-guid",
        baseUpdate,
        localUpdate: Y.encodeStateAsUpdate(source),
        includedLocalSequence: 1,
      },
      [],
    );

    if (placement.kind !== "placed" || placement.update === null)
      throw new Error("expected the owed edit to be placed");
    expect(previewOf(fresh)).toBe(preview);
    Y.applyUpdate(recipient, placement.update);
    expect(previewOf(recipient).getAttribute("isCompleteHtml")).toBe(true);
    expect(recipient.getXmlFragment(BODY).length).toBe(2);
    expect(
      readMarkdownBodyProof(recipient, BODY)?.body.lastChild?.textContent,
    ).toBe("authored word");
  });

  it("proves an acknowledged edit beside a block made in the app against the host's copy", () => {
    const source = previewBody(719, "absent");
    const baseUpdate = Y.encodeStateAsUpdate(source);
    const baseVector = Y.encodeStateVector(source);
    appendParagraph(source, "acknowledged word");
    const archive = [
      {
        artifactId: ARTIFACT_ID,
        binding: "binding-a",
        attachment: "attachment-a",
        cutId: "cut-a",
        publishedSeq: null,
        source: {
          sourceDocGuid: "source-guid",
          includedLocalSequence: 1,
          baseUpdate,
          localUpdate: Y.encodeStateAsUpdate(source),
          rawUpdate: Y.encodeStateAsUpdate(source, baseVector),
        },
      },
    ];
    const seed = previewBody(720, true);
    appendParagraph(seed, "acknowledged word");

    expect(
      proveAcknowledgedArchive(ARTIFACT_ID, archive, {
        update: Y.encodeStateAsUpdate(seed),
        receipt: undefined,
      })?.cuts.get("cut-a"),
    ).toBe(true);
  });
});

/**
 * Content the replay schema does not declare: a host-only node the host
 * contract does not list, and a mark no schema has.
 */
const UNDECLARED: readonly {
  readonly name: string;
  readonly write: (paragraph: Y.XmlElement) => void;
}[] = [
  {
    name: "an inline node",
    write: (paragraph) => {
      const widget = new Y.XmlElement("hostWidget");
      widget.setAttribute("id", "widget-1");
      paragraph.insert(0, [
        new Y.XmlText("See "),
        widget,
        new Y.XmlText(" later."),
      ]);
    },
  },
  {
    name: "a mark",
    write: (paragraph) => {
      const text = new Y.XmlText();
      text.insert(0, "See ");
      text.insert(4, "this", { hostHighlight: { tone: "warm" } });
      paragraph.insert(0, [text]);
    },
  },
];

describe("replay refuses a body holding content it does not declare", () => {
  function undeclaredBody(
    clientId: number,
    write: (paragraph: Y.XmlElement) => void,
  ): Y.Doc {
    const doc = new Y.Doc();
    doc.clientID = clientId;
    onTestFinished(() => doc.destroy());
    const paragraph = new Y.XmlElement("paragraph");
    write(paragraph);
    doc.getXmlFragment(BODY).insert(0, [paragraph]);
    return doc;
  }

  it.each(UNDECLARED)(
    "$name: no proof, no placement, no write",
    ({ write }) => {
      const source = undeclaredBody(720, write);
      const baseUpdate = Y.encodeStateAsUpdate(source);
      appendParagraph(source, "authored word");
      const fresh = undeclaredBody(721, write);
      const sourceBefore = Y.encodeStateAsUpdate(source);
      const freshBefore = Y.encodeStateAsUpdate(fresh);

      expect(readMarkdownBodyProof(fresh, BODY)).toBeNull();
      expect(readArtifactBodyReplayProof(fresh, ARTIFACT_ID)).toBeNull();
      expect(() => {
        assertOwedBodyCandidateCanInstall(ARTIFACT_ID, fresh);
      }).toThrow("Cannot decode the body seed without changing it");
      expect(
        stageArtifactBodyReplay(
          ARTIFACT_ID,
          fresh,
          {
            sourceDocGuid: "source-guid",
            baseUpdate,
            localUpdate: Y.encodeStateAsUpdate(source),
            includedLocalSequence: 1,
          },
          [],
        ),
      ).toEqual({ kind: "unplaced" });
      expect(
        seedCoversOutgoingBody(
          {
            artifactId: ARTIFACT_ID,
            sourceDocGuid: "outgoing-guid",
            receipt: null,
            coveredUpdate: Y.encodeStateAsUpdate(undeclaredBody(722, write)),
          },
          undefined,
          freshBefore,
        ),
      ).toBe(false);
      expect(Y.encodeStateAsUpdate(source)).toEqual(sourceBefore);
      expect(Y.encodeStateAsUpdate(fresh)).toEqual(freshBefore);
    },
  );
});
