import { expect, it, vi } from "vitest";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  landingSurface,
  openBrowserWindow,
} from "./draft-edit-account.fixture";

const HASH_A = accountBucketHash(ACCOUNT_A);
const UPSERT_DEBOUNCE_MS = 250;

it("keeps A's dirty landing draft owned by A when B opens and closes it", async () => {
  const author = await openBrowserWindow(ACCOUNT_A);
  landingSurface.type(author, "edited by A");
  const { draftId } = landingSurface.row(author);
  expect(landingSurface.row(author).editAccount).toBe(HASH_A);
  author.close();

  const viewer = await openBrowserWindow(ACCOUNT_B);
  const store = viewer.landing.useLandingDraftStore;
  expect(landingSurface.row(viewer)).toEqual({
    draftId,
    dirty: true,
    editAccount: HASH_A,
  });
  store.getState().closeDraft(draftId);
  store.getState().openDraft(draftId);

  expect(landingSurface.row(viewer)).toEqual({
    draftId,
    dirty: true,
    editAccount: HASH_A,
  });
  await viewer.connect();
  await vi.advanceTimersByTimeAsync(UPSERT_DEBOUNCE_MS);
  expect(viewer.upserts()).toEqual([]);
  viewer.close();

  const returningAuthor = await openBrowserWindow(ACCOUNT_A);
  await returningAuthor.connect();
  await vi.advanceTimersByTimeAsync(UPSERT_DEBOUNCE_MS);
  expect(returningAuthor.upserts()).toEqual([{ draftId, owner: ACCOUNT_A }]);
});
