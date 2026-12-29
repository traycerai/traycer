import "../../../../__tests__/test-browser-apis";
import { editorHandleForPrompt } from "./use-landing-composer-actions.fixture";
import { expect, it } from "vitest";
import { currentDesktopLandingDelete } from "@/lib/persist/landing-sends-port";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  EMPTY_LANDING_DRAFT_CONTENT,
  flushLandingDraftProjection,
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  setupLandingAccountWindow,
  editBoundDraftBeforeSubmit,
  installAccountLandingSendsMain,
  openAccountWindow,
  installSavedVersion,
} from "./landing-account-window.fixture";

setupLandingAccountWindow();

it("owes only the installed revision after an empty close and a desktop restart", async () => {
  const draftId = "empty-close";
  const storeId = "7b1e74b5-7538-4ad8-b3af-c8905608523c";
  const bound = await installAccountLandingSendsMain(true);
  await installSavedVersion({
    draftId,
    hostId: "host-a",
    storeId,
    content: editorHandleForPrompt("not acknowledged").getJSON(),
    state: "outstanding",
    pending: true,
    cloudRoute: false,
  });
  await editBoundDraftBeforeSubmit(draftId, EMPTY_LANDING_DRAFT_CONTENT);
  useLandingDraftStore.getState().closeDraft(draftId);
  await flushLandingDraftProjection();
  const owed = currentDesktopLandingDelete(draftId);
  expect(owed).toMatchObject({ storeId, expectedRevision: 4, baseRevision: 4 });
  expect(owed?.outstandingDigest).toBeUndefined();
  await bound.desktop.disk.flush();
  const directory = bound.desktop.directory;
  await bound.close(true);
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftsForTests();
  await openAccountWindow(true, directory);
  expect(currentDesktopLandingDelete(draftId)).toEqual(owed);
  expect(
    useLandingDraftStore.getState().drafts.some((row) => row.id === draftId),
  ).toBe(false);
});
