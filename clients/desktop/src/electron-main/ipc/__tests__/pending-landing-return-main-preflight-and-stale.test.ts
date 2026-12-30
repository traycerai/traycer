import { describe, expect, it } from "vitest";
import {
  content,
  draft,
  lagging,
  mirror,
  openWorld,
  pendingKey,
  sentLanding,
} from "./pending-landing-return-main-retire-recheck.test-support";

const portableClosedMirror = (revision: number) => {
  const { closedOnThisDevice: _closedOnThisDevice, ...hostRow } = lagging;
  return {
    ...hostRow,
    closed: true,
    mirrorBase: {
      viewOnly: true as const,
      storeId: sentLanding.landing.storeId,
      revision,
      scope: "scope",
      digest: `revision-${revision}`,
      closed: true,
    },
  };
};

describe("a new sandbox send in two windows", () => {
  it.each([
    ["passive", lagging, "no-conflict"],
    [
      "portable closed at same revision",
      portableClosedMirror(7),
      "no-conflict",
    ],
    [
      "portable closed at older revision",
      portableClosedMirror(6),
      "no-conflict",
    ],
    ["active", draft, "same-content"],
    ["edited", { ...lagging, localContentEditId: "edit" }, "different-content"],
    ["another host", { ...mirror, mirrorHostId: "other" }, "same-content"],
    ["owned", { ...mirror, ownershipEpoch: "epoch" }, "same-content"],
  ] as const)(
    "preflights a %s copy without changing either store",
    async (name, row, result) => {
      const w = await openWorld("late", draft);
      try {
        if (name.startsWith("portable closed")) {
          expect(row).toHaveProperty("closed", true);
          expect(row).not.toHaveProperty("closedOnThisDevice");
        }
        await w.writeSibling(row);
        expect(w.preflight()).toBe(result);
        expect(w.siblingDrafts()).toEqual([row]);
        expect(w.served(pendingKey)).toBeNull();
        w.revoke();
        expect(w.preflight()).toBe("held");
      } finally {
        await w.close();
      }
    },
  );
});

describe("a refused create's stale host listing", () => {
  it.each([
    ["old closed source with different content", lagging, true],
    ["portable closed at same revision", portableClosedMirror(7), false],
    ["portable closed at older revision", portableClosedMirror(6), false],
    ["newer host revision", portableClosedMirror(8), true],
    [
      "different host store",
      {
        ...lagging,
        mirrorBase: {
          storeId: "different-store",
          revision: 7,
          scope: "scope",
          digest: "other-store",
        },
      },
      true,
    ],
    [
      "genuine local content edit",
      {
        ...lagging,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "locally edited" }],
            },
          ],
        },
        localContentEdit: true,
        localContentEditId: "real-local-edit",
        lastTouchedAt: 1_002,
      },
      true,
    ],
    [
      "revisionless different text at 900",
      { ...lagging, lastTouchedAt: 900 },
      true,
    ],
    ["revisionless identical returned text at 1100", null, false],
  ] as const)(
    "handles %s after the refused draft is returned",
    async (name, row, comesIn) => {
      let w = await openWorld(lagging, draft);
      try {
        await w.remove();
        await w.openSibling();
        expect(w.siblingDrafts()).toEqual([]);
        w = await w.reload();
        expect(w.absence()).toBe("source-absent");
        await w.writeThird(lagging);
        expect(w.thirdDrafts()).toEqual([]);
        const prepared = await w.prepareReturn();
        expect(prepared).toMatchObject({ kind: "prepared" });
        expect(w.finishReturn(prepared)).toBe("committed");
        const [returned] = w.drafts();
        if (!returned) throw new Error("the refused source was not returned");
        expect(returned).toMatchObject({ content, closed: true });
        if (name.startsWith("portable closed")) {
          expect(row).not.toBeNull();
          expect(row).toHaveProperty("closed", true);
          expect(row).not.toHaveProperty("closedOnThisDevice");
        }
        const staleRow =
          row === null
            ? { ...lagging, content: returned.content, lastTouchedAt: 1_100 }
            : row;
        await w.writeThird(staleRow);
        expect(w.thirdDrafts()).toEqual(comesIn ? [staleRow] : []);
      } finally {
        await w.close();
      }
    },
  );
});
