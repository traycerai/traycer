/**
 * A Start page draft the order for a new bot moves to a sandbox by itself
 * keeps its computer's folders aside, and has them again once it is on a
 * computer, also after a reload. A sandbox has folders of its own, and a
 * leftover choice would hold Send.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installHostDirectoryRows,
  plainHostEntry,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { landingDraftKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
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
});

describe("what the desktop is handed for a draft the order moved", () => {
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
