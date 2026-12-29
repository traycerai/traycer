import { describe, expect, it } from "vitest";
import { createEmptyPerWindowSnapshot } from "../../windows/per-window-state";
import {
  ACCOUNT,
  OTHER,
  pendingKey,
  draft,
  unconfirmedRaw,
  confirmedRaw,
  movedRaw,
  claim,
  claimed,
  claimedRaw,
  withWorld,
} from "./pending-landing-return-main-retire-recheck.test-support";
import type { World } from "./pending-landing-return-main-retire-recheck.test-support";

describe("source retirement recheck through the real main process", () => {
  it(
    "confirms the exact record once while an unrelated window save is queued",
    withWorld(async (w) => {
      const token = await w.retire();
      expect(w.recheck()).toBe("source-retired");

      const queued = w.unrelated();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.recheck()).toBe("source-retired");
      expect(w.confirm(token)).toEqual({
        kind: "confirmed",
        token: expect.any(String),
      });
      expect(w.served(pendingKey)).toBe(confirmedRaw);
      expect(w.confirm(token)).toBe("held");
      expect(w.served(pendingKey)).toBe(confirmedRaw);
      await queued;
    }),
  );

  it(
    "keeps the recovering source-absence proof held through unrelated churn until the file settles",
    withWorld(async (w) => {
      const token = await w.retire();
      expect(w.cancel(token)).toBe("cancelled");
      expect(w.absence()).toBe("source-absent");

      const queued = w.unrelated();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.absence()).toBe("held");
      await queued;
      await w.store.flush();
      expect(w.absence()).toBe("source-absent");
    }),
  );

  it(
    "rechecks the retirement while an unrelated window write is in flight",
    withWorld(async (w) => {
      await w.retire();
      const queued = w.unrelated();
      // A flush starts the write synchronously: the file is in flight, not yet saved.
      const saving = w.store.flush();
      expect(w.store.durableWindowSnapshots()).toBeNull();
      expect(w.recheck()).toBe("source-retired");
      await saving;
      await queued;
    }),
  );

  const blockers: ReadonlyArray<{
    readonly name: string;
    readonly apply: (world: World) => void;
    readonly served: string;
  }> = [
    {
      name: "the pending record moved",
      apply: (world) => {
        world.put(pendingKey, movedRaw, unconfirmedRaw);
      },
      served: movedRaw,
    },
    {
      name: "the window was revoked",
      apply: (world) => {
        world.revoke();
      },
      served: unconfirmedRaw,
    },
  ];
  for (const { name, apply, served } of blockers) {
    for (const overlap of [false, true]) {
      it(
        `stays blocked once ${name} ${overlap ? "while" : "without"} an unrelated save`,
        withWorld(async (w) => {
          const token = await w.retire();
          const queued = overlap ? w.unrelated() : Promise.resolve();
          apply(w);

          expect(w.recheck()).toBe("held");
          expect(w.confirm(token)).toBe("held");
          await queued;
          await w.store.flush();
          expect(w.recheck()).toBe("held");
          expect(w.served(pendingKey)).toBe(served);
        }),
      );
    }
  }

  it(
    "stays blocked once a sibling window holds the same draft, busy and saved",
    withWorld(async (w) => {
      const token = await w.retire();
      expect(w.recheck()).toBe("source-retired");

      // Written as a whole snapshot: the renderer's edit filter never sees the row.
      const saved = w.store.setWindowSnapshot(OTHER, {
        ...createEmptyPerWindowSnapshot(),
        landingDrafts: [{ ...draft, lastTouchedAt: 2 }],
      });
      expect(w.store.lookupPendingLandingReturn(ACCOUNT, draft.id)).toEqual({
        kind: "held",
      });
      expect(w.recheck()).toBe("held");

      await saved;
      await w.store.flush();
      expect(
        w.store.lookupPendingLandingReturn(ACCOUNT, draft.id),
      ).toMatchObject({ kind: "saved", windowId: OTHER });
      expect(w.recheck()).toBe("held");
      expect(w.confirm(token)).toBe("held");
      expect(w.served(pendingKey)).toBe(unconfirmedRaw);
    }),
  );
});

/** The token of a driver proof main granted. */
function driverToken(answer: unknown): string {
  expect(answer).toEqual({
    kind: "driver-ready",
    token: expect.any(String),
    state: "claimed",
  });
  if (
    typeof answer !== "object" ||
    answer === null ||
    !("token" in answer) ||
    typeof answer.token !== "string"
  )
    throw new Error("main did not prove the claimed record");
  return answer.token;
}

describe("an accepted create's receipt while another window saves", () => {
  it.each(["queued", "running"] as const)(
    "is proved and recorded with that save %s",
    async (save) => {
      await withWorld(async (w) => {
        // The landing released its source token before the driver claimed.
        expect(w.cancel(await w.retire())).toBe("cancelled");
        w.put(pendingKey, claimedRaw, unconfirmedRaw);

        const queued = w.unrelated();
        // A flush starts the write synchronously: the file is in flight.
        const saving = save === "running" ? w.store.flush() : null;
        expect(w.store.durableWindowSnapshots()).toBeNull();
        const token = driverToken(w.prepareDriver());
        expect(w.recordReceipt(token)).toBe("recorded");
        expect(JSON.parse(w.served(pendingKey) ?? "null")).toEqual({
          ...claimed,
          dispatch: null,
          delivery: claim.delivery,
        });
        await saving;
        await queued;
      })();
    },
  );
});
