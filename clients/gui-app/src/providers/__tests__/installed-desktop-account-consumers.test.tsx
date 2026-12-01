import { useEffect } from "react";
import { useHomeWorkspaceSource } from "@/components/home/host-workspace-selector/use-home-workspace-source";
import { WorktreeIntentStagingPersistLifecycleBridge } from "@/providers/worktree-intent-staging-persist-lifecycle-bridge";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { worktreeIntentStagingKey } from "@/lib/persist/keys";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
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
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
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
vi.mock("@/hooks/host/use-composer-placement", async () => {
  const { useSurfaceHostSelectionStore, composerSurfaceKey } =
    await import("@/stores/host/surface-host-selection-store");
  return {
    useComposerPlacement: () => ({
      target: {
        resolvedHostId:
          useSurfaceHostSelectionStore(
            (state) => state.selections[composerSurfaceKey(null)],
          ) ?? "effective-host",
        client: {},
        namedHostDead: false,
      },
    }),
  };
});

const ACCOUNT = "alice";
const PIN_KEY = "traycer-gui-app:surface-host-selection";
const LANDING = composerSurfaceKey(null);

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
    value: { version: 1, state: { selections: { [LANDING]: "saved-host" } } },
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
      <WorktreeIntentStagingPersistLifecycleBridge>
        <FolderSeed {...props} />
      </WorktreeIntentStagingPersistLifecycleBridge>
    </AccountPreferencesGate>
  );
}

describe("installed desktop account consumers", () => {
  let main: DesktopStateTestMain;

  beforeEach(async () => {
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
      });
    });
    expect(useSurfaceHostSelectionStore.getState().selections[LANDING]).toBe(
      "sibling-host",
    );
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
    const persisted = worktreeIntentStagingKey(ACCOUNT);
    localStorage.removeItem(persisted);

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
      expect(localStorage.getItem(persisted)).toBeNull();

      if (clear) {
        const sibling = main.openWindow("window-2");
        await act(async () => {
          const result = await sibling.clear({
            requestId: "clear-while-folder-metadata-is-pending",
          });
          expect(result.admission.accountId).toBeNull();
        });
        expect(screen.getByText(workspacePath)).toBeTruthy();
        expect(installedAccountPreferences()).toBeNull();
      }

      await act(async () => {
        main.setUnverified(ACCOUNT, "alice@example.com");
        await nextInstalled();
      });
      view.rerender(tree(true));
      if (clear) {
        expect(localStorage.getItem(persisted)).toBeNull();
      } else {
        expect(localStorage.getItem(persisted) ?? "").toContain(workspacePath);
      }
    } finally {
      cleanup();
      localStorage.removeItem(persisted);
    }
  });

  it("seeds a fresh folder added under the renewed admission before the first clear notice", async () => {
    await openWithSavedPin(main);
    const draft = useLandingDraftStore.getState();
    const draftId = draft.createDraft(null);
    const workspacePath = "/repo/fresh-after-clear";
    const persisted = worktreeIntentStagingKey(ACCOUNT);
    localStorage.removeItem(persisted);
    const tree = (metadataReady: boolean) => (
      <FolderSeedRuntime
        draftId={draftId}
        workspacePath={workspacePath}
        metadataReady={metadataReady}
      />
    );

    try {
      const view = render(tree(false));
      await act(nextInstalled);
      expect(screen.getByText("empty workspace")).toBeTruthy();

      const before = await main.bridge.admission();
      const sibling = main.openWindow("window-2");
      main.bridge.holdCleared = true;
      await act(async () => {
        const cleared = await sibling.clear({ requestId: "clear-before-add" });
        expect(cleared.admission.admissionId).toBeGreaterThan(
          before.admissionId,
        );
        await nextInstalled();
      });

      act(() => {
        draft.addDraftResolvedFolders(draftId, [
          {
            path: workspacePath,
            name: "fresh",
            repoIdentifier: null,
            hostId: "saved-host",
          },
        ]);
      });
      expect(screen.getByText(workspacePath)).toBeTruthy();
      expect(localStorage.getItem(persisted)).toBeNull();
      act(() => main.bridge.releaseCleared());
      view.rerender(tree(true));

      expect(localStorage.getItem(persisted) ?? "").toContain(workspacePath);
    } finally {
      cleanup();
      localStorage.removeItem(persisted);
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
});
