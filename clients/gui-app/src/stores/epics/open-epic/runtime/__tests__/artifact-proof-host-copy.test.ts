import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import {
  HOST_COPY_SHAPES,
  asShown,
  hostWrittenBodyDoc,
  PLAIN_TABLE,
  RESIZED_TABLE,
  shownBody,
  type HostCopyShape,
} from "../../test-support/host-copy-after-stop";

const ARTIFACT_ID = "spec-host-copy";
const BODY = artifactBodyFragmentName(ARTIFACT_ID);

function disposable(doc: Y.Doc): Y.Doc {
  onTestFinished(() => doc.destroy());
  return doc;
}

function hostCopy(shape: HostCopyShape, clientId: number): Uint8Array {
  return Y.encodeStateAsUpdate(
    disposable(hostWrittenBodyDoc(ARTIFACT_ID, clientId, shape.hostCopy)),
  );
}

// Each byte snapshot is what the host saved after the computer restarted.
describe("the host's saved body after a stop", () => {
  it.each(HOST_COPY_SHAPES)(
    "retains the actual saved content for $name",
    (shape) => {
      const saved = new Y.Doc();
      onTestFinished(() => saved.destroy());
      Y.applyUpdate(saved, hostCopy(shape, 831 + shape.index));
      expect(shownBody(saved.getXmlFragment(BODY))).toEqual(
        asShown(shape.hostCopy),
      );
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

  it("keeps the prior saved size when the restarted host still has the older copy", () => {
    expect(RESIZE.edited).toEqual(RESIZED_TABLE);
    const saved = new Y.Doc();
    onTestFinished(() => saved.destroy());
    Y.applyUpdate(saved, hostCopy(OLDER_COPY, 864));
    expect(shownBody(saved.getXmlFragment(BODY))).toEqual(asShown(PLAIN_TABLE));
  });
});
