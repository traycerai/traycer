import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import {
  bodyWrittenInApp,
  editAsTheEditor,
  HOST_COPY_SHAPES,
  hostWrittenBodyDoc,
  PLAIN_TABLE,
  RESIZED_TABLE,
  type HostCopyShape,
} from "../../test-support/host-copy-after-stop";
import {
  proveAcknowledgedArchive,
  seedCoversOutgoingBody,
} from "../artifact-seed-coverage";

const ARTIFACT_ID = "spec-host-copy";
const BODY = artifactBodyFragmentName(ARTIFACT_ID);

function disposable(doc: Y.Doc): Y.Doc {
  onTestFinished(() => doc.destroy());
  return doc;
}

function appendWords(doc: Y.Doc, text: string): void {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  const body = doc.getXmlFragment(BODY);
  body.insert(body.length, [paragraph]);
}

/** The person's change as a cut the computer acknowledged. */
function acknowledgedChange(shape: HostCopyShape, clientId: number) {
  const source = disposable(
    hostWrittenBodyDoc(ARTIFACT_ID, clientId, shape.served),
  );
  const baseUpdate = Y.encodeStateAsUpdate(source);
  const baseVector = Y.encodeStateVector(source);
  editAsTheEditor(source.getXmlFragment(BODY), () => shape.edited);
  return [
    {
      artifactId: ARTIFACT_ID,
      binding: "binding-a",
      attachment: "attachment-a",
      cutId: "cut-a",
      source: {
        sourceDocGuid: "source-guid",
        includedLocalSequence: 1,
        baseUpdate,
        localUpdate: Y.encodeStateAsUpdate(source),
        rawUpdate: Y.encodeStateAsUpdate(source, baseVector),
      },
    },
  ];
}

function hostCopy(shape: HostCopyShape, clientId: number): Uint8Array {
  return Y.encodeStateAsUpdate(
    disposable(hostWrittenBodyDoc(ARTIFACT_ID, clientId, shape.hostCopy)),
  );
}

// Each proof against the host's copy of a body after the computer stops and
// starts again. See `HOST_COPY_SHAPES` for what the host keeps.
describe("the proofs against the host's copy after a stop", () => {
  it.each(HOST_COPY_SHAPES)(
    "finds the host's copy covers a held body holding $name",
    (shape) => {
      const held = disposable(
        bodyWrittenInApp(ARTIFACT_ID, 801 + shape.index, shape),
      );
      expect(
        seedCoversOutgoingBody(
          {
            artifactId: ARTIFACT_ID,
            sourceDocGuid: "outgoing-guid",
            receipt: null,
            coveredUpdate: Y.encodeStateAsUpdate(held),
          },
          undefined,
          hostCopy(shape, 811 + shape.index),
        ),
      ).toBe(true);
    },
  );

  it.each(HOST_COPY_SHAPES)(
    "proves an acknowledged change to $name against the host's copy",
    (shape) => {
      const archive = acknowledgedChange(shape, 821 + shape.index);
      expect(
        proveAcknowledgedArchive(
          ARTIFACT_ID,
          archive,
          hostCopy(shape, 831 + shape.index),
          undefined,
        )?.cuts.get("cut-a"),
      ).toBe(true);
    },
  );

  it.each(HOST_COPY_SHAPES)(
    "matches the host's copy as the base of a word typed after $name",
    (shape) => {
      const source = disposable(
        bodyWrittenInApp(ARTIFACT_ID, 841 + shape.index, shape),
      );
      const baseUpdate = Y.encodeStateAsUpdate(source);
      const baseVector = Y.encodeStateVector(source);
      appendWords(source, "typed word");
      const typed = {
        sourceDocGuid: "source-guid",
        includedLocalSequence: 1,
        baseUpdate,
        localUpdate: Y.encodeStateAsUpdate(source),
        rawUpdate: Y.encodeStateAsUpdate(source, baseVector),
      };
      expect(
        seedCoversOutgoingBody(
          {
            artifactId: ARTIFACT_ID,
            sourceDocGuid: "source-guid",
            receipt: null,
            coveredUpdate: Y.encodeStateAsUpdate(source),
            authored: [{ source: typed }],
          },
          undefined,
          hostCopy(shape, 851 + shape.index),
        ),
      ).toBe(true);
    },
  );

  // A copy made before the computer had the resize renders to the same file
  // as the held body. A proof that compared the file would release the body
  // and lose the resize, which the computer keeps once it has it.
  const RESIZE = HOST_COPY_SHAPES[0];
  const OLDER_COPY: HostCopyShape = {
    ...RESIZE,
    name: "a copy made before the resize",
    hostCopy: PLAIN_TABLE,
  };

  it("does not find a copy made before a resize covers the held body", () => {
    expect(RESIZE.edited).toEqual(RESIZED_TABLE);
    const held = disposable(bodyWrittenInApp(ARTIFACT_ID, 861, RESIZE));
    expect(
      seedCoversOutgoingBody(
        {
          artifactId: ARTIFACT_ID,
          sourceDocGuid: "outgoing-guid",
          receipt: null,
          coveredUpdate: Y.encodeStateAsUpdate(held),
        },
        undefined,
        hostCopy(OLDER_COPY, 862),
      ),
    ).toBe(false);
  });

  it("does not prove an acknowledged resize against a copy made before it", () => {
    const archive = acknowledgedChange(RESIZE, 863);
    expect(
      proveAcknowledgedArchive(
        ARTIFACT_ID,
        archive,
        hostCopy(OLDER_COPY, 864),
        undefined,
      )?.cuts.get("cut-a"),
    ).toBe(false);
  });
});
