import { describe, expect, it } from "vitest";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  composerSurface,
  openBrowserWindow,
} from "./draft-edit-account.fixture";
import { HASH_A, mounted } from "./draft-edit-account.test-helpers";

describe("an edit made while signed out", () => {
  it("on a saved row is saved by the next account that signs in", async () => {
    const window = await mounted(composerSurface, ACCOUNT_A);
    composerSurface.type(window, "saved by a");
    const { draftId } = composerSurface.row(window);
    await window.mirror.flushDraftMirrorSessions([draftId]);
    window.disconnect();

    window.signOut();
    composerSurface.type(window, "typed signed out");
    expect(composerSurface.row(window).editAccount).toBeUndefined();
    window.signIn(ACCOUNT_B);
    await window.connect();

    expect(window.upserts()).toEqual([
      { draftId, owner: ACCOUNT_A },
      { draftId, owner: ACCOUNT_B },
    ]);
  });

  it("on a row still owing an edit leaves it to that edit's account", async () => {
    const window = await openBrowserWindow(ACCOUNT_A);
    composerSurface.type(window, "unsent by a");
    const { draftId } = composerSurface.row(window);

    window.signOut();
    composerSurface.type(window, "typed signed out");
    expect(composerSurface.row(window).editAccount).toBe(HASH_A);
    composerSurface.mount(window);
    window.signIn(ACCOUNT_B);
    await window.connect();
    expect(window.upserts()).toEqual([]);
    window.disconnect();
    window.signIn(ACCOUNT_A);
    await window.connect();

    expect(window.upserts()).toEqual([{ draftId, owner: ACCOUNT_A }]);
  });
});
