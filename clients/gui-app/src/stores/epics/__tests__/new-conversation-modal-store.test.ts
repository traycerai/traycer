import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collectNewChatDirtyWrites,
  createEmptyNewConversationContent,
  newChatDraftRememberSynced,
  useNewConversationModalStore,
} from "../new-conversation-modal-store";
import { setDraftLocalEditListener } from "@/lib/drafts/draft-local-edits";
import { emptyLandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { WorkspaceFolderInfo } from "@/stores/workspace/workspace-folders-store";

const WORKSPACE_A: WorkspaceFolderInfo = {
  path: "/tmp/workspace-a",
  name: "workspace-a",
  repoIdentifier: null,
  hostId: null,
};
const WORKSPACE_B: WorkspaceFolderInfo = {
  path: "/tmp/workspace-b",
  name: "workspace-b",
  repoIdentifier: null,
  hostId: null,
};

beforeEach(() => {
  useNewConversationModalStore.getState().resetForTests();
  useWorkspaceFoldersStore.setState({ byHost: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

afterEach(() => {
  setDraftLocalEditListener(null);
  useNewConversationModalStore.getState().resetForTests();
  useWorkspaceFoldersStore.setState({ byHost: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

describe("useNewConversationModalStore setSelection", () => {
  it("keeps a caret in an untouched modal without minting a draft or reporting an edit", () => {
    const notified: string[] = [];
    setDraftLocalEditListener((draftId) => notified.push(draftId));

    useNewConversationModalStore
      .getState()
      .setSelection("epic-1", { from: 1, to: 1 });

    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
    expect(patch?.selection).toEqual({ from: 1, to: 1 });
    expect(patch?.draftId).toBeNull();
    expect(collectNewChatDirtyWrites()).toEqual([]);
    expect(notified).toEqual([]);
  });
});

describe("useNewConversationModalStore setPrimaryFolder", () => {
  it("sets primary on the modal's own draft patch, seeded from the given seed workspace", () => {
    const epicId = "epic-1";
    const seed = {
      ...emptyLandingDraftWorkspaceSnapshot(),
      folders: [WORKSPACE_A.path, WORKSPACE_B.path],
      folderInfoByPath: {
        [WORKSPACE_A.path]: WORKSPACE_A,
        [WORKSPACE_B.path]: WORKSPACE_B,
      },
    };

    useNewConversationModalStore
      .getState()
      .setPrimaryFolder(epicId, seed, WORKSPACE_B.path);

    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    expect(patch?.workspace?.primaryPath).toBe(WORKSPACE_B.path);
  });

  it("is isolated per epic - setting primary for one epic's draft doesn't affect another's", () => {
    const seed = {
      ...emptyLandingDraftWorkspaceSnapshot(),
      folders: [WORKSPACE_A.path, WORKSPACE_B.path],
      folderInfoByPath: {
        [WORKSPACE_A.path]: WORKSPACE_A,
        [WORKSPACE_B.path]: WORKSPACE_B,
      },
    };

    useNewConversationModalStore
      .getState()
      .setPrimaryFolder("epic-1", seed, WORKSPACE_B.path);

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-2"],
    ).toBeUndefined();
  });

  it("never touches the global workspace store or any landing draft (full modal isolation)", () => {
    const seed = {
      ...emptyLandingDraftWorkspaceSnapshot(),
      folders: [WORKSPACE_A.path, WORKSPACE_B.path],
      folderInfoByPath: {
        [WORKSPACE_A.path]: WORKSPACE_A,
        [WORKSPACE_B.path]: WORKSPACE_B,
      },
    };
    const draftId = useLandingDraftStore.getState().createDraft(null);

    useNewConversationModalStore
      .getState()
      .setPrimaryFolder("epic-1", seed, WORKSPACE_B.path);

    // "Never touches" means the byHost map itself stays empty - not merely
    // that a particular host's bucket reads as empty (which the shared empty
    // bucket would show trivially regardless).
    expect(useWorkspaceFoldersStore.getState().byHost).toEqual({});
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === draftId)
        ?.workspace.primaryPath,
    ).toBeNull();
  });

  it("is a no-op for a folder outside the seeded/current workspace", () => {
    const epicId = "epic-1";
    const seed = {
      ...emptyLandingDraftWorkspaceSnapshot(),
      folders: [WORKSPACE_A.path],
      folderInfoByPath: { [WORKSPACE_A.path]: WORKSPACE_A },
    };

    useNewConversationModalStore
      .getState()
      .setPrimaryFolder(epicId, seed, "/not-in-workspace");

    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    // No entry (or workspace field) was written at all since the target
    // folder isn't a member.
    expect(patch?.workspace?.primaryPath ?? null).toBeNull();
  });
});

describe("useNewConversationModalStore newChatDraftRememberSynced", () => {
  it("keeps accountFollowsDefault when switching to a lower revision on another numbering line, and drops it when clamped on the same line", () => {
    const epicId = "epic-1";
    useNewConversationModalStore
      .getState()
      .setContent(epicId, createEmptyNewConversationContent());
    useNewConversationModalStore
      .getState()
      .setAccountFollowsDefault(epicId, true);

    const initial =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    if (initial === undefined || initial.draftId === null) {
      throw new Error("expected minted new-chat draft");
    }
    const { draftId, generation } = initial;

    newChatDraftRememberSynced(draftId, 40, generation, undefined);
    newChatDraftRememberSynced(draftId, 1, generation, "cloud");

    const switched =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    expect(switched?.hostRevision).toBe(1);
    expect(switched?.numberedBy).toBe("cloud");
    expect(switched?.accountFollowsDefault).toBe(true);

    newChatDraftRememberSynced(draftId, 5, generation, "cloud");
    newChatDraftRememberSynced(draftId, 2, generation, "cloud");

    const clamped =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    expect(clamped?.hostRevision).toBe(5);
    expect(clamped?.numberedBy).toBe("cloud");
    expect(clamped?.accountFollowsDefault).toBeUndefined();
  });
});
