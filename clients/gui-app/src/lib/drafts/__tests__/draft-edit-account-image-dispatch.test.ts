import { imageContent } from "./draft-edit-account-image.fixture";
import { expect, it, vi } from "vitest";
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

it("dispatches an image and its draft only through the edit's requester", async () => {
  const hash = "ab".repeat(32);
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
  const pending = window.mirror.flushDraftMirrorSessions([draftId]);
  await readStarted.promise;

  expect(window.blobUploads()).toEqual([]);
  expect(window.upserts()).toEqual([]);

  window.signIn(ACCOUNT_B);
  imageBytes.resolve(new Uint8Array([1, 2, 3]));
  await pending;
  expect({ blobs: window.blobUploads(), upserts: window.upserts() }).toEqual({
    blobs: [],
    upserts: [],
  });

  window.disconnect();
  window.signIn(ACCOUNT_A);
  await window.connect();
  imageReader.getImageBytes.mockResolvedValue(new Uint8Array([1, 2, 3]));
  await window.mirror.flushDraftMirrorSessions([draftId]);

  expect(window.blobUploads()).toEqual([{ owner: ACCOUNT_A }]);
  expect(window.upserts()).toEqual([{ draftId, owner: ACCOUNT_A }]);
});
