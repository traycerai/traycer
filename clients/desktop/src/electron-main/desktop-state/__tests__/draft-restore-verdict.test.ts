import { expect, it } from "vitest";
import { draftRestoreVerdict, type DraftTakeSlot } from "../draft-takes";

/**
 * A restore merged over the slot it observed is admitted only while the slot
 * is still that one. A later edit of the very same row answers a conflict
 * carrying its row, so the restore merges over it; anything else the restore
 * did not see is refused, never written.
 */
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

const EXPECT_ROW = {
  kind: "row",
  draftId: "slot-id",
  editId: "edit-1",
} as const;
const EXPECT_EMPTY = { kind: "empty" } as const;

it("admits an empty read over no slot and over a rowless lease, used or not", () => {
  expect(draftRestoreVerdict(EXPECT_EMPTY, null)).toBe("admit");
  expect(draftRestoreVerdict(EXPECT_EMPTY, lease({ draftId: "fresh" }))).toBe(
    "admit",
  );
  expect(draftRestoreVerdict(EXPECT_EMPTY, lease({ used: true }))).toBe(
    "admit",
  );
});

it("refuses an empty read over a slot that gained a row", () => {
  expect(draftRestoreVerdict(EXPECT_EMPTY, slot({}))).toBeNull();
});

it("admits when the occupied row is the id and edit the restore read", () => {
  expect(draftRestoreVerdict(EXPECT_ROW, slot({}))).toBe("admit");
});

it("answers a conflict carrying the row only for a later edit of the same row", () => {
  const current = slot({ editId: "edit-2" });
  expect(draftRestoreVerdict(EXPECT_ROW, current)).toEqual({
    kind: "conflict",
    draftId: "slot-id",
    editId: "edit-2",
    row: current.row,
  });
});

it("refuses a row read over another row's id, a rowless slot or no slot", () => {
  expect(
    draftRestoreVerdict(EXPECT_ROW, slot({ draftId: "someone-elses-row" })),
  ).toBeNull();
  expect(draftRestoreVerdict(EXPECT_ROW, lease({}))).toBeNull();
  expect(draftRestoreVerdict(EXPECT_ROW, null)).toBeNull();
});
