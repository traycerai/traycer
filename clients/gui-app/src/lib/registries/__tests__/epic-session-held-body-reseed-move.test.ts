/**
 * When a server sends its document again (or reopens it as a new document),
 * letters typed before the new install settles are refused on the old write
 * permission and placed under new ids. Once that server confirms them, the
 * document's open work ends in the registry, while the window's own-edits
 * history stays for the open task. Moving to another server that already took
 * in that saved version must not place those letters a second time.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import {
  openReleaseRig,
  type BodyEdit,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  closeReleaseWorld,
  CURRENT_MINORS,
  nextName,
  openReleaseWorld,
} from "./epic-session-held-body-release-test-support";

beforeEach(openReleaseWorld);
afterEach(closeReleaseWorld);

const insertBefore =
  (paragraphIndex: number, marker: string, text: string): BodyEdit =>
  (fragment) => {
    const paragraph = fragment.get(paragraphIndex);
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected a paragraph");
    }
    const content = paragraph.get(0);
    if (!(content instanceof Y.XmlText)) {
      throw new Error("expected paragraph text");
    }
    const at = content.toJSON().indexOf(marker);
    if (at < 0) throw new Error(`marker ${marker} not found`);
    content.insert(at, text);
  };

describe("placed edits survive the end of open work across a later server move", () => {
  it.each([
    {
      label: "three keys refused during a same-document reseed",
      keys: ["z", " ", "p"],
      extraAfterLeave: null,
      otherServerTookKeys: true,
      expected: ["alpha w059z p one", "bravo"],
      expectedComputerWrites: 0,
    },
    {
      label: "a pasted sentence refused during a same-document reseed",
      keys: ["A whole pasted sentence. "],
      extraAfterLeave: null,
      otherServerTookKeys: true,
      expected: ["alpha w059A whole pasted sentence.  one", "bravo"],
      expectedComputerWrites: 0,
    },
    {
      label:
        "three keys refused during a same-document reseed alongside a new key typed while moving",
      keys: ["z", " ", "p"],
      extraAfterLeave: "!",
      otherServerTookKeys: true,
      expected: ["alpha w059z p! one", "bravo"],
      expectedComputerWrites: 1,
    },
    {
      // The other half: what the next server never took in is still written.
      label:
        "or leave out three keys the next server never took in, refused during a same-document reseed,",
      keys: ["z", " ", "p"],
      extraAfterLeave: null,
      otherServerTookKeys: false,
      expected: ["alpha w059z p one", "bravo"],
      expectedComputerWrites: 1,
    },
  ])(
    "does not double $label after moving to another server",
    async ({
      keys,
      extraAfterLeave,
      otherServerTookKeys,
      expected,
      expectedComputerWrites,
    }) => {
      const timers = captureTimeouts([5_000], "store.ts");
      try {
        const rig = await openReleaseRig({
          name: nextName(),
          paragraphs: ["alpha one", "bravo"],
          minors: CURRENT_MINORS,
          startsOnPool: true,
          staysOnComputer: false,
        });

        // Typing accepted by server B before it sends its document again.
        for (const ch of [" ", "w", "0", "5"]) {
          await rig.type(insertBefore(0, " one", ch));
        }
        await rig.poolAnswersUntilSettled();
        const beforeLast = rig.poolSavedUpdate();
        await rig.type(insertBefore(0, " one", "9"));
        await rig.poolAnswersUntilSettled();
        const beforeKeys = {
          paragraphs: rig.poolSaved(),
          update: rig.poolSavedUpdate(),
        };

        // Server B sends its document again (one key behind); keys typed while
        // the old editor is still mounted are refused on the old hold and
        // placed under new translated ids on B's new install.
        await rig.poolReseedsWhileTyping(
          keys.map((text) => insertBefore(0, " one", text)),
          {
            position: 70,
            seedUpdate: beforeLast,
          },
        );

        // Server B confirms the placing (not yet published past version 9), so
        // open work ends in the registry while B's acknowledged edits stay ready
        // to carry if the task moves before B publishes.
        await rig.poolAnswersUntilSettled();
        const savedOnPool = [`alpha w059${keys.join("")} one`, "bravo"];
        expect(rig.poolSaved()).toEqual(savedOnPool);
        expect(rig.snapshot()).toMatchObject({
          shown: savedOnPool,
          unsynced: false,
          retained: 0,
          carrySources: 0,
        });

        // Server B publishes version 10 (carrying the translated ids, not the
        // refused original ids), and the window moves to server A which took in
        // version 10 and answers with B's session record.
        rig.serversRecordWhatArrived("answered");
        if (!otherServerTookKeys)
          rig.serversTookPoolOnlyUpTo(beforeKeys.update);
        await rig.poolLeaves();
        if (extraAfterLeave !== null) {
          await rig.type(insertBefore(0, " one", extraAfterLeave));
        }
        await rig.computerSeeds({
          paragraphs: otherServerTookKeys
            ? rig.poolSaved()
            : beforeKeys.paragraphs,
          position: 71,
          receipt: undefined,
        });
        await rig.drive();
        const waitedForPoolProof = timers.fire(5_000);
        if (waitedForPoolProof > 0) await rig.drive();

        await rig.reaches({ text: expected, order: "exact" });
        expect(rig.snapshot().computerWrites).toBe(expectedComputerWrites);
      } finally {
        timers.restore();
      }
    },
    25_000,
  );
});
