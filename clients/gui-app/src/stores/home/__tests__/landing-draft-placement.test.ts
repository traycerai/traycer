/**
 * A Start page draft the order for a new bot moves to a sandbox by itself
 * keeps its computer's folders aside, and has them again once it is on a
 * computer, also after a reload. A sandbox has folders of its own, and a
 * leftover choice would hold Send.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import { chatRunSettingsSchemaPreUltracode } from "@traycer/protocol/persistence/epic/foundation";
import {
  installHostDirectoryRows,
  plainHostEntry,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { landingDraftKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  applyLandingHostDocument,
  collectLandingDirtyWrites,
  landingDocumentWorkspace,
  landingDraftRememberSynced,
  emptyLandingDraftWorkspaceSnapshot,
  projectLandingDraftForDesktop,
  useLandingDraftStore,
  type InstallLandingDraftInput,
  type LandingDraftWorkspaceSnapshot,
} from "@/stores/home/landing-draft-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";

const OWNER = "landing-placement-test-owner";
const PERSIST_KEY = landingDraftKey(OWNER);
const DEVICE_ONLY_KEY = `${PERSIST_KEY}:device-only`;
const MAC = "host-mac";
const SANDBOX = "host-sandbox";

const REPO = {
  path: "/work/repo",
  name: "repo",
  repoIdentifier: { owner: "traycerai", repo: "repo" },
  hostId: null,
};
const OTHER = {
  path: "/work/other",
  name: "other",
  repoIdentifier: { owner: "traycerai", repo: "other" },
  hostId: null,
};

function foldersOf(
  ...folders: ReadonlyArray<typeof REPO>
): LandingDraftWorkspaceSnapshot {
  return {
    folders: folders.map((folder) => folder.path),
    folderInfoByPath: Object.fromEntries(
      folders.map((folder) => [folder.path, folder]),
    ),
    primaryPath: folders[0]?.path ?? null,
  };
}

function install(
  id: string,
  overrides: Partial<InstallLandingDraftInput>,
): void {
  useLandingDraftStore.getState().installLandingDraft({
    id,
    content: { type: "doc", content: [{ type: "paragraph" }] },
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    workspace: foldersOf(REPO),
    closed: false,
    returnedSandbox: null,
    namedHostId: null,
    durability: "saved",
    ...overrides,
  });
}

function draftOf(id: string) {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === id);
  if (draft === undefined) throw new Error(`no draft ${id}`);
  return draft;
}

/** A reload: the store emptied in memory only, then read back from both keys. */
async function reload(): Promise<void> {
  const shared = window.localStorage.getItem(PERSIST_KEY);
  const deviceOnly = window.localStorage.getItem(DEVICE_ONLY_KEY);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  for (const [key, value] of [
    [PERSIST_KEY, shared],
    [DEVICE_ONLY_KEY, deviceOnly],
  ] as const) {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  }
  await useLandingDraftStore.persist.rehydrate();
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: OWNER, userName: OWNER, email: "" },
    contextMetadata: { userId: OWNER, username: OWNER },
  });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useWorkspaceFoldersStore.setState({ byHost: {} });
  installHostDirectoryRows([
    plainHostEntry(MAC),
    sandboxHostEntry(SANDBOX, null),
  ]);
});

afterEach(() => {
  vi.restoreAllMocks();
  resetHostDirectoryRows();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useWorkspaceFoldersStore.setState({ byHost: {} });
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
});

describe("a draft the order moves to a sandbox by itself", () => {
  it("sets its computer's folders aside, and has them again on a computer", () => {
    install("typed", {});
    const store = useLandingDraftStore.getState();

    store.settleDraftPlacement("typed", { hostId: SANDBOX, byRule: true });

    expect(draftOf("typed")).toMatchObject({
      ruleHostId: SANDBOX,
      keptWorkspace: foldersOf(REPO),
      workspace: emptyLandingDraftWorkspaceSnapshot(),
    });

    store.settleDraftPlacement("typed", { hostId: MAC, byRule: false });

    const back = draftOf("typed");
    expect(back.workspace).toEqual(foldersOf(REPO));
    expect(back.keptWorkspace).toBeUndefined();
    expect(back.ruleHostId).toBeUndefined();
  });

  it("gives a draft with no folder chosen its computer's remembered ones when it is back", () => {
    useWorkspaceFoldersStore.setState({
      byHost: {
        [MAC]: {
          folders: [OTHER.path],
          folderInfoByPath: { [OTHER.path]: OTHER },
          primaryPath: OTHER.path,
        },
      },
    });
    install("empty", {
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      workspaceSeedPending: true,
    });
    const store = useLandingDraftStore.getState();

    store.settleDraftPlacement("empty", { hostId: SANDBOX, byRule: true });
    expect(draftOf("empty").keptWorkspace).toBeUndefined();

    store.settleDraftPlacement("empty", { hostId: MAC, byRule: false });

    expect(draftOf("empty").workspace.folders).toEqual([OTHER.path]);
  });

  it("keeps the folders aside and the sandbox it was moved to through a reload", async () => {
    install("typed", {});
    useLandingDraftStore
      .getState()
      .settleDraftPlacement("typed", { hostId: SANDBOX, byRule: true });

    await reload();

    expect(draftOf("typed")).toMatchObject({
      ruleHostId: SANDBOX,
      keptWorkspace: foldersOf(REPO),
    });
    useLandingDraftStore
      .getState()
      .settleDraftPlacement("typed", { hostId: MAC, byRule: false });
    expect(draftOf("typed").workspace).toEqual(foldersOf(REPO));
  });

  it("does not take a draft's folders away when a picked sandbox is where it sits", () => {
    install("picked", {});

    useLandingDraftStore
      .getState()
      .settleDraftPlacement("picked", { hostId: SANDBOX, byRule: false });

    expect(draftOf("picked").workspace).toEqual(foldersOf(REPO));
    expect(draftOf("picked").keptWorkspace).toBeUndefined();
  });

  it("leaves the folders as they are on a move between two computers", () => {
    install("typed", {});
    const store = useLandingDraftStore.getState();

    store.settleDraftPlacement("typed", { hostId: MAC, byRule: true });

    expect(draftOf("typed").workspace).toEqual(foldersOf(REPO));
    expect(draftOf("typed").keptWorkspace).toBeUndefined();
  });

  function failSavingPersistedDrafts(): void {
    const setItem: Storage["setItem"] = Reflect.get(
      Storage.prototype,
      "setItem",
    );
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === PERSIST_KEY)
        throw new DOMException("storage is full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
  }

  it("sets the computer's folders aside in the same update as placement when saving fails", () => {
    install("typed", {});
    failSavingPersistedDrafts();

    expect(() =>
      useLandingDraftStore
        .getState()
        .settleDraftPlacement("typed", { hostId: SANDBOX, byRule: true }),
    ).toThrow();

    expect(draftOf("typed")).toMatchObject({
      ruleHostId: SANDBOX,
      keptWorkspace: foldersOf(REPO),
      workspace: emptyLandingDraftWorkspaceSnapshot(),
    });
  });

  it("clears keptWorkspace and ruleHostId in the same update as moving back to a computer when saving fails", () => {
    const otherMac = "host-mac-other";
    installHostDirectoryRows([
      plainHostEntry(MAC),
      plainHostEntry(otherMac),
      sandboxHostEntry(SANDBOX, null),
    ]);
    useWorkspaceFoldersStore.setState({
      byHost: { [otherMac]: foldersOf(OTHER) },
    });
    install("typed", {});
    const store = useLandingDraftStore.getState();
    store.settleDraftPlacement("typed", { hostId: SANDBOX, byRule: true });
    failSavingPersistedDrafts();

    expect(() =>
      store.restoreDraftWorkspaceForHost("typed", otherMac),
    ).toThrow();

    const moved = draftOf("typed");
    expect(moved.workspace).toEqual(foldersOf(OTHER));
    expect(moved.keptWorkspace).toBeUndefined();
    expect(moved.ruleHostId).toBeUndefined();
  });
});

describe("what the desktop is handed for a draft the order moved", () => {
  it("keeps a held computer on a reload without moving another draft", async () => {
    install("local", { content: textOf("stay here") });
    install("other", {});
    const store = useLandingDraftStore.getState();
    store.setHeldComputer("local", MAC);
    await reload();
    expect(projectLandingDraftForDesktop(draftOf("local")).heldComputerId).toBe(
      MAC,
    );
    expect(
      projectLandingDraftForDesktop(draftOf("other")).heldComputerId,
    ).toBeUndefined();
  });

  it("names the sandbox it was moved to and the folders set aside, and drops both once it is back", () => {
    install("typed", {});
    const store = useLandingDraftStore.getState();

    store.settleDraftPlacement("typed", { hostId: SANDBOX, byRule: true });
    const moved = projectLandingDraftForDesktop(draftOf("typed"));

    expect(moved).toMatchObject({
      ruleHostId: SANDBOX,
      keptWorkspace: { folders: [REPO.path] },
      workspace: { folders: [] },
    });

    store.settleDraftPlacement("typed", { hostId: MAC, byRule: false });
    const back = projectLandingDraftForDesktop(draftOf("typed"));

    expect(back).not.toHaveProperty("ruleHostId");
    expect(back).not.toHaveProperty("keptWorkspace");
    expect(back).toMatchObject({ workspace: { folders: [REPO.path] } });
  });
});

const HOST_DRAFT = "from-host";

const SETTINGS = {
  ...chatRunSettingsSchemaPreUltracode.parse({
    harnessId: "claude",
    model: "claude-opus-4-7",
    permissionMode: "supervised",
    reasoningEffort: "high",
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  }),
  ultracode: false,
};

function textOf(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** What the draft's host says: its own draft, adopted there, with these folders. */
function hostDocument(
  revision: number,
  text: string,
  workspace: LandingDraftWorkspaceSnapshot | null,
): DraftDocument {
  return {
    draftId: HOST_DRAFT,
    kind: "landing",
    target: { epicId: null, chatId: null, blockId: null },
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
    ownerHostId: MAC,
    origin: "own",
    adoption: { state: "adopted", hostId: MAC },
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

function land(
  revision: number,
  text: string,
  workspace: LandingDraftWorkspaceSnapshot | null,
): void {
  const document = hostDocument(revision, text, workspace);
  if (document.kind !== "landing") throw new Error("a landing document");
  applyLandingHostDocument(document, document.portable.content);
}

function expectClean(id: string): void {
  const draft = draftOf(id);
  expect(draft.generation).toBe(draft.syncedGeneration);
  expect(collectLandingDirtyWrites(MAC)).toEqual([]);
}

describe("a draft the order moves by itself is nobody's edit", () => {
  it("lets newer text from the host win over the draft it moved", () => {
    land(1, "old text", foldersOf(REPO));
    expectClean(HOST_DRAFT);
    const store = useLandingDraftStore.getState();

    store.settleDraftPlacement(HOST_DRAFT, { hostId: SANDBOX, byRule: true });
    expectClean(HOST_DRAFT);

    land(2, "newer text", foldersOf(REPO));
    store.settleDraftPlacement(HOST_DRAFT, { hostId: MAC, byRule: false });

    expect(JSON.stringify(draftOf(HOST_DRAFT).content)).toContain("newer text");
    expect(draftOf(HOST_DRAFT).workspace).toEqual(foldersOf(REPO));
    expectClean(HOST_DRAFT);
  });

  it("keeps the sandbox's folders and sets the host's other folders aside", () => {
    land(1, "text", foldersOf(REPO));
    const store = useLandingDraftStore.getState();
    store.settleDraftPlacement(HOST_DRAFT, { hostId: SANDBOX, byRule: true });

    land(2, "text", foldersOf(OTHER));

    expect(draftOf(HOST_DRAFT).workspace).toEqual(
      emptyLandingDraftWorkspaceSnapshot(),
    );
    expect(draftOf(HOST_DRAFT).keptWorkspace).toEqual(foldersOf(OTHER));
    store.settleDraftPlacement(HOST_DRAFT, { hostId: MAC, byRule: false });
    expect(draftOf(HOST_DRAFT).workspace).toEqual(foldersOf(OTHER));
  });

  it("writes the computer's folders to the host while typed in on the sandbox", () => {
    land(1, "text", foldersOf(REPO));
    useLandingDraftStore
      .getState()
      .settleDraftPlacement(HOST_DRAFT, { hostId: SANDBOX, byRule: true });

    expect(landingDocumentWorkspace(draftOf(HOST_DRAFT))).toEqual(
      foldersOf(REPO),
    );
    expect(draftOf(HOST_DRAFT).workspace.folders).toEqual([]);
  });

  it("does not count the sandbox's remembered folders as an edit of a draft with settings", () => {
    useWorkspaceFoldersStore.setState({
      byHost: {
        [SANDBOX]: {
          folders: [OTHER.path],
          folderInfoByPath: { [OTHER.path]: OTHER },
          primaryPath: OTHER.path,
        },
      },
    });
    install("with-settings", {
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      workspaceSeedPending: true,
      ruleHostId: SANDBOX,
      settings: SETTINGS,
    });
    const before = draftOf("with-settings").generation;

    useLandingDraftStore.getState().seedUnseededDraft("with-settings", SANDBOX);

    expect(draftOf("with-settings").workspace.folders).toEqual([OTHER.path]);
    expect(draftOf("with-settings").generation).toBe(before);
  });

  it("changes nothing for a host with no directory row, and does once it is listed", () => {
    install("typed", {});
    const store = useLandingDraftStore.getState();
    const before = draftOf("typed");

    store.settleDraftPlacement("typed", {
      hostId: "host-unlisted",
      byRule: true,
    });
    expect(draftOf("typed")).toEqual(before);

    installHostDirectoryRows([
      plainHostEntry(MAC),
      sandboxHostEntry(SANDBOX, null),
      sandboxHostEntry("host-unlisted", null),
    ]);
    store.settleDraftPlacement("typed", {
      hostId: "host-unlisted",
      byRule: true,
    });
    expect(draftOf("typed").keptWorkspace).toEqual(foldersOf(REPO));
  });

  it("keeps a computer's remembered folders for a draft that began on a sandbox without treating host echoes or seeding as edits", () => {
    useWorkspaceFoldersStore.setState({ byHost: { [MAC]: foldersOf(REPO) } });
    install(HOST_DRAFT, {
      content: textOf("text"),
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      workspaceSeedPending: true,
      settings: SETTINGS,
    });
    const store = useLandingDraftStore.getState();

    store.settleDraftPlacement(HOST_DRAFT, { hostId: SANDBOX, byRule: true });
    landingDraftRememberSynced(HOST_DRAFT, 1, 1, { ownerHostId: MAC });
    land(1, "text", null);
    expectClean(HOST_DRAFT);

    store.settleDraftPlacement(HOST_DRAFT, { hostId: MAC, byRule: false });
    expect(draftOf(HOST_DRAFT).workspace).toEqual(foldersOf(REPO));
    expectClean(HOST_DRAFT);

    store.setDraftSelection(HOST_DRAFT, { from: 2, to: 2 });
    land(1, "text", null);

    expect(draftOf(HOST_DRAFT).workspace).toEqual(foldersOf(REPO));
    expect(draftOf(HOST_DRAFT).selection).toEqual({ from: 2, to: 2 });
    expectClean(HOST_DRAFT);

    land(2, "newer text", null);

    expect(JSON.stringify(draftOf(HOST_DRAFT).content)).toContain("newer text");
    expect(draftOf(HOST_DRAFT).workspace).toEqual(foldersOf(REPO));
    expectClean(HOST_DRAFT);

    expect(store.seedUnseededDraft(HOST_DRAFT, MAC)).toBe(false);
    expectClean(HOST_DRAFT);
  });

  it("keeps a removed remembered folder out when seedUnseededDraft runs", () => {
    useWorkspaceFoldersStore.setState({ byHost: { [MAC]: foldersOf(REPO) } });
    install(HOST_DRAFT, {
      workspace: foldersOf(REPO),
      workspaceSeedPending: true,
    });
    const store = useLandingDraftStore.getState();

    store.removeDraftFolder(HOST_DRAFT, REPO.path);
    store.seedUnseededDraft(HOST_DRAFT, MAC);

    expect(draftOf(HOST_DRAFT).workspace.folders).toEqual([]);
  });
});
