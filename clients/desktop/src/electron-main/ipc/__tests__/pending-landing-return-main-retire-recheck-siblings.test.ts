import { describe, expect, it } from "vitest";
import {
  pendingKey,
  content,
  draft,
  unconfirmedRaw,
  openWorld,
  withWorld,
  mirror,
  lagging,
} from "./pending-landing-return-main-retire-recheck.test-support";

describe("a new sandbox send in two windows", () => {
  it.each([
    ["another open tab", draft, draft],
    [
      "a local edit",
      { ...lagging, localContentEdit: true, localContentEditId: "other-edit" },
      draft,
    ],
    [
      "a live acknowledged edit",
      { ...lagging, localContentEditId: "synced-edit" },
      draft,
    ],
    ["a retained edit", { ...mirror, retainedEdit: true }, draft],
  ] as const)(
    "saves authored siblings and removes mirrors for %s",
    async (_, copy, owner) => {
      const world = await openWorld(copy, owner);
      try {
        await world.remove();
        expect(world.drafts()).toEqual([]);
        if (copy === draft) expect(world.siblingDrafts()).toEqual([]);
        else {
          expect(world.siblingDrafts()).toMatchObject([
            { content: copy.content, closedOnThisDevice: true },
          ]);
          expect(world.siblingDrafts()[0]?.id).not.toBe(draft.id);
        }
      } finally {
        await world.close();
      }
    },
  );
  it.each([
    ["a moved row", { ...mirror, ownershipEpoch: "another" }, draft],
    ["another host", { ...mirror, mirrorHostId: "different" }, draft],
    ["changed owner text", mirror, { ...draft, content: lagging.content }],
  ] as const)(
    "holds %s without dropping either row",
    async (_, copy, owner) => {
      const world = await openWorld(copy, owner);
      try {
        expect(await world.tryRemove()).toEqual({ kind: "held" });
        expect(world.drafts()).toMatchObject([owner]);
        expect(world.siblingDrafts()).toMatchObject([copy]);
        expect(world.served(pendingKey)).toBe(unconfirmedRaw);
      } finally {
        await world.close();
      }
    },
  );
});

describe("a first send while its window saves something else", () => {
  it(
    "still proves its own draft gone, so the create may go out and settle",
    withWorld(async (w) => {
      const token = await w.remove();
      const queued = w.unrelated();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.absence()).toBe("source-absent");
      const saving = w.store.flush();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.absence()).toBe("source-absent");
      await saving;
      await queued;

      const again = w.unrelated();
      expect(await w.retireSource(token)).toEqual({ kind: "source-retired" });
      await again;
    }),
  );

  it(
    "gets its message back in Drafts when it is returned",
    withWorld(async (w) => {
      expect(w.cancel(await w.remove())).toBe("cancelled");
      const queued = w.unrelated();
      const prepared = await w.prepareReturn();
      expect(prepared).toEqual({
        kind: "prepared",
        token: expect.any(String),
      });
      const again = w.unrelated();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.finishReturn(prepared)).toBe("committed");
      expect(w.drafts()).toMatchObject([{ content, closed: true }]);
      await queued;
      await again;
    }),
  );
});
