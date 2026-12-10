import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import type { PreparedWorkspaceFolder } from "@traycer/protocol/host/epic/unary-schemas";
import type { PrepareFoldersWithHostResult } from "@/hooks/workspace/use-workspace-folder-actions";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  HOST_ID,
  landingSurface,
  openBrowserWindow,
} from "./draft-edit-account.fixture";

const preparedFolderPicker = vi.hoisted(() => ({
  pick: vi.fn<
    (recordAsRecent: boolean) => Promise<PrepareFoldersWithHostResult | null>
  >(),
}));

vi.mock(
  "@/hooks/workspace/use-workspace-folder-actions",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/workspace/use-workspace-folder-actions")
      >();
    return {
      ...actual,
      useWorkspaceFolderActionsForClient: () => ({
        pickAndPrepareFolders: preparedFolderPicker.pick,
      }),
    };
  },
);

const FOLDER = {
  path: "/workspace/repo",
  name: "repo",
  repoIdentifier: null,
  hostId: HOST_ID,
};

const PREPARED_FOLDER: PreparedWorkspaceFolder = {
  workspacePath: FOLDER.path,
  workspaceName: FOLDER.name,
  repoIdentifier: null,
  repoUrl: null,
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

it("keeps A's dirty edit when B adds the same prepared folder again", async () => {
  preparedFolderPicker.pick.mockResolvedValue({
    folders: [PREPARED_FOLDER],
    repoIdentifiers: [],
    hostId: HOST_ID,
  });
  const author = await openBrowserWindow(ACCOUNT_A);
  landingSurface.type(author, "unsent by A");
  const { draftId } = landingSurface.row(author);
  const { useHomeWorkspaceSource } =
    await import("@/components/home/host-workspace-selector/use-home-workspace-source");
  const { usePickAndAddWorkspaceFolders } =
    await import("@/components/home/host-workspace-selector/use-pick-and-add-folders");
  const stagingKey = {
    surface: "landing" as const,
    hostId: HOST_ID,
    draftId,
  };
  const authorHooks = renderHook(() => {
    const source = useHomeWorkspaceSource(stagingKey, null, HOST_ID);
    return { source, pickAndAdd: usePickAndAddWorkspaceFolders(null, source) };
  });

  await act(async () => {
    expect(await authorHooks.result.current.pickAndAdd()).toBe(true);
  });
  act(() => authorHooks.result.current.source.setPrimaryFolder(FOLDER.path));
  expect(landingSurface.row(author).editAccount).toBe(
    accountBucketHash(ACCOUNT_A),
  );
  authorHooks.unmount();
  author.close();

  const viewer = await openBrowserWindow(ACCOUNT_B);
  const viewerHooks = renderHook(() => {
    const source = useHomeWorkspaceSource(stagingKey, null, HOST_ID);
    return { source, pickAndAdd: usePickAndAddWorkspaceFolders(null, source) };
  });
  const before = viewer.landing.useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  expect(before).toMatchObject({
    workspace: { folders: [FOLDER.path], primaryPath: FOLDER.path },
    editAccount: accountBucketHash(ACCOUNT_A),
  });
  await viewer.connect();

  await act(async () => {
    expect(await viewerHooks.result.current.pickAndAdd()).toBe(true);
  });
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
  viewerHooks.unmount();
});
