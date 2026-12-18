import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useStartHostLandingDraft } from "@/hooks/host/use-start-host-landing-draft";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";

const routerNavigation = vi.hoisted(() => ({
  navigate: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => routerNavigation.navigate,
}));

const HOST_ID = "host-personal";
const REMEMBERED_FOLDER = "/work/project";
const DRAFT_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Review the waiting skill changes." }],
    },
  ],
};

function seedReadyHostWithRememberedFolder(): void {
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: HOST_ID,
        kind: "local",
        teamOwned: false,
        route: "direct",
      },
    ],
    localHostId: HOST_ID,
    readyComputers: [HOST_ID],
    pool: "disabled",
  });
  useWorkspaceFoldersStore.getState().addResolvedFolders(HOST_ID, [
    {
      path: REMEMBERED_FOLDER,
      name: "project",
      repoIdentifier: null,
      hostId: HOST_ID,
    },
  ]);
}

beforeEach(() => {
  __resetTabNavigationControllerForTesting();
  routerNavigation.navigate.mockClear();
  window.localStorage.clear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useWorkspaceFoldersStore.setState({ byHost: {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  __resetTabNavigationControllerForTesting();
  window.localStorage.clear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useWorkspaceFoldersStore.setState({ byHost: {} });
});

describe("useStartHostLandingDraft", () => {
  it("keeps an empty workspace without calling restoreDraftWorkspaceForHost when restoreWorkspace is false", () => {
    seedReadyHostWithRememberedFolder();
    const restoreSpy = vi.spyOn(
      useLandingDraftStore.getState(),
      "restoreDraftWorkspaceForHost",
    );
    const { result } = renderHook(() =>
      useStartHostLandingDraft(HOST_ID, true, { restoreWorkspace: false }),
    );

    let started = false;
    act(() => {
      started = result.current(DRAFT_CONTENT);
    });

    expect(started).toBe(true);
    expect(restoreSpy).not.toHaveBeenCalled();
    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      namedHostId: HOST_ID,
      content: DRAFT_CONTENT,
      closed: false,
      workspace: {
        folders: [],
        folderInfoByPath: {},
        primaryPath: null,
      },
    });
    expect(routerNavigation.navigate).toHaveBeenCalledTimes(1);
  });

  it("restores the host's remembered folder when options is undefined", () => {
    seedReadyHostWithRememberedFolder();
    const restoreSpy = vi.spyOn(
      useLandingDraftStore.getState(),
      "restoreDraftWorkspaceForHost",
    );
    const { result } = renderHook(() =>
      useStartHostLandingDraft(HOST_ID, true, undefined),
    );

    let started = false;
    act(() => {
      started = result.current(DRAFT_CONTENT);
    });

    expect(started).toBe(true);
    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(1);
    expect(restoreSpy).toHaveBeenCalledWith(drafts[0].id, HOST_ID);
    expect(drafts[0].workspace.folders).toEqual([REMEMBERED_FOLDER]);
    expect(drafts[0].workspace.primaryPath).toBe(REMEMBERED_FOLDER);
    expect(routerNavigation.navigate).toHaveBeenCalledTimes(1);
  });
});
