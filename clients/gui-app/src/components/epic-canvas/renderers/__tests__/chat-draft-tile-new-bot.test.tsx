import {
  bodySeam,
  claudeCatalog,
  CLAUDE_SETTINGS,
  doc,
  endDraftTileCase,
  EPIC,
  HOST,
  locks,
  mountDraftTile,
  mountDraftTileRig,
  startDraftTileCase,
  USER,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import type { ComponentProps } from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  WorktreeFolderIntent,
  WorktreeGetBindingResponse,
} from "@traycer/protocol/host/worktree-schemas";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { untilClockless } from "@/__tests__/until-clockless";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type * as HostWorkspaceSelector from "@/components/home/host-workspace-selector/host-workspace-selector";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { CHECKING_WORKSPACE_FOLDER_HINT } from "@/lib/composer/workspace-composer-availability";
import {
  selectEpicRunSettingsEntry,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  editChatDraft,
  readChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";
import {
  useWorkspaceFoldersStore,
  type WorkspaceFolderInfo,
} from "@/stores/workspace/workspace-folders-store";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";

type WorkspaceControlsProps = ComponentProps<
  typeof HostWorkspaceSelector.ActiveHostWorkspaceControls
>;

const controlsSeam = vi.hoisted(
  (): { latest: WorkspaceControlsProps | null } => ({ latest: null }),
);

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  async (importOriginal) => ({
    ...(await importOriginal<typeof HostWorkspaceSelector>()),
    ActiveHostWorkspaceControls: (props: WorkspaceControlsProps) => {
      controlsSeam.latest = props;
      return null;
    },
  }),
);

const HOST_B = "host-draft-tile-b";
const HOST_C = "host-draft-tile-c";

function remoteHost(hostId: string): HostDirectoryEntry {
  return { ...mockRemoteHostEntry, hostId, version: MINIMUM_HOST_VERSION };
}

// What the composer picks when nothing carried over names an offered model.
const CATALOG_DEFAULT_MODEL = "catalog-default-model";

const NO_BINDING = { binding: null, missingWorktreePaths: [] };

function settingsFor(model: string): ChatRunSettings {
  return { ...CLAUDE_SETTINGS, model };
}

function folder(
  hostId: string,
  path: string,
  name: string,
): WorkspaceFolderInfo {
  return { path, name, repoIdentifier: null, hostId };
}

function composerBody(): ComposerBodyProps {
  if (bodySeam.latestProps === null) throw new Error("no composer yet");
  return bodySeam.latestProps;
}

function controls(): WorkspaceControlsProps {
  if (controlsSeam.latest === null) throw new Error("no computer controls");
  return controlsSeam.latest;
}

function runSettings(): ChatRunSettings {
  return buildChatRunSettings(composerBody().toolbarStore.getState());
}

function switchComputer(hostId: string): void {
  const scope = controls().hostScope;
  if (scope.kind !== "selected") throw new Error("no computer to pick");
  act(() => {
    scope.onSelect(hostId);
  });
}

function seedFolders(): ReadonlyArray<string> {
  return controlsSeam.latest?.workspaceSeed?.folders ?? [];
}

function tiles(rig: MountedTileRig) {
  return Object.values(
    useEpicCanvasStore.getState().canvasByTabId[rig.tabId]?.tilesByInstanceId ??
      {},
  );
}

beforeEach(() => {
  startDraftTileCase();
  controlsSeam.latest = null;
});

afterEach(endDraftTileCase);

describe("ChatDraftTile New bot draft", () => {
  it("offers no computer or folder controls on a thread draft", async () => {
    await mountDraftTile(() => Promise.resolve(), [], {});
    await untilClockless(() => bodySeam.latestProps !== null);

    expect(composerBody().workspaceControls).toBeNull();
  });

  it("seeds the picker from the latest conversation on the selected computer, else from that computer's folders", async () => {
    const folderRead = Promise.withResolvers<WorktreeGetBindingResponse>();
    const { messenger } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B)],
      rows: [
        chatProjection("chat-a", { hostId: HOST, userId: USER, createdAt: 1 }),
        chatProjection("chat-b", {
          hostId: HOST_B,
          userId: USER,
          createdAt: 2,
        }),
      ],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
        const folders = useWorkspaceFoldersStore.getState();
        folders.addResolvedFolders(HOST, [folder(HOST, "/a/bucket", "bucket")]);
        folders.addResolvedFolders(HOST_B, [
          folder(HOST_B, "/b/bucket", "bucket"),
        ]);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"]),
        "worktree.getBinding": (params) =>
          params.ownerId === "chat-a" ? folderRead.promise : NO_BINDING,
      },
    });

    await untilClockless(
      () =>
        messenger.calls.some((call) => call.method === "worktree.getBinding") &&
        messenger.phases.some(
          (phase) =>
            phase.kind === "response" &&
            phase.method === "agent.gui.listModels",
        ),
    );
    expect(composerBody().workspaceDisabledHint).toBe(
      CHECKING_WORKSPACE_FOLDER_HINT,
    );
    expect(composerBody().canSubmit).toBe(false);

    folderRead.resolve({
      binding: {
        entries: [
          {
            workspacePath: "/a/repo",
            mode: "local",
            repoIdentifier: null,
            worktreePath: null,
            branch: "main",
            isPrimary: true,
            isImported: false,
            setupState: "succeeded",
            setupTerminalSessionId: null,
            setupExitCode: null,
            setupFailedAt: null,
            createdAt: 1,
            ownedSubmodules: [],
          },
        ],
      },
      missingWorktreePaths: [],
    });
    await untilClockless(() => composerBody().canSubmit);
    expect(controls().workspaceSeed).toEqual({
      folders: ["/a/repo"],
      folderInfoByPath: { "/a/repo": folder(HOST, "/a/repo", "repo") },
      primaryPath: "/a/repo",
    });
    expect(controls().seedIntent).toEqual({
      entries: [
        {
          kind: "local",
          workspacePath: "/a/repo",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    });

    const oldStagingKey = controls().stagingKey;
    act(() => {
      useSeededWorkspaceSnapshotStore.getState().setSnapshot(oldStagingKey, {
        folders: ["/a/added"],
        folderInfoByPath: { "/a/added": folder(HOST, "/a/added", "added") },
        primaryPath: "/a/added",
      });
    });
    switchComputer(HOST_B);
    expect(
      useSeededWorkspaceSnapshotStore.getState().snapshotByKey[
        worktreeStagingKeyString(oldStagingKey)
      ],
    ).toBeUndefined();
    await untilClockless(
      () =>
        seedFolders().includes("/b/bucket") &&
        composerBody().workspaceDisabledHint === null,
    );
    expect(controls().workspaceSeed?.folders).toEqual(["/b/bucket"]);
    expect(controls().seedIntent).toBeNull();
  });

  it("carries run settings from the selected computer's last run in the task, then its last run anywhere, then its latest conversation", async () => {
    const { messenger } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B)],
      rows: [
        chatProjection("chat-a", {
          hostId: HOST,
          userId: USER,
          createdAt: 1,
          settings: { ...settingsFor("conversation-model"), ultracode: true },
        }),
        chatProjection("chat-b", {
          hostId: HOST_B,
          userId: USER,
          createdAt: 2,
          settings: settingsFor("other-conversation-model"),
        }),
      ],
      prepareDraft: () => {
        const runs = useComposerRunSettingsStore.getState();
        runs.setEpicRunSettings(EPIC, HOST_B, settingsFor("other-epic"), 1);
        runs.setGlobalRunSettings(HOST_B, settingsFor("other-global"), 1);
        return Promise.resolve();
      },
      handlers: {
        ...claudeCatalog([
          CATALOG_DEFAULT_MODEL,
          "conversation-model",
          "other-conversation-model",
          "global-model",
          "other-global",
          "epic-model",
          "other-epic",
        ]),
        "worktree.getBinding": () => NO_BINDING,
        "providers.list": () => ({
          providers: [
            providerState({
              providerId: "claude-code",
              authStatus: "authenticated",
              profiles: [
                legacyProfile({
                  profileId: "work",
                  label: "Work",
                  kind: "managed",
                  enabled: true,
                  authStatus: "authenticated",
                }),
              ],
            }),
          ],
          native: null,
        }),
      },
    });

    await untilClockless(
      () =>
        runSettings().model === "conversation-model" &&
        messenger.phases.some(
          (phase) =>
            phase.kind === "response" && phase.method === "providers.list",
        ),
    );
    expect(runSettings().ultracode).toBe(false);

    act(() => {
      useComposerRunSettingsStore
        .getState()
        .setGlobalRunSettings(
          HOST,
          { ...settingsFor("global-model"), profileId: "work" },
          2,
        );
    });
    await untilClockless(() => runSettings().model === "global-model");
    expect(runSettings().profileId).toBe("work");

    act(() => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(
          EPIC,
          HOST,
          { ...settingsFor("epic-model"), profileId: "gone" },
          3,
        );
    });
    await untilClockless(() => runSettings().model === "epic-model");
    // The saved choice: the account a turn runs with also falls back by itself.
    expect(
      composerBody().toolbarStore.getState().values.selection.profileId,
    ).toBeNull();
  });

  it("switches a New bot with no other bot to another computer in place, and its first Send runs there", async () => {
    const picked: WorktreeFolderIntent = {
      kind: "worktree",
      workspacePath: "/b/repo",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new",
        name: "draft-branch",
        source: "main",
        carryUncommittedChanges: false,
      },
      scripts: null,
    };
    const rig = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B)],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        const runs = useComposerRunSettingsStore.getState();
        runs.setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
        runs.setGlobalRunSettings(HOST_B, settingsFor("model-older"), 1);
        runs.setEpicRunSettings(EPIC, HOST_B, settingsFor("model-b"), 1);
        useWorkspaceFoldersStore
          .getState()
          .addResolvedFolders(HOST_B, [folder(HOST_B, "/b/repo", "repo")]);
      },
      handlers: {
        ...claudeCatalog([
          CATALOG_DEFAULT_MODEL,
          "model-a",
          "model-older",
          "model-b",
        ]),
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });
    const { draft, messenger } = rig;
    const pinKey = newConversationSurfaceKey(EPIC);

    await untilClockless(() => runSettings().model === "model-a");
    expect(controls().disabled).toBe(false);
    expect(controls().hostScope).toMatchObject({
      kind: "selected",
      hostId: HOST,
    });

    switchComputer(HOST_B);
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.hostId === HOST_B &&
        runSettings().model === "model-b" &&
        composerBody().canSubmit,
    );
    expect((await readChatDraft(USER, draft.id))?.hostId).toBe(HOST_B);
    expect(tiles(rig)).toMatchObject([{ type: "chat-draft", hostId: HOST_B }]);
    expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
      HOST_B,
    );
    expect(bodySeam.mounts).toBe(1);
    expect(controls().stagingKey.hostId).toBe(HOST_B);
    expect(seedFolders()).toEqual(["/b/repo"]);
    const scope = controls().hostScope;
    expect(
      scope.kind === "selected" ? scope.hostClient?.getActiveHostId() : null,
    ).toBe(HOST_B);

    const stagingKey = controls().stagingKey;
    const stagingId = worktreeStagingKeyString(stagingKey);
    act(() => {
      useWorktreeIntentStagingStore.getState().stageEntry(stagingKey, picked);
      useSeededWorkspaceSnapshotStore.getState().setSnapshot(stagingKey, {
        folders: ["/b/repo", "/b/added"],
        folderInfoByPath: {
          "/b/repo": folder(HOST_B, "/b/repo", "repo"),
          "/b/added": folder(HOST_B, "/b/added", "added"),
        },
        primaryPath: "/b/repo",
      });
      // Another create moved the task's pin after the switch.
      useSurfaceHostSelectionStore.getState().setSelection(pinKey, HOST);
    });
    await untilClockless(() => composerBody().canSubmit);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () =>
        tiles(rig).some((tile) => tile?.type === "chat") &&
        (locks?.heldNames().length ?? 0) === 0,
    );

    const intent = {
      entries: [
        picked,
        {
          kind: "local",
          workspacePath: "/b/added",
          repoIdentifier: null,
          isPrimary: false,
        },
      ],
    };
    const creates = messenger.calls.filter(
      (call) => call.method === "epic.createChat",
    );
    expect(creates.map((call) => call.authority.endpoint.hostId)).toEqual([
      HOST_B,
    ]);
    expect(creates[0].params).toMatchObject({
      hostId: HOST_B,
      settings: { model: "model-b" },
      workspaceMode: "inherit",
      worktreeIntent: intent,
      deferWorktreeProvisioning: true,
    });

    const runs = useComposerRunSettingsStore.getState();
    expect(runs.getGlobalRunSettings(HOST_B)).toMatchObject({
      model: "model-b",
    });
    expect(runs.getGlobalRunSettings(HOST)).toMatchObject({
      model: "model-a",
    });
    expect(
      selectEpicRunSettingsEntry(runs, EPIC, HOST_B)?.updatedAt,
    ).toBeGreaterThan(1);
    expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
      HOST_B,
    );
    expect(
      useWorktreeIntentMemoryStore.getState().getEpicIntent(EPIC, HOST_B),
    ).toEqual(intent);
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[stagingId],
    ).toBeUndefined();
    expect(
      useSeededWorkspaceSnapshotStore.getState().snapshotByKey[stagingId],
    ).toBeUndefined();
    expect(tiles(rig)).toMatchObject([
      { type: "chat", id: draft.chatId, hostId: HOST_B },
    ]);
  });

  it("sends to the last computer chosen when Send is pressed before the switches are saved", async () => {
    const { draft, messenger } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B), remoteHost(HOST_C)],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        const runs = useComposerRunSettingsStore.getState();
        runs.setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
        runs.setGlobalRunSettings(HOST_C, settingsFor("model-c"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a", "model-c"]),
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });
    await untilClockless(() => composerBody().canSubmit);

    switchComputer(HOST_B);
    switchComputer(HOST_C);
    expect(useChatDrafts.getState().get(draft.id)?.hostId).toBe(HOST);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () =>
        (messenger.calls.some((call) => call.method === "epic.createChat") ||
          screen.queryByRole("alert") !== null) &&
        (locks?.heldNames().length ?? 0) === 0,
    );

    const create = messenger.calls.find(
      (call) => call.method === "epic.createChat",
    );
    expect(create?.authority.endpoint.hostId).toBe(HOST_C);
    expect(create?.params).toMatchObject({
      hostId: HOST_C,
      settings: { model: "model-c" },
      workspaceMode: "folderless",
    });
  });
});
