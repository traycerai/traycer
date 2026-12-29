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

describe("a new sandbox send in two windows", () => {
  it.each([
    ["passive", lagging, "no-conflict"],
    ["active", draft, "same-content"],
    ["edited", { ...lagging, localContentEditId: "edit" }, "different-content"],
    ["another host", { ...mirror, mirrorHostId: "other" }, "same-content"],
    ["owned", { ...mirror, ownershipEpoch: "epoch" }, "same-content"],
  ] as const)(
    "preflights a %s copy without changing either store",
    async (_, row, result) => {
      const w = await openWorld("late", draft);
      try {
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
    ["old closed source", lagging, false],
    [
      "newer host revision",
      {
        ...lagging,
        mirrorBase: {
          storeId: sentLanding.landing.storeId,
          revision: 8,
          scope: "scope",
          digest: "newer",
        },
      },
      true,
    ],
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
  ] as const)(
    "handles %s after the refused draft is returned",
    async (_, row, comesIn) => {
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
        expect(w.drafts()).toMatchObject([{ content, closed: true }]);
        await w.writeThird(row);
        expect(w.thirdDrafts()).toEqual(comesIn ? [row] : []);
      } finally {
        await w.close();
      }
    },
  );
});
