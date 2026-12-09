import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { WorktreeWorkspaceSummaryV15 } from "@traycer/protocol/host/worktree-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  readLandingWorkspaceContext,
  useLandingLaunchWorkspace,
} from "@/components/home/hooks/landing-workspace-context";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";

const HOST_ID = "host-a";
const DRAFT_ID = "draft-workspace";

function folderBucket(
  folders: ReadonlyArray<string>,
  primaryPath: string | null,
) {
  return {
    byHost: {
      [HOST_ID]: { folders, folderInfoByPath: {}, primaryPath },
    },
  };
}

function resolvedSummary(workspacePath: string): WorktreeWorkspaceSummaryV15 {
  return {
    workspacePath,
    isGitRepo: true,
    repoIdentifier: { owner: "acme", repo: "app" },
    mainBranch: "main",
    worktrees: [
      {
        worktreePath: workspacePath,
        branch: "main",
        head: null,
        isMain: true,
        isLocked: false,
      },
    ],
    scripts: null,
    repoBranchPrefix: { status: "absent" },
    resolvedAt: 1,
    presence: "present",
  };
}

function mountWorkspace(draftId: string | null, enabled: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const wrapper = (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  const view = renderHook(
    (input: { readonly enabled: boolean }) =>
      useLandingLaunchWorkspace(draftId, HOST_ID, input.enabled),
    { wrapper, initialProps: { enabled } },
  );
  return { ...view, queryClient };
}

function stagedKey(draftId: string | null): string {
  return worktreeStagingKeyString({
    surface: "landing",
    hostId: HOST_ID,
    draftId,
  });
}

beforeEach(() => {
  useWorkspaceFoldersStore.setState({ byHost: {} });
  useWorktreeIntentStagingStore.getState().resetForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

afterEach(() => {
  cleanup();
});

describe("useLandingLaunchWorkspace", () => {
  it("is null while not enabled, and the workspace a Send reads once enabled", () => {
    useWorkspaceFoldersStore.setState(
      folderBucket(["/repo/a", "/repo/b"], "/repo/b"),
    );
    const { result, rerender, queryClient } = mountWorkspace(null, false);
    expect(result.current).toBeNull();

    rerender({ enabled: true });

    const sent = readLandingWorkspaceContext(null, queryClient, HOST_ID);
    expect(result.current).toEqual({
      workspaceMode: sent.workspaceMode,
      worktreeIntent: sent.worktreeIntent,
      workspaceFolders: ["/repo/b", "/repo/a"],
    });
    expect(sent.workspaceFolders).toEqual(["/repo/b", "/repo/a"]);

    rerender({ enabled: false });
    expect(result.current).toBeNull();
  });

  it("follows a folder change and a primary switch", () => {
    useWorkspaceFoldersStore.setState(folderBucket(["/repo/a"], null));
    const { result } = mountWorkspace(null, true);
    expect(result.current?.workspaceFolders).toEqual(["/repo/a"]);

    act(() => {
      useWorkspaceFoldersStore.setState(
        folderBucket(["/repo/a", "/repo/b"], null),
      );
    });
    expect(result.current?.workspaceFolders).toEqual(["/repo/a", "/repo/b"]);

    act(() => {
      useWorkspaceFoldersStore.setState(
        folderBucket(["/repo/a", "/repo/b"], "/repo/b"),
      );
    });
    expect(result.current?.workspaceFolders).toEqual(["/repo/b", "/repo/a"]);
  });

  it("follows a draft's own folders", () => {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    const { result } = mountWorkspace(DRAFT_ID, true);
    expect(result.current?.workspaceFolders).toEqual([]);

    act(() => {
      useLandingDraftStore
        .getState()
        .addDraftResolvedFolders(DRAFT_ID, [
          { path: "/repo/a", name: "a", repoIdentifier: null, hostId: HOST_ID },
        ]);
    });

    expect(result.current?.workspaceFolders).toEqual(["/repo/a"]);
  });

  it("follows a staged intent change, and is null while the staged intent is suspended", () => {
    useWorkspaceFoldersStore.setState(folderBucket(["/repo/a"], null));
    const { result } = mountWorkspace(null, true);
    const slot = stagedKey(null);
    const local = {
      kind: "local" as const,
      workspacePath: "/repo/a",
      repoIdentifier: null,
      isPrimary: true,
    };

    act(() => {
      useWorktreeIntentStagingStore.setState((state) => ({
        intentByKey: { ...state.intentByKey, [slot]: { entries: [local] } },
      }));
    });
    expect(result.current?.worktreeIntent).toMatchObject({
      entries: [{ kind: "local", workspacePath: "/repo/a" }],
    });

    const imported = {
      ...local,
      kind: "import" as const,
      worktreePath: "/wt/a",
    };
    act(() => {
      useWorktreeIntentStagingStore.setState((state) => ({
        intentByKey: { ...state.intentByKey, [slot]: { entries: [imported] } },
      }));
    });
    expect(result.current?.worktreeIntent).toMatchObject({
      entries: [{ kind: "import", worktreePath: "/wt/a" }],
    });

    act(() => {
      useWorktreeIntentStagingStore.setState((state) => ({
        suspendedWorkspacePathsByKey: {
          ...state.suspendedWorkspacePathsByKey,
          [slot]: ["/repo/a"],
        },
      }));
    });
    expect(result.current).toBeNull();
  });

  it("picks up the worktree.listByWorkspacePaths answer when it arrives", () => {
    useWorkspaceFoldersStore.setState(folderBucket(["/repo/a"], null));
    const { result, queryClient } = mountWorkspace(null, true);
    expect(result.current?.worktreeIntent).toBeNull();

    act(() => {
      queryClient.setQueryData(
        hostQueryKeys.method<HostRpcRegistry, "worktree.listByWorkspacePaths">(
          HOST_ID,
          "worktree.listByWorkspacePaths",
          {
            workspacePaths: ["/repo/a"],
            scriptRefs: [],
            forceRefresh: false,
          },
        ),
        { workspaces: [resolvedSummary("/repo/a")] },
      );
    });

    expect(result.current?.worktreeIntent).toMatchObject({
      entries: [{ kind: "worktree", workspacePath: "/repo/a" }],
    });
  });

  it("hands out the same workspace after a keystroke rewrites the draft row", () => {
    useLandingDraftStore.getState().createDraftWithId(DRAFT_ID, null);
    const { result } = mountWorkspace(DRAFT_ID, true);
    const before = result.current;

    act(() => {
      useLandingDraftStore.getState().setDraftContent(
        DRAFT_ID,
        {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "h" }] },
          ],
        },
        null,
      );
    });

    expect(result.current).toBe(before);
  });
});
