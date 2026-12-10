import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  HOST_ID,
  landingSurface,
  openBrowserWindow,
} from "./draft-edit-account.fixture";

const FOLDER = {
  path: "/workspace/repo",
  name: "repo",
  repoIdentifier: null,
  hostId: HOST_ID,
};

it("does not reassign A's dirty landing edit when B reselects its current primary folder", async () => {
  const author = await openBrowserWindow(ACCOUNT_A);
  landingSurface.type(author, "unsent by A");
  const { draftId } = landingSurface.row(author);
  const { useHomeWorkspaceSource } =
    await import("@/components/home/host-workspace-selector/use-home-workspace-source");
  const stagingKey = {
    surface: "landing" as const,
    hostId: HOST_ID,
    draftId,
  };
  const authorWorkspace = renderHook(() =>
    useHomeWorkspaceSource(stagingKey, null, HOST_ID),
  );
  act(() => {
    authorWorkspace.result.current.addResolvedFolders([FOLDER]);
    authorWorkspace.result.current.setPrimaryFolder(FOLDER.path);
  });
  expect(landingSurface.row(author).editAccount).toBe(
    accountBucketHash(ACCOUNT_A),
  );
  authorWorkspace.unmount();
  author.close();

  const viewer = await openBrowserWindow(ACCOUNT_B);
  const workspace = renderHook(() =>
    useHomeWorkspaceSource(stagingKey, null, HOST_ID),
  );
  const before = viewer.landing.useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  expect(before).toMatchObject({
    workspace: { folders: [FOLDER.path], primaryPath: FOLDER.path },
    editAccount: accountBucketHash(ACCOUNT_A),
  });
  await viewer.connect();

  act(() => workspace.result.current.setPrimaryFolder(FOLDER.path));
  await viewer.mirror.flushDraftMirrorSessions([draftId]);

  const after = viewer.landing.useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  expect(after?.generation).toBe(before?.generation);
  expect(after?.workspace).toEqual(before?.workspace);
  expect(after?.editAccount).toBe(accountBucketHash(ACCOUNT_A));
  expect(viewer.upserts().filter(({ draftId: id }) => id === draftId)).toEqual(
    [],
  );
  workspace.unmount();
});
