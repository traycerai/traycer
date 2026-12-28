import { join } from "node:path";
import type { LandingDraftLineageEdit } from "@traycer-clients/shared/landing-draft-lineage";
import * as retirement from "@/lib/drafts/landing-draft-retirement";
import * as landingSends from "@/lib/persist/landing-sends-port";
import { DesktopStateStore } from "../../../../desktop/src/electron-main/windows/desktop-state-store";
import { PerWindowState } from "../../../../desktop/src/electron-main/windows/per-window-state";
import type { DesktopPerWindowLandingDraft } from "@/lib/windows/types";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import {
  type DraftRowDeleteOutcome,
  deleteLandingDraftRow,
} from "@/lib/drafts/draft-inventory-actions";
import { PressLegs } from "@/hooks/use-write-press";
import {
  acquireDraftMirrorSession,
  releaseDraftMirrorSession,
} from "@/lib/drafts/draft-mirror-coordinator";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import type { DraftDocument } from "@traycer/protocol/host";
import type { DraftsListResponse } from "@traycer/protocol/host/drafts/schemas";
import { forkLandingDraftInPlace } from "@/lib/drafts/landing-draft-fork";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { landingComposerSettingsSeedForDraft } from "@/components/home/composer/landing-composer-settings-seed";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
  freshAccountRecords,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { nodeDesktopStateFs } from "../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  accountWriteLifetimeCurrent,
  bindAccountPreferences,
  captureAccountWriteLifetime,
  desktopWriteAdmission,
  preferenceStorage,
  installedAccountPreferences,
  openDesktopPreferences,
} from "@/lib/persist/preference-storage";
import { AccountPreferencesGate } from "@/providers/account-preferences-gate";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  applyLandingDraftDesktopProjection,
  releaseAutomaticDraftProfile,
  setLandingDraftDesktopProjectionBridge,
  type LandingDraftTab,
  useLandingDraftRunSelection,
  useLandingDraftShell,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";

const HOST = "landing-host";
const ALICE = "alice";
const BOB = "bob";
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "alice-model",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const TERRA: ChatRunSettings = {
  ...SETTINGS,
  model: "terra",
  reasoningEffort: "low",
};

const ALICE_DRAFT: ChatRunSettings = {
  ...SETTINGS,
  model: "alice-draft-model",
};

function selectAccount(main: DesktopStateTestMain, userId: string): void {
  const email = `${userId}@example.com`;
  main.setSignedIn(userId, email);
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email },
    contextMetadata: { userId, username: userId },
  });
}

function LandingRunSelection({ draftId }: { readonly draftId: string }) {
  const draft = useLandingDraftShell(draftId);
  const choice = useLandingDraftRunSelection(draftId);
  const lastRun = useComposerRunSettingsStore((state) =>
    state.getGlobalRunSettings(HOST),
  );
  const seed = landingComposerSettingsSeedForDraft(
    draftId,
    draft.settings,
    lastRun,
  );
  return (
    <div data-follows-default={choice?.followsDefault ?? true}>
      {seed?.model ?? "default"} {seed?.reasoningEffort}
    </div>
  );
}

/** The draft's run settings as the composer reads them, profile included. */
function DraftPick({ draftId }: { readonly draftId: string }) {
  const draft = useLandingDraftShell(draftId);
  return <div data-testid="pick">{JSON.stringify(draft.settings)}</div>;
}

function shownPick(): unknown {
  const shown: unknown = JSON.parse(screen.getByTestId("pick").textContent);
  return shown;
}

async function switchAccount(
  main: DesktopStateTestMain,
  accountId: string,
): Promise<void> {
  act(() => selectAccount(main, accountId));
  await waitFor(() => expect(installedAccountPreferences()).toBe(accountId));
}

function savedDraft(draftId: string): LandingDraftTab {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  if (draft === undefined) throw new Error(`Missing draft ${draftId}`);
  return draft;
}

function withText(): string {
  const store = useLandingDraftStore.getState();
  const draftId = store.createDraft(null);
  store.setDraftContent(
    draftId,
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Keep this draft" }],
        },
      ],
    },
    null,
  );
  return draftId;
}

function oldWindowDraft(draftId: string): DesktopPerWindowLandingDraft {
  return {
    id: draftId,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Keep this prompt" }],
        },
      ],
    },
    settings: { ...TERRA },
    selection: null,
    workspace: null,
    lastTouchedAt: 1,
    closed: false,
  };
}

async function attachDraftWindow(main: DesktopStateTestMain) {
  const disk = new DesktopStateStore({
    filePath: join(main.directory, "desktop-windows.json"),
    logger: { warn: vi.fn(), error: vi.fn() },
  });
  await disk.load();
  const windows = new PerWindowState(disk);
  main.attachSavedLandingWindows(windows, disk);
  const projection = createDesktopPerWindowProjectionBridge({
    update: (patch) => windows.update("window-1", patch),
  });
  setLandingDraftDesktopProjectionBridge(projection);
  applyLandingDraftDesktopProjection(windows.landingProjection("window-1"));
  return projection;
}

function hostDraft(draftId: string, supersedes: string | null): DraftDocument {
  return {
    kind: "landing",
    draftId,
    supersedes,
    ownerHostId: HOST,
    origin: "replica",
    adoption: { state: "adopted", hostId: HOST },
    target: { epicId: null, chatId: null, blockId: null },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "mirrored" }] },
        ],
      },
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function mirrorHostListing(drafts: DraftDocument[], removed: string[]): void {
  releaseDraftMirrorSession(HOST);
  const listing: DraftsListResponse = {
    drafts,
    tombstones: removed.map((draftId) => ({ draftId, revision: 2 })),
    snapshotSeq: 2,
    scopeId: null,
  };
  acquireDraftMirrorSession({
    hostId: HOST,
    client: withDraftTestRequestMethods({
      request: (method: string) => {
        if (method === "drafts.list") return Promise.resolve(listing);
        throw new Error(`Unexpected request ${method}`);
      },
    }) as never,
    streamClient: fakeDraftStreamClient(),
    timing: undefined,
  });
}

afterEach(() => {
  releaseDraftMirrorSession(HOST);
  setLandingDraftDesktopProjectionBridge(null);
  vi.restoreAllMocks();
  cleanup();
  bindAccountPreferences(null);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
  useComposerRunSettingsStore.getState().resetForTests();
  localStorage.clear();
});

describe("landing draft settings", () => {
  it.each(["folders", "run settings"] as const)(
    "keeps inherited run settings live when %s arrive first",
    async (first) => {
      const main = await DesktopStateTestMain.create();
      try {
        await openDesktopPreferences(main.bridge);
        const draft = useLandingDraftStore.getState();
        const draftId = draft.createDraft(null);
        render(
          <AccountPreferencesGate>
            <LandingRunSelection draftId={draftId} />
          </AccountPreferencesGate>,
        );
        await switchAccount(main, ALICE);
        const run = useComposerRunSettingsStore.getState();
        const folders = useWorkspaceFoldersStore.getState();
        const supplyFolders = (): void => {
          folders.addResolvedFolders(HOST, [
            { path: "/repo", name: "repo", repoIdentifier: null, hostId: HOST },
          ]);
          draft.seedUnseededDraft(draftId, HOST);
        };
        const supplyRunSettings = (): void => {
          run.setGlobalRunSettings(HOST, SETTINGS, 1);
          draft.seedUnseededDraft(draftId, HOST);
        };
        act(first === "folders" ? supplyFolders : supplyRunSettings);
        act(first === "folders" ? supplyRunSettings : supplyFolders);
        expect(savedDraft(draftId).workspace.folders).toEqual(["/repo"]);
        expect(screen.getByText("alice-model medium")).toBeTruthy();
        act(() => run.setGlobalRunSettings(HOST, TERRA, 2));
        expect(screen.getByText("terra low")).toBeTruthy();
        act(() => draft.setDraftSettings(draftId, ALICE_DRAFT));
        act(() => run.setGlobalRunSettings(HOST, SETTINGS, 3));
        expect(screen.getByText("alice-draft-model medium")).toBeTruthy();
      } finally {
        useWorkspaceFoldersStore.getState().removeFolder(HOST, "/repo");
        cleanup();
        bindAccountPreferences(null);
        await main.close();
      }
    },
  );

  it.each([false, true])(
    "moves computers before hearing another window's pick (automatic account: %s)",
    async (followsDefault) => {
      const main = await DesktopStateTestMain.create();
      try {
        await openDesktopPreferences(main.bridge);
        const id = withText();
        render(
          <AccountPreferencesGate>
            <DraftPick draftId={id} />
          </AccountPreferencesGate>,
        );
        await switchAccount(main, ALICE);
        const key = "traycer-gui-app:composer-run-settings";
        const settings = { ...ALICE_DRAFT, profileId: "saved-profile" };
        const notice = vi
          .spyOn(main.bridge, "receive")
          .mockImplementation(() => {});
        await main.writeRecord(ALICE, key, {
          version: 2,
          state: {
            landingRunSettingsByDraftId: { [id]: { settings, followsDefault } },
          },
        });
        notice.mockRestore();
        expect(shownPick()).toBeNull();

        await act(async () => {
          useComposerRunSettingsStore
            .getState()
            .setLandingDraftRunSelection(id, {
              settings: {
                ...SETTINGS,
                profileId: "other-profile",
                permissionMode: "full_access",
              },
              followsDefault: true,
              onlyIfMissing: true,
            });
          releaseAutomaticDraftProfile(id);
          await main.flush();
        });
        const expected = followsDefault
          ? { ...settings, profileId: null }
          : settings;
        const records = await freshAccountRecords(main, ALICE);
        expect(records?.records[key].value).toMatchObject({
          state: {
            landingRunSettingsByDraftId: {
              [id]: { settings: expected, followsDefault },
            },
          },
        });
        await waitFor(() => expect(shownPick()).toEqual(expected));
      } finally {
        cleanup();
        bindAccountPreferences(null);
        await main.close();
      }
    },
  );

  it.each([
    { local: "missing", followsDefault: true },
    { local: "automatic Local", followsDefault: true },
    { local: "missing", followsDefault: false },
  ])(
    "moves before the saved record recovers (window: $local, automatic: $followsDefault)",
    async ({ local, followsDefault }) => {
      const key = "traycer-gui-app:composer-run-settings";
      const id = "moving-draft";
      const settings = { ...ALICE_DRAFT, profileId: "saved-profile" };
      const first = await DesktopStateTestMain.create();
      await first.writeRecord(ALICE, key, {
        version: 2,
        state: {
          landingRunSettingsByDraftId: { [id]: { settings, followsDefault } },
        },
      });
      await first.quit();
      let failed = false;
      const main = await DesktopStateTestMain.createIn(
        first.directory,
        new DesktopStateTestAuthSession(),
        {
          ...nodeDesktopStateFs,
          async readFile(path) {
            if (!failed && path.includes("composer-run-settings.")) {
              failed = true;
              throw Object.assign(new Error("read failed"), { code: "EIO" });
            }
            return nodeDesktopStateFs.readFile(path);
          },
        },
      );
      try {
        await openDesktopPreferences(main.bridge);
        useLandingDraftStore.getState().createDraftWithId(id, null);
        render(
          <AccountPreferencesGate>
            <DraftPick draftId={id} />
          </AccountPreferencesGate>,
        );
        await switchAccount(main, ALICE);
        expect(failed).toBe(true);
        expect(shownPick()).toBeNull();
        await act(async () => {
          if (local === "automatic Local") {
            useComposerRunSettingsStore
              .getState()
              .setLandingDraftRunSelection(id, {
                settings: SETTINGS,
                followsDefault: true,
                onlyIfMissing: true,
              });
          }
          releaseAutomaticDraftProfile(id);
          await main.flush();
        });
        const expected = followsDefault
          ? { ...settings, profileId: null }
          : settings;
        const records = await freshAccountRecords(main, ALICE);
        expect(records?.records[key].value).toMatchObject({
          state: {
            landingRunSettingsByDraftId: {
              [id]: { settings: expected, followsDefault },
            },
          },
        });
        await waitFor(() => expect(shownPick()).toEqual(expected));
      } finally {
        cleanup();
        bindAccountPreferences(null);
        await main.close();
      }
    },
  );

  it("shows the signed-in account's pick when the same saved draft crosses accounts", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const draft = useLandingDraftStore.getState();
      const draftId = draft.createDraft(null);
      const text = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "keep these words" }],
          },
        ],
      };
      draft.setDraftContent(draftId, text, null);

      selectAccount(main, ALICE);
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={draftId} />
        </AccountPreferencesGate>,
      );
      await waitFor(() => expect(installedAccountPreferences()).toBe(ALICE));
      act(() =>
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, SETTINGS, 1),
      );
      expect(screen.getByText("alice-model medium")).toBeTruthy();

      act(() => selectAccount(main, BOB));
      await waitFor(() => expect(installedAccountPreferences()).toBe(BOB));
      act(() => draft.setDraftSettings(draftId, TERRA));
      expect(screen.getByText("terra low")).toBeTruthy();
      await main.service.flush();

      act(() => selectAccount(main, ALICE));
      await waitFor(() => expect(installedAccountPreferences()).toBe(ALICE));
      expect(screen.getByText("alice-model medium")).toBeTruthy();
      expect(
        useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
          ?.content,
      ).toEqual(text);
      act(() => draft.setDraftSettings(draftId, ALICE_DRAFT));
      expect(screen.getByText("alice-draft-model medium")).toBeTruthy();

      act(() => selectAccount(main, BOB));
      await waitFor(() => expect(installedAccountPreferences()).toBe(BOB));
      expect(screen.getByText("terra low")).toBeTruthy();

      act(() => selectAccount(main, ALICE));
      await waitFor(() => expect(installedAccountPreferences()).toBe(ALICE));
      expect(screen.getByText("alice-draft-model medium")).toBeTruthy();
    } finally {
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });
  it.each([ALICE, BOB])(
    "restores a deleted draft only in its original account when Undo is pressed in %s",
    async (undoAccount) => {
      const main = await DesktopStateTestMain.create();
      try {
        await openDesktopPreferences(main.bridge);
        const draftId = withText();
        const tree = (id: string) => (
          <AccountPreferencesGate>
            <LandingRunSelection draftId={id} />
          </AccountPreferencesGate>
        );
        const view = render(tree(draftId));
        const store = useLandingDraftStore.getState();
        await switchAccount(main, BOB);
        act(() => store.setDraftSettings(draftId, TERRA));
        expect(screen.getByText("terra low")).toBeTruthy();
        await switchAccount(main, ALICE);
        act(() => {
          store.setDraftSettings(draftId, ALICE_DRAFT);
          store.setDraftAccountFollowsDefault(draftId, false);
        });
        expect(screen.getByText("alice-draft-model medium")).toBeTruthy();

        const draft = savedDraft(draftId);
        const deletion: { outcome: DraftRowDeleteOutcome } = {
          outcome: { deleted: false },
        };
        act(() => {
          deletion.outcome = deleteLandingDraftRow(draft, null, null);
        });
        const deleted = deletion.outcome;
        if (!deleted.deleted || deleted.undo === null)
          throw new Error("Undo unavailable");
        await switchAccount(main, undoAccount);
        const undo = deleted.undo;
        const draftsBeforeUndo = useLandingDraftStore.getState().drafts;
        act(() => {
          expect(
            undo({
              signIn: null,
              notice: { shows: () => false, hold: () => undefined },
              legs: new PressLegs(),
            }),
          ).toBe(undoAccount === ALICE);
        });
        if (undoAccount === BOB) {
          expect(useLandingDraftStore.getState().drafts).toEqual(
            draftsBeforeUndo,
          );
          return;
        }
        const restored = useLandingDraftStore.getState().drafts[0];
        expect(restored.id).not.toBe(draftId);
        expect(restored.content).toEqual(draft.content);
        view.rerender(tree(restored.id));
        const picker = screen.getByText("alice-draft-model medium");
        expect(picker.dataset.followsDefault).toBe("false");
      } finally {
        cleanup();
        bindAccountPreferences(null);
        await main.close();
      }
    },
  );

  it.each([
    "before Undo",
    "during allocation",
    "during draft admission",
  ] as const)(
    "refuses a deleted draft when Clear becomes visible %s while notices are held",
    async (when) => {
      const main = await DesktopStateTestMain.create();
      const sibling = main.openWindow("other-window");
      const lineage: LandingDraftLineageEdit[] = [];
      const projection = createDesktopPerWindowProjectionBridge({
        update: (patch) => {
          lineage.push(...(patch.landingLineageEdits ?? []));
          return Promise.resolve(true);
        },
      });
      let hold = false;
      const subscribe = main.bridge.onAdmission.bind(main.bridge);
      main.bridge.onAdmission = (handler) =>
        subscribe((admission) => {
          if (!hold) handler(admission);
        });
      try {
        await openDesktopPreferences(main.bridge);
        setLandingDraftDesktopProjectionBridge(projection);
        render(
          <AccountPreferencesGate>
            <div />
          </AccountPreferencesGate>,
        );
        await switchAccount(main, ALICE);
        const id = withText();
        const deletion = deleteLandingDraftRow(savedDraft(id), null, null);
        if (!deletion.deleted || deletion.undo === null)
          throw new Error("Undo unavailable");
        await projection.flush();
        expect(lineage).toContainEqual(
          expect.objectContaining({ kind: "offer-undo", draftId: id }),
        );
        const lifetime = captureAccountWriteLifetime();
        const admission = desktopWriteAdmission();
        expect(admission?.accountId).toBe(ALICE);
        const previous = main.bridge.currentClearRevision();
        expect(previous).toBe(lifetime.clearRevision);
        hold = true;
        main.bridge.holdCleared = true;
        const cleared = await sibling.clear({ requestId: "sibling-clear" });
        expect(cleared.revision).toBeGreaterThan(previous);
        expect(main.bridge.currentClearRevision()).toBe(cleared.revision);
        expect(desktopWriteAdmission()).toEqual(admission);
        expect(accountWriteLifetimeCurrent(lifetime)).toBe(true);
        expect(preferenceStorage.writeClearRevision()).toBe(previous);

        // The sibling really cleared. For the two in-click cases, the sync
        // reader sees that result only once the specified operation returns.
        const allocate = landingSends.allocateLandingDraftId;
        const check = retirement.landingDraftMayRestore;
        const allocation = vi.spyOn(landingSends, "allocateLandingDraftId");
        const admissionCheck = vi.spyOn(retirement, "landingDraftMayRestore");
        if (when !== "before Undo") {
          const read = vi
            .spyOn(main.bridge, "currentClearRevision")
            .mockReturnValue(previous);
          if (when === "during allocation") {
            allocation.mockImplementationOnce(() => {
              const fresh = allocate();
              read.mockRestore();
              return fresh;
            });
          } else {
            admissionCheck.mockImplementationOnce((draftId) => {
              const allowed = check(draftId);
              expect(allowed).toBe(true);
              read.mockRestore();
              return allowed;
            });
          }
        }
        const before = useLandingDraftStore.getState().drafts;
        expect(before.some((row) => row.id === id)).toBe(false);
        expect(
          deletion.undo({
            signIn: null,
            notice: { shows: () => false, hold: () => undefined },
            legs: new PressLegs(),
          }),
        ).toBe(false);
        expect(allocation).toHaveBeenCalledTimes(
          when === "before Undo" ? 0 : 1,
        );
        expect(admissionCheck).toHaveBeenCalledTimes(
          when === "during draft admission" ? 1 : 0,
        );
        expect(main.bridge.currentClearRevision()).toBe(cleared.revision);
        expect(useLandingDraftStore.getState().drafts).toEqual(before);
        await projection.flush();
        expect(lineage).not.toContainEqual(
          expect.objectContaining({ kind: "link", predecessor: id }),
        );
      } finally {
        cleanup();
        setLandingDraftDesktopProjectionBridge(null);
        projection.dispose();
        bindAccountPreferences(null);
        await main.close();
      }
    },
  );

  it("retains both accounts' picks after a transparent in-place fork", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const draftId = withText();
      const tree = (id: string) => (
        <AccountPreferencesGate>
          <LandingRunSelection draftId={id} />
        </AccountPreferencesGate>
      );
      const view = render(tree(draftId));
      const store = useLandingDraftStore.getState();
      await switchAccount(main, ALICE);
      act(() => store.setDraftSettings(draftId, ALICE_DRAFT));
      await switchAccount(main, BOB);
      act(() => store.setDraftSettings(draftId, TERRA));

      const replacement: { id: string | null } = { id: null };
      act(() => {
        useLandingDraftStore.setState((state) => ({
          drafts: state.drafts.map((draft) => ({
            ...draft,
            origin: "replica",
          })),
        }));
        replacement.id = forkLandingDraftInPlace(draftId);
      });
      const forked = replacement.id;
      if (forked === null)
        throw new Error("Fork did not install a replacement");
      expect(
        useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toEqual([forked]);
      view.rerender(tree(forked));
      expect(screen.getByText("terra low")).toBeTruthy();
      await switchAccount(main, ALICE);
      expect(screen.getByText("alice-draft-model medium")).toBeTruthy();
    } finally {
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });

  it.each([
    { label: "a managed profile", profileId: "profile-a" },
    { label: "the ambient profile", profileId: null },
  ])(
    "keeps a draft's pick of $label across a restart",
    async ({ profileId }) => {
      const settings: ChatRunSettings = { ...ALICE_DRAFT, profileId };
      const main = await DesktopStateTestMain.create();
      let running = main;
      const filePath = join(main.directory, "desktop-windows.json");
      const logger = { warn: vi.fn(), error: vi.fn() };
      const disk = new DesktopStateStore({ filePath, logger });
      await disk.load();
      const windows = new PerWindowState(disk);
      main.attachSavedLandingWindows(windows, disk);
      const projection = createDesktopPerWindowProjectionBridge({
        update: (patch) => windows.update("window-1", patch),
      });
      const tree = (draftId: string) => (
        <AccountPreferencesGate>
          <DraftPick draftId={draftId} />
        </AccountPreferencesGate>
      );
      try {
        await openDesktopPreferences(main.bridge);
        setLandingDraftDesktopProjectionBridge(projection);
        applyLandingDraftDesktopProjection(
          windows.landingProjection("window-1"),
        );
        const draftId = withText();
        render(tree(draftId));
        await switchAccount(main, ALICE);
        act(() =>
          useLandingDraftStore.getState().setDraftSettings(draftId, settings),
        );
        expect(shownPick()).toEqual(settings);
        await projection.flush();
        await main.quit();

        // The next launch: a main process and a window that hold only what
        // the last one wrote.
        setLandingDraftDesktopProjectionBridge(null);
        cleanup();
        bindAccountPreferences(null);
        useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
        useComposerRunSettingsStore.getState().resetForTests();
        running = await DesktopStateTestMain.createIn(
          main.directory,
          new DesktopStateTestAuthSession(),
          nodeDesktopStateFs,
        );
        const restarted = new DesktopStateStore({ filePath, logger });
        await restarted.load();
        const reopenedWindows = new PerWindowState(restarted);
        running.attachSavedLandingWindows(reopenedWindows, restarted);
        await openDesktopPreferences(running.bridge);
        const reopened = reopenedWindows.landingProjection("window-1");
        // The window row holds no pick: it comes back from the account.
        expect(reopened.landingDrafts.map((row) => row.settings)).toEqual([
          null,
        ]);
        applyLandingDraftDesktopProjection(reopened);
        render(tree(draftId));
        await switchAccount(running, ALICE);

        await waitFor(() => expect(shownPick()).toEqual(settings));
      } finally {
        setLandingDraftDesktopProjectionBridge(null);
        projection.dispose();
        cleanup();
        bindAccountPreferences(null);
        await running.close();
      }
    },
  );

  it("keeps the upgraded old desktop draft pick visible after reopening the saved window", async () => {
    const main = await DesktopStateTestMain.create();
    const filePath = join(main.directory, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const draftId = "old-draft";
    const previouslyImported = "already-imported";
    const disk = new DesktopStateStore({ filePath, logger });
    await disk.load();
    const windows = new PerWindowState(disk);
    main.attachSavedLandingWindows(windows, disk);
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-1", patch),
    });
    try {
      await main.writeRecord(BOB, "traycer-gui-app:composer-run-settings", {
        version: 2,
        state: {
          landingRunSettingsByDraftId: {
            [previouslyImported]: {
              settings: { ...ALICE_DRAFT },
              followsDefault: false,
            },
          },
        },
      });
      await windows.update("window-1", {
        activeLandingDraftId: draftId,
        landingDrafts: [draftId, previouslyImported].map((id) => ({
          id,
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "my prompt" }],
              },
            ],
          },
          settings: { ...TERRA },
          selection: null,
          workspace: null,
          lastTouchedAt: 1,
          closed: false,
        })),
      });
      await openDesktopPreferences(main.bridge);
      setLandingDraftDesktopProjectionBridge(projection);
      act(() => {
        applyLandingDraftDesktopProjection(windows.get("window-1"));
      });
      useLandingDraftStore
        .getState()
        .setDraftSelection(draftId, { from: 1, to: 1 });
      await projection.flush();
      expect(windows.get("window-1").landingDrafts[0].settings).toMatchObject({
        model: TERRA.model,
      });
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={draftId} />
          <LandingRunSelection draftId={previouslyImported} />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, BOB);
      expect(await screen.findByText("terra low")).toBeTruthy();
      await waitFor(async () => {
        await projection.flush();
        expect(
          windows.get("window-1").landingDrafts.map((row) => row.settings),
        ).toEqual([null, null]);
      });
      const durable = await freshAccountRecords(main, BOB);
      expect(
        durable?.records["traycer-gui-app:composer-run-settings"]?.value,
      ).toMatchObject({
        state: {
          landingRunSettingsByDraftId: {
            [draftId]: { settings: TERRA },
            [previouslyImported]: { settings: ALICE_DRAFT },
          },
        },
      });
      setLandingDraftDesktopProjectionBridge(null);
      cleanup();
      bindAccountPreferences(null);
      useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
      useComposerRunSettingsStore.getState().resetForTests();
      const restarted = new DesktopStateStore({ filePath, logger });
      await restarted.load();
      applyLandingDraftDesktopProjection(
        new PerWindowState(restarted).get("window-1"),
      );
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={draftId} />
          <LandingRunSelection draftId={previouslyImported} />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, BOB);
      expect(await screen.findByText("terra low")).toBeTruthy();
      expect(screen.getByText("terra low").dataset.followsDefault).toBe(
        "false",
      );
      expect(screen.getByText("alice-draft-model medium")).toBeTruthy();
    } finally {
      setLandingDraftDesktopProjectionBridge(null);
      projection.dispose();
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });

  it("imports one legacy source shared by two saved windows only to the first bound account", async () => {
    const main = await DesktopStateTestMain.create();
    const logger = { warn: vi.fn(), error: vi.fn() };
    const filePath = join(main.directory, "desktop-windows.json");
    const disk = new DesktopStateStore({ filePath, logger });
    await disk.load();
    const windows = new PerWindowState(disk);
    main.attachSavedLandingWindows(windows, disk);
    const draft = oldWindowDraft("shared-old-draft");
    for (const windowId of ["window-1", "window-2"]) {
      await windows.update(windowId, {
        activeLandingDraftId: draft.id,
        landingDrafts: [draft],
      });
    }
    const first = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-1", patch),
    });
    const second = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-2", patch),
    });
    try {
      await openDesktopPreferences(main.bridge);
      setLandingDraftDesktopProjectionBridge(first);
      act(() => {
        applyLandingDraftDesktopProjection(windows.get("window-1"));
      });
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={draft.id} />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, ALICE);
      expect(await screen.findByText("terra low")).toBeTruthy();
      await waitFor(async () => {
        await first.flush();
        expect(windows.get("window-1").landingDrafts[0].settings).toBeNull();
      });
      await switchAccount(main, BOB);

      setLandingDraftDesktopProjectionBridge(second);
      act(() => {
        applyLandingDraftDesktopProjection(windows.get("window-2"));
      });
      await waitFor(async () => {
        await second.flush();
        expect(windows.get("window-2").landingDrafts[0].settings).toBeNull();
      });
      expect(screen.getByText("default")).toBeTruthy();
      expect(savedDraft(draft.id).content).toEqual(draft.content);
    } finally {
      cleanup();
      bindAccountPreferences(null);
      setLandingDraftDesktopProjectionBridge(null);
      first.dispose();
      second.dispose();
      await main.close();
    }
  });

  it("keeps a committed upgrade claim across restart before the destination copy", async () => {
    const main = await DesktopStateTestMain.create();
    const filePath = join(main.directory, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const disk = new DesktopStateStore({ filePath, logger });
    await disk.load();
    const windows = new PerWindowState(disk);
    main.attachSavedLandingWindows(windows, disk);
    const draft = oldWindowDraft("upgrade-after-claim");
    await windows.update("window-1", { landingDrafts: [draft] });
    const copyStarted = Promise.withResolvers<void>();
    const stoppedCopy = Promise.withResolvers<"stale">();
    vi.spyOn(main.service, "importLegacyLandingPicks").mockImplementationOnce(
      () => {
        copyStarted.resolve();
        return stoppedCopy.promise;
      },
    );
    try {
      await openDesktopPreferences(main.bridge);
      applyLandingDraftDesktopProjection(windows.get("window-1"));
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={draft.id} />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, ALICE);
      await copyStarted.promise;
      const restarted = new DesktopStateStore({ filePath, logger });
      await restarted.load();
      const reopened = new PerWindowState(restarted);
      main.attachSavedLandingWindows(reopened, restarted);
      stoppedCopy.resolve("stale");

      await switchAccount(main, BOB);
      expect(screen.getByText("default")).toBeTruthy();
      await switchAccount(main, ALICE);
      expect(await screen.findByText("terra low")).toBeTruthy();
      await waitFor(() =>
        expect(reopened.get("window-1").landingDrafts[0].settings).toBeNull(),
      );
      await switchAccount(main, BOB);
      expect(screen.getByText("default")).toBeTruthy();
    } finally {
      stoppedCopy.resolve("stale");
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });

  it("keeps updated draft fields when a durable copy finishes after the source changes", async () => {
    const main = await DesktopStateTestMain.create();
    const disk = new DesktopStateStore({
      filePath: join(main.directory, "desktop-windows.json"),
      logger: { warn: vi.fn(), error: vi.fn() },
    });
    await disk.load();
    const windows = new PerWindowState(disk);
    main.attachSavedLandingWindows(windows, disk);
    const draft = oldWindowDraft("upgrade-during-edit");
    await windows.update("window-1", { landingDrafts: [draft] });
    const cleanupStarted = Promise.withResolvers<void>();
    const allowCleanup = Promise.withResolvers<void>();
    const original = windows.clearLegacyLandingSources.bind(windows);
    const firstCleanup = Promise.withResolvers<void>();
    const retriedCleanup = Promise.withResolvers<void>();
    let cleanups = 0;
    vi.spyOn(windows, "clearLegacyLandingSources").mockImplementation(
      async (sources) => {
        cleanups += 1;
        if (cleanups > 1) {
          await original(sources);
          retriedCleanup.resolve();
          return;
        }
        cleanupStarted.resolve();
        await allowCleanup.promise;
        await original(sources);
        firstCleanup.resolve();
      },
    );
    try {
      await openDesktopPreferences(main.bridge);
      applyLandingDraftDesktopProjection(windows.get("window-1"));
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={draft.id} />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, ALICE);
      await cleanupStarted.promise;
      const edited = {
        ...draft,
        lastTouchedAt: 2,
        selection: { from: 2, to: 2 },
      };
      await windows.update("window-1", { landingDrafts: [edited] });
      allowCleanup.resolve();
      await firstCleanup.promise;
      expect(windows.get("window-1").landingDrafts[0]).toMatchObject(edited);
      await retriedCleanup.promise;
      expect(windows.get("window-1").landingDrafts[0]).toMatchObject({
        selection: edited.selection,
        settings: null,
      });
      expect(screen.getByText("terra low")).toBeTruthy();
    } finally {
      allowCleanup.resolve();
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });

  it("does not migrate a generation-zero draft pick after account retirement", async () => {
    const main = await DesktopStateTestMain.create();
    const logger = { warn: vi.fn(), error: vi.fn() };
    const filePath = join(main.directory, "desktop-windows.json");
    const disk = new DesktopStateStore({ filePath, logger });
    await disk.load();
    const windows = new PerWindowState(disk);
    main.attachSavedLandingWindows(windows, disk);
    const draft = oldWindowDraft("stale-old-draft");
    await windows.update("window-1", {
      activeLandingDraftId: draft.id,
      landingDrafts: [draft],
    });
    await main.service.retireAccount({
      requestId: "old-draft-retirement",
      accountId: ALICE,
      accepted: () => undefined,
    });
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-1", patch),
    });
    try {
      await openDesktopPreferences(main.bridge);
      setLandingDraftDesktopProjectionBridge(projection);
      act(() => {
        applyLandingDraftDesktopProjection(windows.get("window-1"));
      });
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={draft.id} />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, ALICE);
      await waitFor(async () => {
        await projection.flush();
        expect(windows.get("window-1").landingDrafts[0].settings).toBeNull();
      });
      expect(screen.getByText("default")).toBeTruthy();
      expect(savedDraft(draft.id).content).toEqual(draft.content);
    } finally {
      cleanup();
      bindAccountPreferences(null);
      setLandingDraftDesktopProjectionBridge(null);
      projection.dispose();
      await main.close();
    }
  });

  it("keeps a pre-upgrade draft's pick while a Clear is not proven on disk", async () => {
    let failSync = false;
    const main = await DesktopStateTestMain.createWithSessionAndFs(
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        syncDirectory: (path) =>
          failSync
            ? Promise.reject(new Error("EIO"))
            : nodeDesktopStateFs.syncDirectory(path),
      },
    );
    const disk = new DesktopStateStore({
      filePath: join(main.directory, "desktop-windows.json"),
      logger: { warn: vi.fn(), error: vi.fn() },
    });
    await disk.load();
    const windows = new PerWindowState(disk);
    main.attachSavedLandingWindows(windows, disk);
    const draft = oldWindowDraft("unproven-clear-draft");
    await windows.update("window-1", {
      activeLandingDraftId: draft.id,
      landingDrafts: [draft],
    });
    const eligibility = vi.spyOn(main.service, "legacyLandingEligibility");
    const migration = main.bridge.landingMigration;
    if (migration === null) throw new Error("no landing migration");
    try {
      // The Clear's ledger rename lands; its folder sync fails.
      failSync = true;
      void main.service.clear({ requestId: "unproven-clear" });
      await main.service.flush();
      // As main does once a window's account load answers.
      migration.accountBound(ALICE, () => true);
      await waitFor(() => expect(eligibility).toHaveBeenCalled());
      await expect(eligibility.mock.results[0]?.value).resolves.toBe("pending");
      expect(windows.get("window-1").landingDrafts[0].settings).toEqual(TERRA);
    } finally {
      await main.close();
    }
  });

  it("resolves a late host successor through its original pick after Chromium storage is gone", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const projection = await attachDraftWindow(main);
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId="intermediate" />
          <LandingRunSelection draftId="late" />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, ALICE);
      act(() => mirrorHostListing([hostDraft("original", null)], []));
      await waitFor(() => expect(savedDraft("original").id).toBe("original"));
      const beforePick = savedDraft("original").generation;
      act(() =>
        useLandingDraftStore.getState().setDraftSettings("original", TERRA),
      );
      expect(savedDraft("original").generation).toBe(beforePick);
      await main.flush();
      act(() =>
        mirrorHostListing(
          [hostDraft("intermediate", "original")],
          ["original"],
        ),
      );
      expect(await screen.findByText("terra low")).toBeTruthy();
      act(() => mirrorHostListing([], ["intermediate"]));
      await waitFor(() =>
        expect(useLandingDraftStore.getState().drafts).toEqual([]),
      );
      await projection.flush();
      projection.dispose();
      setLandingDraftDesktopProjectionBridge(null);
      useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
      localStorage.clear();
      await attachDraftWindow(main);
      await switchAccount(main, BOB);
      await switchAccount(main, ALICE);
      act(() => mirrorHostListing([hostDraft("late", "intermediate")], []));
      await waitFor(() => expect(savedDraft("late").id).toBe("late"));
      expect(screen.getByText("terra low")).toBeTruthy();
    } finally {
      releaseDraftMirrorSession(HOST);
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });

  it("retries an upgrade when the first source write is refused without a new window or admission event", async () => {
    const main = await DesktopStateTestMain.create();
    const logger = { warn: vi.fn(), error: vi.fn() };
    const filePath = join(main.directory, "desktop-windows.json");
    const disk = new DesktopStateStore({ filePath, logger });
    await disk.load();
    const windows = new PerWindowState(disk);
    main.attachSavedLandingWindows(windows, disk);
    const draft = oldWindowDraft("old-draft-retry");
    await windows.update("window-1", {
      activeLandingDraftId: draft.id,
      landingDrafts: [draft],
    });
    const failed = Promise.withResolvers<void>();
    vi.spyOn(disk, "claimLegacyLandingAccount").mockImplementationOnce(() => {
      failed.resolve();
      return Promise.reject(new Error("source write refused"));
    });
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-1", patch),
    });
    try {
      await openDesktopPreferences(main.bridge);
      setLandingDraftDesktopProjectionBridge(projection);
      act(() => {
        applyLandingDraftDesktopProjection(windows.get("window-1"));
      });
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={draft.id} />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, ALICE);
      await failed.promise;
      expect(await screen.findByText("terra low")).toBeTruthy();
      await waitFor(async () => {
        await projection.flush();
        expect(windows.get("window-1").landingDrafts[0].settings).toBeNull();
      });
    } finally {
      cleanup();
      bindAccountPreferences(null);
      setLandingDraftDesktopProjectionBridge(null);
      projection.dispose();
      await main.close();
    }
  });

  it("retains ambiguous host deletions and preserves picks in both successor orderings", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const projection = await attachDraftWindow(main);
      const originals = ["removed", "late-replacement", "early-replacement"];
      const late = hostDraft("late-successor", originals[1]);
      const early = hostDraft("early-successor", originals[2]);
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={early.draftId} />
          <LandingRunSelection draftId={late.draftId} />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, ALICE);
      const first = originals.map((id) => hostDraft(id, null));
      act(() => mirrorHostListing(first, []));
      await waitFor(() =>
        expect(useLandingDraftStore.getState().drafts).toHaveLength(3),
      );
      act(() => {
        const store = useLandingDraftStore.getState();
        store.setDraftSettings(originals[0], SETTINGS);
        store.setDraftSettings(originals[1], ALICE_DRAFT);
        store.setDraftSettings(originals[2], TERRA);
      });
      await main.service.flush();
      act(() => mirrorHostListing([early], originals));
      await waitFor(() =>
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toEqual([early.draftId]),
      );
      act(() => mirrorHostListing([early, late], originals));
      await waitFor(() =>
        expect(screen.getByText("alice-draft-model medium")).toBeTruthy(),
      );
      expect(screen.getByText("terra low")).toBeTruthy();

      await projection.flush();
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now + 30 * 24 * 60 * 60 * 1000);
      await switchAccount(main, BOB);
      await switchAccount(main, ALICE);
      expect(screen.getByText("alice-draft-model medium")).toBeTruthy();
      expect(screen.getByText("terra low")).toBeTruthy();
      await main.flush();
      const records = await freshAccountRecords(main, ALICE);
      expect(
        records?.records["traycer-gui-app:composer-run-settings"]?.value,
      ).toMatchObject({
        state: {
          landingRunSettingsByDraftId: {
            [originals[1]]: { settings: ALICE_DRAFT },
            [originals[2]]: { settings: TERRA },
          },
        },
      });
      expect(
        records?.records["traycer-gui-app:composer-run-settings"]?.value,
      ).toMatchObject({
        state: {
          landingRunSettingsByDraftId: {
            [originals[0]]: { settings: SETTINGS },
          },
        },
      });
    } finally {
      releaseDraftMirrorSession(HOST);
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });

  it("drops picks from closed empty drafts and from permanently deleted drafts", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      const projection = await attachDraftWindow(main);
      const liveId = withText();
      const deletedUnderBob = withText();
      render(
        <AccountPreferencesGate>
          <LandingRunSelection draftId={liveId} />
        </AccountPreferencesGate>,
      );
      await switchAccount(main, ALICE);
      const store = useLandingDraftStore.getState();
      act(() => {
        store.setDraftSettings(liveId, ALICE_DRAFT);
        store.setDraftSettings(deletedUnderBob, SETTINGS);
        for (let index = 0; index < 4; index += 1) {
          store.closeDraft(store.createDraft(TERRA));
        }
        const deleted = withText();
        store.setDraftSettings(deleted, SETTINGS);
        store.deleteDraft(deleted);
      });
      await projection.flush();
      await main.service.flush();
      const stillAlice = await freshAccountRecords(main, ALICE);
      expect(
        stillAlice?.records["traycer-gui-app:composer-run-settings"]?.value,
      ).toHaveProperty(["state", "landingRunSettingsByDraftId"], {
        [liveId]: { settings: ALICE_DRAFT, followsDefault: true },
        [deletedUnderBob]: { settings: SETTINGS, followsDefault: true },
      });
      await switchAccount(main, BOB);
      act(() => {
        const deleted = deleteLandingDraftRow(
          savedDraft(deletedUnderBob),
          null,
          null,
        );
        if (!deleted.deleted || deleted.expireUndo === undefined)
          throw new Error("Undo expiration unavailable");
        deleted.expireUndo();
      });
      await projection.flush();
      await switchAccount(main, ALICE);
      expect(screen.getByText("alice-draft-model medium")).toBeTruthy();
      expect(
        Object.keys(
          useComposerRunSettingsStore.getState().landingRunSettingsByDraftId,
        ),
      ).toEqual([liveId]);
    } finally {
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });
});
