import { describe, expect, it } from "vitest";
import {
  ACCOUNT,
  OTHER,
  THIRD,
  pendingKey,
  content,
  draft,
  sentLanding,
  unconfirmedRaw,
  confirmedRaw,
  openWorld,
  mirror,
  lagging,
} from "./pending-landing-return-main-retire-recheck.test-support";

describe("a new sandbox send in two windows", () => {
  it.each([
    ["matching", mirror],
    ["lagging", lagging],
    ["matching with newer time", { ...mirror, lastTouchedAt: 2 }],
  ] as const)(
    "retires the %s closed host mirror on the first send",
    async (_, copy) => {
      const world = await openWorld(copy, draft);
      try {
        const token = await world.remove();
        expect(world.absence()).toBe("source-absent");
        expect(await world.retireSource(token)).toEqual({
          kind: "source-retired",
        });
        await world.store.flush();
        expect(world.confirm(token)).toMatchObject({ kind: "confirmed" });
        expect(world.served(pendingKey)).toBe(confirmedRaw);
        expect(world.drafts()).toEqual([]);
        expect(world.siblingDrafts()).toEqual([]);
        expect(world.removedFrom).toEqual([OTHER]);
        expect(
          world.store.lookupPendingLandingReturn(ACCOUNT, draft.id),
        ).toEqual({ kind: "absent" });
        await world.writeSibling(copy);
        expect(world.siblingDrafts()).toEqual([]);
      } finally {
        await world.close();
      }
    },
  );

  it("keeps the staged Send's exact delete operation after restart", async () => {
    let world = await openWorld(null, draft);
    try {
      const token = await world.retire();
      expect(world.confirm(token)).toMatchObject({ kind: "confirmed" });
      expect(world.served(pendingKey)).toBe(confirmedRaw);
      world = await world.reload();
      expect(
        world.landingSends
          .view()
          ?.deliveries.find((item) => item.draftId === draft.id)?.deleteTarget,
      ).toEqual(sentLanding);
    } finally {
      await world.close();
    }
  });
  it("sweeps a host copy arriving after source removal but before acceptance", async () => {
    const world = await openWorld("late", draft);
    try {
      const token = await world.remove();
      await world.writeSibling(lagging);
      expect(world.siblingDrafts()).toEqual([]);
      expect(world.absence()).toBe("source-absent");
      expect(await world.retireSource(token)).toEqual({
        kind: "source-retired",
      });
      await world.store.flush();
      expect(world.confirm(token)).toMatchObject({ kind: "confirmed" });
      expect(world.siblingDrafts()).toEqual([]);
      expect(world.removedFrom).toEqual([OTHER]);
      expect(world.store.lookupPendingLandingReturn(ACCOUNT, draft.id)).toEqual(
        { kind: "absent" },
      );
    } finally {
      await world.close();
    }
  });

  it("removes both passive siblings before either can hand a short copy back", async () => {
    const w = await openWorld(lagging, draft);
    try {
      await w.writeThird(mirror);
      await w.remove();
      expect(w.siblingDrafts()).toEqual([]);
      expect(w.thirdDrafts()).toEqual([]);
      expect(w.removedFrom.sort()).toEqual([OTHER, THIRD]);
      await w.closeSibling();
      expect(w.drafts()).toEqual([]);
      expect(w.absence()).toBe("source-absent");
      expect(w.served(pendingKey)).toBe(unconfirmedRaw);
      expect(w.recheck()).toBe("held");
    } finally {
      await w.close();
    }
  });
  it("retires the open mirror along with passive siblings", async () => {
    const w = await openWorld(lagging, draft);
    try {
      await w.writeThird(draft);
      await w.remove();
      expect(w.siblingDrafts()).toEqual([]);
      expect(w.thirdDrafts()).toEqual([]);
      expect(w.drafts()).toEqual([]);
      expect(w.removedFrom.sort()).toEqual([OTHER, THIRD]);
    } finally {
      await w.close();
    }
  });
  it("keeps a closing acknowledged edit under its own ID through a sibling's confirmed send", async () => {
    let w = await openWorld("handoff", draft);
    try {
      const token = await w.remove();
      const copies = w.siblingDrafts();
      expect(copies).toMatchObject([
        { content: lagging.content, closedOnThisDevice: true },
      ]);
      expect(copies[0]?.id).not.toBe(draft.id);
      expect(await w.retireSource(token)).toEqual({ kind: "source-retired" });
      await w.store.flush();
      expect(w.confirm(token)).toMatchObject({ kind: "confirmed" });
      expect(w.served(pendingKey)).toBe(confirmedRaw);
      w = await w.reload();
      expect(w.drafts()).toEqual([]);
      expect(w.siblingDrafts()).toEqual(copies);
    } finally {
      await w.close();
    }
  });
  it("blocks reopening and a late host list across restart until a refused create gives the full text back once", async () => {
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
      expect(w.drafts()[0]?.id).not.toBe(draft.id);
      expect(w.siblingDrafts()).toEqual([]);
      expect(w.thirdDrafts()).toEqual([]);
    } finally {
      await w.close();
    }
  });
});
