/**
 * Steps for the wait tests that `epic-session-wait-rig.ts` does not have. They
 * work on a `WaitRig` from outside, so the rig stays as it is.
 */
import { expect, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  documentParagraphs,
  occurrences,
  WAIT_RIG_BASE_TEXT,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";

/**
 * The computer's copy of a document has the text the pool had before anything
 * was typed, but a history of its own: the same words are other insertions, as
 * when a room document is served by two servers that never shared a receipt.
 * Call it before the return begins.
 */
export function computerHoldsItsOwnHistory(
  rig: WaitRig,
  artifactId: string,
  clientId: number,
): void {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  onTestFinished(() => doc.destroy());
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(WAIT_RIG_BASE_TEXT)]);
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(0, [paragraph]);
  rig.doc(artifactId).computerDoc = doc;
}

/** The keys typed in a document, as the words they were. */
export function typedWords(rig: WaitRig, artifactId: string): string[] {
  return rig
    .doc(artifactId)
    .typed.split(" ")
    .filter((word) => word !== "")
    .map((word) => ` ${word}`);
}

/**
 * Every typed word once in one paragraph of the window and of the computer's
 * copy, and both copies the same.
 */
export function expectTypedWordsOnce(rig: WaitRig, artifactId: string): void {
  const windowText = rig.shown(artifactId);
  const computerText = documentParagraphs(
    artifactId,
    rig.doc(artifactId).computerDoc,
  );
  const label = (where: string): string => `${where}, ${artifactId}`;
  expect(windowText.length, label("paragraphs in the window")).toBe(1);
  expect(computerText, label("the computer has what the window shows")).toEqual(
    windowText,
  );
  expect(windowText[0].startsWith(WAIT_RIG_BASE_TEXT), label("base")).toBe(
    true,
  );
  for (const word of typedWords(rig, artifactId)) {
    expect(
      occurrences(windowText[0], word),
      label(`${word} in the window`),
    ).toBe(1);
    expect(
      occurrences(computerText[0], word),
      label(`${word} on the computer`),
    ).toBe(1);
  }
}
