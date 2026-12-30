import {
  clearPrestartHosts,
  installPrestartHost,
} from "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import { FakePrestartClient } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import {
  bodySeam,
  claudeCatalog,
  CLAUDE_SETTINGS,
  doc,
  endDraftTileCase,
  EPIC,
  HOST,
  locks,
  mountDraftTileRig,
  pickerSeam,
  startDraftTileCase,
  useDictationSeam,
  USER,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { queryKeys } from "@/lib/query-keys";
import { ACCOUNT_PROBE_WAIT_MS } from "@/hooks/providers/use-signed-out-terminal-default-account";
import type { ComponentProps } from "react";
import { File as NodeFile } from "node:buffer";
import { defaultScheduler, notifyManager } from "@tanstack/react-query";
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { CreateChatRequestV18 } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ProviderManagedInstallState } from "@traycer/protocol/host/provider-schemas";
import type {
  WorktreeFolderIntent,
  WorktreeGetBindingResponse,
} from "@traycer/protocol/host/worktree-schemas";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { untilClockless } from "@/__tests__/until-clockless";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type * as HostWorkspaceSelector from "@/components/home/host-workspace-selector/host-workspace-selector";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { hostNotConnectedLine } from "@/lib/composer/landing-placement";
import { CHECKING_WORKSPACE_FOLDER_HINT } from "@/lib/composer/workspace-composer-availability";
import {
  listedComputerEntry,
  stoppedSandboxEntry,
} from "@/lib/host/test-support/listed-computer-entries";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  deviceFile,
  docOfDeviceFiles,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import { sendDraftOnceReady } from "@/hooks/composer/use-send-once-ready";
import { commitSelection } from "@/stores/composer/commit-selection";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  selectEpicRunSettingsEntry,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  changeChatDraft,
  editChatDraft,
  readChatDraft,
  recordDraftPick,
  setChatDraftHost,
  useChatDrafts,
  type ChatDraft,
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
import * as lastPick from "@/stores/composer/account-last-pick-store";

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
const HOST_B_LABEL = mockRemoteHostEntry.label;

function remoteHost(hostId: string): HostDirectoryEntry {
  return { ...mockRemoteHostEntry, hostId, version: MINIMUM_HOST_VERSION };
}

/** A computer whose last reported Traycer this app no longer talks to. */
function outdatedHost(hostId: string): HostDirectoryEntry {
  return { ...remoteHost(hostId), label: "Old Mac", version: "1.5.4" };
}

const OLD_MAC_NOTICE =
  "Old Mac runs an older Traycer. Update Traycer there to use it from here.";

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

/** The box's text beside a file, which the host has confirmed or not yet. */
function boxWithFile(uploadState: "pending" | null): JsonContent {
  const attrs = {
    id: "node-1",
    hash: "d".repeat(64),
    fileName: "a.zip",
    mediaType: "application/zip",
    size: "12",
    uploadState,
  };
  return {
    type: "doc",
    content: [
      ...(doc("build it").content ?? []),
      { type: "paragraph", content: [{ type: "fileAttachment", attrs }] },
    ],
  };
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

function answered(
  messenger: MockHostMessenger<HostRpcRegistry>,
  method: keyof HostRpcRegistry,
): number {
  return messenger.phases.filter(
    (phase) => phase.kind === "response" && phase.method === method,
  ).length;
}

/** Which computer each run-settings read went to, and for which conversation. */
function runSettingsReads(messenger: MockHostMessenger<HostRpcRegistry>) {
  return messenger.calls
    .filter((call) => call.method === "epic.getChatRunSettings")
    .map((call) => [call.authority.endpoint.hostId, call.params]);
}

function claudeSignedInWithWorkAccount(): ResponseOfMethod<
  HostRpcRegistry,
  "providers.list"
> {
  return {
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
  };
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
  it("lists no bot's skills, the draft belonging to none", async () => {
    await mountDraftTileRig({
      thread: null,
      remoteHosts: [],
      rows: [],
      prepareDraft: () => Promise.resolve(),
      handlers: claudeCatalog([CLAUDE_SETTINGS.model], []),
    });

    expect(pickerSeam.agentSkills).toEqual({
      epicId: EPIC,
      chat: { kind: "new", botChatId: null },
    });
  });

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
        ...claudeCatalog(
          [
            CATALOG_DEFAULT_MODEL,
            "conversation-model",
            "other-conversation-model",
            "global-model",
            "other-global",
            "epic-model",
            "other-epic",
          ],
          [],
        ),
        "worktree.getBinding": () => NO_BINDING,
        "providers.list": claudeSignedInWithWorkAccount,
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

  it("lists a computer that needs an update as such before any connection to it, and not a sleeping sandbox", async () => {
    await mountDraftTileRig({
      thread: null,
      remoteHosts: [
        stoppedSandboxEntry(listedComputerEntry(HOST_B, "Sandbox", "offline")),
        outdatedHost(HOST_C),
      ],
      rows: [],
      prepareDraft: () => Promise.resolve(),
      handlers: claudeCatalog([CATALOG_DEFAULT_MODEL], []),
    });

    await untilClockless(() => {
      const scope = controls().hostScope;
      return scope.kind === "selected" && scope.refusalByHostId.size > 0;
    });

    expect(controls().hostScope).toMatchObject({
      refusalByHostId: new Map([[HOST_C, "needs update"]]),
    });
    expect(screen.queryByText(OLD_MAC_NOTICE)).toBeNull();
  });

  it("names the task's own computer too when it needs an update, since another one can be picked", async () => {
    await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B)],
      rows: [],
      prepareDraft: () => Promise.resolve(),
      handlers: claudeCatalog([CATALOG_DEFAULT_MODEL], []),
    });

    act(() => {
      recordNegotiatedHostMethods(HOST, BASE_COMPUTER_METHODS);
    });

    expect(
      await screen.findByText(
        /runs an older Traycer\. Update Traycer there to use it from here\.$/,
      ),
    ).toBeTruthy();
  });

  it("says that the draft's computer needs an update and holds Send, until another one is picked", async () => {
    await mountDraftTileRig({
      thread: null,
      remoteHosts: [outdatedHost(HOST_B)],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        await setChatDraftHost(
          { userId: USER, id: created.id },
          HOST_B,
          "person",
        );
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
    });

    expect(await screen.findByText(OLD_MAC_NOTICE)).toBeTruthy();
    expect(composerBody().canSubmit).toBe(false);

    switchComputer(HOST);
    await untilClockless(() => composerBody().canSubmit);
    expect(screen.queryByText(OLD_MAC_NOTICE)).toBeNull();
  });

  it("holds Send with the host's own words, never Loading models, when the picked computer is not connected", async () => {
    await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B)],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        await setChatDraftHost(
          { userId: USER, id: created.id },
          HOST_B,
          "person",
        );
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
    });
    await untilClockless(() => composerBody().canSubmit);

    act(() => {
      const authority = mountTestSelectionAuthority({
        accountId: USER,
        hosts: [HOST, HOST_B].map((hostId) => ({
          hostId,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        })),
        readyComputers: [HOST],
      });
      authority.goCold(HOST_B);
    });

    await untilClockless(() => !composerBody().canSubmit);
    expect(composerBody().workspaceDisabledHint).toBe(
      hostNotConnectedLine(HOST_B_LABEL),
    );
    expect(composerBody().workspaceDisabledHint).not.toBe("Loading models…");
  });

  it("holds a new bot's first Send until its computer resolves the default account", async () => {
    const client = new FakePrestartClient("new-bot");
    installPrestartHost(HOST, client, { held: 0 });
    onTestFinished(clearPrestartHosts);
    const [work] = claudeSignedInWithWorkAccount().providers;
    let checking = true;
    const { messenger, queryClient } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("hello") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog(["model-a"], []),
        "providers.list": () => ({
          providers: [
            checking
              ? { ...providerRow("claude-code", null), authPending: true }
              : { ...work, auth: { ...work.auth, status: "unauthenticated" } },
          ],
          native: null,
        }),
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });
    await untilClockless(
      () => composerBody().workspaceDisabledHint === "Loading accounts",
    );
    expect(composerBody().canSubmit).toBe(false);
    act(() => {
      composerBody().onSubmit();
    });
    expect(composerBody().turnStarting).toBe(false);

    act(() => composerBody().onAuthoredDocumentChange?.());
    expect(client.sessions).toHaveLength(0);
    checking = false;
    await act(() => queryClient.invalidateQueries());
    await untilClockless(() => composerBody().canSubmit);
    expect(
      client.sessions.map((session) => session.params.settings.profileId),
    ).toEqual(["work"]);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const creates = () =>
      messenger.calls.filter((call) => call.method === "epic.createChat");
    await untilClockless(
      () => creates().length > 0 && (locks?.heldNames().length ?? 0) === 0,
    );
    expect(creates()).toMatchObject([
      { params: { settings: { profileId: "work" } } },
    ]);
  });

  it("holds Send while the picked agent downloads on the draft's computer, and sends once it is installed", async () => {
    let claudePack: ProviderManagedInstallState = {
      status: "downloading",
      percent: 40,
    };
    const { messenger, queryClient } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "providers.list": () => ({
          providers: [providerRow("claude-code", claudePack)],
          native: null,
        }),
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });
    const creates = () =>
      messenger.calls.filter((call) => call.method === "epic.createChat");

    await untilClockless(
      () =>
        runSettings().model === "model-a" &&
        (composerBody().workspaceDisabledHint?.startsWith("Preparing") ??
          false),
    );
    expect(composerBody().canSubmit).toBe(false);
    // The editor's Enter calls this whether or not the button is enabled.
    act(() => {
      composerBody().onSubmit();
    });
    // A Send that starts shows the turn as starting at once.
    expect(composerBody().turnStarting).toBe(false);
    expect(creates()).toHaveLength(0);

    claudePack = { status: "installed" };
    await act(() => queryClient.invalidateQueries());
    await untilClockless(() => composerBody().canSubmit);
    expect(composerBody().workspaceDisabledHint).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () => creates().length > 0 && (locks?.heldNames().length ?? 0) === 0,
    );
    expect(creates()).toHaveLength(1);
    expect(
      messenger.calls.some((call) => call.method === "epic.attachEnvironment"),
    ).toBe(false);
  });

  function installTeamDirectory() {
    const cloudCalls: string[] = [];
    const listEnvironments = vi
      .spyOn(MockRunnerHost.prototype, "listEnvironments")
      .mockImplementation(() => {
        cloudCalls.push("listEnvironments");
        return Promise.resolve({
          kind: "ok",
          list: {
            environments: [
              {
                environmentId: "env-team-target",
                ownerKind: "organization",
                ownerId: "team-target",
                roomId: "room-team-target",
                label: "Team",
                effectiveRole: "editor",
                kind: "team",
                hostCount: 1,
                providerHandle: "team-target",
              },
            ],
          },
        });
      });
    const attachTaskEnvironment = vi
      .spyOn(MockRunnerHost.prototype, "attachTaskEnvironment")
      .mockImplementation((_bearer, request) => {
        cloudCalls.push(
          `attachTaskEnvironment:${request.taskId}:${request.environmentId}`,
        );
        return Promise.resolve({ kind: "ok" });
      });
    onTestFinished(() => {
      listEnvironments.mockRestore();
      attachTaskEnvironment.mockRestore();
    });
    return { cloudCalls, attachTaskEnvironment };
  }

  it("attaches a personal task to the selected team's environment before creating its first bot", async () => {
    const attach = Promise.withResolvers<{ prepared: true }>();
    const { cloudCalls } = installTeamDirectory();
    const { messenger } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteEntry(HOST_B, sandboxFacts("team-target"))],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST_B, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "epic.attachEnvironment": () => attach.promise,
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });

    await untilClockless(() => composerBody().canSubmit);
    switchComputer(HOST_B);
    await untilClockless(() => composerBody().canSubmit);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await untilClockless(() =>
      messenger.calls.some(
        (call) =>
          call.method === "epic.attachEnvironment" ||
          call.method === "epic.createChat",
      ),
    );
    expect(
      messenger.calls.some((call) => call.method === "epic.attachEnvironment"),
    ).toBe(true);
    expect(
      messenger.calls.some((call) => call.method === "epic.createChat"),
    ).toBe(false);
    attach.resolve({ prepared: true });
    await untilClockless(() =>
      messenger.calls.some((call) => call.method === "epic.createChat"),
    );
    expect(
      messenger.calls.findIndex(
        (call) => call.method === "epic.attachEnvironment",
      ),
    ).toBeLessThan(
      messenger.calls.findIndex((call) => call.method === "epic.createChat"),
    );
    expect(cloudCalls).toEqual([
      "listEnvironments",
      "attachTaskEnvironment:epic-draft-tile:env-team-target",
    ]);
  });

  it("keeps the draft and its file when the selected team's attachment is refused", async () => {
    vi.stubGlobal("File", NodeFile);
    const file = await deviceFile("a.csv");
    const { draft, messenger } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteEntry(HOST_B, sandboxFacts("team-target"))],
      rows: [],
      prepareDraft: async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          content: docOfDeviceFiles([file]),
          files: [
            {
              hash: file.hash,
              fileName: file.fileName,
              mediaType: "text/plain",
              file: new File([file.bytes], file.fileName, {
                type: "text/plain",
              }),
            },
          ],
        }));
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST_B, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "epic.attachEnvironment": () => {
          throw new HostRpcError({
            code: "FORBIDDEN",
            message: "The task owner refused this attachment.",
            requestId: "draft-attach-refusal",
            method: "epic.attachEnvironment",
            fatalDetails: null,
          });
        },
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });

    await untilClockless(() => composerBody().canSubmit);
    switchComputer(HOST_B);
    await untilClockless(() => composerBody().canSubmit);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () =>
        messenger.calls.some(
          (call) => call.method === "epic.attachEnvironment",
        ) && (locks?.heldNames().length ?? 0) === 0,
    );

    expect(
      messenger.calls.some((call) => call.method === "epic.createChat"),
    ).toBe(false);
    expect(
      messenger.calls.some(
        (call) =>
          call.method === "drafts.findFiles" ||
          call.method === "drafts.putBlob",
      ),
    ).toBe(false);
    const savedDraft = await readChatDraft(USER, draft.id);
    expect(savedDraft?.content).toMatchObject({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "fileAttachment",
              attrs: {
                hash: file.hash,
                fileName: file.fileName,
                mediaType: "text/plain",
                uploadState: null,
              },
            },
          ],
        },
      ],
    });
    expect(savedDraft?.files).toMatchObject([
      { hash: file.hash, fileName: file.fileName },
    ]);
  });

  it("folds text after an attachment refusal and can send again without navigator.locks", async () => {
    const attachStarted = Promise.withResolvers<void>();
    installTeamDirectory();
    const firstAttach = Promise.withResolvers<{ prepared: true }>();
    const creates: CreateChatRequestV18[] = [];
    let attachCalls = 0;
    const firstText = doc("first message");
    const foldedText: JsonContent = {
      type: "doc",
      content: [
        ...(firstText.content ?? []),
        ...(doc("typed while attaching").content ?? []),
      ],
    };
    const { draft, messenger } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteEntry(HOST_B, sandboxFacts("team-target"))],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: firstText });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST_B, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "epic.attachEnvironment": () => {
          attachCalls += 1;
          if (attachCalls === 1) {
            attachStarted.resolve();
            return firstAttach.promise;
          }
          return { prepared: true };
        },
        "epic.createChat": (request) => {
          creates.push(request);
          return { chatId: request.chatId, resolution: "created" };
        },
      },
    });

    await untilClockless(() => composerBody().canSubmit);
    switchComputer(HOST_B);
    await untilClockless(() => composerBody().canSubmit);
    locks?.remove();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await attachStarted.promise;

    act(() => {
      composerBody().onDocumentChange(doc("typed while attaching"), {
        from: 1,
        to: 1,
      });
    });
    firstAttach.reject(
      new HostRpcError({
        code: "FORBIDDEN",
        message: "The task owner refused this attachment.",
        requestId: "phone-draft-attach-refusal",
        method: "epic.attachEnvironment",
        fatalDetails: null,
      }),
    );
    await untilClockless(
      () =>
        JSON.stringify(useChatDrafts.getState().get(draft.id)?.content) ===
          JSON.stringify(foldedText) && composerBody().canSubmit,
    );

    expect(
      messenger.calls.filter((call) => call.method === "epic.createChat"),
    ).toHaveLength(0);
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(foldedText);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(() => creates.length === 1);
    expect(attachCalls).toBe(2);
    expect(creates[0]?.initialMessage?.content).toEqual(foldedText);
  });

  it.each(["personal computer", "cloud bridge"] as const)(
    "returns the draft after 120 seconds when the %s never answers, and ignores its late success",
    async (stage) => {
      const ATTACH_TIMEOUT_MS = 120_000;

      const attachStarted = Promise.withResolvers<void>();
      const computerAnswer = Promise.withResolvers<{ prepared: true }>();
      const cloudAnswer = Promise.withResolvers<{ kind: "ok" }>();
      const creates: CreateChatRequestV18[] = [];
      const message = doc("keep this draft");
      const { cloudCalls: calls, attachTaskEnvironment } =
        installTeamDirectory();
      attachTaskEnvironment.mockImplementation(() => {
        attachStarted.resolve();
        return cloudAnswer.promise;
      });
      const { draft } = await mountDraftTileRig({
        thread: null,
        remoteHosts: [remoteEntry(HOST_B, sandboxFacts("team-target"))],
        rows: [],
        prepareDraft: async (created) => {
          await editChatDraft(created, { content: message });
          useComposerRunSettingsStore
            .getState()
            .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
          useComposerRunSettingsStore
            .getState()
            .setGlobalRunSettings(HOST_B, settingsFor("model-a"), 1);
        },
        handlers: {
          ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
          "epic.attachEnvironment": () => {
            if (stage === "cloud bridge") return { prepared: true };
            attachStarted.resolve();
            return computerAnswer.promise;
          },
          "epic.createChat": (request) => {
            creates.push(request);
            return { chatId: request.chatId, resolution: "created" };
          },
        },
      });

      await untilClockless(() => composerBody().canSubmit);
      switchComputer(HOST_B);
      await untilClockless(() => composerBody().canSubmit);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await attachStarted.promise;

      await act(() => vi.advanceTimersByTimeAsync(ATTACH_TIMEOUT_MS - 1));
      expect(locks?.heldNames()).toContain(draft.id);
      expect(creates).toHaveLength(0);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(locks?.heldNames()).not.toContain(draft.id);
      expect(composerBody().canSubmit).toBe(true);
      expect((await readChatDraft(USER, draft.id))?.content).toEqual(message);
      expect(creates).toHaveLength(0);

      await act(async () => {
        if (stage === "personal computer")
          computerAnswer.resolve({ prepared: true });
        else cloudAnswer.resolve({ kind: "ok" });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(calls).toEqual(
        stage === "personal computer" ? [] : ["listEnvironments"],
      );
      expect(creates).toHaveLength(0);
      expect((await readChatDraft(USER, draft.id))?.content).toEqual(message);
    },
  );

  it("keeps another window's edit and quote when a held team attachment is refused", async () => {
    const attachStarted = Promise.withResolvers<void>();
    const attach = Promise.withResolvers<{ prepared: true }>();
    const editAndQuote: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "edited in another window" }],
        },
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "quoted selection" }],
            },
          ],
        },
      ],
    };
    const { draft, messenger, reload } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteEntry(HOST_B, sandboxFacts("team-target"))],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("first window text") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST_B, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "epic.attachEnvironment": () => {
          attachStarted.resolve();
          return attach.promise;
        },
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });

    await untilClockless(() => composerBody().canSubmit);
    switchComputer(HOST_B);
    await untilClockless(() => composerBody().canSubmit);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await attachStarted.promise;

    const visibleBeforeOtherWindowEdit = useChatDrafts.getState();
    const current = await readChatDraft(USER, draft.id);
    if (current === undefined) throw new Error("expected the draft");
    await act(async () => {
      await editChatDraft(current, { content: editAndQuote });
      useChatDrafts.setState(visibleBeforeOtherWindowEdit, true);
    });
    attach.reject(
      new HostRpcError({
        code: "FORBIDDEN",
        message: "The task owner refused this attachment.",
        requestId: "draft-attach-refusal-after-edit",
        method: "epic.attachEnvironment",
        fatalDetails: null,
      }),
    );
    await untilClockless(() => locks?.heldNames().length === 0);

    expect(
      messenger.calls.some((call) => call.method === "epic.createChat"),
    ).toBe(false);
    const restored = {
      type: "doc",
      content: [
        ...(doc("first window text").content ?? []),
        ...(editAndQuote.content ?? []),
      ],
    };
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(restored);

    reload();
    await untilClockless(
      () =>
        screen.queryByTestId("draft-box")?.textContent ===
        JSON.stringify(restored),
    );
    expect(screen.getByTestId("draft-box").textContent).toBe(
      JSON.stringify(restored),
    );
  });

  it("shows the reconnect message when the selected computer leaves the directory during attachment", async () => {
    const attachStarted = Promise.withResolvers<void>();
    const attach = Promise.withResolvers<{ prepared: true }>();
    const { messenger, replaceRemoteHosts } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteEntry(HOST_B, sandboxFacts("team-target"))],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST_B, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "epic.attachEnvironment": () => {
          attachStarted.resolve();
          return attach.promise;
        },
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });

    await untilClockless(() => composerBody().canSubmit);
    switchComputer(HOST_B);
    await untilClockless(() => composerBody().canSubmit);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await attachStarted.promise;

    await replaceRemoteHosts([]);
    attach.resolve({ prepared: true });
    const alert = await screen.findByRole("alert");
    await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);

    expect(alert.textContent).toContain(
      "Reconnect to this computer and retry.",
    );
    expect(
      messenger.calls.some((call) => call.method === "epic.createChat"),
    ).toBe(false);
  });

  it("keeps a message the person changes while Send is held, and Send then sends the changed one", async () => {
    bodySeam.realBody = true;
    let claudePack: ProviderManagedInstallState = {
      status: "downloading",
      percent: 40,
    };
    const { draft, messenger, queryClient } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "providers.list": () => ({
          providers: [providerRow("claude-code", claudePack)],
          native: null,
        }),
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });
    const creates = () =>
      messenger.calls.filter((call) => call.method === "epic.createChat");
    await untilClockless(
      () =>
        runSettings().model === "model-a" &&
        (composerBody().workspaceDisabledHint?.startsWith("Preparing") ??
          false),
    );
    act(() => sendDraftOnceReady(draft.id, "full_access"));

    await userEvent.type(screen.getByTestId("composer-editor"), " now");
    claudePack = { status: "installed" };
    await act(() => queryClient.invalidateQueries());
    await untilClockless(
      () => composerBody().canSubmit || creates().length > 0,
    );
    expect(creates()).toHaveLength(0);

    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () => creates().length > 0 && (locks?.heldNames().length ?? 0) === 0,
    );
    expect(JSON.stringify(creates()[0].params)).toContain(" now");
  });

  it("cancels a held Send when voice dictation starts while the draft waits to become ready", async () => {
    let claudePack: ProviderManagedInstallState = {
      status: "downloading",
      percent: 40,
    };
    const { draft, messenger, queryClient } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "providers.list": () => ({
          providers: [providerRow("claude-code", claudePack)],
          native: null,
        }),
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });
    const creates = () =>
      messenger.calls.filter((call) => call.method === "epic.createChat");
    await untilClockless(
      () =>
        runSettings().model === "model-a" &&
        (composerBody().workspaceDisabledHint?.startsWith("Preparing") ??
          false),
    );
    act(() => sendDraftOnceReady(draft.id, "full_access"));

    act(() =>
      useDictationSeam.setState({
        dictationControl: {
          state: "recording",
          onToggle: () => undefined,
          onStop: () => undefined,
          onCancel: () => undefined,
          getStream: () => null,
        },
        dictationSessionOpen: true,
      }),
    );
    act(() =>
      useDictationSeam.setState({
        dictationControl: null,
        dictationSessionOpen: false,
      }),
    );
    claudePack = { status: "installed" };
    await act(() => queryClient.invalidateQueries());
    await untilClockless(
      () => composerBody().canSubmit || creates().length > 0,
    );

    expect(creates()).toHaveLength(0);
  });

  it("sends a message that already went out again from Retry while its agent downloads", async () => {
    let claudePack: ProviderManagedInstallState = { status: "installed" };
    const requests: CreateChatRequestV18[] = [];
    const { queryClient } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "providers.list": () => ({
          providers: [providerRow("claude-code", claudePack)],
          native: null,
        }),
        "epic.createChat": (request) => {
          requests.push(request);
          if (requests.length === 1) {
            return Promise.reject(new Error("the connection was lost"));
          }
          return { chatId: request.chatId, resolution: "created" };
        },
      },
    });
    const retry = () =>
      screen.queryByRole<HTMLButtonElement>("button", { name: "Retry" });

    await untilClockless(
      () => runSettings().model === "model-a" && composerBody().canSubmit,
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () => retry() !== null && (locks?.heldNames().length ?? 0) === 0,
    );
    expect(requests).toHaveLength(1);

    claudePack = { status: "downloading", percent: 40 };
    await act(() => queryClient.invalidateQueries());
    // A frozen request has no launch hint. Wait for the picker itself to
    // see the download before pressing Retry.
    await untilClockless(
      () => composerBody().toolbarStore.getState().pickDownloading,
    );
    expect(retry()?.disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(
      () => requests.length === 2 && (locks?.heldNames().length ?? 0) === 0,
    );
    expect(requests[1].chatId).toBe(requests[0].chatId);
    expect(requests[1].initialMessage).toEqual(requests[0].initialMessage);
  });

  it("keeps a task pin set for a later bot when Retry creates the earlier bot on its first host", async () => {
    const pinKey = newBotSurfaceKey(EPIC);
    const requests: CreateChatRequestV18[] = [];
    const rig = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B)],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        await changeChatDraft(created, (current) => ({
          ...current,
          hostChosenBy: "rule",
        }));
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "epic.createChat": (request) => {
          requests.push(request);
          if (requests.length === 1) {
            return Promise.reject(new Error("the connection was lost"));
          }
          return { chatId: request.chatId, resolution: "created" };
        },
      },
    });
    await untilClockless(
      () => runSettings().model === "model-a" && composerBody().canSubmit,
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () =>
        screen.queryByRole("button", { name: "Retry" }) !== null &&
        (locks?.heldNames().length ?? 0) === 0,
    );

    act(() => {
      useSurfaceHostSelectionStore.getState().setSelection(pinKey, HOST_B);
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(
      () =>
        tiles(rig).some((tile) => tile?.type === "chat") &&
        (locks?.heldNames().length ?? 0) === 0,
    );

    expect(requests).toHaveLength(2);
    expect(
      rig.messenger.calls
        .filter((call) => call.method === "epic.createChat")
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([HOST, HOST]);
    expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
      HOST_B,
    );
  });

  it("turns Retry off while a file is being added to a message that came back", async () => {
    const requests: CreateChatRequestV18[] = [];
    await mountDraftTileRig({
      thread: null,
      remoteHosts: [],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "epic.createChat": (request) => {
          requests.push(request);
          return Promise.reject(new Error("the connection was lost"));
        },
      },
    });
    const retry = () =>
      screen.queryByRole<HTMLButtonElement>("button", { name: "Retry" });
    const boxHolds = (uploadState: "pending" | null) => {
      act(() => {
        composerBody().onDocumentChange(boxWithFile(uploadState), {
          from: 1,
          to: 1,
        });
      });
    };

    await untilClockless(
      () => runSettings().model === "model-a" && composerBody().canSubmit,
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () => retry() !== null && (locks?.heldNames().length ?? 0) === 0,
    );
    expect(retry()?.disabled).toBe(false);

    boxHolds("pending");
    expect(composerBody().attachmentPending).toBe(true);
    expect(retry()?.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    act(() => {
      composerBody().onSubmit();
    });
    expect(composerBody().turnStarting).toBe(false);
    expect(requests).toHaveLength(1);

    boxHolds(null);
    expect(retry()?.disabled).toBe(false);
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

  it.each(["answers", "hangs"] as const)(
    "waits once for the chosen computer when its first account list %s",
    async (outcome) => {
      const list =
        Promise.withResolvers<
          ResponseOfMethod<HostRpcRegistry, "providers.list">
        >();
      const { messenger } = await mountDraftTileRig({
        thread: null,
        remoteHosts: [remoteHost(HOST_C)],
        rows: [],
        prepareDraft: async (created) => {
          await editChatDraft(created, { content: doc("hello") });
          for (const id of [HOST, HOST_C])
            useComposerRunSettingsStore
              .getState()
              .setGlobalRunSettings(id, settingsFor("model-a"), 1);
        },
        handlers: {
          ...claudeCatalog(["model-a"], []),
          "providers.list": () => list.promise,
          "epic.createChat": (request) => ({
            chatId: request.chatId,
            resolution: "created",
          }),
        },
      });
      await untilClockless(() => runSettings().model === "model-a");
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      try {
        switchComputer(HOST_C);
        expect(composerBody().canSubmit).toBe(false);
        expect(composerBody().workspaceDisabledHint).toBe("Loading accounts");
        if (outcome === "hangs") {
          await act(() =>
            vi.advanceTimersByTimeAsync(ACCOUNT_PROBE_WAIT_MS - 1),
          );
          expect(composerBody().canSubmit).toBe(false);
          await act(() => vi.advanceTimersByTimeAsync(1));
          expect(composerBody().canSubmit).toBe(true);
          return;
        }
      } finally {
        vi.useRealTimers();
      }
      const [work] = claudeSignedInWithWorkAccount().providers;
      list.resolve({
        providers: [
          { ...work, auth: { ...work.auth, status: "unauthenticated" } },
        ],
        native: null,
      });
      await untilClockless(() => composerBody().canSubmit);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      const creates = () =>
        messenger.calls.filter((call) => call.method === "epic.createChat");
      await untilClockless(
        () => creates().length > 0 && (locks?.heldNames().length ?? 0) === 0,
      );
      expect(creates()).toMatchObject([
        { params: { hostId: HOST_C, settings: { profileId: "work" } } },
      ]);
    },
  );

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

  it("reads the latest conversation's model, permission and effort from its computer when no run settings are stored", async () => {
    const read =
      Promise.withResolvers<
        ResponseOfMethod<HostRpcRegistry, "epic.getChatRunSettings">
      >();
    const { messenger } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B)],
      rows: [
        chatProjection("chat-old", {
          hostId: HOST,
          userId: USER,
          createdAt: 1,
        }),
        chatProjection("chat-latest", {
          hostId: HOST,
          userId: USER,
          createdAt: 2,
        }),
        chatProjection("chat-b", {
          hostId: HOST_B,
          userId: USER,
          createdAt: 3,
        }),
      ],
      prepareDraft: () => Promise.resolve(),
      handlers: {
        ...claudeCatalog(
          [CATALOG_DEFAULT_MODEL, "latest-model"],
          ["low", "high"],
        ),
        "providers.list": claudeSignedInWithWorkAccount,
        "worktree.getBinding": () => NO_BINDING,
        "epic.getChatRunSettings": () => read.promise,
      },
    });
    // The catalog's own default is up first, so what follows is the answer's.
    await untilClockless(() => runSettings().model === CATALOG_DEFAULT_MODEL);

    read.resolve({
      settings: {
        ...settingsFor("latest-model"),
        reasoningEffort: "low",
        ultracode: true,
        profileId: "gone",
      },
    });
    await untilClockless(
      () =>
        runSettings().model === "latest-model" &&
        composerBody().toolbarStore.getState().values.selection.profileId ===
          null,
    );

    expect(runSettings()).toMatchObject({
      permissionMode: "supervised",
      reasoningEffort: "low",
      ultracode: false,
    });
    expect(runSettingsReads(messenger)).toEqual([
      [HOST, { epicId: EPIC, chatId: "chat-latest" }],
    ]);
  });

  it("asks the latest conversation's own computer for its run settings when the draft starts on one with none", async () => {
    const { messenger } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [remoteHost(HOST_B)],
      rows: [
        chatProjection("chat-a", { hostId: HOST, userId: USER, createdAt: 1 }),
      ],
      prepareDraft: async (created) => {
        await setChatDraftHost(
          { userId: USER, id: created.id },
          HOST_B,
          "person",
        );
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "latest-model"], []),
        "worktree.getBinding": () => NO_BINDING,
        "epic.getChatRunSettings": () => ({
          settings: settingsFor("latest-model"),
        }),
      },
    });
    await untilClockless(() => runSettings().model === "latest-model");

    expect(runSettingsReads(messenger)).toEqual([
      [HOST, { epicId: EPIC, chatId: "chat-a" }],
    ]);
  });

  it.each([
    {
      source: "this task's last run on the computer",
      choose: (): Promise<void> => {
        useComposerRunSettingsStore
          .getState()
          .setEpicRunSettings(EPIC, HOST, settingsFor("chosen-model"), 1);
        return Promise.resolve();
      },
    },
    {
      source: "the computer's last run anywhere",
      choose: (): Promise<void> => {
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("chosen-model"), 1);
        return Promise.resolve();
      },
    },
    {
      source: "the draft's own saved pick",
      choose: (created: ChatDraft): Promise<void> =>
        recordDraftPick(created, {}, settingsFor("chosen-model")),
    },
  ])(
    "takes $source without reading the latest conversation's run settings",
    async ({ choose }) => {
      const { messenger } = await mountDraftTileRig({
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
          await choose(created);
        },
        handlers: {
          ...claudeCatalog([CATALOG_DEFAULT_MODEL, "chosen-model"], []),
          "worktree.getBinding": () => NO_BINDING,
        },
      });

      await untilClockless(
        () =>
          answered(messenger, "agent.gui.listModels") > 0 &&
          composerBody().canSubmit,
      );

      expect(runSettings().model).toBe("chosen-model");
      expect(runSettingsReads(messenger)).toEqual([]);
    },
  );

  it.each<{
    readonly pick: string;
    readonly choose: (toolbarStore: ComposerToolbarStore) => void;
    readonly setting: "model" | "permissionMode";
    readonly picked: string;
    readonly answered: string;
  }>([
    {
      pick: "a model",
      choose: (toolbarStore) => {
        commitSelection(toolbarStore, "claude", "picked-model", null);
      },
      setting: "model",
      picked: "picked-model",
      answered: "latest-model",
    },
    {
      // Not saved with the draft yet: no model has been chosen to save it with.
      pick: "a permission mode",
      choose: (toolbarStore) => {
        toolbarStore.getState().setPermission("full_access");
      },
      setting: "permissionMode",
      picked: "full_access",
      answered: "supervised",
    },
  ])(
    "keeps $pick picked while the latest conversation's run settings are still being read",
    async ({ choose, setting, picked, answered: answeredValue }) => {
      // An answer that wins over the pick would only show until the pick is
      // saved, so the query has to deliver it inside the act that answers.
      notifyManager.setScheduler((notify) => {
        notify();
      });
      onTestFinished(() => {
        notifyManager.setScheduler(defaultScheduler);
      });
      const read =
        Promise.withResolvers<
          ResponseOfMethod<HostRpcRegistry, "epic.getChatRunSettings">
        >();
      const { messenger, queryClient } = await mountDraftTileRig({
        thread: null,
        remoteHosts: [],
        rows: [
          chatProjection("chat-a", {
            hostId: HOST,
            userId: USER,
            createdAt: 1,
          }),
        ],
        prepareDraft: () => Promise.resolve(),
        handlers: {
          ...claudeCatalog(
            [CATALOG_DEFAULT_MODEL, "picked-model", "latest-model"],
            [],
          ),
          "worktree.getBinding": () => NO_BINDING,
          "epic.getChatRunSettings": () => read.promise,
        },
      });
      await untilClockless(
        () =>
          runSettings().model === CATALOG_DEFAULT_MODEL &&
          runSettingsReads(messenger).length === 1,
      );
      const { toolbarStore } = composerBody();

      act(() => {
        choose(toolbarStore);
      });
      expect(runSettings()[setting]).toBe(picked);
      const shownSincePick: (string | null)[] = [];
      onTestFinished(
        toolbarStore.subscribe((state) => {
          shownSincePick.push(buildChatRunSettings(state)[setting]);
        }),
      );
      await act(async () => {
        read.resolve({ settings: settingsFor("latest-model") });
        await untilClockless(
          () =>
            answered(messenger, "epic.getChatRunSettings") === 1 &&
            queryClient.isFetching() === 0,
        );
      });

      expect(shownSincePick).not.toContain(answeredValue);
      expect(runSettings()[setting]).toBe(picked);
    },
  );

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

  it("refuses a New bot send with a file and no model chosen without asking or uploading to the computer", async () => {
    vi.stubGlobal("File", NodeFile);
    const file = await deviceFile("a.csv");
    const { messenger } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [],
      rows: [],
      prepareDraft: async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          files: [
            {
              hash: file.hash,
              fileName: file.fileName,
              mediaType: "text/plain",
              file: new File([file.bytes], file.fileName, {
                type: "text/plain",
              }),
            },
          ],
          content: docOfDeviceFiles([file]),
        }));
      },
      handlers: {
        ...claudeCatalog([], []),
        "epic.createChat": (request) => ({
          chatId: request.chatId,
          resolution: "created",
        }),
      },
    });
    await untilClockless(
      () =>
        messenger.phases.some(
          (phase) =>
            phase.kind === "response" &&
            phase.method === "agent.gui.listModels",
        ) && composerBody().canSubmit,
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText(
        "Check the model and task folders before sending.",
      ),
    ).toBeTruthy();
    expect(
      messenger.calls.filter(
        (call) =>
          call.method === "drafts.findFiles" ||
          call.method === "drafts.putBlob" ||
          call.method === "epic.createChat",
      ),
    ).toEqual([]);
  });

  it("keeps showing the carried model while the send it went out with is unconfirmed", async () => {
    const asked = Promise.withResolvers<CreateChatRequestV18>();
    const answer =
      Promise.withResolvers<
        ResponseOfMethod<HostRpcRegistry, "epic.createChat">
      >();
    const { draft } = await mountDraftTileRig({
      thread: null,
      remoteHosts: [],
      rows: [],
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("build it") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, settingsFor("model-a"), 1);
      },
      handlers: {
        ...claudeCatalog([CATALOG_DEFAULT_MODEL, "model-a"], []),
        "epic.createChat": (request) => {
          asked.resolve(request);
          return answer.promise;
        },
      },
    });
    await untilClockless(() => composerBody().canSubmit);
    expect(runSettings().model).toBe("model-a");

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const request = await act(() => asked.promise);
    const shownWhileSending = runSettings().model;
    answer.resolve({ chatId: draft.chatId, resolution: "created" });
    await untilClockless(() => locks?.heldNames().length === 0);

    expect(request.settings?.model).toBe("model-a");
    expect(shownWhileSending).toBe("model-a");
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

  it("shows Wake on an empty New bot tab following a task pin on a sleeping sandbox", async () => {
    const pinKey = newBotSurfaceKey(EPIC);
    const authority = mountTestSelectionAuthority({
      accountId: USER,
      hosts: [HOST, HOST_B].map((hostId) => ({
        hostId,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      })),
      readyComputers: [HOST],
    });
    authority.goCold(HOST_B);
    await mountDraftTileRig({
      thread: null,
      remoteHosts: [
        stoppedSandboxEntry(
          listedComputerEntry(HOST_B, "Sleepy Box", "offline"),
        ),
      ],
      rows: [],
      prepareDraft: async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          hostChosenBy: "rule",
        }));
        useSurfaceHostSelectionStore.getState().setSelection(pinKey, HOST_B);
      },
      handlers: claudeCatalog([CATALOG_DEFAULT_MODEL], []),
    });

    expect(
      await screen.findByRole("button", { name: "Wake Sleepy Box" }),
    ).toBeTruthy();
  });
});
