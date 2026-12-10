import { describe, expect, it } from "vitest";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  draftSurfaces,
} from "./draft-edit-account.fixture";
import {
  HASH_A,
  mounted,
  leaveUnsentByA,
} from "./draft-edit-account.test-helpers";

describe.each(draftSurfaces)("an unsent $name edit", (surface) => {
  it("is saved only after its account returns during a live switch", async () => {
    const window = await mounted(surface, ACCOUNT_A);
    surface.type(window, "unsent by a");
    const { draftId } = surface.row(window);
    window.disconnect();
    window.signOut();
    window.signIn(ACCOUNT_B);
    await window.connect();

    expect(window.upserts()).toEqual([]);
    expect(surface.row(window)).toEqual({
      draftId,
      dirty: true,
      editAccount: HASH_A,
    });
    window.disconnect();
    window.signOut();
    window.signIn(ACCOUNT_A);
    await window.connect();

    expect(window.upserts()).toEqual([{ draftId, owner: ACCOUNT_A }]);
  });

  it("is saved only as the account that made it after a reload under another", async () => {
    const draftId = await leaveUnsentByA(surface);

    const other = await mounted(surface, ACCOUNT_B);
    expect(other.upserts()).toEqual([]);
    expect(surface.row(other)).toEqual({
      draftId,
      dirty: true,
      editAccount: HASH_A,
    });
    other.close();

    const author = await mounted(surface, ACCOUNT_A);
    expect(author.upserts()).toEqual([{ draftId, owner: ACCOUNT_A }]);
  });
});
