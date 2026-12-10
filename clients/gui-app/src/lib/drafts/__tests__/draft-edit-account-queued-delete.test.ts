import { imageContent } from "./draft-edit-account-image.fixture";
import { expect, it, vi } from "vitest";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ADDRESS,
  composerSurface,
  openBrowserWindow,
} from "./draft-edit-account.fixture";

const imageReader = vi.hoisted(() => ({
  getImageBytes: vi.fn<(hash: string) => Promise<Uint8Array | undefined>>(),
}));

vi.mock("@/lib/composer/landing-image-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/landing-image-store")>();
  return { ...actual, getImageBytes: imageReader.getImageBytes };
});

it("keeps a queued delete with A while image preparation waits through a switch", async () => {
  const hash = "cd".repeat(32);
  const readStarted = Promise.withResolvers<void>();
  const imageBytes = Promise.withResolvers<Uint8Array | undefined>();
  imageReader.getImageBytes.mockImplementation(() => {
    readStarted.resolve();
    return imageBytes.promise;
  });

  const window = await openBrowserWindow(ACCOUNT_A);
  composerSurface.mount(window);
  await window.connect();
  window.composer.useComposerDraftStore
    .getState()
    .setSnapshot(ADDRESS, imageContent(hash), null);
  const draftId = composerSurface.row(window).draftId;
  const preparing = window.mirror.flushDraftMirrorSessions([draftId]);
  await readStarted.promise;

  const submitting = window.mirror.submitComposerDraft(ADDRESS);
  expect(
    window.composer.useComposerDraftStore.getState()
      .pendingSubmittedDraftDeletes[draftId],
  ).toMatchObject({
    hostId: "mock-local",
    retract: false,
    editAccount: accountBucketHash(ACCOUNT_A),
  });
  expect(window.removals()).toEqual([]);

  window.signIn(ACCOUNT_B);
  imageBytes.resolve(new Uint8Array([4, 5, 6]));
  await Promise.all([preparing, submitting]);

  expect(window.removals()).toEqual([]);
  expect(
    window.composer.useComposerDraftStore.getState()
      .pendingSubmittedDraftDeletes[draftId],
  ).toMatchObject({
    hostId: "mock-local",
    retract: false,
    editAccount: accountBucketHash(ACCOUNT_A),
  });

  window.disconnect();
  window.signIn(ACCOUNT_A);
  await window.connect();
  await window.mirror.retrySubmittedDraftDelete(draftId);

  expect(window.removals()).toEqual([
    { method: "drafts.delete", draftId, owner: ACCOUNT_A },
  ]);
  expect(
    window.composer.useComposerDraftStore.getState()
      .pendingSubmittedDraftDeletes[draftId],
  ).toBeUndefined();
});
