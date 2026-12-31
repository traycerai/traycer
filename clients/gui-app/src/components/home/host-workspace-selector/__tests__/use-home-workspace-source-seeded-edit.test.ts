import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  useHomeWorkspaceSource,
  type HomeWorkspaceSource,
} from "../use-home-workspace-source";
import { replaceAbsentWorkspaceFolder } from "../use-pick-and-add-folders";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import type { WorkspaceFolderInfo } from "@/stores/workspace/workspace-folders-store";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import {
  useWorktreeIntentStagingStore,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";

const HOST_ID = "host-a";
const STAGING_KEY: WorktreeStagingKey = {
  surface: "owner",
  hostId: HOST_ID,
  epicId: "task-1",
  ownerKind: "chat",
  ownerId: "chat-draft:1",
};

function folder(name: string): WorkspaceFolderInfo {
  return {
    path: `/repo/${name}`,
    name,
    repoIdentifier: null,
    hostId: HOST_ID,
  };
}

const APP = folder("app");
const DOCS = folder("docs");
const ADDED = folder("added");

const SEED: LandingDraftWorkspaceSnapshot = {
  folders: [APP.path, DOCS.path],
  folderInfoByPath: { [APP.path]: APP, [DOCS.path]: DOCS },
  primaryPath: APP.path,
};

beforeEach(() => {
  useWorktreeIntentStagingStore.getState().resetForTests();
  useSeededWorkspaceSnapshotStore.getState().resetForTests();
});

/** The picker as a bot draft mounts it: seeded, and told about each edit. */
function renderSeededPicker() {
  const onSeededWorkspaceEdit =
    vi.fn<(snapshot: LandingDraftWorkspaceSnapshot) => void>();
  const rendered = renderHook(
    (seed: LandingDraftWorkspaceSnapshot) =>
      useHomeWorkspaceSource(STAGING_KEY, seed, HOST_ID, onSeededWorkspaceEdit),
    { initialProps: SEED },
  );
  return { ...rendered, onSeededWorkspaceEdit };
}

describe("useHomeWorkspaceSource on a seeded picker - reporting edits", () => {
  it("reports nothing for the seed it opens with, or for one that replaces it", () => {
    const { result, rerender, onSeededWorkspaceEdit } = renderSeededPicker();

    rerender({
      folders: [DOCS.path],
      folderInfoByPath: { [DOCS.path]: DOCS },
      primaryPath: DOCS.path,
    });

    expect(result.current.folders).toEqual([DOCS.path]);
    expect(onSeededWorkspaceEdit).not.toHaveBeenCalled();
  });

  it.each<{
    readonly edit: string;
    readonly apply: (source: HomeWorkspaceSource) => void;
    readonly reported: LandingDraftWorkspaceSnapshot;
  }>([
    {
      edit: "adding a folder",
      apply: (source) => source.addResolvedFolders([ADDED]),
      reported: {
        folders: [APP.path, DOCS.path, ADDED.path],
        folderInfoByPath: {
          [APP.path]: APP,
          [DOCS.path]: DOCS,
          [ADDED.path]: ADDED,
        },
        primaryPath: APP.path,
      },
    },
    {
      edit: "removing the primary folder",
      apply: (source) => {
        source.removeFolder(APP.path);
      },
      reported: {
        folders: [DOCS.path],
        folderInfoByPath: { [DOCS.path]: DOCS },
        primaryPath: DOCS.path,
      },
    },
    {
      edit: "making another folder primary",
      apply: (source) => source.setPrimaryFolder(DOCS.path),
      reported: { ...SEED, primaryPath: DOCS.path },
    },
  ])("reports the resulting folders after $edit", ({ apply, reported }) => {
    const { result, onSeededWorkspaceEdit } = renderSeededPicker();

    act(() => {
      apply(result.current);
    });

    expect(onSeededWorkspaceEdit).toHaveBeenCalledExactlyOnceWith(reported);
  });

  it("builds each edit on the last, down to an explicitly empty pick", () => {
    const { result, onSeededWorkspaceEdit } = renderSeededPicker();

    act(() => {
      result.current.removeFolder(APP.path);
    });
    act(() => {
      result.current.removeFolder(DOCS.path);
    });

    expect(onSeededWorkspaceEdit).toHaveBeenLastCalledWith({
      folders: [],
      folderInfoByPath: {},
      primaryPath: null,
    });
  });

  it("keeps both halves of a Locate replace, which removes and adds before the next render", () => {
    const { result, onSeededWorkspaceEdit } = renderSeededPicker();

    act(() => {
      replaceAbsentWorkspaceFolder({
        workspaceSource: result.current,
        absentPath: DOCS.path,
        folders: [ADDED],
      });
    });

    expect(onSeededWorkspaceEdit).toHaveBeenLastCalledWith({
      folders: [APP.path, ADDED.path],
      folderInfoByPath: { [APP.path]: APP, [ADDED.path]: ADDED },
      primaryPath: APP.path,
    });
    expect(result.current.folders).toEqual([APP.path, ADDED.path]);
  });
});
