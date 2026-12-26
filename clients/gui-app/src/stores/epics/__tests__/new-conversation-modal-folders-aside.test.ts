/**
 * A New bot draft the order moves onto a sandbox sets its computer's folders
 * aside and takes them back. Neither is an edit: a draft counted as edited
 * would win over newer text from its host, and its write names the
 * computer's folders, never the sandbox's.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  applyNewChatHostDocument,
  collectNewChatDirtyWrites,
  newChatDocumentWorkspace,
  useNewConversationModalStore,
  type NewConversationModalDraftPatch,
} from "@/stores/epics/new-conversation-modal-store";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";

const OWNER = "new-chat-aside-owner";
const EPIC = "epic-aside";
const DRAFT = "draft-aside";
const HOST = "host-computer";

function foldersOf(path: string): LandingDraftWorkspaceSnapshot {
  const info = {
    path,
    name: path,
    repoIdentifier: { owner: "traycerai", repo: path },
    hostId: null,
  };
  return {
    folders: [path],
    folderInfoByPath: { [path]: info },
    primaryPath: path,
  };
}

const REPO = foldersOf("/work/repo");
const OTHER = foldersOf("/work/other");
const SANDBOX = foldersOf("/sandbox/repo");

function textOf(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function seedClean(): void {
  useNewConversationModalStore.setState({
    draftPatchesByEpicId: {
      [EPIC]: {
        content: textOf("old text"),
        selection: null,
        settings: null,
        workspace: REPO,
        epicTitle: null,
        ownerHostId: HOST,
        revision: 1,
        draftId: DRAFT,
        hostRevision: 1,
        lastTouchedAt: 1,
        generation: 1,
        syncedGeneration: 1,
      },
    },
  });
}

function patch(): NewConversationModalDraftPatch {
  const found =
    useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC];
  if (found === undefined) throw new Error("no patch");
  return found;
}

function hostDocument(
  revision: number,
  text: string,
  workspace: LandingDraftWorkspaceSnapshot | null,
): DraftDocument {
  return {
    draftId: DRAFT,
    kind: "new-chat",
    target: { epicId: EPIC, chatId: null, blockId: null },
    revision,
    lastTouchedAt: revision,
    workspace:
      workspace === null
        ? null
        : {
            folders: [...workspace.folders],
            folderInfoByPath: { ...workspace.folderInfoByPath },
            primaryPath: workspace.primaryPath,
          },
    supersedes: null,
    ownerHostId: HOST,
    origin: "own",
    adoption: { state: "adopted", hostId: HOST },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: textOf(text),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: OWNER, userName: OWNER, email: "" },
    contextMetadata: { userId: OWNER, username: OWNER },
  });
  useNewConversationModalStore.getState().resetForTests();
});

afterEach(() => {
  useNewConversationModalStore.getState().resetForTests();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
});

describe("a New bot draft whose folders are set aside", () => {
  it("is no edit to set them aside or to take them back, so newer text from the host lands", () => {
    seedClean();
    const store = useNewConversationModalStore.getState();

    store.keepWorkspaceAside(EPIC);
    expect(patch().keptWorkspace).toEqual(REPO);
    expect(patch().workspace).toBeNull();
    expect(patch().generation).toBe(patch().syncedGeneration);
    expect(collectNewChatDirtyWrites()).toEqual([]);

    expect(applyNewChatHostDocument(hostDocument(2, "newer text", REPO))).toBe(
      true,
    );
    store.restoreKeptWorkspace(EPIC);

    expect(JSON.stringify(patch().content)).toContain("newer text");
    expect(patch().workspace).toEqual(REPO);
    expect(patch().keptWorkspace).toBeUndefined();
    expect(patch().generation).toBe(patch().syncedGeneration);
    expect(collectNewChatDirtyWrites()).toEqual([]);
  });

  it("puts a document's other folders aside while they are, and has them once back", () => {
    seedClean();
    const store = useNewConversationModalStore.getState();
    store.keepWorkspaceAside(EPIC);

    applyNewChatHostDocument(hostDocument(2, "old text", OTHER));

    expect(patch().workspace).toBeNull();
    expect(patch().keptWorkspace).toEqual(OTHER);
    store.restoreKeptWorkspace(EPIC);
    expect(patch().workspace).toEqual(OTHER);
  });

  it("keeps a sandbox's own folders when the document has none and then others", () => {
    seedClean();
    const store = useNewConversationModalStore.getState();
    store.keepWorkspaceAside(EPIC);
    useNewConversationModalStore.setState({
      draftPatchesByEpicId: { [EPIC]: { ...patch(), workspace: SANDBOX } },
    });

    applyNewChatHostDocument(hostDocument(2, "old text", null));
    expect(patch().workspace).toEqual(SANDBOX);
    expect(newChatDocumentWorkspace(patch())).toBeNull();

    applyNewChatHostDocument(hostDocument(3, "old text", OTHER));
    expect(patch().workspace).toEqual(SANDBOX);
    expect(newChatDocumentWorkspace(patch())).toEqual(OTHER);

    store.restoreKeptWorkspace(EPIC);
    expect(patch().workspace).toEqual(OTHER);
  });

  it("writes the folders set aside to the host once the draft is typed in", () => {
    seedClean();
    useNewConversationModalStore.getState().keepWorkspaceAside(EPIC);
    useNewConversationModalStore.setState((state) => ({
      draftPatchesByEpicId: {
        ...state.draftPatchesByEpicId,
        [EPIC]: { ...patch(), content: textOf("typed"), generation: 2 },
      },
    }));

    const dirty = collectNewChatDirtyWrites();

    expect(dirty).toHaveLength(1);
    expect(dirty[0] && newChatDocumentWorkspace(dirty[0].patch)).toEqual(REPO);
  });

  it("records keptWorkspace null when keeping an empty workspace aside so later sandbox folders stay out of the host write", () => {
    seedClean();
    const store = useNewConversationModalStore.getState();
    useNewConversationModalStore.setState({
      draftPatchesByEpicId: { [EPIC]: { ...patch(), workspace: null } },
    });

    store.keepWorkspaceAside(EPIC);
    expect(patch().keptWorkspace).toBeNull();

    useNewConversationModalStore.setState({
      draftPatchesByEpicId: { [EPIC]: { ...patch(), workspace: SANDBOX } },
    });
    expect(newChatDocumentWorkspace(patch())).toBeNull();
  });

  it("does not replace folders already set aside on a second keepWorkspaceAside", () => {
    seedClean();
    const store = useNewConversationModalStore.getState();
    store.keepWorkspaceAside(EPIC);
    useNewConversationModalStore.setState({
      draftPatchesByEpicId: { [EPIC]: { ...patch(), workspace: SANDBOX } },
    });

    store.keepWorkspaceAside(EPIC);

    expect(patch().keptWorkspace).toEqual(REPO);
    expect(patch().workspace).toEqual(SANDBOX);
  });
});
