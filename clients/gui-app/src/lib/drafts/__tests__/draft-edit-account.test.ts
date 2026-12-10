import { describe, expect, it } from "vitest";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  composerSurface,
  draftSurfaces,
  openBrowserWindow,
  savedStorageNames,
  type BrowserWindow,
  type DraftSurface,
} from "./draft-edit-account.fixture";

const HASH_A = accountBucketHash(ACCOUNT_A);
const HASH_B = accountBucketHash(ACCOUNT_B);

/** A types into the draft in a window with no mirror, so nothing is sent. */
async function leaveUnsentByA(surface: DraftSurface): Promise<string> {
  const author = await openBrowserWindow(ACCOUNT_A);
  surface.type(author, "unsent by a");
  const { draftId } = surface.row(author);
  author.close();
  return draftId;
}

async function mounted(
  surface: DraftSurface,
  account: string,
): Promise<BrowserWindow> {
  const window = await openBrowserWindow(account);
  surface.mount(window);
  await window.connect();
  return window;
}

describe.each(draftSurfaces)("an unsent $name edit", (surface) => {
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

  it("becomes the next editor's, who saves it once", async () => {
    const draftId = await leaveUnsentByA(surface);
    const other = await mounted(surface, ACCOUNT_B);

    surface.type(other, "edited by b");
    expect(surface.row(other).editAccount).toBe(HASH_B);
    await other.mirror.flushDraftMirrorSessions([draftId]);

    expect(other.upserts()).toEqual([{ draftId, owner: ACCOUNT_B }]);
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
