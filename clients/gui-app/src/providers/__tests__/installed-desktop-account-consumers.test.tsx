import { useEffect } from "react";
import { useHomeWorkspaceSource } from "@/components/home/host-workspace-selector/use-home-workspace-source";
import {
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  DesktopStateTestMain,
  freshAccountRecords,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  bindAccountPreferences,
  installedAccountPreferences,
  openDesktopPreferences,
  subscribeAccountPreferences,
  type DesktopPreferenceBridge,
} from "@/lib/persist/preference-storage";
import {
  AccountPreferencesGate,
  ACCOUNT_LAUNCH_WAIT_MS,
} from "@/providers/account-preferences-gate";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  composerSurfaceKey,
  tabSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { LandingDraftMirrorMount } from "@/hooks/drafts/use-landing-draft-mirror";

const { mirror } = vi.hoisted(() => ({
  mirror: vi.fn<(hostId: string | null) => void>(),
}));
vi.mock("@/hooks/drafts/use-draft-mirror-for-host", () => ({
  useDraftMirrorForHost: mirror,
}));
vi.mock("@/hooks/drafts/use-cloud-drafts-ingest", () => ({
  useCloudDraftsIngest: () => undefined,
}));
vi.mock("@/hooks/drafts/use-draft-mirror-flush", () => ({
  useDraftMirrorFlush: () => undefined,
}));
vi.mock("@/lib/drafts/stash-migration", () => ({
  startLocalStashMigration: () => undefined,
}));
vi.mock("@/hooks/host/use-composer-surface-host-pin", async () => {
  const { useSurfaceHostSelectionStore, composerSurfaceKey } =
    await import("@/stores/host/surface-host-selection-store");
  // The drafts' mirror reads the pick, not the host a new task would start on.
  const useComposerSurfacePick = () => ({
    honoredSelection:
      useSurfaceHostSelectionStore(
        (state) => state.selections[composerSurfaceKey(null)],
      ) ?? null,
  });
  return {
    useComposerSurfaceHostPin: useComposerSurfacePick,
    useComposerSurfacePick,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useDerivedEffectiveHostId: () => "effective-host",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : {},
}));

const ACCOUNT = "alice";
const PIN_KEY = "traycer-gui-app:surface-host-selection";
const LANDING = composerSurfaceKey(null);
const FILES_PANEL = tabSurfaceKey("file-tree", "tab-1");

function nextInstalled(): Promise<void> {
  if (installedAccountPreferences() === ACCOUNT) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = subscribeAccountPreferences(() => {
      if (installedAccountPreferences() === ACCOUNT) {
        stop();
        resolve();
      }
    });
  });
}

function holdLoads(bridge: DesktopPreferenceBridge): () => void {
  const gate = Promise.withResolvers<void>();
  const load = bridge.loadAccount.bind(bridge);
  bridge.loadAccount = (request) => gate.promise.then(() => load(request));
  return () => gate.resolve();
}

async function openWithSavedPin(main: DesktopStateTestMain): Promise<void> {
  await openDesktopPreferences(main.bridge);
  await main.service.setItem({
    requestId: "seed-pin",
    id: { key: PIN_KEY, accountId: ACCOUNT },
    value: {
      version: 1,
      state: {
        selections: { [LANDING]: "saved-host", [FILES_PANEL]: "saved-host" },
      },
    },
  });
}

interface FolderSeedProps {
  readonly draftId: string;
  readonly workspacePath: string;
  readonly metadataReady: boolean;
}

function FolderSeed({
  draftId,
  workspacePath,
  metadataReady,
}: FolderSeedProps) {
  const workspace = useHomeWorkspaceSource(
    { surface: "landing", hostId: "saved-host", draftId },
    null,
    "saved-host",
    null,
  );
  const hasFolder = workspace.folders.includes(workspacePath);
  useEffect(() => {
    if (!metadataReady || workspace.capturedIntent !== null || !hasFolder)
      return;
    workspace.seedEntry({
      kind: "worktree",
      workspacePath,
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new",
        name: "folder-feature",
        source: "main",
        carryUncommittedChanges: false,
      },
      scripts: null,
    });
  }, [metadataReady, hasFolder, workspace, workspacePath]);
  return <div>{hasFolder ? workspacePath : "empty workspace"}</div>;
}

function FolderSeedRuntime(props: FolderSeedProps) {
  return (
    <AccountPreferencesGate>
      <FolderSeed {...props} />
    </AccountPreferencesGate>
  );
}

/** The staging record main holds for the account, as text. */
async function stagedOnDisk(main: DesktopStateTestMain): Promise<string> {
  await main.flush();
  const loaded = await freshAccountRecords(main, ACCOUNT);
  return JSON.stringify(
    loaded?.records["traycer-gui-app:worktree-intent-staging"]?.value ?? null,
  );
}

describe("installed desktop account consumers", () => {
  let main: DesktopStateTestMain;

  beforeEach(async () => {
    resetLandingDraftsForTests();
    main = await DesktopStateTestMain.create();
    const profile = {
      userId: ACCOUNT,
      userName: "Alice",
      email: "alice@example.com",
    };
    main.setSignedIn(profile.userId, profile.email);
    useAuthStore.setState({ status: "signed-in", profile });
    mirror.mockClear();
  });

  afterEach(async () => {
    cleanup();
    bindAccountPreferences(null);
    useAuthStore.setState({ status: "signed-out", profile: null });
    vi.useRealTimers();
    await main.close();
  });

  it("keeps the same runtime mounted when admission renews after the first successful load", async () => {
    await openWithSavedPin(main);
    render(
      <AccountPreferencesGate>
        <input aria-label="runtime" />
      </AccountPreferencesGate>,
    );
    await act(nextInstalled);
    const runtime = screen.getByRole("textbox", { name: "runtime" });
    const release = holdLoads(main.bridge);
    try {
      await act(async () => {
        await main.bridge.clear({ requestId: "renew-admission" });
      });
      expect(installedAccountPreferences()).toBeNull();
      expect(screen.queryByRole("textbox", { name: "runtime" })).toBe(runtime);
    } finally {
      await act(async () => {
        release();
        await nextInstalled();
      });
    }
  });

  it("rehydrates the mounted pin when main receives a change in another window", async () => {
    await openWithSavedPin(main);
    render(
      <AccountPreferencesGate>
        <div />
      </AccountPreferencesGate>,
    );
    await act(nextInstalled);
    expect(useSurfaceHostSelectionStore.getState().selections[LANDING]).toBe(
      "saved-host",
    );
    const second = main.openWindow("window-2");
    const admission = await second.admission();
    await second.loadAccount({
      requestId: "load-second",
      accountId: ACCOUNT,
      admissionId: admission.admissionId,
      importReport: { kind: "complete", values: {} },
      emailImport: null,
    });
    await act(async () => {
      await second.setPins({
        requestId: "sibling-pin",
        id: { accountId: ACCOUNT, key: PIN_KEY },
        admissionId: admission.admissionId,
        version: 1,
        changes: [{ surfaceKey: LANDING, hostId: "sibling-host" }],
        clearRevision: 0,
      });
    });
    expect(useSurfaceHostSelectionStore.getState().selections[LANDING]).toBe(
      "sibling-host",
    );
  });

  it("restores the mounted pin when main leaves an automatic prune unchanged", async () => {
    await openWithSavedPin(main);
    render(
      <AccountPreferencesGate>
        <div />
      </AccountPreferencesGate>,
    );
    await act(nextInstalled);

    const release = Promise.withResolvers<void>();
    const setItem = main.bridge.setItem.bind(main.bridge);
    const write = vi
      .spyOn(main.bridge, "setItem")
      .mockImplementation(async (request) => {
        await release.promise;
        return setItem(request);
      });
    try {
      act(() =>
        useSurfaceHostSelectionStore.getState().clearPinsForHost("saved-host"),
      );
      // The composer keeps its pick: only the panel's pin is pruned.
      expect(useSurfaceHostSelectionStore.getState().selections).toEqual({
        [LANDING]: "saved-host",
      });
      expect(write.mock.calls[0]?.[0].edit?.operation).toEqual({
        kind: "pin-prune",
        hostId: "saved-host",
      });
      await act(async () => {
        release.resolve();
        await vi.waitFor(() => {
          expect(
            useSurfaceHostSelectionStore.getState().selections[FILES_PANEL],
          ).toBe("saved-host");
        });
      });
    } finally {
      release.resolve();
      write.mockRestore();
    }
  });

  it("keeps draft adoption idle past the launch timeout until the restored pin installs", async () => {
    await openWithSavedPin(main);
    const release = holdLoads(main.bridge);
    vi.useFakeTimers();
    try {
      render(
        <>
          <LandingDraftMirrorMount />
          <AccountPreferencesGate>
            <div>runtime</div>
          </AccountPreferencesGate>
        </>,
      );
      await act(async () =>
        vi.advanceTimersByTimeAsync(ACCOUNT_LAUNCH_WAIT_MS),
      );
      expect(screen.getByText("runtime")).toBeTruthy();
      expect(installedAccountPreferences()).toBeNull();
      expect(mirror).not.toHaveBeenCalledWith("effective-host");
    } finally {
      await act(async () => {
        release();
        await nextInstalled();
      });
    }
    expect(mirror).toHaveBeenLastCalledWith("saved-host");
  });

  it("waits for main to admit the provisional account before adopting a draft", async () => {
    await openWithSavedPin(main);
    main.setSignedOut();
    useAuthStore.setState({ status: "unverified" });

    vi.useFakeTimers();
    render(
      <AccountPreferencesGate>
        <LandingDraftMirrorMount />
        <div>runtime</div>
      </AccountPreferencesGate>,
    );

    await act(async () => vi.advanceTimersByTimeAsync(ACCOUNT_LAUNCH_WAIT_MS));
    expect(screen.getByText("runtime")).toBeTruthy();
    expect(mirror).not.toHaveBeenCalledWith("effective-host");

    await act(async () => {
      main.setUnverified(ACCOUNT, "alice@example.com");
      await nextInstalled();
    });
    expect(mirror).toHaveBeenLastCalledWith("saved-host");
  });

  it.each([
    {
      clear: false,
      outcome: "stages the restored folder after its first matching admission",
    },
    {
      clear: true,
      outcome:
        "drops the restored folder when a sibling clears before its first matching admission",
    },
  ])("$outcome", async ({ clear }) => {
    await openWithSavedPin(main);
    main.setSignedOut();
    useAuthStore.setState({ status: "unverified" });
    const workspacePath = "/repo/restored-while-admission-pending";
    const draft = useLandingDraftStore.getState();
    const draftId = draft.createDraft(null);
    draft.addDraftResolvedFolders(draftId, [
      {
        path: workspacePath,
        name: "restored",
        repoIdentifier: null,
        hostId: "saved-host",
      },
    ]);

    const tree = (metadataReady: boolean) => (
      <FolderSeedRuntime
        draftId={draftId}
        workspacePath={workspacePath}
        metadataReady={metadataReady}
      />
    );
    vi.useFakeTimers();
    try {
      const view = render(tree(false));
      await act(async () =>
        vi.advanceTimersByTimeAsync(ACCOUNT_LAUNCH_WAIT_MS),
      );
      expect(screen.getByText(workspacePath)).toBeTruthy();
      expect(installedAccountPreferences()).toBeNull();
      expect(await stagedOnDisk(main)).not.toContain(workspacePath);

      if (clear) {
        const sibling = main.openWindow("window-2");
        await act(async () => {
          const result = await sibling.clear({
            requestId: "clear-while-folder-metadata-is-pending",
          });
          expect(result.admission.accountId).toBeNull();
        });
        // The clear empties the draft the folder was restored into.
        expect(
          useLandingDraftStore
            .getState()
            .drafts.some(({ id }) => id === draftId),
        ).toBe(false);
        expect(installedAccountPreferences()).toBeNull();
      }

      await act(async () => {
        main.setUnverified(ACCOUNT, "alice@example.com");
        await nextInstalled();
      });
      view.rerender(tree(true));
      if (clear) {
        expect(await stagedOnDisk(main)).not.toContain(workspacePath);
      } else {
        await vi.waitFor(async () => {
          expect(await stagedOnDisk(main)).toContain(workspacePath);
        });
      }
    } finally {
      cleanup();
    }
  });

  it.each(["after", "before"] as const)(
    "applies Clear on renewed admission and seeds a fresh draft when old metadata arrives %s the delayed notice",
    async (metadata) => {
      await openWithSavedPin(main);
      const store = useLandingDraftStore;
      const draftId = store.getState().createDraft(null);
      const workspacePath = "/repo/before-clear";
      const freshPath = "/repo/fresh-after-clear";
      const addFolder = (id: string, path: string): void => {
        store.getState().addDraftResolvedFolders(id, [
          {
            path,
            name: path,
            repoIdentifier: null,
            hostId: "saved-host",
          },
        ]);
      };
      const tree = (id: string, path: string, metadataReady: boolean) => (
        <FolderSeedRuntime
          draftId={id}
          workspacePath={path}
          metadataReady={metadataReady}
        />
      );

      try {
        addFolder(draftId, workspacePath);
        const view = render(tree(draftId, workspacePath, false));
        await act(nextInstalled);
        expect(screen.getByText(workspacePath)).toBeTruthy();

        const load = main.bridge.loadAccount.bind(main.bridge);
        const draftAtLoad = vi.fn();
        vi.spyOn(main.bridge, "loadAccount").mockImplementation((request) => {
          draftAtLoad(store.getState().drafts.some(({ id }) => id === draftId));
          return load(request);
        });
        main.bridge.holdCleared = true;
        await act(async () => {
          await main
            .openWindow("window-2")
            .clear({ requestId: "clear-before-add" });
          await nextInstalled();
        });
        expect(draftAtLoad.mock.calls).toEqual([[false]]);

        if (metadata === "before")
          view.rerender(tree(draftId, workspacePath, true));
        let fresh = "";
        act(() => {
          fresh = store.getState().createDraft(null);
          addFolder(fresh, freshPath);
        });
        view.rerender(tree(fresh, freshPath, true));
        await vi.waitFor(async () =>
          expect(await stagedOnDisk(main)).toContain(freshPath),
        );
        act(() => main.bridge.releaseCleared());
        expect(store.getState().drafts.some(({ id }) => id === fresh)).toBe(
          true,
        );
        if (metadata === "after") {
          view.rerender(tree(draftId, workspacePath, true));
          expect(screen.getByText("empty workspace")).toBeTruthy();
        }
        const staging = await stagedOnDisk(main);
        expect(staging).toContain(freshPath);
        expect(staging).not.toContain(workspacePath);
      } finally {
        cleanup();
      }
    },
  );

  it("refuses a staged folder sent before Clear when it arrives after the window binds again", async () => {
    await openWithSavedPin(main);
    const draftId = useLandingDraftStore.getState().createDraft(null);
    const staging = useWorktreeIntentStagingStore;
    const release = Promise.withResolvers<void>();
    const arrived = Promise.withResolvers<void>();
    const decided = Promise.withResolvers<string>();
    const setItem = main.bridge.setItem.bind(main.bridge);
    try {
      render(
        <AccountPreferencesGate>
          <div>installed</div>
        </AccountPreferencesGate>,
      );
      await act(nextInstalled);
      const write = vi
        .spyOn(main.bridge, "setItem")
        .mockImplementationOnce(async (request) => {
          arrived.resolve();
          await release.promise;
          try {
            const result = await setItem(request);
            decided.resolve(result.outcome ?? "unknown");
            return result;
          } catch (error) {
            decided.resolve("rejected");
            throw error;
          }
        });
      const slot = {
        surface: "landing",
        hostId: "saved-host",
        draftId,
      } as const;
      const entry = {
        kind: "local",
        workspacePath: "/repo/old-staged-folder",
        repoIdentifier: null,
        isPrimary: true,
      } as const;
      act(() => staging.getState().stageEntry(slot, entry));
      await arrived.promise;
      main.bridge.holdCleared = true;
      await act(async () => {
        await main
          .openWindow("window-2")
          .clear({ requestId: "clear-before-queued-stage" });
        await nextInstalled();
      });
      act(() => release.resolve());
      expect(await decided.promise).toBe("rejected");
      write.mockRestore();

      let freshId = "";
      act(() => {
        freshId = useLandingDraftStore.getState().createDraft(null);
        staging
          .getState()
          .stageEntry(
            { ...slot, draftId: freshId },
            { ...entry, workspacePath: "/repo/new-staged-folder" },
          );
        main.bridge.releaseCleared();
      });
      await vi.waitFor(async () => {
        const saved = await stagedOnDisk(main);
        expect(saved).toContain("/repo/new-staged-folder");
        expect(saved).not.toContain("/repo/old-staged-folder");
      });
    } finally {
      release.resolve();
      cleanup();
    }
  });

  it("mirrors drafts to reachable hosts after desktop preferences fail to open", async () => {
    vi.spyOn(main.bridge, "open").mockRejectedValueOnce(
      new Error("desktop preferences unavailable"),
    );
    await openDesktopPreferences(main.bridge);

    vi.useFakeTimers();
    render(
      <>
        <LandingDraftMirrorMount />
        <AccountPreferencesGate>
          <div>runtime</div>
        </AccountPreferencesGate>
      </>,
    );

    await act(async () => vi.advanceTimersByTimeAsync(ACCOUNT_LAUNCH_WAIT_MS));
    expect(screen.getByText("runtime")).toBeTruthy();
    expect(installedAccountPreferences()).toBeNull();
    expect(mirror).toHaveBeenLastCalledWith("effective-host");

    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(LANDING, "picked-host");
    });
    expect(mirror).toHaveBeenLastCalledWith("picked-host");
  });

  it.each([1, 2])(
    "applies a run setting edited during a failed account load over saved settings at version %s",
    async (version) => {
      await openWithSavedPin(main);
      const key = "traycer-gui-app:composer-run-settings";
      const saved: ChatRunSettings = {
        ultracode: false,
        harnessId: "codex",
        model: "saved-model",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      };
      const untouched = { ...saved, model: "untouched-host-model" };
      const changed = { ...saved, model: "picked-during-fault" };
      await main.writeRecord(
        ACCOUNT,
        key,
        version === 1
          ? {
              version,
              state: {
                globalLastRunSettings: saved,
                epicRunSettingsByEpicId: {
                  "old-epic": { settings: untouched, updatedAt: 10 },
                },
              },
            }
          : {
              version,
              state: {
                globalLastRunSettingsByHostId: {
                  "edited-host": saved,
                  "other-host": untouched,
                },
                epicRunSettingsByEpicHost: {
                  "epic saved-host": { settings: untouched, updatedAt: 10 },
                },
                legacyGlobalLastRunSettings: null,
                legacyEpicRunSettingsByEpicId: {},
              },
            },
      );
      const load = vi
        .spyOn(main.bridge, "loadAccount")
        .mockRejectedValue(new Error("unreadable"));
      vi.useFakeTimers();
      render(
        <AccountPreferencesGate>
          <div>runtime</div>
        </AccountPreferencesGate>,
      );
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(installedAccountPreferences()).toBeNull();
      expect(
        useComposerRunSettingsStore.getState().globalLastRunSettingsByHostId,
      ).toEqual({});
      act(() =>
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings("edited-host", changed, 20),
      );

      load.mockRestore();
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(installedAccountPreferences()).toBe(ACCOUNT);
      await main.flush();
      const reopened = await main.reopen();
      const result = await reopened.loadAccount({
        requestId: "read-recovered-settings",
        accountId: ACCOUNT,
        importReport: { kind: "failed" },
        emailImport: null,
        admit: () => true,
        stillAdmitted: () => true,
      });
      expect(result?.records[key]?.value).toMatchObject({
        version: 2,
        state:
          version === 1
            ? {
                globalLastRunSettingsByHostId: { "edited-host": changed },
                legacyGlobalLastRunSettings: saved,
                legacyEpicRunSettingsByEpicId: {
                  "old-epic": { settings: untouched, updatedAt: 10 },
                },
              }
            : {
                globalLastRunSettingsByHostId: {
                  "edited-host": changed,
                  "other-host": untouched,
                },
                epicRunSettingsByEpicHost: {
                  "epic saved-host": { settings: untouched, updatedAt: 10 },
                },
              },
      });
    },
  );

  it("mirrors while account load retries continue and saves a pick after recovery", async () => {
    await openWithSavedPin(main);
    const load = vi
      .spyOn(main.bridge, "loadAccount")
      .mockRejectedValue(new Error("saved preferences unavailable"));
    vi.useFakeTimers();
    render(
      <>
        <LandingDraftMirrorMount />
        <AccountPreferencesGate>
          <div>runtime</div>
        </AccountPreferencesGate>
      </>,
    );

    await act(async () => vi.advanceTimersByTimeAsync(750));
    expect(load).toHaveBeenCalledTimes(3);
    expect(mirror).not.toHaveBeenCalledWith("effective-host");

    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(load).toHaveBeenCalledTimes(4);
    expect(installedAccountPreferences()).toBeNull();
    expect(mirror).toHaveBeenLastCalledWith("effective-host");
    act(() =>
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(LANDING, "picked-while-unavailable"),
    );
    load.mockRestore();
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(installedAccountPreferences()).toBe(ACCOUNT);
    await main.flush();
    const reopened = await main.reopen();
    const saved = await reopened.loadAccount({
      requestId: "verify-recovered-pick",
      accountId: ACCOUNT,
      importReport: { kind: "failed" },
      emailImport: null,
      admit: () => true,
      stillAdmitted: () => true,
    });
    expect(saved?.records[PIN_KEY]?.value).toMatchObject({
      state: { selections: { [LANDING]: "picked-while-unavailable" } },
    });
  });

  it("keeps a pick made before the replacement account's first load rejects", async () => {
    await openWithSavedPin(main);
    const sibling = composerSurfaceKey("other-draft");
    const bob = { userId: "bob", userName: "Bob", email: "bob@example.com" };
    await main.writeRecord(bob.userId, PIN_KEY, {
      version: 1,
      state: { selections: { [sibling]: "saved-bob-host" } },
    });
    render(
      <AccountPreferencesGate>
        <div>runtime</div>
      </AccountPreferencesGate>,
    );
    await act(nextInstalled);
    const started = Promise.withResolvers<void>();
    const first = Promise.withResolvers<never>();
    vi.spyOn(main.bridge, "loadAccount").mockImplementationOnce(() => {
      started.resolve();
      return first.promise;
    });
    vi.useFakeTimers();
    act(() => {
      main.setSignedIn(bob.userId, bob.email);
      useAuthStore.setState({ status: "signed-in", profile: bob });
    });
    await started.promise;
    act(() =>
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(LANDING, "first-load-pick"),
    );
    await act(async () => {
      first.reject(new Error("first account read failed"));
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(installedAccountPreferences()).toBe(bob.userId);
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({
      [LANDING]: "first-load-pick",
      [sibling]: "saved-bob-host",
    });
    await main.flush();
    const reopened = await main.reopen();
    const saved = await reopened.loadAccount({
      requestId: "verify-first-load-pick",
      accountId: bob.userId,
      importReport: { kind: "failed" },
      emailImport: null,
      admit: () => true,
      stillAdmitted: () => true,
    });
    expect(saved?.records[PIN_KEY]?.value).toMatchObject({
      state: {
        selections: {
          [LANDING]: "first-load-pick",
          [sibling]: "saved-bob-host",
        },
      },
    });
  });

  it("retries the initial admission query and replays a pick for that binding", async () => {
    const sibling = composerSurfaceKey("saved-draft");
    await main.writeRecord(ACCOUNT, PIN_KEY, {
      version: 1,
      state: { selections: { [sibling]: "saved-host" } },
    });
    const admission = vi.spyOn(main.bridge, "admission");
    admission.mockRejectedValueOnce(new Error("initial admission unavailable"));
    vi.useFakeTimers();
    await openDesktopPreferences(main.bridge);
    render(
      <AccountPreferencesGate>
        <div>runtime</div>
      </AccountPreferencesGate>,
    );
    expect(installedAccountPreferences()).toBeNull();
    act(() =>
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(LANDING, "before-admission"),
    );
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(admission).toHaveBeenCalledTimes(2);
    expect(installedAccountPreferences()).toBe(ACCOUNT);
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({
      [sibling]: "saved-host",
      [LANDING]: "before-admission",
    });
    await main.flush();
    const reopened = await main.reopen();
    const saved = await reopened.loadAccount({
      requestId: "verify-retried-admission",
      accountId: ACCOUNT,
      importReport: { kind: "failed" },
      emailImport: null,
      admit: () => true,
      stillAdmitted: () => true,
    });
    expect(saved?.records[PIN_KEY]?.value).toMatchObject({
      state: {
        selections: { [sibling]: "saved-host", [LANDING]: "before-admission" },
      },
    });
  });

  it("keeps a pick made while a slow first load is out when the load succeeds", async () => {
    await openWithSavedPin(main);
    const release = holdLoads(main.bridge);
    vi.useFakeTimers();
    render(
      <AccountPreferencesGate>
        <div>runtime</div>
      </AccountPreferencesGate>,
    );
    await act(() => vi.advanceTimersByTimeAsync(ACCOUNT_LAUNCH_WAIT_MS));
    expect(installedAccountPreferences()).toBeNull();
    act(() =>
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(LANDING, "speculative-pick"),
    );
    await act(async () => {
      release();
      await nextInstalled();
    });
    // The pick is replayed over the saved record, not replaced by it.
    expect(useSurfaceHostSelectionStore.getState().selections[LANDING]).toBe(
      "speculative-pick",
    );
    await main.flush();
    const reopened = await main.reopen();
    const result = await reopened.loadAccount({
      requestId: "reopen-after-successful-first-load",
      accountId: ACCOUNT,
      importReport: { kind: "failed" },
      emailImport: null,
      admit: () => true,
      stillAdmitted: () => true,
    });
    expect(result?.records[PIN_KEY]?.value).toMatchObject({
      state: { selections: { [LANDING]: "speculative-pick" } },
    });
  });

  it("replays a pick from a failed load across two WAL view renewals", async () => {
    await openWithSavedPin(main);
    const failed = Promise.withResolvers<never>();
    const intermediate = Promise.withResolvers<never>();
    const loads = vi
      .spyOn(main.bridge, "loadAccount")
      .mockReturnValueOnce(failed.promise)
      .mockReturnValueOnce(intermediate.promise);
    vi.useFakeTimers();
    render(
      <AccountPreferencesGate>
        <div>runtime</div>
      </AccountPreferencesGate>,
    );
    expect(loads).toHaveBeenCalledTimes(1);
    await act(async () => {
      failed.reject(new Error("account read failed"));
      await Promise.resolve();
    });
    const another = composerSurfaceKey("queued");
    act(() =>
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(another, "kept-through-wal-refresh"),
    );
    await act(async () => {
      main.admissions.renewAccountView();
      await Promise.resolve();
      expect(loads).toHaveBeenCalledTimes(2);
      main.admissions.renewAccountView();
      await nextInstalled();
    });
    // The superseded load answers after the newest view installed.
    const errors = vi.spyOn(console, "error");
    onTestFinished(() => errors.mockRestore());
    await act(async () => {
      intermediate.reject(new Error("superseded load answered late"));
      await Promise.resolve();
    });
    // Past the account-load retry budget, nothing of it acts.
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(errors).not.toHaveBeenCalledWith(
      expect.stringMatching(/^\[preferences\]/u),
      expect.anything(),
    );
    expect(installedAccountPreferences()).toBe(ACCOUNT);
    expect(useSurfaceHostSelectionStore.getState().selections[another]).toBe(
      "kept-through-wal-refresh",
    );
    await main.flush();
    const reopened = await main.reopen();
    const result = await reopened.loadAccount({
      requestId: "reopen-after-view-renewals",
      accountId: ACCOUNT,
      importReport: { kind: "failed" },
      emailImport: null,
      admit: () => true,
      stillAdmitted: () => true,
    });
    expect(result?.records[PIN_KEY]?.value).toMatchObject({
      state: {
        selections: {
          [LANDING]: "saved-host",
          [another]: "kept-through-wal-refresh",
        },
      },
    });
  });
});
