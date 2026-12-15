import { expect, it } from "vitest";
import type { DraftRestoreExpectation } from "@traycer-clients/shared/landing-send-operations";
import { draftRestoreVerdict, type DraftTakeSlot } from "../draft-takes";

/**
 * A restore merged over the slot it observed is admitted only while the slot
 * is still that one. A later edit of the very same row answers a conflict
 * carrying its row, so the restore merges over it; anything else a scoped
 * restore did not see is refused, never written.
 */
const FREE = { released: false, isolatedRow: false } as const;
const DESTINATION = "destination-a";
const ISOLATED_KEY = "epic:chat:destination-a";

function slot(overrides: Partial<DraftTakeSlot>): DraftTakeSlot {
  return {
    draftId: "slot-id",
    row: JSON.stringify({ draftId: "slot-id" }),
    editId: "edit-1",
    used: true,
    leased: true,
    ...overrides,
  };
}

function lease(overrides: Partial<DraftTakeSlot>): DraftTakeSlot {
  return slot({ row: null, editId: null, used: false, ...overrides });
}

function scoped(
  slotExpectation: DraftRestoreExpectation["slot"],
  scope: "ordinary" | "isolated",
): DraftRestoreExpectation {
  return {
    scope,
    destinationId: DESTINATION,
    isolatedKey: scope === "ordinary" ? ISOLATED_KEY : null,
    slot: slotExpectation,
  };
}

const UNSCOPED_EMPTY: DraftRestoreExpectation = {
  scope: "unscoped",
  destinationId: null,
  isolatedKey: null,
  slot: { kind: "empty" },
};

it("admits when the occupied row is the id and edit the restore read", () => {
  expect(
    draftRestoreVerdict(
      scoped({ kind: "row", draftId: "slot-id", editId: "edit-1" }, "ordinary"),
      slot({}),
      FREE,
    ),
  ).toBe("admit");
});

it("admits over the unused lease the restore's own send left, and over no slot at all", () => {
  expect(
    draftRestoreVerdict(
      scoped({ kind: "lease", draftId: "slot-id" }, "ordinary"),
      lease({}),
      FREE,
    ),
  ).toBe("admit");
  expect(
    draftRestoreVerdict(scoped({ kind: "empty" }, "isolated"), null, FREE),
  ).toBe("admit");
});

it("answers a conflict carrying the row only for a later edit of the same row", () => {
  const current = slot({ editId: "edit-2" });
  expect(
    draftRestoreVerdict(
      scoped({ kind: "row", draftId: "slot-id", editId: "edit-1" }, "ordinary"),
      current,
      FREE,
    ),
  ).toEqual({
    kind: "conflict",
    draftId: "slot-id",
    editId: "edit-2",
    row: current.row,
  });
});

it.each([
  [
    "a lease main marked used",
    scoped({ kind: "lease", draftId: "slot-id" }, "ordinary"),
    lease({ used: true }),
    FREE,
  ],
  [
    "a lease that moved to another id",
    scoped({ kind: "lease", draftId: "slot-id" }, "ordinary"),
    lease({ draftId: "other-lease" }),
    FREE,
  ],
  [
    "a slot a host delete released",
    scoped({ kind: "lease", draftId: "slot-id" }, "ordinary"),
    lease({}),
    { released: true, isolatedRow: false },
  ],
  [
    "an ordinary restore whose destination's isolated slot holds a row",
    scoped({ kind: "empty" }, "ordinary"),
    null,
    { released: false, isolatedRow: true },
  ],
  [
    "a row stamped for another destination",
    scoped({ kind: "row", draftId: "slot-id", editId: "edit-1" }, "isolated"),
    slot({
      row: JSON.stringify({
        draftId: "slot-id",
        draftDestinationId: "destination-other",
      }),
    }),
    FREE,
  ],
  [
    "a row with another id than the one the restore read",
    scoped({ kind: "row", draftId: "slot-id", editId: "edit-1" }, "ordinary"),
    slot({ draftId: "someone-elses-row" }),
    FREE,
  ],
  [
    "a vanished row under an expected row",
    scoped({ kind: "row", draftId: "slot-id", editId: "edit-1" }, "ordinary"),
    null,
    FREE,
  ],
  [
    "a lease where the restore read no slot",
    scoped({ kind: "empty" }, "ordinary"),
    lease({}),
    FREE,
  ],
  [
    "a row appearing where the restore read an empty slot",
    scoped({ kind: "empty" }, "isolated"),
    slot({}),
    FREE,
  ],
])("refuses a scoped restore over %s", (_name, expected, current, state) => {
  expect(draftRestoreVerdict(expected, current, state)).toBeNull();
});

it("admits an unscoped empty read onto any rowless lease, but not onto a row", () => {
  expect(
    draftRestoreVerdict(UNSCOPED_EMPTY, lease({ draftId: "fresh" }), FREE),
  ).toBe("admit");
  expect(draftRestoreVerdict(UNSCOPED_EMPTY, null, FREE)).toBe("admit");
  expect(draftRestoreVerdict(UNSCOPED_EMPTY, slot({}), FREE)).toBeNull();
});

it("does not apply the scoped rules to an unscoped restore", () => {
  const released = { released: true, isolatedRow: true };
  expect(draftRestoreVerdict(UNSCOPED_EMPTY, lease({}), released)).toBe(
    "admit",
  );
});
