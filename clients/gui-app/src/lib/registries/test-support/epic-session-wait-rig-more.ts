/**
 * Steps for the wait tests that `epic-session-wait-rig.ts` does not have. They
 * work on a `WaitRig` from outside, so the rig stays as it is.
 */
import { expect, onTestFinished } from "vitest";
import { act } from "@testing-library/react";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  documentParagraphs,
  openWaitRigWithLocalHostClient,
  openWaitRigWithTwoLocalHostClients,
  occurrences,
  openWaitRig,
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

/** The task lanes of one session, the pool's or a computer's. */
export function setTaskLanes(
  rig: WaitRig,
  sessionIndex: number,
  status: "reconnecting" | "open",
): void {
  const session = rig.spy.sessions[sessionIndex];
  act(() => {
    session.status?.onConnectionStatus(status, null, null, null);
    session.state?.onConnectionStatus(status, null, null, null);
  });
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

/** A fixed-width word no other key of the run repeats. */
export const keyWords = () => {
  let count = 0;
  return () => {
    count += 1;
    return ` w${String(count).padStart(2, "0")}`;
  };
};

export const openPositionedWait = (
  name: string,
  documentCount: number,
  newOnPoolCount: number,
) =>
  openWaitRig({
    name,
    documentCount,
    openDocumentCount: documentCount,
    newOnPoolCount,
    deletedOnComputerCount: 0,
    withUnchangedParagraph: false,
    statesPositions: { pool: true, computer: true },
    withoutPositionCount: 0,
  });
export const openAllOnPool = (name: string, documentCount: number) =>
  openPositionedWait(name, documentCount, 0);

const localPoolOptions = (name: string, documentCount: number) => ({
  name,
  documentCount,
  openDocumentCount: documentCount,
  newOnPoolCount: 0,
  deletedOnComputerCount: 0,
  withUnchangedParagraph: false,
  statesPositions: { pool: true, computer: true },
  withoutPositionCount: 0,
});

export const openAllOnPoolWithLocalHostClient = (
  name: string,
  documentCount: number,
) => openWaitRigWithLocalHostClient(localPoolOptions(name, documentCount));

export const openAllOnPoolWithTwoLocalHostClients = (
  name: string,
  documentCount: number,
  additionalHostId: string,
) =>
  openWaitRigWithTwoLocalHostClients(
    localPoolOptions(name, documentCount),
    additionalHostId,
  );

/** The first batch of every document: one insertion, taken, not answered. */
export async function sendFirstBatch(
  rig: WaitRig,
  word: () => string,
): Promise<void> {
  for (const d of rig.documents) rig.insert(d.artifactId, word());
  await rig.flush();
  for (const d of rig.documents) {
    expect(rig.poolTakes(d.artifactId), "the first batch").toBe(1);
  }
}

export const keyAll = (rig: WaitRig, word: () => string): void => {
  for (const d of rig.documents) rig.type(d.artifactId, word());
};

/** The tab was never given a read-only presentation. */
export const expectNeverReadOnly = (rig: WaitRig): void => {
  expect(rig.presentations.length).toBeGreaterThan(0);
  for (const seen of rig.presentations) {
    expect(seen).not.toMatch(/^(establishing|failed):/);
  }
};

/** What the window and the computer's copy hold of a document, once each key. */
export const expectKeysOnce = (rig: WaitRig, artifactId: string): void => {
  const d = rig.doc(artifactId);
  const everything = [`${WAIT_RIG_BASE_TEXT}${d.typed}`];
  expect(rig.shown(artifactId), "the window").toEqual(everything);
  expect(documentParagraphs(artifactId, d.computerDoc), "the computer").toEqual(
    everything,
  );
};

/**
 * Every key once in the window and in the computer's copy; the pool holds
 * what it was sent and the computer was sent none of it; the window reads
 * synced. `others` are paragraphs another person wrote, in every copy.
 */
export function expectEveryWordOnce(
  rig: WaitRig,
  others: readonly string[],
): void {
  for (const d of rig.documents) {
    const everything = [`${WAIT_RIG_BASE_TEXT}${d.typed}`, ...others];
    expect(rig.shown(d.artifactId), "the window").toEqual(everything);
    expect(
      documentParagraphs(d.artifactId, d.computerDoc),
      "the computer",
    ).toEqual(everything);
    expect(documentParagraphs(d.artifactId, d.poolDoc), "the pool").toEqual([
      ...(d.poolFirstBatch ?? []),
      ...others,
    ]);
    expect(
      rig.poolLaneOf(d.artifactId).updates,
      "sent to the pool",
    ).toHaveLength(1);
  }
  expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
}
