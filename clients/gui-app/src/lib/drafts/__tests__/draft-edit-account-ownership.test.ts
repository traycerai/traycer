import { describe, expect, it } from "vitest";
import {
  ACCOUNT_A,
  draftSurfaces,
  savedStorageNames,
} from "./draft-edit-account.fixture";
import {
  HASH_A,
  HASH_B,
  mounted,
  leaveUnsentByA,
} from "./draft-edit-account.test-helpers";

describe.each(draftSurfaces)("an unsent $name edit", (surface) => {
  it("becomes the next editor's, who saves it once", async () => {
    const draftId = await leaveUnsentByA(surface);
    const other = await mounted(surface, "account-b");

    surface.type(other, "edited by b");
    expect(surface.row(other).editAccount).toBe(HASH_B);
    await other.mirror.flushDraftMirrorSessions([draftId]);

    expect(other.upserts()).toEqual([{ draftId, owner: "account-b" }]);
  });

  it("names no account in memory or storage once its save lands", async () => {
    const window = await mounted(surface, ACCOUNT_A);
    surface.type(window, "typed by a");
    const { draftId } = surface.row(window);
    expect(surface.row(window).editAccount).toBe(HASH_A);
    expect(savedStorageNames(HASH_A)).toBe(true);

    await window.mirror.flushDraftMirrorSessions([draftId]);

    expect(window.upserts()).toEqual([{ draftId, owner: ACCOUNT_A }]);
    expect(surface.row(window)).toEqual({
      draftId,
      dirty: false,
      editAccount: undefined,
    });
    expect(savedStorageNames(HASH_A)).toBe(false);
  });
});
