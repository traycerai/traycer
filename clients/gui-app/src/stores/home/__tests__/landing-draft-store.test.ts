import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMobileApp } from "@/lib/mobile-app";
import {
  adoptLandingDraft,
  applyLandingDraftDesktopProjection,
  collectLandingDirtyWrites,
  collectUnadoptedLandingDrafts,
  emptyLandingDraftWorkspaceSnapshot,
  EMPTY_LANDING_DRAFT_CONTENT,
  mergeLandingDraftWorkspaceFolders,
  resumableLandingDraftId,
  removeLandingDraftWorkspaceFolder,
  setLandingDraftDesktopProjectionBridge,
  setLandingDraftWorkspacePrimary,
  useLandingDraftStore,
  freshLandingMirrorState,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { collectDraftMirrorDirtyWrites } from "@/lib/drafts/draft-mirror-coordinator";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  RAW_TERMINAL_CHOSEN_DRAFT_ID,
  RAW_TERMINAL_FOLLOWS_DRAFT_ID,
  rawTerminalLandingProjection,
} from "./raw-terminal-landing-projection";
import * as landingImageGc from "@/lib/composer/landing-image-gc";
import * as landingImageMove from "@/lib/composer/landing-image-move";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { landingDraftKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";

const BROWSER_OWNER = "landing-draft-test-owner";
const LANDING_DRAFT_PERSIST_KEY = landingDraftKey(BROWSER_OWNER);

function textContent(text: string): JsonContent {
  if (text.length === 0) return EMPTY_LANDING_DRAFT_CONTENT;
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

// Inbound desktop projections carry `content` as opaque `DesktopJsonValue`.
// Mirror `textContent` in that shape so a fixture draft passes the doc-shape
// guard and restores to the same `JsonContent` the assertions expect.
function desktopTextContent(text: string): DesktopJsonValue {
  if (text.length === 0) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

// `lastTouchedAt` is stamped with `Date.now()` (and excluded from draft
// equality), so assert every other field exactly while only checking the
// timestamp is a number - substituting the live value keeps `toEqual` strict on
// the deterministic fields without an `expect.any` `any`-typed literal.
function expectLandingDraftsMatch(
  expected: ReadonlyArray<Omit<LandingDraftTab, "lastTouchedAt">>,
): void {
  const drafts = useLandingDraftStore.getState().drafts;
  expect(drafts).toEqual(
    expected.map((draft, index) => ({
      ...draft,
      lastTouchedAt: drafts[index]?.lastTouchedAt,
    })),
  );
  for (const draft of drafts) {
    expect(typeof draft.lastTouchedAt).toBe("number");
  }
}
import {
  applyEpicCanvasDesktopProjection,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import {
  selectWorkspaceFoldersBucket,
  useWorkspaceFoldersStore,
  type WorkspaceFolderInfo,
} from "@/stores/workspace/workspace-folders-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import type {
  DesktopJsonValue,
  DesktopPerWindowLandingDraft,
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import { tabSourceRefs } from "@/stores/tabs/source-refs";
import { useTabsStore } from "@/stores/tabs/store";
import {
  setDraftLocalDeleteListener,
  setDraftLocalEditListener,
} from "@/lib/drafts/draft-local-edits";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  draftRuntimeRegistry,
  type DraftSubmissionPlacement,
} from "@/stores/home/draft-runtime-registry";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import { PerWindowState } from "../../../../../desktop/src/electron-main/windows/per-window-state";

// `readCurrentLandingDraftWorkspaceSnapshot` resolves the app-wide host
// imperatively via `activeHostIdOrNull()` (see landing-draft-store.ts), which
// reads the selection authority's projection. No provider is mounted in this
// suite, so the store is SEEDED below rather than the reader stubbed: the
// spine accessor this used to mock now answers `null` for every host by
// design (P4.2/D17 deleted the active slot), so a stub of it would have gone
// on passing while the production read resolved nothing. Seeding what the
// reader actually asks about keeps this suite able to catch that.

const HOST_A = "host-a";

const HAIKU_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "haiku",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const SONNET_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};
const WORKSPACE_A = {
  path: "/tmp/workspace-a",
  name: "workspace-a",
  repoIdentifier: { owner: "traycerai", repo: "workspace-a" },
  hostId: null,
};
const WORKSPACE_B = {
  path: "/tmp/workspace-b",
  name: "workspace-b",
  repoIdentifier: { owner: "traycerai", repo: "workspace-b" },
  hostId: null,
};
const WORKSPACE_C = {
  path: "/tmp/workspace-c",
  name: "workspace-c",
  repoIdentifier: { owner: "traycerai", repo: "workspace-c" },
  hostId: null,
};
function resetStore(): void {
  setLandingDraftDesktopProjectionBridge(null);
  useLandingDraftStore.setState({
    drafts: [],
    activeDraftId: null,
    omittedDrafts: new Map(),
    resumeDraftId: null,
  });
  useWorkspaceFoldersStore.setState({ byHost: {} });
  useEpicCanvasStore.setState({
    tabsById: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
  });
  useTabsStore.setState({
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
}

const WINDOW_ID = "window-1";

/**
 * The main process's copy of this window: the store's projection reaches it
 * through the real bridge, and main applies the edits it carries. `saved`
 * answers what main then holds, as a reopened window reads it.
 */
function projectToMainWindow(): {
  readonly windows: PerWindowState;
  readonly saved: () => Promise<DesktopPerWindowSnapshot>;
} {
  const windows = new PerWindowState(null);
  const projection = createDesktopPerWindowProjectionBridge({
    update: (patch) => windows.update(WINDOW_ID, patch),
  });
  setLandingDraftDesktopProjectionBridge(projection);
  return {
    windows,
    saved: async () => {
      await projection.flush();
      return windows.landingProjection(WINDOW_ID);
    },
  };
}

function emptyWindowSnapshot(
  patch: Partial<DesktopPerWindowSnapshot>,
): DesktopPerWindowSnapshot {
  return {
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
    ...patch,
  };
}

function carriesAccountFollowsDefault(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((entry) => carriesAccountFollowsDefault(entry));
  }
  if (!isRecord(value)) return false;
  if (Object.hasOwn(value, "accountFollowsDefault")) return true;
  return Object.values(value).some((entry) =>
    carriesAccountFollowsDefault(entry),
  );
}

function worktreeIntentEntry(workspacePath: string) {
  return {
    kind: "worktree" as const,
    workspacePath,
    repoIdentifier: null,
    isPrimary: false,
    branch: {
      type: "new" as const,
      name: "feature/test",
      source: "main",
      carryUncommittedChanges: false,
    },
    scripts: null,
  };
}

function numberedWorkspace(index: number) {
  return {
    path: `/tmp/workspace-${index}`,
    name: `workspace-${index}`,
    repoIdentifier: null,
    hostId: null,
  };
}

describe("removeLandingDraftWorkspaceFolder / setLandingDraftWorkspacePrimary (pure helpers)", () => {
  function workspaceOf(folders: ReadonlyArray<WorkspaceFolderInfo>) {
    return mergeLandingDraftWorkspaceFolders(
      emptyLandingDraftWorkspaceSnapshot(),
      folders,
    );
  }

  it("setLandingDraftWorkspacePrimary switches primary; a non-member path is a no-op (same reference)", () => {
    const workspace = workspaceOf([WORKSPACE_A, WORKSPACE_B]);
    const switched = setLandingDraftWorkspacePrimary(
      workspace,
      WORKSPACE_B.path,
    );
    expect(switched.primaryPath).toBe(WORKSPACE_B.path);

    const noop = setLandingDraftWorkspacePrimary(switched, "/not-a-member");
    expect(noop).toBe(switched);
  });

  it("removing the primary folder deterministically falls back to the first remaining folder", () => {
    const workspace = setLandingDraftWorkspacePrimary(
      workspaceOf([WORKSPACE_A, WORKSPACE_B, WORKSPACE_C]),
      WORKSPACE_B.path,
    );

    const afterRemove = removeLandingDraftWorkspaceFolder(
      workspace,
      WORKSPACE_B.path,
    );

    expect(afterRemove.primaryPath).toBe(WORKSPACE_A.path);
  });

  it("removing a secondary folder leaves primary unchanged", () => {
    const workspace = setLandingDraftWorkspacePrimary(
      workspaceOf([WORKSPACE_A, WORKSPACE_B, WORKSPACE_C]),
      WORKSPACE_B.path,
    );

    const afterRemove = removeLandingDraftWorkspaceFolder(
      workspace,
      WORKSPACE_C.path,
    );

    expect(afterRemove.primaryPath).toBe(WORKSPACE_B.path);
  });

  it("removing the last folder empties the workspace and its primary (empty state)", () => {
    const workspace = workspaceOf([WORKSPACE_A]);
    const afterRemove = removeLandingDraftWorkspaceFolder(
      workspace,
      WORKSPACE_A.path,
    );
    expect(afterRemove.folders).toEqual([]);
    expect(afterRemove.primaryPath).toBeNull();
  });

  it("promotes a non-git (local-only) folder to primary just like any other folder", () => {
    const nonGitFolder = {
      path: "/tmp/non-git",
      name: "non-git",
      repoIdentifier: null,
      hostId: null,
    };
    const workspace = workspaceOf([WORKSPACE_A, nonGitFolder]);
    const switched = setLandingDraftWorkspacePrimary(
      workspace,
      nonGitFolder.path,
    );
    expect(switched.primaryPath).toBe(nonGitFolder.path);
  });
});

describe("useLandingDraftStore", () => {
  beforeEach(async () => {
    setMobileApp(false);
    window.localStorage.clear();
    resetStore();
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: BROWSER_OWNER, userName: BROWSER_OWNER, email: "" },
      contextMetadata: { userId: BROWSER_OWNER, username: BROWSER_OWNER },
    });
    await useLandingDraftStore.persist.rehydrate();
    // The app-wide host every draft snapshot buckets against (see the note at
    // the top of this file).
    useSelectionAuthorityStore.setState({
      attached: true,
      effectiveHostId: HOST_A,
      servingPeer: { kind: "computer", hostId: HOST_A },
    });
  });

  afterEach(() => {
    setMobileApp(false);
    resetStore();
    draftRuntimeRegistry.resetForTesting();
    resetDraftMirrorCoordinatorForTests();
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    window.localStorage.clear();
  });

  it("adds a newly released draft without replacing an existing retained draft's local view", () => {
    const existing = {
      id: "existing",
      content: desktopTextContent("existing edit"),
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: null,
      closed: null,
      retainedEdit: true as const,
    };
    const released = {
      ...existing,
      id: "released",
      content: desktopTextContent("released edit"),
    };
    applyLandingDraftDesktopProjection(
      emptyWindowSnapshot({
        landingAccountChanged: true,
        landingDrafts: [existing],
        activeLandingDraftId: "existing",
      }),
    );
    useLandingDraftStore.getState().closeDraft("existing");
    expect(useLandingDraftStore.getState().drafts[0]?.closed).toBe(true);

    applyLandingDraftDesktopProjection(
      emptyWindowSnapshot({
        landingDrafts: [existing, released],
        landingDraftsRestored: ["existing", "released"],
        landingDraftsRestoredIfMissing: true,
      }),
    );

    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts.find(({ id }) => id === "existing")?.closed).toBe(true);
    expect(drafts.find(({ id }) => id === "released")?.content).toEqual(
      textContent("released edit"),
    );
  });

  it("applies a surviving recovery upgrade in a removal notice and still restores only missing drafts", () => {
    const fallbackContent = textContent("fallback while recovery is pending");
    const recoveredContent = textContent("recovered content");
    const survivor = {
      id: "survivor",
      content: desktopTextContent("fallback while recovery is pending"),
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: null,
      closed: null,
    };
    const delivered = {
      ...survivor,
      id: "delivered",
      content: desktopTextContent("delivered"),
    };
    const recovered = {
      ...survivor,
      content: desktopTextContent("recovered content"),
      lastTouchedAt: 2,
    };
    const restoredIfMissing = {
      ...survivor,
      id: "restore-if-missing",
      content: desktopTextContent("returned draft"),
    };

    applyLandingDraftDesktopProjection(
      emptyWindowSnapshot({
        landingDrafts: [survivor, delivered],
        activeLandingDraftId: survivor.id,
      }),
    );
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === survivor.id)?.content,
    ).toEqual(fallbackContent);

    const recoveryUpgrade = {
      token: "recovery-token",
      previousFingerprint: landingDraftContentFingerprint(fallbackContent),
      fingerprint: landingDraftContentFingerprint(recoveredContent),
    };
    applyLandingDraftDesktopProjection(
      emptyWindowSnapshot({
        landingDrafts: [recovered, restoredIfMissing],
        landingDraftsRemoved: [delivered.id],
        landingDraftsRestored: [restoredIfMissing.id],
        landingDraftsRestoredIfMissing: true,
        landingRecoveryUpgrades: { [survivor.id]: recoveryUpgrade },
      }),
    );

    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts.find(({ id }) => id === delivered.id)).toBeUndefined();
    expect(drafts.find(({ id }) => id === survivor.id)?.content).toEqual(
      recoveredContent,
    );
    expect(
      drafts.find(({ id }) => id === restoredIfMissing.id)?.content,
    ).toEqual(textContent("returned draft"));
  });

  it.each(["picked", "seeded", "edited then picked"])(
    "restores desktop fallback pictures only before an editor change (folder %s)",
    async (action) => {
      const main = projectToMainWindow();
      const { windows } = main;
      const fallback = {
        id: "fallback",
        content: desktopTextContent("words"),
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: null,
        workspaceSeedPending: true,
        closed: null,
      };
      const { id } = fallback;
      const picture: DesktopJsonValue = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "words" },
              {
                type: "imageAttachment",
                attrs: {
                  id: "photo",
                  hash: "a".repeat(64),
                  fileName: "photo.png",
                  mimeType: "image/png",
                  size: 100,
                },
              },
            ],
          },
        ],
      };
      const upgrade = {
        token: "upgrade",
        previousFingerprint: landingDraftContentFingerprint(fallback.content),
        fingerprint: landingDraftContentFingerprint(picture),
      };
      windows.bindDeliveredLandingDrafts({
        retiredState: () => "live",
        retirementReady: () => true,
        deliveryRevision: () => 0,
        removalsWritten: () => {},
        onRetirementChange: () => () => {},
        claimLandingRecoveryWrite: () => upgrade.token,
        landingRecoveryUpgrades: () => ({ [id]: upgrade }),
      });
      await windows.update(WINDOW_ID, {
        landingDraftEdits: [
          { kind: "create", draft: fallback, clearRevision: 0 },
        ],
        activeLandingDraftId: id,
      });
      applyLandingDraftDesktopProjection(await main.saved());
      const store = useLandingDraftStore.getState;
      if (action === "edited then picked") {
        // The same fingerprint after undo must not make a real edit safe.
        store().setDraftContent(id, textContent("my change"), null);
        store().setDraftContent(id, textContent("words"), null);
      }
      if (action === "seeded") {
        useWorkspaceFoldersStore
          .getState()
          .addResolvedFolders(HOST_A, [{ ...WORKSPACE_B, hostId: HOST_A }]);
        expect(store().seedUnseededDraft(id, HOST_A)).toBe(true);
      } else {
        store().addDraftResolvedFolders(id, [WORKSPACE_B]);
      }
      const saved = await main.saved();
      expect(saved.landingDrafts[0]?.workspace).toMatchObject({
        folders: [WORKSPACE_B.path],
      });
      if (action === "seeded") {
        expect(saved.landingDrafts[0]?.localContentEdit).toBeUndefined();
        expect(saved.landingDrafts[0]?.localContentEditId).toBeUndefined();
      }
      await windows.update(WINDOW_ID, {
        landingDraftEdits: [
          {
            kind: "create",
            draft: { ...fallback, content: picture },
            clearRevision: 0,
            recovery: {
              actionId: "recovery",
              complete: true,
              scope: {
                hostId: HOST_A,
                accountId: BROWSER_OWNER,
                epicId: "epic",
                chatId: "chat",
              },
            },
          },
        ],
      });
      const restored = await main.saved();
      expect(restored.landingRecoveryUpgrades?.[id]).toEqual(
        action === "edited then picked" ? undefined : upgrade,
      );
      if (restored.landingRecoveryUpgrades)
        applyLandingDraftDesktopProjection(restored);
      const draft = store().drafts.find((row) => row.id === id);
      expect(draft?.workspace.folders).toEqual([WORKSPACE_B.path]);
      expect(draft?.content).toEqual(
        action === "edited then picked" ? fallback.content : picture,
      );
    },
  );

  it.each(["edited", "fingerprint-mismatched"] as const)(
    "does not replace a surviving fallback that is %s",
    async (caseKind) => {
      const fallbackContent = textContent("fallback content");
      const recoveredContent = textContent("recovered content");
      const survivor = {
        id: "survivor",
        content: desktopTextContent("fallback content"),
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: null,
        closed: null,
      };
      const delivered = { ...survivor, id: "delivered" };
      const projection = caseKind === "edited" ? projectToMainWindow() : null;
      applyLandingDraftDesktopProjection(
        emptyWindowSnapshot({ landingDrafts: [survivor, delivered] }),
      );

      const expectedContent =
        caseKind === "edited" ? textContent("local edit") : fallbackContent;
      if (projection !== null) {
        useLandingDraftStore
          .getState()
          .setDraftContent(survivor.id, expectedContent, null);
        const edited = useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === survivor.id);
        expect(edited?.localContentEditId).toBeDefined();
        await projection.saved();
      }

      const previousFingerprint = landingDraftContentFingerprint(
        caseKind === "edited" ? expectedContent : textContent("other fallback"),
      );
      applyLandingDraftDesktopProjection(
        emptyWindowSnapshot({
          landingDrafts: [
            { ...survivor, content: desktopTextContent("recovered content") },
          ],
          landingDraftsRemoved: [delivered.id],
          landingRecoveryUpgrades: {
            [survivor.id]: {
              token: "recovery-token",
              previousFingerprint,
              fingerprint: landingDraftContentFingerprint(recoveredContent),
            },
          },
        }),
      );

      const drafts = useLandingDraftStore.getState().drafts;
      expect(drafts.find(({ id }) => id === delivered.id)).toBeUndefined();
      expect(drafts.find(({ id }) => id === survivor.id)?.content).toEqual(
        expectedContent,
      );
    },
  );

  describe("a New task or New factory draft keeps its marker on this device", () => {
    const INTRO: LandingDraftIntro = {
      kind: "task",
      badgeColor: null,
      openedAt: 5,
      accountId: BROWSER_OWNER,
      hostId: HOST_A,
    };
    const TYPED: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
      ],
    };

    function introOf(draftId: string): LandingDraftIntro | undefined {
      return useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.intro;
    }

    function draftOf(draftId: string): LandingDraftTab | undefined {
      return useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);
    }

    function storedIds(key: string): unknown {
      const stored: unknown = JSON.parse(
        window.localStorage.getItem(key) ?? "null",
      );
      const rows: unknown =
        isRecord(stored) && isRecord(stored.state)
          ? stored.state.drafts
          : stored;
      return Array.isArray(rows)
        ? rows.map((row: unknown) => (isRecord(row) ? row.id : null))
        : null;
    }

    const DEVICE_ONLY_KEY = `${LANDING_DRAFT_PERSIST_KEY}:device-only`;

    it("restores both owner-scoped draft halves only after returning to their owner", async () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftIntro(id, INTRO);
      useLandingDraftStore.getState().setDraftContent(id, TYPED, null);
      const privateKey = `${LANDING_DRAFT_PERSIST_KEY}:device-only`;
      expect(storedIds(privateKey)).toEqual([id]);

      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "other-synthetic-owner",
          userName: "other-synthetic-owner",
          email: "",
        },
        contextMetadata: {
          userId: "other-synthetic-owner",
          username: "other-synthetic-owner",
        },
      });
      await useLandingDraftStore.persist.rehydrate();
      expect(draftOf(id)).toBeUndefined();

      useAuthStore.setState({
        status: "signed-in",
        profile: { userId: BROWSER_OWNER, userName: BROWSER_OWNER, email: "" },
        contextMetadata: { userId: BROWSER_OWNER, username: BROWSER_OWNER },
      });
      await useLandingDraftStore.persist.rehydrate();
      expect(draftOf(id)?.content).toEqual(TYPED);
      expect(introOf(id)).toEqual(INTRO);
    });

    it("drains the outgoing editor into its owner bucket before switching", () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      const runtime = draftRuntimeRegistry.attach(id);
      if (runtime === null) throw new Error("expected an editor runtime");
      runtime.setSnapshot(textContent("last outgoing edit"), null);

      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "other-synthetic-owner",
          userName: "other-synthetic-owner",
          email: "",
        },
        contextMetadata: {
          userId: "other-synthetic-owner",
          username: "other-synthetic-owner",
        },
      });

      expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toContain(
        "last outgoing edit",
      );
      expect(draftOf(id)).toBeUndefined();
      expect(
        window.localStorage.getItem(landingDraftKey("other-synthetic-owner")),
      ).toBeNull();
    });

    function contentOf(draftId: string): JsonContent | undefined {
      return useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.content;
    }

    /** Storage that refuses `method` for `failingKey` only, until restored. */
    function failStorage(
      method: "setItem" | "removeItem",
      failingKey: string,
    ): () => void {
      const refuse = (): never => {
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      };
      if (method === "setItem") {
        const setItem = Storage.prototype.setItem.bind(window.localStorage);
        const spy = vi
          .spyOn(Storage.prototype, "setItem")
          .mockImplementation((key, value) => {
            if (key === failingKey) refuse();
            setItem(key, value);
          });
        return () => spy.mockRestore();
      }
      const removeItem = Storage.prototype.removeItem.bind(window.localStorage);
      const spy = vi
        .spyOn(Storage.prototype, "removeItem")
        .mockImplementation((key) => {
          if (key === failingKey) refuse();
          removeItem(key);
        });
      return () => spy.mockRestore();
    }

    /** A reload: the store emptied in memory only, then read back from both keys. */
    async function reload(): Promise<void> {
      const shared = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      const deviceOnly = window.localStorage.getItem(DEVICE_ONLY_KEY);
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      for (const [key, value] of [
        [LANDING_DRAFT_PERSIST_KEY, shared],
        [DEVICE_ONLY_KEY, deviceOnly],
      ] as const) {
        if (value === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, value);
      }
      await useLandingDraftStore.persist.rehydrate();
    }

    it("is persisted under a key of its own, which an older build never reads, and offered to the mirror", () => {
      const marked = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(marked, TYPED, null);
      useLandingDraftStore.getState().setDraftIntro(marked, INTRO);
      const plain = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(plain, TYPED, null);

      // The drafts' own key, all an older build reads: no sign of it.
      expect(storedIds(LANDING_DRAFT_PERSIST_KEY)).toEqual([plain]);
      expect(
        window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY),
      ).not.toContain(marked);
      // Its own key holds it, with its marker.
      const deviceOnly: unknown = JSON.parse(
        window.localStorage.getItem(
          `${LANDING_DRAFT_PERSIST_KEY}:device-only`,
        ) ?? "null",
      );
      expect(deviceOnly).toEqual([
        expect.objectContaining({ id: marked, intro: INTRO }),
      ]);
      const unadopted = collectUnadoptedLandingDrafts().map(
        (draft) => draft.id,
      );
      expect(unadopted).toContain(plain);
      expect(unadopted).toContain(marked);
    });

    it("of another account is never offered to the mirror, adopted or not", () => {
      const marked = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(marked, TYPED, null);
      useLandingDraftStore
        .getState()
        .setDraftIntro(marked, { ...INTRO, accountId: "another-account" });
      const plain = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(plain, TYPED, null);

      const unadopted = collectUnadoptedLandingDrafts().map(
        (draft) => draft.id,
      );
      expect(unadopted).toContain(plain);
      expect(unadopted).not.toContain(marked);

      adoptLandingDraft(marked, HOST_A);
      adoptLandingDraft(plain, HOST_A);

      const dirty = collectLandingDirtyWrites(HOST_A).map(
        ({ draft }) => draft.id,
      );
      expect(dirty).toContain(plain);
      expect(dirty).not.toContain(marked);
    });

    it("preserves the marker through close and desktop reload", async () => {
      const main = projectToMainWindow();
      try {
        const { createDraft, setDraftContent, setDraftIntro, closeDraft } =
          useLandingDraftStore.getState();
        const id = createDraft(null);
        setDraftContent(id, TYPED, null);
        setDraftIntro(id, INTRO);
        const open = await main.saved();
        expect(open.landingDrafts[0]?.deviceOnly).toStrictEqual({
          content: TYPED,
          intro: INTRO,
        });

        closeDraft(id);
        const saved = await main.saved();
        const row = saved.landingDrafts.find((draft) => draft.id === id);
        expect(row?.closed).toBe(true);
        expect(row?.content).toBeNull();
        expect(row?.deviceOnly).toStrictEqual({
          content: TYPED,
          intro: INTRO,
        });

        resetStore();
        applyLandingDraftDesktopProjection(saved);
        expect(introOf(id)).toStrictEqual(INTRO);
        expect(contentOf(id)).toEqual(TYPED);
      } finally {
        setLandingDraftDesktopProjectionBridge(null);
      }
    });

    it("comes back from its own key after a reload, beside the drafts an older build kept", async () => {
      const marked = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(marked, TYPED, null);
      useLandingDraftStore.getState().setDraftIntro(marked, INTRO);
      const plain = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(plain, TYPED, null);
      const shared = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      const deviceOnly = window.localStorage.getItem(
        `${LANDING_DRAFT_PERSIST_KEY}:device-only`,
      );
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      if (shared === null || deviceOnly === null) {
        throw new Error("expected both keys stored");
      }
      // An older build ran meanwhile and wrote its own drafts' key back.
      window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, shared);
      window.localStorage.setItem(
        `${LANDING_DRAFT_PERSIST_KEY}:device-only`,
        deviceOnly,
      );

      await useLandingDraftStore.persist.rehydrate();

      expect(introOf(marked)).toEqual(INTRO);
      expect(
        useLandingDraftStore.getState().drafts.map((draft) => draft.id),
      ).toEqual(expect.arrayContaining([plain, marked]));
    });

    it("when its own key cannot be written, stays in memory, puts nothing typed under its marker in the drafts' key, and is saved by the next write", async () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      const sharedBefore = window.localStorage.getItem(
        LANDING_DRAFT_PERSIST_KEY,
      );
      const restore = failStorage("setItem", DEVICE_ONLY_KEY);
      try {
        // As any refused persist write does, the store's change throws with
        // the change already made in memory.
        expect(() =>
          useLandingDraftStore.getState().setDraftIntro(id, INTRO),
        ).toThrow("Storage quota exceeded");
        expect(() =>
          useLandingDraftStore.getState().setDraftContent(id, TYPED, null),
        ).toThrow("Storage quota exceeded");
      } finally {
        restore();
      }
      expect(introOf(id)).toEqual(INTRO);
      expect(contentOf(id)).toEqual(TYPED);
      // Neither key moved: the draft still reads back as it was last saved.
      expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBe(
        sharedBefore,
      );
      expect(window.localStorage.getItem(DEVICE_ONLY_KEY)).toBeNull();

      // The next change writes it all again.
      useLandingDraftStore.getState().createDraft(null);
      expect(storedIds(DEVICE_ONLY_KEY)).toEqual([id]);
      expect(storedIds(LANDING_DRAFT_PERSIST_KEY)).not.toContain(id);
      await reload();
      expect(introOf(id)).toEqual(INTRO);
      expect(contentOf(id)).toEqual(TYPED);
    });

    it("when the drafts' key cannot be written after its own was, reads back from its own key, marked", async () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(id, TYPED, null);
      expect(storedIds(LANDING_DRAFT_PERSIST_KEY)).toContain(id);
      const restore = failStorage("setItem", LANDING_DRAFT_PERSIST_KEY);
      try {
        expect(() =>
          useLandingDraftStore.getState().setDraftIntro(id, INTRO),
        ).toThrow("Storage quota exceeded");
      } finally {
        restore();
      }
      // Its own key has it; the drafts' key still holds the copy from before
      // it was marked.
      expect(storedIds(DEVICE_ONLY_KEY)).toEqual([id]);
      expect(storedIds(LANDING_DRAFT_PERSIST_KEY)).toContain(id);

      await reload();

      expect(
        useLandingDraftStore
          .getState()
          .drafts.filter((draft) => draft.id === id),
      ).toHaveLength(1);
      expect(introOf(id)).toEqual(INTRO);
    });

    it("when its own key cannot be removed as its marker clears, reads back from that key, marked", async () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftIntro(id, INTRO);
      useLandingDraftStore.getState().setDraftContent(id, TYPED, null);
      const restore = failStorage("removeItem", DEVICE_ONLY_KEY);
      try {
        expect(() =>
          useLandingDraftStore.getState().setDraftIntro(id, null),
        ).toThrow("Storage quota exceeded");
      } finally {
        restore();
      }
      // A copy in each key: the drafts' key without its marker, its own with.
      expect(storedIds(LANDING_DRAFT_PERSIST_KEY)).toContain(id);
      expect(storedIds(DEVICE_ONLY_KEY)).toEqual([id]);

      await reload();

      expect(
        useLandingDraftStore
          .getState()
          .drafts.filter((draft) => draft.id === id),
      ).toHaveLength(1);
      expect(introOf(id)).toEqual(INTRO);
      expect(contentOf(id)).toEqual(TYPED);
    });

    it("read from both keys, is the copy in its own key, whatever the drafts' key says", async () => {
      const row = {
        id: "both",
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        composerMode: "chat",
      };
      const older: JsonContent = {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Older" }] },
        ],
      };
      window.localStorage.setItem(
        LANDING_DRAFT_PERSIST_KEY,
        JSON.stringify({
          state: {
            drafts: [{ ...row, content: older }],
            activeDraftId: null,
          },
          version: 1,
        }),
      );
      window.localStorage.setItem(
        DEVICE_ONLY_KEY,
        JSON.stringify([{ ...row, content: TYPED, intro: INTRO }]),
      );

      await useLandingDraftStore.persist.rehydrate();

      const read = useLandingDraftStore
        .getState()
        .drafts.filter((draft) => draft.id === "both");
      expect(read).toHaveLength(1);
      expect(read.at(0)?.intro).toEqual(INTRO);
      expect(read.at(0)?.content).toEqual(TYPED);
    });

    it("a draft saved as a New factory comes back after a reload as a New task, the rest kept", async () => {
      const saved = { ...INTRO, kind: "factory", badgeColor: "green" };
      const row = {
        id: "old-factory",
        content: TYPED,
        selection: null,
        lastTouchedAt: 1,
        settings: HAIKU_SETTINGS,
        composerMode: "chat",
      };
      window.localStorage.setItem(
        LANDING_DRAFT_PERSIST_KEY,
        JSON.stringify({
          state: { drafts: [{ ...row, intro: saved }], activeDraftId: null },
          version: 1,
        }),
      );

      await useLandingDraftStore.persist.rehydrate();

      expect(introOf("old-factory")).toEqual(INTRO);
      expect(draftOf("old-factory")).toMatchObject({
        content: TYPED,
        settings: HAIKU_SETTINGS,
      });
    });

    it("a draft saved as a New factory in its own key comes back as a New task", async () => {
      const saved = { ...INTRO, kind: "factory", badgeColor: "green" };
      const row = {
        id: "old-factory",
        content: TYPED,
        selection: null,
        lastTouchedAt: 1,
        settings: HAIKU_SETTINGS,
        composerMode: "chat",
      };
      window.localStorage.setItem(
        DEVICE_ONLY_KEY,
        JSON.stringify([{ ...row, intro: saved }]),
      );

      await useLandingDraftStore.persist.rehydrate();

      expect(introOf("old-factory")).toEqual(INTRO);
      expect(draftOf("old-factory")).toMatchObject({
        content: TYPED,
        settings: HAIKU_SETTINGS,
      });
    });

    const OLDER_BUILD_MARKER: LandingDraftIntro = {
      ...INTRO,
      environment: {
        id: "env-acme",
        bucket: "team",
        ownerId: "org-acme",
        hostId: null,
      },
      provisional: true,
    };

    it("a marker stored with the environment and provisional flag an older build gave it loads with both as stored", async () => {
      window.localStorage.setItem(
        DEVICE_ONLY_KEY,
        JSON.stringify([
          {
            id: "old-task",
            content: TYPED,
            selection: null,
            lastTouchedAt: 1,
            settings: HAIKU_SETTINGS,
            composerMode: "chat",
            intro: OLDER_BUILD_MARKER,
          },
        ]),
      );

      await useLandingDraftStore.persist.rehydrate();

      expect(introOf("old-task")).toStrictEqual(OLDER_BUILD_MARKER);
    });

    it("a marker with the environment and provisional flag reaches main unchanged and comes back with both from the window's projection", async () => {
      const main = projectToMainWindow();
      try {
        const { createDraft, setDraftContent, setDraftIntro } =
          useLandingDraftStore.getState();
        const id = createDraft(null);
        setDraftContent(id, TYPED, null);
        setDraftIntro(id, OLDER_BUILD_MARKER);
        const saved = await main.saved();
        expect(
          saved.landingDrafts.find((draft) => draft.id === id)?.deviceOnly,
        ).toStrictEqual({ content: TYPED, intro: OLDER_BUILD_MARKER });

        resetStore();
        applyLandingDraftDesktopProjection(saved);
        expect(introOf(id)).toStrictEqual(OLDER_BUILD_MARKER);
      } finally {
        setLandingDraftDesktopProjectionBridge(null);
      }
    });

    it("a New factory marker in another window's projection comes back as a New task", () => {
      const saved: DesktopJsonValue = {
        kind: "factory",
        badgeColor: "green",
        openedAt: INTRO.openedAt,
        accountId: INTRO.accountId,
        hostId: INTRO.hostId,
      };
      const row: DesktopPerWindowLandingDraft = {
        id: "projected-factory",
        content: null,
        selection: null,
        lastTouchedAt: 1,
        settings: {
          ultracode: false,
          harnessId: "claude",
          model: "haiku",
          permissionMode: "supervised",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
        workspace: null,
        closed: null,
        deviceOnly: { content: desktopTextContent("Hello"), intro: saved },
      };
      setLandingDraftDesktopProjectionBridge(null);

      applyLandingDraftDesktopProjection({
        epicTabs: [],
        activeTabId: null,
        canvasByTabId: {},
        landingDrafts: [row],
        activeLandingDraftId: null,
      });

      expect(introOf("projected-factory")).toEqual(INTRO);
      expect(draftOf("projected-factory")).toMatchObject({
        content: TYPED,
        settings: HAIKU_SETTINGS,
      });
    });

    it("comes back after a reload with its marker; a marker that does not read as one is dropped and its draft kept", async () => {
      window.localStorage.setItem(
        LANDING_DRAFT_PERSIST_KEY,
        JSON.stringify({
          state: {
            drafts: [
              {
                id: "with-intro",
                content: TYPED,
                selection: null,
                lastTouchedAt: 1,
                settings: null,
                composerMode: "chat",
                intro: INTRO,
              },
              {
                id: "bad-intro",
                content: TYPED,
                selection: null,
                lastTouchedAt: 1,
                settings: null,
                composerMode: "chat",
                intro: { ...INTRO, kind: "bogus" },
              },
            ],
            activeDraftId: null,
          },
          version: 1,
        }),
      );

      await useLandingDraftStore.persist.rehydrate();

      expect(introOf("with-intro")).toEqual(INTRO);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.some((draft) => draft.id === "bad-intro"),
      ).toBe(true);
      expect(introOf("bad-intro")).toBeUndefined();
    });
  });

  describe("localStorage rehydration sanitization", () => {
    it("keeps a legacy draft that predates `workspace` and reads folders safely", async () => {
      setLandingDraftDesktopProjectionBridge(null);
      window.localStorage.setItem(
        LANDING_DRAFT_PERSIST_KEY,
        JSON.stringify({
          state: {
            drafts: [
              {
                id: "legacy-no-workspace",
                content: { type: "doc", content: [{ type: "paragraph" }] },
                selection: null,
                lastTouchedAt: 123,
                settings: null,
                composerMode: "chat",
                confirmedHostBlobHashes: ["legacy-image-hash"],
                // no `workspace` - the pre-workspace persisted shape
              },
            ],
            activeDraftId: "legacy-no-workspace",
          },
          version: 1,
        }),
      );
      await useLandingDraftStore.persist.rehydrate();

      const drafts = useLandingDraftStore.getState().drafts;
      expect(drafts).toHaveLength(1);
      const draft = drafts[0];
      // The former crash site: reading `.workspace.folders` must not throw.
      expect(draft.workspace.folders).toEqual([]);
      expect(Object.hasOwn(draft, "confirmedHostBlobHashes")).toBe(false);
      expect(useLandingDraftStore.getState().activeDraftId).toBe(
        "legacy-no-workspace",
      );
    });

    it("rehydrates a v1 draft with a POPULATED workspace and no primaryPath to first-folder primary", async () => {
      setLandingDraftDesktopProjectionBridge(null);
      window.localStorage.setItem(
        LANDING_DRAFT_PERSIST_KEY,
        JSON.stringify({
          state: {
            drafts: [
              {
                id: "v1-populated",
                content: { type: "doc", content: [{ type: "paragraph" }] },
                selection: null,
                lastTouchedAt: 123,
                settings: null,
                composerMode: "chat",
                // v1 workspace shape: folders + metadata, no `primaryPath`.
                workspace: {
                  folders: [WORKSPACE_A.path, WORKSPACE_B.path],
                  folderInfoByPath: {
                    [WORKSPACE_A.path]: WORKSPACE_A,
                    [WORKSPACE_B.path]: WORKSPACE_B,
                  },
                },
              },
            ],
            activeDraftId: "v1-populated",
          },
          version: 1,
        }),
      );
      await useLandingDraftStore.persist.rehydrate();

      const workspace = useLandingDraftStore.getState().drafts[0].workspace;
      expect(workspace.folders).toEqual([WORKSPACE_A.path, WORKSPACE_B.path]);
      expect(workspace.primaryPath).toBe(WORKSPACE_A.path);
    });

    it("rehydrates a switched (non-first) primaryPath verbatim after a reload", async () => {
      setLandingDraftDesktopProjectionBridge(null);
      window.localStorage.setItem(
        LANDING_DRAFT_PERSIST_KEY,
        JSON.stringify({
          state: {
            drafts: [
              {
                id: "switched-primary",
                content: { type: "doc", content: [{ type: "paragraph" }] },
                selection: null,
                lastTouchedAt: 123,
                settings: null,
                composerMode: "chat",
                workspace: {
                  folders: [WORKSPACE_A.path, WORKSPACE_B.path],
                  folderInfoByPath: {
                    [WORKSPACE_A.path]: WORKSPACE_A,
                    [WORKSPACE_B.path]: WORKSPACE_B,
                  },
                  // The user switched primary to the SECOND folder before
                  // the reload; rehydration must not fall back to first.
                  primaryPath: WORKSPACE_B.path,
                },
              },
            ],
            activeDraftId: "switched-primary",
          },
          version: 1,
        }),
      );
      await useLandingDraftStore.persist.rehydrate();

      expect(
        useLandingDraftStore.getState().drafts[0].workspace.primaryPath,
      ).toBe(WORKSPACE_B.path);
    });

    it("drops a ghost folder (no metadata) from a persisted draft workspace and never resolves it as primary", async () => {
      setLandingDraftDesktopProjectionBridge(null);
      window.localStorage.setItem(
        LANDING_DRAFT_PERSIST_KEY,
        JSON.stringify({
          state: {
            drafts: [
              {
                id: "ghost-folder",
                content: { type: "doc", content: [{ type: "paragraph" }] },
                selection: null,
                lastTouchedAt: 123,
                settings: null,
                composerMode: "chat",
                workspace: {
                  // "/tmp/ghost" is in the folder array but has NO metadata
                  // entry - corrupt persisted state.
                  folders: ["/tmp/ghost", WORKSPACE_A.path],
                  folderInfoByPath: {
                    [WORKSPACE_A.path]: WORKSPACE_A,
                  },
                  primaryPath: "/tmp/ghost",
                },
              },
            ],
            activeDraftId: "ghost-folder",
          },
          version: 1,
        }),
      );
      await useLandingDraftStore.persist.rehydrate();

      const workspace = useLandingDraftStore.getState().drafts[0].workspace;
      expect(workspace.folders).toEqual([WORKSPACE_A.path]);
      expect(workspace.primaryPath).toBe(WORKSPACE_A.path);
    });

    it("drops a legacy prompt-only draft with no valid content", async () => {
      setLandingDraftDesktopProjectionBridge(null);
      window.localStorage.setItem(
        LANDING_DRAFT_PERSIST_KEY,
        JSON.stringify({
          state: {
            drafts: [{ id: "legacy-prompt", prompt: "hello there" }],
            activeDraftId: "legacy-prompt",
          },
          version: 1,
        }),
      );
      await useLandingDraftStore.persist.rehydrate();

      expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
      expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
    });
  });

  it("createDraft always creates a new draft and sets it active", () => {
    const { createDraft } = useLandingDraftStore.getState();
    const first = createDraft(null);
    expect(first.length).toBeGreaterThan(0);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(first);

    const second = createDraft(null);
    expect(second).not.toBe(first);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(2);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(second);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
  });

  it("createDraftWithId uses a pre-minted id verbatim", () => {
    const { createDraftWithId } = useLandingDraftStore.getState();
    const preMintedId = "pre-minted-id-123";

    const id = createDraftWithId(preMintedId, null);

    expect(id).toBe(preMintedId);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(preMintedId);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(useLandingDraftStore.getState().drafts[0].id).toBe(preMintedId);
  });

  it("setDraftContent stores content on the target draft and bails on no-op writes", () => {
    const { createDraft, setDraftContent } = useLandingDraftStore.getState();

    const id = createDraft(null);
    setDraftContent(id, textContent("hello world"), null);
    expect(useLandingDraftStore.getState().drafts[0].content).toEqual(
      textContent("hello world"),
    );
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);

    // Identical content + selection short-circuits by value (excludes
    // `lastTouchedAt`), so the drafts array reference is preserved.
    const snapshot = useLandingDraftStore.getState().drafts;
    setDraftContent(id, textContent("hello world"), null);
    expect(useLandingDraftStore.getState().drafts).toBe(snapshot);
  });

  it("keeps run settings independent per draft", () => {
    const { createDraft, setDraftSettings } = useLandingDraftStore.getState();
    const mutableHaikuSettings = { ...HAIKU_SETTINGS };
    const mutableSonnetSettings = { ...SONNET_SETTINGS };
    const haikuDraftId = createDraft(mutableHaikuSettings);
    const sonnetDraftId = createDraft(mutableSonnetSettings);

    setDraftSettings(sonnetDraftId, mutableSonnetSettings);
    mutableHaikuSettings.model = "mutated-haiku";
    mutableSonnetSettings.model = "mutated-sonnet";

    const settingsByDraftId = new Map(
      useLandingDraftStore
        .getState()
        .drafts.map((draft) => [draft.id, draft.settings]),
    );
    expect(settingsByDraftId.get(haikuDraftId)).toEqual(HAIKU_SETTINGS);
    expect(settingsByDraftId.get(sonnetDraftId)).toEqual(SONNET_SETTINGS);
  });

  it("setDraftSettings takes a change to only the profile and bumps generation", () => {
    const { createDraft, setDraftSettings } = useLandingDraftStore.getState();
    const id = createDraft(HAIKU_SETTINGS);
    const before = useLandingDraftStore.getState().drafts[0];

    setDraftSettings(id, { ...HAIKU_SETTINGS, profileId: "profile-a" });

    const after = useLandingDraftStore.getState().drafts[0];
    expect(after.settings).toEqual({
      ...HAIKU_SETTINGS,
      profileId: "profile-a",
    });
    expect(after.generation).toBe(before.generation + 1);
  });

  it("setDraftSettings is a no-op when every field matches, the profile included", () => {
    const { createDraft, setDraftSettings } = useLandingDraftStore.getState();
    const settings = { ...HAIKU_SETTINGS, profileId: "profile-a" };
    const id = createDraft(settings);
    const snapshot = useLandingDraftStore.getState().drafts;

    setDraftSettings(id, { ...settings });

    expect(useLandingDraftStore.getState().drafts).toBe(snapshot);
  });

  describe("a draft minted before its host resolved", () => {
    const HOST_B = "host-b";
    const MANAGED_SETTINGS: ChatRunSettings = {
      ...HAIKU_SETTINGS,
      ultracode: true,
      profileId: "profile-a",
    };
    const TYPED: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "typed" }] },
      ],
    };
    const HOLDS_SOMETHING: ReadonlyArray<{
      readonly label: string;
      readonly edit: (id: string) => void;
    }> = [
      {
        label: "content",
        edit: (id) =>
          useLandingDraftStore.getState().setDraftContent(id, TYPED, null),
      },
      {
        label: "settings",
        edit: (id) =>
          useLandingDraftStore.getState().setDraftSettings(id, HAIKU_SETTINGS),
      },
    ];

    function row(id: string): LandingDraftTab {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === id);
      if (draft === undefined) throw new Error(`no draft ${id}`);
      return draft;
    }

    function remember(
      settings: ChatRunSettings | null,
      folders: ReadonlyArray<WorkspaceFolderInfo>,
    ): void {
      if (settings !== null) {
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST_B, settings, 1);
      }
      useWorkspaceFoldersStore.getState().addResolvedFolders(
        HOST_B,
        folders.map((folder) => ({ ...folder, hostId: HOST_B })),
      );
    }

    beforeEach(() => {
      useComposerRunSettingsStore.getState().resetForTests();
    });

    afterEach(() => {
      useComposerRunSettingsStore.getState().resetForTests();
      setDraftLocalEditListener(null);
    });

    it.each(HOLDS_SOMETHING)(
      "takes only the host's folders once it holds $label",
      ({ edit }) => {
        const id = useLandingDraftStore.getState().createDraft(null);
        edit(id);
        remember(MANAGED_SETTINGS, [WORKSPACE_B]);
        const before = row(id);

        expect(
          useLandingDraftStore.getState().seedUnseededDraft(id, HOST_B),
        ).toBe(true);

        const after = row(id);
        expect(after.content).toBe(before.content);
        expect(after.settings).toBe(before.settings);
        expect(after.workspace.folders).toEqual([WORKSPACE_B.path]);
        expect(after.workspaceSeedPending).toBe(false);
      },
    );

    it("is not seeded once a folder is picked", () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .addDraftResolvedFolders(id, [WORKSPACE_A]);
      remember(MANAGED_SETTINGS, [WORKSPACE_B]);
      const before = useLandingDraftStore.getState().drafts;

      expect(
        useLandingDraftStore.getState().seedUnseededDraft(id, HOST_B),
      ).toBe(false);
      expect(useLandingDraftStore.getState().drafts).toBe(before);
    });

    it("is not reseeded once a picked folder is removed", () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      const { addDraftResolvedFolders, removeDraftFolder } =
        useLandingDraftStore.getState();
      addDraftResolvedFolders(id, [WORKSPACE_A]);
      removeDraftFolder(id, WORKSPACE_A.path);
      expect(row(id).workspace.folders).toEqual([]);
      remember(null, [WORKSPACE_B]);
      const before = useLandingDraftStore.getState().drafts;

      expect(
        useLandingDraftStore.getState().seedUnseededDraft(id, HOST_B),
      ).toBe(false);
      expect(useLandingDraftStore.getState().drafts).toBe(before);
    });

    it("takes the host's settings and folders in one edit, and asks to publish", () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      const edits: string[] = [];
      setDraftLocalEditListener((draftId) => {
        edits.push(draftId);
      });
      remember(MANAGED_SETTINGS, [WORKSPACE_A]);
      const before = row(id);

      expect(
        useLandingDraftStore.getState().seedUnseededDraft(id, HOST_B),
      ).toBe(true);

      const after = row(id);
      expect(after.settings).toEqual({
        ...MANAGED_SETTINGS,
        ultracode: false,
      });
      expect(after.workspace.folders).toEqual([WORKSPACE_A.path]);
      expect(after.workspace.primaryPath).toBe(WORKSPACE_A.path);
      expect(after.generation).toBe(before.generation + 1);
      expect(edits).toEqual([id]);
    });

    it("takes a settings record alone, with no folders to move", () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      remember(MANAGED_SETTINGS, []);
      const before = row(id);

      expect(
        useLandingDraftStore.getState().seedUnseededDraft(id, HOST_B),
      ).toBe(true);

      const after = row(id);
      expect(after.settings?.profileId).toBe("profile-a");
      expect(after.workspace).toBe(before.workspace);
      expect(after.generation).toBe(before.generation + 1);
    });

    it("takes folders alone, with no settings record", () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      remember(null, [WORKSPACE_A]);
      const before = row(id);

      expect(
        useLandingDraftStore.getState().seedUnseededDraft(id, HOST_B),
      ).toBe(true);

      const after = row(id);
      expect(after.settings).toBeNull();
      expect(after.workspace.folders).toEqual([WORKSPACE_A.path]);
      expect(after.generation).toBe(before.generation + 1);
    });

    it("is seeded once: a second call finds nothing to do", () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      remember(MANAGED_SETTINGS, [WORKSPACE_A]);
      const { seedUnseededDraft } = useLandingDraftStore.getState();
      seedUnseededDraft(id, HOST_B);
      const before = useLandingDraftStore.getState().drafts;

      expect(seedUnseededDraft(id, HOST_B)).toBe(false);
      expect(useLandingDraftStore.getState().drafts).toBe(before);
    });

    it("writes and publishes nothing for a host that remembers nothing, and can still be seeded", () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      const edits: string[] = [];
      setDraftLocalEditListener((draftId) => {
        edits.push(draftId);
      });
      const before = useLandingDraftStore.getState().drafts;

      expect(
        useLandingDraftStore.getState().seedUnseededDraft(id, HOST_B),
      ).toBe(false);

      expect(useLandingDraftStore.getState().drafts).toBe(before);
      expect(edits).toEqual([]);

      remember(MANAGED_SETTINGS, []);
      expect(
        useLandingDraftStore.getState().seedUnseededDraft(id, HOST_B),
      ).toBe(true);
    });

    it("does nothing with no host resolved, or for a draft that is gone", () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      remember(MANAGED_SETTINGS, [WORKSPACE_A]);
      const { seedUnseededDraft } = useLandingDraftStore.getState();
      const before = useLandingDraftStore.getState().drafts;

      expect(seedUnseededDraft(id, null)).toBe(false);
      expect(seedUnseededDraft("missing", HOST_B)).toBe(false);
      expect(useLandingDraftStore.getState().drafts).toBe(before);
    });
  });

  it("keeps workspace snapshots independent per draft", () => {
    useWorkspaceFoldersStore.setState({
      byHost: {
        [HOST_A]: {
          folders: [WORKSPACE_A.path],
          folderInfoByPath: { [WORKSPACE_A.path]: WORKSPACE_A },
          primaryPath: WORKSPACE_A.path,
        },
      },
    });
    const draftA = useLandingDraftStore.getState().createDraft(null);

    useWorkspaceFoldersStore.setState({
      byHost: {
        [HOST_A]: {
          folders: [WORKSPACE_B.path],
          folderInfoByPath: { [WORKSPACE_B.path]: WORKSPACE_B },
          primaryPath: WORKSPACE_B.path,
        },
      },
    });
    const draftB = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .addDraftResolvedFolders(draftB, [WORKSPACE_C]);

    const workspaceByDraftId = new Map(
      useLandingDraftStore
        .getState()
        .drafts.map((draft) => [draft.id, draft.workspace]),
    );
    expect(workspaceByDraftId.get(draftA)?.folders).toEqual([WORKSPACE_A.path]);
    expect(workspaceByDraftId.get(draftB)?.folders).toEqual([
      WORKSPACE_B.path,
      WORKSPACE_C.path,
    ]);
  });

  it("reads the host a projected draft was opened for", () => {
    applyLandingDraftDesktopProjection(
      emptyWindowSnapshot({
        landingDrafts: [
          {
            id: "draft-a",
            content: desktopTextContent(""),
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: null,
            namedHostId: "host-a",
          },
          {
            id: "draft-b",
            content: desktopTextContent(""),
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: null,
          },
        ],
        activeLandingDraftId: "draft-a",
      }),
    );
    expect(
      useLandingDraftStore.getState().drafts.map((draft) => draft.namedHostId),
    ).toEqual(["host-a", null]);
  });

  it("drops invalid projected draft workspace data", () => {
    const snapshot = emptyWindowSnapshot({
      landingDrafts: [
        {
          id: "draft-a",
          content: desktopTextContent(""),
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: {
            folders: [WORKSPACE_A.path, WORKSPACE_B.path],
            folderInfoByPath: {
              [WORKSPACE_A.path]: WORKSPACE_A,
              [WORKSPACE_B.path]: {
                ...WORKSPACE_B,
                path: "/tmp/mismatched-workspace",
              },
            },
            worktreeMode: "local",
            capturedWorktreeIntent: {
              entries: [worktreeIntentEntry(WORKSPACE_A.path)],
            },
            folderModes: {
              [WORKSPACE_A.path]: "worktree",
              [WORKSPACE_B.path]: "worktree",
            },
          },
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    applyLandingDraftDesktopProjection(snapshot);

    expect(useLandingDraftStore.getState().drafts[0].workspace).toEqual({
      folders: [WORKSPACE_A.path],
      folderInfoByPath: { [WORKSPACE_A.path]: WORKSPACE_A },
      primaryPath: WORKSPACE_A.path,
    });
  });

  it("caps draft-added workspace folders to the newest 50 entries, never evicting primary", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const folders = Array.from({ length: 55 }, (_, index) =>
      numberedWorkspace(index),
    );

    useLandingDraftStore.getState().addDraftResolvedFolders(draftId, folders);

    const workspace = useLandingDraftStore.getState().drafts[0].workspace;
    expect(workspace.folders).toHaveLength(50);
    // Primary resolves to the first folder (nothing was explicitly marked
    // primary yet) and the cap trim must preserve it even though it is the
    // OLDEST entry - the eviction trims the oldest SECONDARIES instead.
    expect(workspace.primaryPath).toBe("/tmp/workspace-0");
    expect(workspace.folders[0]).toBe("/tmp/workspace-0");
    expect(workspace.folders.at(-1)).toBe("/tmp/workspace-54");
    expect(workspace.folderInfoByPath["/tmp/workspace-0"]).toEqual(
      numberedWorkspace(0),
    );
    expect(workspace.folderInfoByPath["/tmp/workspace-5"]).toBeUndefined();
    expect(workspace.folderInfoByPath["/tmp/workspace-54"]).toEqual(
      numberedWorkspace(54),
    );
  });

  it("50->51 cap transition never silently moves an EXPLICIT primary that isn't the oldest folder", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const folders = Array.from({ length: 50 }, (_, index) =>
      numberedWorkspace(index),
    );
    useLandingDraftStore.getState().addDraftResolvedFolders(draftId, folders);
    // Mark a folder that is NOT the oldest (and would otherwise be the first
    // trimmed) as primary.
    useLandingDraftStore
      .getState()
      .setDraftWorkspacePrimary(draftId, "/tmp/workspace-2");

    useLandingDraftStore
      .getState()
      .addDraftResolvedFolders(draftId, [numberedWorkspace(50)]);

    const workspace = useLandingDraftStore.getState().drafts[0].workspace;
    expect(workspace.folders).toHaveLength(50);
    expect(workspace.primaryPath).toBe("/tmp/workspace-2");
    expect(workspace.folders).toContain("/tmp/workspace-2");
    expect(workspace.folders).toContain("/tmp/workspace-50");
    // The oldest secondary (not the explicit primary) is evicted instead.
    expect(workspace.folders).not.toContain("/tmp/workspace-0");
  });

  it("setDraftWorkspacePrimary scopes primary to the draft, leaving the global workspace store untouched", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .addDraftResolvedFolders(draftId, [WORKSPACE_A, WORKSPACE_B]);

    useLandingDraftStore
      .getState()
      .setDraftWorkspacePrimary(draftId, WORKSPACE_B.path);

    const draftWorkspace = useLandingDraftStore.getState().drafts[0].workspace;
    expect(draftWorkspace.primaryPath).toBe(WORKSPACE_B.path);
    // The global store was never touched by a draft-scoped mutation - it
    // has no folders at all in this test, so its primary stays null.
    expect(
      selectWorkspaceFoldersBucket(useWorkspaceFoldersStore.getState(), HOST_A)
        .primaryPath,
    ).toBeNull();
  });

  it("a folder outside the draft's workspace is not settable as primary (no-op)", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .addDraftResolvedFolders(draftId, [WORKSPACE_A]);

    useLandingDraftStore
      .getState()
      .setDraftWorkspacePrimary(draftId, "/not-in-this-draft");

    expect(
      useLandingDraftStore.getState().drafts[0].workspace.primaryPath,
    ).toBe(WORKSPACE_A.path);
  });

  it("closeDraft retains a non-empty draft as closed and picks another as active", () => {
    const { createDraft, setDraftContent, closeDraft } =
      useLandingDraftStore.getState();
    const a = createDraft(null);
    setDraftContent(a, textContent("wip"), null);
    const b = createDraft(null);

    closeDraft(a);
    const state = useLandingDraftStore.getState();
    expect(state.drafts).toHaveLength(2);
    expect(state.drafts.find((draft) => draft.id === a)?.closed).toBe(true);
    expect(state.drafts.find((draft) => draft.id === b)?.closed).toBe(false);
    expect(state.activeDraftId).toBe(b);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
  });

  it("closeDraft deletes an empty draft and sets activeDraftId to null when last", () => {
    const { createDraft, closeDraft } = useLandingDraftStore.getState();
    const id = createDraft(null);
    closeDraft(id);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
  });

  it("closeDraft is a no-op when id not found", () => {
    const before = useLandingDraftStore.getState();
    useLandingDraftStore.getState().closeDraft("nonexistent");
    expect(useLandingDraftStore.getState()).toBe(before);
  });

  it("closeDraft of a non-empty adopted draft does not host-delete", () => {
    const deleted: string[] = [];
    const edited: string[] = [];
    setDraftLocalDeleteListener((id) => {
      deleted.push(id);
    });
    setDraftLocalEditListener((id) => {
      edited.push(id);
    });
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === id
          ? { ...draft, adoption: { state: "adopted", hostId: HOST_A } }
          : draft,
      ),
    }));
    useLandingDraftStore
      .getState()
      .setDraftContent(id, textContent("keep me"), null);
    edited.length = 0;
    useLandingDraftStore.getState().closeDraft(id);
    expect(deleted).toEqual([]);
    expect(edited).toEqual([id]);
    expect(useLandingDraftStore.getState().drafts[0]?.closed).toBe(true);
  });

  it("deleteDraft removes a retained draft from the local store", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .setDraftContent(id, textContent("keep me"), null);
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === id
          ? {
              ...draft,
              closed: true,
              adoption: { state: "adopted", hostId: HOST_A },
            }
          : draft,
      ),
    }));
    useLandingDraftStore.getState().deleteDraft(id);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("openDraft clears closed and makes the draft active", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .setDraftContent(id, textContent("keep me"), null);
    useLandingDraftStore.getState().closeDraft(id);
    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
    useLandingDraftStore.getState().openDraft(id);
    expect(useLandingDraftStore.getState().drafts[0].closed).toBe(false);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(id);
  });

  it("openDraft after submit→close-before-settle clears runtime closed so the draft is not deleted", () => {
    const placement: DraftSubmissionPlacement = {
      refKey: "draft:test",
      activeItemId: "tab:draft:test",
      focusedRefKey: "draft:test",
      layoutRevision: "test-layout",
    };
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .setDraftContent(id, textContent("send me"), null);
    const runtime = draftRuntimeRegistry.attach(id);
    if (runtime === null) throw new Error("expected keyed draft runtime");
    runtime.setSnapshot(textContent("send me"), null);
    const attempt = runtime.startSubmission(placement, null);
    if (attempt === null) throw new Error("expected submission attempt");
    expect(runtime.markCreateStarted(attempt)).toBe(true);

    useLandingDraftStore.getState().closeDraft(id);
    expect(useLandingDraftStore.getState().drafts[0]?.closed).toBe(true);
    expect(draftRuntimeRegistry.settlement(attempt)).toEqual({
      kind: "closed",
    });

    useLandingDraftStore.getState().openDraft(id);
    expect(useLandingDraftStore.getState().drafts[0]?.closed).toBe(false);
    expect(draftRuntimeRegistry.settlement(attempt)).toEqual({
      kind: "current",
    });
    draftRuntimeRegistry.complete(attempt);
    expect(runtime.startSubmission(placement, null)).not.toBeNull();
  });

  it("tabSourceRefs omit closed drafts so they stay out of the strip", () => {
    const { createDraft, setDraftContent, closeDraft } =
      useLandingDraftStore.getState();
    const hidden = createDraft(null);
    setDraftContent(hidden, textContent("hidden"), null);
    closeDraft(hidden);
    const kept = createDraft(null);
    setDraftContent(kept, textContent("open"), null);
    const draftRefs = tabSourceRefs().filter((ref) => ref.kind === "draft");
    expect(draftRefs.map((ref) => ref.id)).toEqual([kept]);
  });

  it("rehydrates a closed draft without restoring it as active or a strip source", async () => {
    setLandingDraftDesktopProjectionBridge(null);
    window.localStorage.setItem(
      LANDING_DRAFT_PERSIST_KEY,
      JSON.stringify({
        state: {
          drafts: [
            {
              id: "closed-draft",
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "wip" }],
                  },
                ],
              },
              selection: null,
              lastTouchedAt: 1,
              settings: null,
              composerMode: "chat",
              closed: true,
            },
          ],
          activeDraftId: "closed-draft",
        },
        version: 1,
      }),
    );
    await useLandingDraftStore.persist.rehydrate();
    expect(useLandingDraftStore.getState().drafts[0].id).toBe("closed-draft");
    expect(useLandingDraftStore.getState().drafts[0].closed).toBe(true);
    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
    expect(tabSourceRefs().some((ref) => ref.id === "closed-draft")).toBe(
      false,
    );
  });

  it("setActiveDraft switches the active draft", () => {
    setMobileApp(true);
    const { createDraft, setActiveDraft } = useLandingDraftStore.getState();
    const a = createDraft(null);
    const b = createDraft(null);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(b);

    // `a` was flagged closed on this device by opening `b`, so it cannot be
    // put in front.
    setActiveDraft(a);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(b);

    useLandingDraftStore.getState().clearActiveDraft();
    setActiveDraft(b);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(b);
  });

  it("clearActiveDraft clears the active marker without removing drafts", () => {
    const { createDraft, clearActiveDraft } = useLandingDraftStore.getState();
    const draftId = createDraft(null);

    clearActiveDraft();

    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
    expect(
      useLandingDraftStore.getState().drafts.map((draft) => draft.id),
    ).toEqual([draftId]);
  });

  it("keeps drafts owned by the landing store while epic tabs stay in canvas store", () => {
    const { createDraft } = useLandingDraftStore.getState();
    const epicTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-a", "Epic A");
    const a = createDraft(null);
    const b = createDraft(null);

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([epicTabId]);
    expect(useLandingDraftStore.getState().drafts.map((tab) => tab.id)).toEqual(
      [a, b],
    );
    expect(useLandingDraftStore.getState().activeDraftId).toBe(b);
  });

  it("collapses duplicate draft ids when opening a new draft", () => {
    useLandingDraftStore.setState({
      drafts: [
        {
          id: "draft-old",
          content: EMPTY_LANDING_DRAFT_CONTENT,
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          ...freshLandingMirrorState(),
        },
        {
          id: "draft-old",
          content: EMPTY_LANDING_DRAFT_CONTENT,
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          ...freshLandingMirrorState(),
        },
      ],
      activeDraftId: "draft-old",
    });

    const next = useLandingDraftStore.getState().createDraft(null);

    expect(
      useLandingDraftStore.getState().drafts.map((draft) => draft.id),
    ).toEqual(["draft-old", next]);
  });

  it("materializes header tabs from typed strip refs and source stores", () => {
    const epicCanvas = createEmptyCanvas();
    useEpicCanvasStore.setState({
      tabsById: {
        "tab-a": {
          tabId: "tab-a",
          epicId: "epic-a",
          name: "Epic A",
        },
        "tab-b": {
          tabId: "tab-b",
          epicId: "epic-b",
          name: "Epic B",
        },
      },
      canvasByTabId: {
        "tab-a": epicCanvas,
        "tab-b": epicCanvas,
      },
      openTabOrder: ["tab-a", "tab-b"],
      activeTabId: "tab-a",
      mostRecentTabIdByEpicId: { "epic-a": "tab-a" },
    });
    useLandingDraftStore.setState({
      drafts: [
        {
          id: "draft-a",
          content: EMPTY_LANDING_DRAFT_CONTENT,
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          ...freshLandingMirrorState(),
        },
      ],
      activeDraftId: "draft-a",
    });
    useTabsStore.setState({
      stripOrder: [
        { kind: "epic", id: "tab-a" },
        { kind: "draft", id: "draft-a" },
        { kind: "epic", id: "tab-b" },
      ],
    });

    expect(getHeaderTabs().map((tab) => tab.id)).toEqual([
      "tab-a",
      "draft-a",
      "tab-b",
    ]);
  });

  it("keeps a blank-named epic tab but rejects structurally-malformed ones while applying a window projection", () => {
    // A blank `name` is now legitimate: epics/agents are created untitled and
    // the display layer derives the shown title. Identity is `id` + `epicId`,
    // so a blank-named tab with both present is a real untitled tab and must
    // survive the projection round-trip. Only entries missing `id`/`epicId` are
    // structurally malformed and dropped.
    const snapshot = emptyWindowSnapshot({
      epicTabs: [
        { id: "untitled-tab", epicId: "epic-untitled", name: "" },
        { id: "malformed-tab", epicId: "", name: "" },
      ],
      landingDrafts: [
        {
          id: "draft-a",
          content: desktopTextContent(""),
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    applyEpicCanvasDesktopProjection(snapshot);
    applyLandingDraftDesktopProjection(snapshot);

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
      "untitled-tab",
    ]);
    expect(useEpicCanvasStore.getState().tabsById["untitled-tab"]?.name).toBe(
      "",
    );
    expectLandingDraftsMatch([
      {
        id: "draft-a",
        content: textContent(""),
        selection: null,
        settings: null,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        ...freshLandingMirrorState(),
      },
    ]);
  });

  it("deduplicates repeated header tabs while applying a window projection", () => {
    const snapshot = emptyWindowSnapshot({
      epicTabs: [
        { id: "tab-a", epicId: "epic-a", name: "Epic A" },
        { id: "tab-a", epicId: "epic-a", name: "Epic A" },
      ],
      activeTabId: "tab-a",
      landingDrafts: [
        {
          id: "draft-a",
          content: desktopTextContent(""),
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: null,
        },
        {
          id: "draft-a",
          content: desktopTextContent(""),
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    applyEpicCanvasDesktopProjection(snapshot);
    applyLandingDraftDesktopProjection(snapshot);

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-a"]);
    expectLandingDraftsMatch([
      {
        id: "draft-a",
        content: textContent(""),
        selection: null,
        settings: null,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        ...freshLandingMirrorState(),
      },
    ]);
  });

  it("keeps the initial landing-draft projection clean for a new window", () => {
    const { createDraft, setDraftContent } = useLandingDraftStore.getState();
    const id = createDraft(null);
    setDraftContent(id, textContent("do not inherit me"), null);

    const initial = useLandingDraftStore.getInitialState();
    expect(initial.drafts).toEqual([]);
    expect(initial.activeDraftId).toBeNull();

    useLandingDraftStore.setState(initial);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
  });

  it("can replace current landing drafts with an explicit window projection", () => {
    applyLandingDraftDesktopProjection(
      emptyWindowSnapshot({
        landingDrafts: [
          {
            id: "draft-window-a",
            content: desktopTextContent("Window A prompt"),
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: null,
          },
          {
            id: "draft-window-b",
            content: desktopTextContent("Window B prompt"),
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: null,
          },
        ],
        activeLandingDraftId: "draft-window-b",
      }),
    );
    expectLandingDraftsMatch([
      {
        id: "draft-window-a",
        content: textContent("Window A prompt"),
        selection: null,
        settings: null,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        ...freshLandingMirrorState(),
        localContentEditId: undefined,
        localContentGeneration: undefined,
      },
      {
        id: "draft-window-b",
        content: textContent("Window B prompt"),
        selection: null,
        settings: null,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        ...freshLandingMirrorState(),
        localContentEditId: undefined,
        localContentGeneration: undefined,
      },
    ]);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(
      "draft-window-b",
    );
  });

  it("round-trips rich content (including a hash-only image) through the desktop projection", async () => {
    // T6: outbound projection -> inbound parse must preserve the full editor
    // JSON by value. A hash-only image node and the selection survive intact;
    // nothing is downgraded to plain text.
    const imageContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "img-1",
                hash: "deadbeef",
                fileName: "shot.png",
                mimeType: "image/png",
                size: 2048,
              },
            },
          ],
        },
      ],
    };

    const main = projectToMainWindow();
    try {
      const id = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .setDraftContent(id, imageContent, { from: 2, to: 5 });

      const saved = await main.saved();
      expect(saved.landingDrafts).toHaveLength(1);
      // content out === content in (hash-only image survives the walk).
      expect(saved.landingDrafts[0]?.content).toEqual(imageContent);
      expect(saved.landingDrafts[0]?.selection).toEqual({ from: 2, to: 5 });

      // A reopened window reads main's copy and restores it.
      resetStore();
      applyLandingDraftDesktopProjection(saved);
    } finally {
      setLandingDraftDesktopProjectionBridge(null);
    }

    const restored = useLandingDraftStore.getState().drafts;
    expect(restored).toHaveLength(1);
    expect(restored[0].content).toEqual(imageContent);
    expect(restored[0].selection).toEqual({ from: 2, to: 5 });
  });

  it("projects raw Terminal and the provenance bit, and a bit-only inbound change lands", async () => {
    const main = projectToMainWindow();

    const followsId = useLandingDraftStore
      .getState()
      .createDraftWithId(RAW_TERMINAL_FOLLOWS_DRAFT_ID, HAIKU_SETTINGS);
    useLandingDraftStore
      .getState()
      .setDraftAccountFollowsDefault(followsId, true);
    const chosenId = useLandingDraftStore
      .getState()
      .createDraftWithId(RAW_TERMINAL_CHOSEN_DRAFT_ID, HAIKU_SETTINGS);

    const stored = useLandingDraftStore.getState().drafts;
    const followsTouchedAt = stored.find(
      (draft) => draft.id === followsId,
    )?.lastTouchedAt;
    const chosenTouchedAt = stored.find(
      (draft) => draft.id === chosenId,
    )?.lastTouchedAt;
    if (followsTouchedAt === undefined || chosenTouchedAt === undefined) {
      throw new Error("the desktop projection omitted a draft");
    }
    const saved = await main.saved();
    const outbound = saved.landingDrafts;
    // Main keeps no run settings in a window row: the pick is the account's
    // (`landingRunSettingsByDraftId`), and the folder seed stays pending until
    // a folder arrives.
    expect(outbound).toEqual(
      rawTerminalLandingProjection({ followsTouchedAt, chosenTouchedAt }).map(
        ({ composerMode: _mode, ...row }) => ({
          ...row,
          settings: null,
          workspaceSeedPending: true,
        }),
      ),
    );

    const activeLandingDraftId = saved.activeLandingDraftId;
    applyLandingDraftDesktopProjection(
      emptyWindowSnapshot({
        landingDrafts: outbound,
        activeLandingDraftId,
      }),
    );
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === followsId)?.accountFollowsDefault,
    ).toBe(true);

    const echoed = useLandingDraftStore.getState().drafts;
    applyLandingDraftDesktopProjection(
      emptyWindowSnapshot({
        landingDrafts: outbound,
        activeLandingDraftId,
      }),
    );
    expect(useLandingDraftStore.getState().drafts).toBe(echoed);

    const withoutBit = outbound.map((draft) => {
      if (draft.id !== followsId) return draft;
      const { accountFollowsDefault: _bit, ...rest } = draft;
      return rest;
    });
    applyLandingDraftDesktopProjection(
      emptyWindowSnapshot({
        landingDrafts: withoutBit,
        activeLandingDraftId,
      }),
    );
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === followsId)?.accountFollowsDefault,
    ).toBe(false);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === chosenId)?.accountFollowsDefault,
    ).toBe(false);

    applyLandingDraftDesktopProjection(
      emptyWindowSnapshot({
        landingDrafts: outbound,
        activeLandingDraftId,
      }),
    );
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === followsId)?.accountFollowsDefault,
    ).toBe(true);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === chosenId)?.accountFollowsDefault,
    ).toBe(false);

    setLandingDraftDesktopProjectionBridge(null);
  });

  it("publishes a landing draft without accountFollowsDefault", () => {
    const id = useLandingDraftStore.getState().createDraft(HAIKU_SETTINGS);
    useLandingDraftStore.getState().setDraftAccountFollowsDefault(id, true);
    useLandingDraftStore
      .getState()
      .setDraftContent(id, textContent("hello"), null);
    adoptLandingDraft(id, HOST_A);

    const row = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === id);
    if (row === undefined) throw new Error("the landing draft is gone");
    expect(row.accountFollowsDefault).toBe(true);

    const entry = collectDraftMirrorDirtyWrites(HOST_A).find(
      (candidate) => candidate.write.draftId === id,
    );
    if (entry === undefined) throw new Error("expected a landing host write");
    if (entry.write.kind !== "landing") {
      throw new Error("expected a landing host write");
    }
    expect(carriesAccountFollowsDefault(entry.write)).toBe(false);
  });

  it("drops an inbound draft whose doc `content` is not an array (malformed)", () => {
    // A corrupted snapshot: doc-typed but `content` is not an array. The inbound
    // guard must reject it, not let `draftTabName` walk a non-array and throw at
    // tab-strip render.
    const snapshot = emptyWindowSnapshot({
      epicTabs: [],
      activeTabId: null,
      landingDrafts: [
        {
          id: "bad",
          content: { type: "doc", content: "not-an-array" },
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "bad",
    });

    applyLandingDraftDesktopProjection(snapshot);

    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
  });

  it("projects epic tabs and landing drafts into their separate source stores", () => {
    const snapshot = emptyWindowSnapshot({
      epicTabs: [
        { id: "tab-a", epicId: "epic-a", name: "Epic A" },
        { id: "tab-b", epicId: "epic-b", name: "Epic B" },
      ],
      activeTabId: "tab-a",
      landingDrafts: [
        {
          id: "draft-a",
          content: desktopTextContent("Draft A"),
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    applyEpicCanvasDesktopProjection(snapshot);
    applyLandingDraftDesktopProjection(snapshot);

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
      "tab-a",
      "tab-b",
    ]);
    expectLandingDraftsMatch([
      {
        id: "draft-a",
        content: textContent("Draft A"),
        selection: null,
        settings: null,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        ...freshLandingMirrorState(),
      },
    ]);
  });

  it("persists drafts to localStorage under the versioned key", async () => {
    const { createDraft, setDraftContent } = useLandingDraftStore.getState();
    const id = createDraft(null);
    setDraftContent(id, textContent("survives reload"), null);

    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const raw = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw ?? "{}") as {
      state?: {
        drafts?: Array<{
          id: string;
          content: JsonContent;
          settings: unknown;
        }>;
      };
    };
    expect(parsed.state?.drafts?.[0]?.content).toEqual(
      textContent("survives reload"),
    );
    expect(parsed.state?.drafts?.[0]?.settings).toBeNull();
  });

  // Mechanism A: the strip lives at the two SERIALIZATION seams — the
  // localStorage `partialize` and the desktop projection — NOT in
  // `setDraftContent`. The in-memory draft is canonical and keeps a paste's
  // still-pending b64 node so a keyed remount / in-session navigate-back can
  // re-ingest it; only the serialized forms are guaranteed base64-free.
  describe("base64 image nodes strip only at the serialization seams", () => {
    const mixedPendingContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "A" },
            {
              type: "imageAttachment",
              attrs: {
                id: "pending-b64",
                fileName: "pending.png",
                b64content: "YWJj",
                mimeType: "image/png",
                size: 3,
              },
            },
            { type: "text", text: "B" },
            {
              type: "imageAttachment",
              attrs: {
                id: "stored-hash",
                fileName: "stored.png",
                hash: "a".repeat(64),
                mimeType: "image/png",
                size: 10,
              },
            },
          ],
        },
      ],
    };
    const strippedContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "A" },
            { type: "text", text: "B" },
            {
              type: "imageAttachment",
              attrs: {
                id: "stored-hash",
                fileName: "stored.png",
                hash: "a".repeat(64),
                mimeType: "image/png",
                size: 10,
              },
            },
          ],
        },
      ],
    };

    it("setDraftContent keeps the pending b64 node in the canonical in-memory draft", () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .setDraftContent(id, mixedPendingContent, null);
      // Verbatim — this is the content the keyed remount reads back and the
      // mount-time re-entry re-ingests.
      expect(
        useLandingDraftStore.getState().drafts.find((d) => d.id === id)
          ?.content,
      ).toEqual(mixedPendingContent);
    });

    it("the desktop projection strips the pending b64 node (keeping text + hash)", async () => {
      const main = projectToMainWindow();
      try {
        const id = useLandingDraftStore.getState().createDraft(null);
        useLandingDraftStore
          .getState()
          .setDraftContent(id, mixedPendingContent, null);
        const outbound = (await main.saved()).landingDrafts;
        expect(outbound).toHaveLength(1);
        expect(outbound[0]?.content).toEqual(strippedContent);
      } finally {
        setLandingDraftDesktopProjectionBridge(null);
      }
    });

    it("the localStorage partialize strips the pending b64 node (keeping text + hash)", async () => {
      const id = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .setDraftContent(id, mixedPendingContent, null);

      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      const raw = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
      expect(raw).not.toBeNull();
      const parsed = JSON.parse(raw ?? "{}") as {
        state?: { drafts?: Array<{ id: string; content: JsonContent }> };
      };
      expect(parsed.state?.drafts?.[0]?.content).toEqual(strippedContent);
    });

    it("drops an attachmentGroup left empty after stripping its only b64 child from the serialized form", async () => {
      const onlyPending: JsonContent = {
        type: "doc",
        content: [
          {
            type: "attachmentGroup",
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "only-pending",
                  fileName: "x.png",
                  b64content: "eA==",
                  mimeType: "image/png",
                  size: 1,
                },
              },
            ],
          },
        ],
      };
      const main = projectToMainWindow();
      try {
        const id = useLandingDraftStore.getState().createDraft(null);
        useLandingDraftStore.getState().setDraftContent(id, onlyPending, null);
        // In-memory keeps the pending group verbatim...
        expect(
          useLandingDraftStore.getState().drafts.find((d) => d.id === id)
            ?.content,
        ).toEqual(onlyPending);
        // ...but the projected form drops the now-empty attachmentGroup, and
        // lands on the EMPTY DOCUMENT rather than on a doc with no children.
        //
        // This pin used to read `content: []`, describing what the walker
        // happened to produce ("strip returns the doc node, not null, once its
        // children are gone"). That shape is not a valid document:
        // `@tiptap/extension-document` declares `content: "block+"`, so a doc
        // with zero children throws while ProseMirror builds it - and this
        // fixture is exactly the draft that produced one, which is how the
        // reachability stopped being hypothetical. A draft that restores this
        // projection would have taken the composer down with it instead of
        // coming up empty.
        expect((await main.saved()).landingDrafts[0]?.content).toEqual({
          type: "doc",
          content: [{ type: "paragraph" }],
        });
      } finally {
        setLandingDraftDesktopProjectionBridge(null);
      }
    });
  });

  describe("draft-move image adoption", () => {
    it("adopts for a draft whenever it FIRST appears, not only on the first projection, and once per draft", () => {
      // The regression this pins: adoption gated on "is this the first
      // projection". Subscription order vs the seeded snapshot is an ordering
      // fact, not an invariant - an empty snapshot arriving first must not
      // permanently skip a moved draft that lands on the next one.
      const adopt = vi
        .spyOn(landingImageMove, "adoptDraftImageHandoff")
        .mockImplementation(() => Promise.resolve());
      const snapshot = emptyWindowSnapshot({
        landingDrafts: [
          {
            id: "draft-adopt-late",
            content: desktopTextContent("moved here"),
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: null,
          },
        ],
        activeLandingDraftId: "draft-adopt-late",
      });

      applyLandingDraftDesktopProjection(emptyWindowSnapshot({}));
      expect(adopt).not.toHaveBeenCalled();

      applyLandingDraftDesktopProjection(snapshot);
      expect(adopt).toHaveBeenCalledWith("draft-adopt-late", []);

      applyLandingDraftDesktopProjection(snapshot);
      expect(adopt).toHaveBeenCalledTimes(1);
    });

    it("retries a draft whose adoption FAILED - a transient IndexedDB error must not skip it for the session", async () => {
      const adopt = vi
        .spyOn(landingImageMove, "adoptDraftImageHandoff")
        .mockImplementationOnce(() => Promise.reject(new Error("idb closing")))
        .mockImplementation(() => Promise.resolve());
      // `spyOn` hands back the spy the sibling test above already installed,
      // call history included - this suite restores no mocks between tests.
      adopt.mockClear();
      const snapshot = emptyWindowSnapshot({
        landingDrafts: [
          {
            id: "draft-adopt-retry",
            content: desktopTextContent("moved here"),
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: null,
          },
        ],
        activeLandingDraftId: "draft-adopt-retry",
      });

      applyLandingDraftDesktopProjection(snapshot);
      expect(adopt).toHaveBeenCalledTimes(1);
      // Let the rejection reach the handler that releases the attempted-set.
      await Promise.resolve();
      await Promise.resolve();

      applyLandingDraftDesktopProjection(snapshot);
      expect(adopt).toHaveBeenCalledTimes(2);

      // The retry succeeded, so the draft is settled and probed no further.
      await Promise.resolve();
      applyLandingDraftDesktopProjection(snapshot);
      expect(adopt).toHaveBeenCalledTimes(2);
    });
  });

  describe("[B1] empty-inbound clobber guard", () => {
    it("preserves non-empty in-memory drafts on empty inbound and re-projects outbound", async () => {
      // Stub the GC gates (no call-through): this suite has no idb-keyval mock,
      // and the assertion is about whether the guard fires them, not the sweep.
      // mount→readiness is covered with the real GC in
      // landing-image-gc.test.ts `[B1+B2]` (spyOn cannot intercept same-module
      // internal calls from markLandingEditorMounted → markLandingDraftsReady).
      const markReady = vi
        .spyOn(landingImageGc, "markLandingDraftsReady")
        .mockImplementation(() => undefined);
      const markAuthoritative = vi
        .spyOn(landingImageGc, "markLandingDraftsAuthoritativeNonEmpty")
        .mockImplementation(() => undefined);
      const windows = new PerWindowState(null);
      const patches: DesktopPerWindowStatePatch[] = [];
      const projection = createDesktopPerWindowProjectionBridge({
        update: (patch) => {
          patches.push(patch);
          return windows.update(WINDOW_ID, patch);
        },
      });
      setLandingDraftDesktopProjectionBridge(projection);

      try {
        // The first host-owned snapshot is authoritative even when empty. Only
        // later empty updates may be rejected as spurious live-window churn.
        applyLandingDraftDesktopProjection(emptyWindowSnapshot({}));
        const id = useLandingDraftStore.getState().createDraft(null);
        useLandingDraftStore
          .getState()
          .setDraftContent(id, textContent("alive draft"), null);
        const inMemoryBefore = useLandingDraftStore.getState().drafts;
        expect(inMemoryBefore).toHaveLength(1);
        await projection.flush();
        patches.length = 0;
        markReady.mockClear();
        markAuthoritative.mockClear();

        // Main's copy comes back empty (registry churn / stale cold-start
        // read) and reaches the window.
        await windows.update(WINDOW_ID, {
          landingDrafts: [],
          activeLandingDraftId: null,
        });
        applyLandingDraftDesktopProjection(
          windows.landingProjection(WINDOW_ID),
        );

        // In-memory truth is preserved.
        expect(useLandingDraftStore.getState().drafts).toEqual(inMemoryBefore);
        expect(useLandingDraftStore.getState().activeDraftId).toBe(id);
        // Guard re-projects outbound, in one write, so main reconverges to
        // the live draft.
        await projection.flush();
        expect(patches).toHaveLength(1);
        const saved = windows.landingProjection(WINDOW_ID);
        expect(saved.landingDrafts.map((draft) => draft.id)).toEqual([id]);
        expect(saved.activeLandingDraftId).toBe(id);
        // Ready/authoritative gates must NOT flip on a bad empty inbound -
        // that is the exact path that would fire a reaping reconcile.
        expect(markReady).not.toHaveBeenCalled();
        expect(markAuthoritative).not.toHaveBeenCalled();
      } finally {
        setLandingDraftDesktopProjectionBridge(null);
        projection.dispose();
        markReady.mockRestore();
        markAuthoritative.mockRestore();
      }
    });

    it("applies the first empty desktop hydrate over stale local drafts", () => {
      const markReady = vi
        .spyOn(landingImageGc, "markLandingDraftsReady")
        .mockImplementation(() => undefined);
      const patches: DesktopPerWindowStatePatch[] = [];
      setLandingDraftDesktopProjectionBridge({
        update: (patch) => {
          patches.push(patch);
          return Promise.resolve();
        },
        flush: () => Promise.resolve(),
        dispose: () => undefined,
      });

      try {
        const staleId = useLandingDraftStore.getState().createDraft(null);
        useLandingDraftStore
          .getState()
          .setDraftContent(staleId, textContent("stale local draft"), null);
        patches.length = 0;
        markReady.mockClear();

        applyLandingDraftDesktopProjection(
          emptyWindowSnapshot({
            landingDrafts: [],
            activeLandingDraftId: null,
          }),
        );

        expect(useLandingDraftStore.getState().drafts).toEqual([]);
        expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
        expect(patches).toEqual([]);
        expect(markReady).toHaveBeenCalledOnce();
      } finally {
        setLandingDraftDesktopProjectionBridge(null);
        markReady.mockRestore();
      }
    });

    it("applies an empty inbound normally when in-memory drafts are already empty", () => {
      const markReady = vi
        .spyOn(landingImageGc, "markLandingDraftsReady")
        .mockImplementation(() => undefined);
      markReady.mockClear();

      try {
        expect(useLandingDraftStore.getState().drafts).toEqual([]);

        applyLandingDraftDesktopProjection(
          emptyWindowSnapshot({
            landingDrafts: [],
            activeLandingDraftId: null,
          }),
        );

        expect(useLandingDraftStore.getState().drafts).toEqual([]);
        expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
        // Empty+empty is a legitimate first projection: ready gate may fire.
        expect(markReady).toHaveBeenCalled();
      } finally {
        markReady.mockRestore();
      }
    });
  });

  describe("mobile app draft model", () => {
    afterEach(() => {
      // Module-level product flag - must not leak across tests.
      setMobileApp(false);
    });

    // A draft open on another device, mirrored here: an open row this device
    // never minted, so it never moves the resume draft.
    function installMirroredOpenDraft(id: string, lastTouchedAt: number): void {
      useLandingDraftStore.getState().installLandingDraft({
        id,
        content: textContent("typed on the other device"),
        selection: null,
        lastTouchedAt,
        settings: null,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        closed: false,
        returnedSandbox: null,
        namedHostId: null,
        durability: "saved",
      });
    }

    it("resumes the device's own draft over a newer open draft mirrored from another device", () => {
      setMobileApp(true);
      const { createDraft, setResumeDraft } = useLandingDraftStore.getState();
      const own = createDraft(null);
      setResumeDraft(own);
      installMirroredOpenDraft("mirrored", Date.now() + 60_000);

      expect(resumableLandingDraftId()).toBe(own);
    });

    it("resumes the draft the person opened by hand", () => {
      setMobileApp(true);
      const { createDraftWithId, openDraft } = useLandingDraftStore.getState();
      createDraftWithId("older", null);
      createDraftWithId("newer", null);

      openDraft("older");

      expect(resumableLandingDraftId()).toBe("older");
    });

    it("resumes nothing while no resume draft is set, though open drafts exist", () => {
      setMobileApp(true);
      installMirroredOpenDraft("mirrored", Date.now());

      expect(resumableLandingDraftId()).toBeNull();
    });

    it("resumes nothing once the resume draft is closed or deleted", () => {
      setMobileApp(true);
      const { createDraft, setResumeDraft, closeDraft, deleteDraft } =
        useLandingDraftStore.getState();
      const closing = createDraft(null);
      setResumeDraft(closing);
      closeDraft(closing);
      expect(resumableLandingDraftId()).toBeNull();

      const deleting = createDraft(null);
      setResumeDraft(deleting);
      expect(resumableLandingDraftId()).toBe(deleting);
      deleteDraft(deleting);
      expect(resumableLandingDraftId()).toBeNull();
    });

    it("moves the resume draft to the fork when it named the source", () => {
      setMobileApp(true);
      const { createDraft, setResumeDraft, forkDraft } =
        useLandingDraftStore.getState();
      const source = createDraft(null);
      setResumeDraft(source);

      expect(forkDraft(source, "fork")).toBe(true);

      expect(useLandingDraftStore.getState().resumeDraftId).toBe("fork");
    });

    it("leaves the resume draft alone when forking a draft it did not name", () => {
      setMobileApp(true);
      const { createDraft, setResumeDraft, forkDraft } =
        useLandingDraftStore.getState();
      const resume = createDraft(null);
      const other = createDraft(null);
      setResumeDraft(resume);

      forkDraft(other, "fork");

      expect(useLandingDraftStore.getState().resumeDraftId).toBe(resume);
    });

    it("outside the mobile app resumes the newest open draft, the later entry winning a lastTouchedAt tie", () => {
      const { createDraftWithId } = useLandingDraftStore.getState();
      // Restore paths can stamp several drafts within one millisecond;
      // drafts are append-ordered, so the later entry is the newer one.
      createDraftWithId("restored-older", null);
      createDraftWithId("restored-newer", null);
      const sameStamp = useLandingDraftStore
        .getState()
        .drafts.map((draft) => ({ ...draft, lastTouchedAt: 1_000 }));
      useLandingDraftStore.setState({ drafts: sameStamp });

      expect(resumableLandingDraftId()).toBe("restored-newer");
    });

    it("mints a second draft in the mobile app too", () => {
      setMobileApp(true);
      const { createDraft, setDraftContent } = useLandingDraftStore.getState();
      const first = createDraft(null);
      setDraftContent(first, textContent("half-typed task"), null);

      const second = createDraft(null);

      expect(second).not.toBe(first);
      expect(useLandingDraftStore.getState().drafts).toHaveLength(2);
      expect(useLandingDraftStore.getState().activeDraftId).toBe(second);
    });

    it("still honors explicit restore ids in the mobile app", () => {
      setMobileApp(true);
      const { createDraft, createDraftWithId } =
        useLandingDraftStore.getState();
      createDraft(null);
      const restored = createDraftWithId("restored-draft", null);
      expect(restored).toBe("restored-draft");
      expect(useLandingDraftStore.getState().drafts).toHaveLength(2);
    });
  });
});
