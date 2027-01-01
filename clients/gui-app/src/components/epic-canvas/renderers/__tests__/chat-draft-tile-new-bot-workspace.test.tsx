import {
  controlsSeam,
  HOST_B,
  HOST_C,
  remoteHost,
  CATALOG_DEFAULT_MODEL,
  NO_BINDING,
  settingsFor,
  composerBody,
  controls,
  runSettings,
  switchComputer,
  answered,
  claudeSignedInWithWorkAccount,
  tiles,
} from "./chat-draft-tile-new-bot-support";
import {
  bodySeam,
  claudeCatalog,
  doc,
  EPIC,
  HOST,
  locks,
  mountDraftTileRig,
  USER,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { queryKeys } from "@/lib/query-keys";
import { act, fireEvent, screen } from "@testing-library/react";
import * as lastPick from "@/stores/composer/account-last-pick-store";
import { describe, expect, it, vi } from "vitest";
import type { CreateChatRequestV18 } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  WorktreeFolderIntent,
  WorktreeGetBindingResponse,
} from "@traycer/protocol/host/worktree-schemas";
import { untilClockless } from "@/__tests__/until-clockless";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CHECKING_WORKSPACE_FOLDER_HINT } from "@/lib/composer/workspace-composer-availability";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import {
  selectEpicRunSettingsEntry,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  changeChatDraft,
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

function folder(
  hostId: string,
  path: string,
  name: string,
): WorkspaceFolderInfo {
  return { path, name, repoIdentifier: null, hostId };
}

/** `paths` bound to a conversation as local folders, the first primary. */
function boundTo(paths: ReadonlyArray<string>): WorktreeGetBindingResponse {
  return {
    binding: {
      entries: paths.map((workspacePath, index) => ({
        workspacePath,
        mode: "local",
        repoIdentifier: null,
        worktreePath: null,
        branch: "main",
        isPrimary: index === 0,
        isImported: false,
        setupState: "succeeded",
        setupTerminalSessionId: null,
        setupExitCode: null,
        setupFailedAt: null,
        createdAt: 1,
        ownedSubmodules: [],
      })),
    },
    missingWorktreePaths: [],
  };
}

/** Folders on `HOST` as the picker reports them, the first primary. */
function selectionOf(
  paths: ReadonlyArray<string>,
): LandingDraftWorkspaceSnapshot {
  return {
    folders: paths,
    folderInfoByPath: Object.fromEntries(
      paths.map((path) => [
        path,
        folder(HOST, path, workspaceFolderName(path)),
      ]),
    ),
    primaryPath: paths.length === 0 ? null : paths[0],
  };
}

/** Reports a folder edit the way the computer controls do. */
function editFolders(selection: LandingDraftWorkspaceSnapshot): void {
  const report = controls().onSeededWorkspaceEdit;
  if (!report) throw new Error("the controls report no folder edits");
  act(() => {
    report(selection);
  });
}

function savedSelection(draftId: string): LandingDraftWorkspaceSnapshot | null {
  return useChatDrafts.getState().get(draftId)?.workspace ?? null;
}

function seedFolders(): ReadonlyArray<string> {
  return controlsSeam.latest?.workspaceSeed?.folders ?? [];
}

// Only the switches and folder writes should still be pending at the press.
async function cacheAccountsOnLastComputer(
  queryClient: MountedTileRig["queryClient"],
): Promise<void> {
  await queryClient.fetchQuery({
    queryKey: queryKeys.hostMethod<HostRpcRegistry, "providers.list">(
      HOST_C,
      "providers.list",
      { native: null },
    ),
    queryFn: claudeSignedInWithWorkAccount,
    meta: { hostRpcMethod: "providers.list" },
  });
}

describe("ChatDraftTile New bot draft", () => {
  it("seeds the picker from the latest conversation on the selected computer, else from that computer's folders", async () => {
    const folderRead = Promise.withResolvers<WorktreeGetBindingResponse>();
    const { draft, messenger } = await mountDraftTileRig({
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
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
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

    folderRead.resolve(boundTo(["/a/repo"]));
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
    // Only a folder edit saves a selection, so the seed stays live until then.
    expect(await readChatDraft(USER, draft.id)).toMatchObject({
      workspace: null,
      revision: draft.revision,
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
        ...claudeCatalog(
          [CATALOG_DEFAULT_MODEL, "model-a", "model-older", "model-b"],
          [],
        ),
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });
    const { draft, messenger } = rig;
    const pinKey = newBotSurfaceKey(EPIC);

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
    // A pick stays on the draft: the task's next bot is not told.
    expect((await readChatDraft(USER, draft.id))?.hostChosenBy).toBe("person");
    expect(
      useSurfaceHostSelectionStore.getState().selections[pinKey],
    ).toBeUndefined();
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
      // A host chosen for the task's next bot after the switch.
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
    // The draft had a host of its own, so its create leaves that pin for the next bot.
    expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
      HOST,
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
    const record = vi.spyOn(lastPick, "recordAccountLastPick");
    const { draft, messenger, queryClient } = await mountDraftTileRig({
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
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a", "model-c"], []),
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });
    await untilClockless(() => composerBody().canSubmit);

    await cacheAccountsOnLastComputer(queryClient);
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
    expect(record.mock.calls.map(([settings]) => settings.model)).toContain(
      "model-c",
    );
  });

  it.each([
    {
      change: "with one folder swapped for another",
      selection: selectionOf(["/a/repo", "/a/added"]),
      workspaceMode: "inherit",
      worktreeIntent: {
        entries: [
          {
            kind: "local",
            workspacePath: "/a/repo",
            repoIdentifier: null,
            isPrimary: true,
          },
          {
            kind: "local",
            workspacePath: "/a/added",
            repoIdentifier: null,
            isPrimary: false,
          },
        ],
      },
    },
    {
      change: "with another folder made primary",
      selection: {
        ...selectionOf(["/a/repo", "/a/other"]),
        primaryPath: "/a/other",
      },
      workspaceMode: "inherit",
      worktreeIntent: {
        entries: [
          {
            kind: "local",
            workspacePath: "/a/repo",
            repoIdentifier: null,
            isPrimary: false,
          },
          {
            kind: "local",
            workspacePath: "/a/other",
            repoIdentifier: null,
            isPrimary: true,
          },
        ],
      },
    },
    {
      change: "with every folder removed",
      selection: selectionOf([]),
      workspaceMode: "folderless",
      worktreeIntent: undefined,
    },
  ])(
    "restores a selection $change after a reload, over the latest conversation's older folders, and sends it",
    async ({ selection, workspaceMode, worktreeIntent }) => {
      const sent = Promise.withResolvers<CreateChatRequestV18>();
      const rig = await mountDraftTileRig({
        thread: null,
        remoteHosts: [],
        rows: [
          chatProjection("chat-a", {
            hostId: HOST,
            userId: USER,
            createdAt: 1,
          }),
        ],
        prepareDraft: async (created) => {
          await editChatDraft(created, { content: doc("build it") });
          useComposerRunSettingsStore
            .getState()
            .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
        },
        handlers: {
          ...claudeCatalog(["model-a"], []),
          "worktree.getBinding": () => boundTo(["/a/repo", "/a/other"]),
          "epic.createChat": (request) => {
            sent.resolve(request);
            return { chatId: request.chatId, resolution: "created" };
          },
        },
      });
      const { draft, messenger } = rig;
      await untilClockless(() => bodySeam.latestProps?.canSubmit === true);
      expect(seedFolders()).toEqual(["/a/repo", "/a/other"]);

      editFolders(selection);
      await untilClockless(() => savedSelection(draft.id) !== null);
      expect((await readChatDraft(USER, draft.id))?.workspace).toEqual(
        selection,
      );

      controlsSeam.latest = null;
      const answeredBefore = answered(messenger, "worktree.getBinding");
      rig.reload();
      await untilClockless(
        () =>
          answered(messenger, "worktree.getBinding") > answeredBefore &&
          bodySeam.latestProps?.canSubmit === true,
      );
      expect(controls().workspaceSeed).toEqual(selection);

      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      const request = await sent.promise;
      expect(request.workspaceMode).toBe(workspaceMode);
      expect(request.worktreeIntent).toEqual(worktreeIntent);
      await untilClockless(() => locks?.heldNames().length === 0);
    },
  );

  it("drops the saved folder selection when the draft moves to another computer", async () => {
    const { draft } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B)],
      rows: [
        chatProjection("chat-a", { hostId: HOST, userId: USER, createdAt: 1 }),
      ],
      prepareDraft: () => {
        useWorkspaceFoldersStore
          .getState()
          .addResolvedFolders(HOST_B, [folder(HOST_B, "/b/bucket", "bucket")]);
        return Promise.resolve();
      },
      handlers: { "worktree.getBinding": () => boundTo(["/a/repo"]) },
    });
    await untilClockless(() => seedFolders().includes("/a/repo"));
    editFolders(selectionOf(["/a/added"]));
    await untilClockless(() => savedSelection(draft.id) !== null);

    switchComputer(HOST_B);
    // Already the new computer's folders while the switch is still being saved.
    expect(seedFolders()).toEqual(["/b/bucket"]);
    await untilClockless(
      () => useChatDrafts.getState().get(draft.id)?.hostId === HOST_B,
    );

    expect((await readChatDraft(USER, draft.id))?.workspace).toBeNull();
    expect(seedFolders()).toEqual(["/b/bucket"]);
  });

  // One edit has to wait for the switches' writes; with more, the last is still
  // queued after those writes, and Send has to wait for it.
  it.each([
    { edits: "one edit", earlierEdits: [] },
    { edits: "several edits", earlierEdits: ["/c/first", "/c/second"] },
  ])(
    "saves and sends the folders left by $edits on the last of two computers when Send is pressed before anything is saved",
    async ({ earlierEdits }) => {
      const savedAtSend =
        Promise.withResolvers<LandingDraftWorkspaceSnapshot | null>();
      const { draft, messenger, queryClient } = await mountDraftTileRig({
        thread: null,
        remoteHosts: [remoteHost(HOST_B), remoteHost(HOST_C)],
        rows: [],
        prepareDraft: async (created) => {
          await editChatDraft(created, { content: doc("build it") });
          const runs = useComposerRunSettingsStore.getState();
          runs.setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
          runs.setGlobalRunSettings(HOST_C, settingsFor("model-a"), 1);
          useWorkspaceFoldersStore
            .getState()
            .addResolvedFolders(HOST_C, [
              folder(HOST_C, "/c/bucket", "bucket"),
            ]);
        },
        handlers: {
          ...claudeCatalog(["model-a"], []),
          "epic.createChat": (request) => {
            savedAtSend.resolve(savedSelection(draft.id));
            return { chatId: request.chatId, resolution: "created" };
          },
        },
      });
      await untilClockless(() => composerBody().canSubmit);

      await cacheAccountsOnLastComputer(queryClient);
      switchComputer(HOST_B);
      switchComputer(HOST_C);
      expect(seedFolders()).toEqual(["/c/bucket"]);
      earlierEdits.forEach((path) => {
        editFolders(selectionOf([path]));
      });
      const emptied = selectionOf([]);
      editFolders(emptied);
      expect(seedFolders()).toEqual([]);
      expect(useChatDrafts.getState().get(draft.id)?.hostId).toBe(HOST);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));

      expect(await savedAtSend.promise).toEqual(emptied);
      expect(
        messenger.calls.find((call) => call.method === "epic.createChat")
          ?.params,
      ).toMatchObject({ hostId: HOST_C, workspaceMode: "folderless" });
      await untilClockless(() => locks?.heldNames().length === 0);
    },
  );

  it("does not bring back folders picked before the draft left the computer and returned to it", async () => {
    const savedAtSend =
      Promise.withResolvers<LandingDraftWorkspaceSnapshot | null>();
    const { draft, messenger } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B)],
      rows: [
        chatProjection("chat-a", { hostId: HOST, userId: USER, createdAt: 1 }),
      ],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog(["model-a"], []),
        "worktree.getBinding": () => boundTo(["/a/repo"]),
        "epic.createChat": (request) => {
          savedAtSend.resolve(savedSelection(draft.id));
          return { chatId: request.chatId, resolution: "created" };
        },
      },
    });
    await untilClockless(() => composerBody().canSubmit);

    // Several edits, so the last is still queued behind the others' writes
    // when the draft is back on the computer it was made on.
    editFolders(selectionOf(["/a/first"]));
    editFolders(selectionOf(["/a/second"]));
    editFolders(selectionOf(["/a/third"]));
    switchComputer(HOST_B);
    switchComputer(HOST);
    await untilClockless(() => composerBody().canSubmit);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await savedAtSend.promise).toBeNull();
    expect(
      messenger.calls.find((call) => call.method === "epic.createChat")?.params,
    ).toMatchObject({
      worktreeIntent: { entries: [{ workspacePath: "/a/repo" }] },
    });
    await untilClockless(() => locks?.heldNames().length === 0);
  });

  it.each([
    {
      draftKind: "a draft whose host the person picked",
      chosenBy: "person" as const,
      expectedPin: HOST_C,
    },
    {
      draftKind: "a draft following the rule",
      chosenBy: "rule" as const,
      expectedPin: undefined,
    },
  ])(
    "leaves the task pin alone or clears it on a picker move for $draftKind",
    async ({ chosenBy, expectedPin }) => {
      const pinKey = newBotSurfaceKey(EPIC);
      const { draft } = await mountDraftTileRig({
        thread: null,
        remoteHosts: [remoteHost(HOST_B), remoteHost(HOST_C)],
        rows: [],
        prepareDraft: async (created) => {
          await changeChatDraft(created, (current) => ({
            ...current,
            hostChosenBy: chosenBy,
          }));
          useSurfaceHostSelectionStore.getState().setSelection(pinKey, HOST_C);
        },
        handlers: claudeCatalog([CATALOG_DEFAULT_MODEL], []),
      });
      await untilClockless(
        () => controlsSeam.latest?.hostScope.kind === "selected",
      );

      switchComputer(HOST_B);
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id)?.hostId === HOST_B,
      );

      expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
        expectedPin,
      );
    },
  );
});
