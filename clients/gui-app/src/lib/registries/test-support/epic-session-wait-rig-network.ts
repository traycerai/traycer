/**
 * The window's network breaks during a planned return and comes back, on a
 * `WaitRig` from outside. Every connection of the window to the pool breaks
 * together: the task's lanes and the body lane of each open document. The
 * pool's positions are kept here, because every frame this file sends states
 * its own.
 */
import { act, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  assertTestFixture,
  poolStatusLaneSnapshot,
  type CapturedPoolBodyLane,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  deliverPositionedDoc,
  deliverPositionedDocAck,
  documentParagraphs,
  occurrences,
  type WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";

const POOL_START = 10;

export interface NetworkWait {
  /** Everything the pool's connections of the window lose, at once. */
  breaks(): void;
  /** The pool's task lanes open again, with the status snapshot. */
  poolTasksBack(): Promise<void>;
  /**
   * The body lane of each open document opens again and serves a whole copy.
   * The pool saved the word each of them sent before the break, and the copy
   * has it.
   */
  poolDocumentsBack(): Promise<void>;
  /** Both of the above, the task lanes first. */
  poolBack(): Promise<void>;
  /** The computer's connection opens and serves its copy of each document. */
  computerBack(): Promise<void>;
  /** The pool takes what it is sent and answers it, stating the next position. */
  poolAnswers(artifactId: string): Promise<boolean>;
  /** Another person typed on the pool while the window could not hear it. */
  otherPersonTypes(
    artifactId: string,
    where: "in the line" | "in a paragraph",
    words: string,
  ): void;
  /** The pool answers all it was sent; the computer takes it in; the window moves. */
  finishOnComputer(): Promise<void>;
}

export function createNetworkWait(
  rig: WaitRig,
  computer: WaitRigComputer,
): NetworkWait {
  const positions = new Map<string, number>(
    rig.documents.map((d) => [d.artifactId, POOL_START]),
  );
  const standsAt = (artifactId: string): number => {
    const position = positions.get(artifactId);
    assertTestFixture(position, "expected a document of the rig");
    return position;
  };
  const advance = (artifactId: string): number => {
    const next = standsAt(artifactId) + 1;
    positions.set(artifactId, next);
    return next;
  };
  const sentBefore = new Map<string, number>();
  const poolLanes = (): CapturedPoolBodyLane[] =>
    rig.documents.map((d) => rig.poolLaneOf(d.artifactId));
  const bodyOf = (artifactId: string, doc: Y.Doc): Y.XmlFragment =>
    doc.getXmlFragment(artifactBodyFragmentName(artifactId));

  const onTheOldConnection = (artifactId: string): Uint8Array[] => {
    const d = rig.doc(artifactId);
    const lane = rig.poolLaneOf(artifactId);
    const before = sentBefore.get(artifactId) ?? lane.updates.length;
    return lane.updates.slice(d.poolTook, before).map(({ update }) => update);
  };

  const wait: NetworkWait = {
    breaks: () => {
      for (const lane of poolLanes())
        sentBefore.set(lane.artifactId, lane.updates.length);
      act(() => {
        rig.poolSession.status?.onConnectionStatus(
          "reconnecting",
          null,
          null,
          null,
        );
        rig.poolSession.state?.onConnectionStatus(
          "reconnecting",
          null,
          null,
          null,
        );
        for (const lane of poolLanes())
          lane.callbacks.onConnectionStatus("reconnecting", null, null, null);
      });
    },
    poolTasksBack: async () => {
      const epoch = poolLanes().at(0)?.authorityEpoch;
      assertTestFixture(epoch, "expected an open document");
      await act(async () => {
        rig.poolSession.status?.onConnectionStatus("open", null, null, null);
        rig.poolSession.state?.onConnectionStatus("open", null, null, null);
        rig.poolSession.status?.onSnapshot(poolStatusLaneSnapshot(epoch), true);
        await Promise.resolve();
      });
      await rig.flush();
    },
    poolDocumentsBack: async () => {
      for (const d of rig.documents) {
        const lane = rig.poolLaneOf(d.artifactId);
        const old = onTheOldConnection(d.artifactId);
        if (old.length > 0) {
          for (const update of old) Y.applyUpdate(d.poolDoc, update);
          advance(d.artifactId);
        }
        // What was typed into the dead connection never reached the pool.
        d.poolTook = lane.updates.length;
        d.poolAnsweredTook = d.poolTook;
      }
      await act(async () => {
        for (const d of rig.documents) {
          const lane = rig.poolLaneOf(d.artifactId);
          lane.callbacks.onConnectionStatus("open", null, null, null);
          deliverPositionedDoc(lane, lane.authorityEpoch, {
            docGuid: d.poolGuid,
            doc: d.poolDoc,
            publishedSeq: standsAt(d.artifactId),
            readOnly: undefined,
          });
        }
        await Promise.resolve();
      });
      await rig.flush();
    },
    poolBack: async () => {
      await wait.poolTasksBack();
      await wait.poolDocumentsBack();
    },
    computerBack: async () => {
      await rig.openCandidate(computer.index);
      for (const d of rig.documents)
        await rig.computerSeeds(computer, d.artifactId);
    },
    poolAnswers: async (artifactId) => {
      const d = rig.doc(artifactId);
      const lane = rig.poolLaneOf(artifactId);
      const taken = rig.poolTakes(artifactId);
      if (taken === 0 && d.poolAnsweredTook === d.poolTook) return false;
      d.poolAnsweredTook = d.poolTook;
      const position = advance(artifactId);
      await act(async () => {
        deliverPositionedDocAck(lane, lane.authorityEpoch, {
          docGuid: d.poolGuid,
          coverageStateVectorBase64: encodeDocStateVectorBase64(d.poolDoc),
          publishedSeq: position,
        });
        await Promise.resolve();
      });
      await rig.flush();
      return true;
    },
    otherPersonTypes: (artifactId, where, words) => {
      const fragment = bodyOf(artifactId, rig.doc(artifactId).poolDoc);
      if (where === "in a paragraph") {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText(words)]);
        fragment.insert(fragment.length, [paragraph]);
      } else {
        const first = fragment.get(0);
        if (!(first instanceof Y.XmlElement)) throw new Error("a paragraph");
        const text = first.get(0);
        if (!(text instanceof Y.XmlText)) throw new Error("paragraph text");
        text.insert(text.length, words);
      }
      advance(artifactId);
    },
    finishOnComputer: async () => {
      for (let pass = 0; pass < 20; pass += 1) {
        let busy = false;
        for (const d of rig.documents)
          if (await wait.poolAnswers(d.artifactId)) busy = true;
        if (!busy) break;
      }
      for (const d of rig.documents)
        await rig.computerTakesPoolSaveAt(
          computer,
          d.artifactId,
          standsAt(d.artifactId),
        );
      await waitFor(() => expect(rig.servingHostId()).toBe("host-a"));
      for (const d of rig.documents)
        await rig.computerServes(computer, d.artifactId);
    },
  };
  return wait;
}

/**
 * The window ended on the computer (and reads synced, when it must); its copy
 * and the computer's are the same, and each word is in it once.
 */
export function expectEndedOnComputer(
  rig: WaitRig,
  artifactId: string,
  words: readonly string[],
  mustReadSynced: boolean,
): void {
  expect(rig.servingHostId(), "the computer serves the window").toBe("host-a");
  if (mustReadSynced)
    expect(rig.hasUnsyncedEdits(), "reads synced").toBe(false);
  const shown = rig.shown(artifactId);
  expect(
    documentParagraphs(artifactId, rig.doc(artifactId).computerDoc),
    "the computer has what the window shows",
  ).toEqual(shown);
  const text = shown.join("\n");
  for (const word of words)
    expect(occurrences(text, word), `${word} once`).toBe(1);
}
