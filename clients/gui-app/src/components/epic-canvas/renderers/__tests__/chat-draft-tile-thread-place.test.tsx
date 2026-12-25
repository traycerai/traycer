import {
  bodySeam,
  BOT,
  claudeCatalog,
  CLAUDE_SETTINGS,
  doc,
  endDraftTileCase,
  EPIC,
  HOST,
  mountDraftTileRig,
  startDraftTileCase,
  USER,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import type { ComponentProps } from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateChatRequestV18 } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { WorktreeGetBindingResponse } from "@traycer/protocol/host/worktree-schemas";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { untilClockless } from "@/__tests__/until-clockless";
import { CHAT_FORK_NEEDS_UPDATE_WORD } from "@/components/chat/chat-fork-target";
import type * as HostWorkspaceSelector from "@/components/home/host-workspace-selector/host-workspace-selector";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import {
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  changeChatDraft,
  editChatDraft,
  recordDraftPick,
  setChatDraftWorkspace,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";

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

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC,
}));

const OTHER_HOST = "host-draft-tile-other";

const BOT_BINDING: WorktreeGetBindingResponse = {
  binding: {
    entries: [
      {
        workspacePath: "/repo/bot",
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
};

const PICKED_FOLDERS = {
  workspaceMode: "inherit",
  worktreeIntent: {
    entries: [{ kind: "local", workspacePath: "/repo/app", isPrimary: true }],
  },
};

function controls(): WorkspaceControlsProps {
  if (controlsSeam.latest === null) throw new Error("no computer controls");
  return controlsSeam.latest;
}

function computerScope() {
  const scope = controls().hostScope;
  if (scope.kind !== "selected") throw new Error("no computer to pick");
  return scope;
}

async function pickComputer(draft: ChatDraft, hostId: string): Promise<void> {
  act(() => computerScope().onSelect(hostId));
  await untilClockless(
    () => useChatDrafts.getState().get(draft.id)?.hostId === hostId,
  );
}

async function pickFolder(draft: ChatDraft, hostId: string): Promise<void> {
  const report = controls().onSeededWorkspaceEdit;
  if (!report) throw new Error("the controls report no folder edits");
  act(() =>
    report({
      folders: ["/repo/app"],
      folderInfoByPath: { "/repo/app": appFolder(hostId) },
      primaryPath: "/repo/app",
    }),
  );
  await untilClockless(
    () =>
      useChatDrafts.getState().get(draft.id)?.workspace?.folders.length === 1,
  );
}

async function send(): Promise<void> {
  await untilClockless(() => bodySeam.latestProps?.canSubmit === true);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

function modelIsRead(): Promise<void> {
  return untilClockless(() => {
    const toolbar = bodySeam.latestProps?.toolbarStore.getState();
    return (
      toolbar !== undefined &&
      buildChatRunSettings(toolbar).model === CLAUDE_SETTINGS.model
    );
  });
}

function mountThread(
  prepareDraft: (created: ChatDraft) => Promise<void>,
  handlers: MockHandlerMap<HostRpcRegistry>,
) {
  return mountThreadOfBotOn(HOST, prepareDraft, handlers);
}

async function mountThreadOfBotOn(
  botHostId: string | null,
  prepareDraft: (created: ChatDraft) => Promise<void>,
  handlers: MockHandlerMap<HostRpcRegistry>,
): Promise<
  MountedTileRig & { readonly created: Promise<CreateChatRequestV18> }
> {
  const created = Promise.withResolvers<CreateChatRequestV18>();
  const rig = await mountDraftTileRig({
    thread: { botChatId: BOT, anchorMessageId: null, anchorAt: null },
    remoteHosts: [
      {
        ...mockRemoteHostEntry,
        hostId: OTHER_HOST,
        version: MINIMUM_HOST_VERSION,
      },
    ],
    rows: [
      chatProjection(BOT, {
        hostId: botHostId,
        userId: USER,
        ownedByViewer: true,
        chatKind: "bot",
        title: "Builder",
      }),
    ],
    prepareDraft: async (draft) => {
      await editChatDraft(draft, { content: doc("build it") });
      await prepareDraft(draft);
    },
    handlers: {
      ...claudeCatalog([CLAUDE_SETTINGS.model], []),
      "worktree.getBinding": () => BOT_BINDING,
      "epic.createChat": (request) => {
        created.resolve(request);
        return { chatId: request.chatId, resolution: "created" };
      },
      ...handlers,
    },
  });
  return { ...rig, created: created.promise };
}

const unchanged = () => Promise.resolve();

beforeEach(() => {
  startDraftTileCase();
  controlsSeam.latest = null;
});

afterEach(() => {
  assistant.task = false;
  endDraftTileCase();
});

function appFolder(hostId: string) {
  return {
    path: "/repo/app",
    name: "app",
    repoIdentifier: null,
    hostId,
  };
}

describe("ChatDraftTile thread computer and folders", () => {
  it("starts a thread on the computer and in the folder picked, with its bot's settings", async () => {
    const { draft, messenger, created } = await mountThread(unchanged, {});

    await pickComputer(draft, OTHER_HOST);
    await pickFolder(draft, OTHER_HOST);
    await modelIsRead();
    await send();

    const request = await created;
    expect(request).toMatchObject({
      hostId: OTHER_HOST,
      thread: { botChatId: BOT },
      settings: CLAUDE_SETTINGS,
      ...PICKED_FOLDERS,
    });
    expect(request.overrideMask).toBeUndefined();
    expect(
      messenger.calls.find((call) => call.method === "epic.createChat")
        ?.requiredHostMethodVersion?.version,
    ).toEqual({ major: 1, minor: 9 });
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.getChatRunSettings")
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([HOST]);
    // Where new bots start is not a thread's to change.
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        newConversationSurfaceKey(EPIC)
      ],
    ).toBeUndefined();
  });

  it("starts a thread on its bot's computer in the folder picked, inheriting the bot's settings", async () => {
    const { draft, created } = await mountThread(unchanged, {});

    await modelIsRead();
    await pickFolder(draft, HOST);
    await send();

    const request = await created;
    expect(request).toMatchObject({ hostId: HOST, ...PICKED_FOLDERS });
    expect(request.overrideMask).toEqual(draft.overrideMask);
    expect(request.settings).toBeUndefined();
  });

  it("shows the bot's folders and leaves them to the bot when none are picked", async () => {
    const { draft, created } = await mountThread(unchanged, {});
    await untilClockless(
      () => controls().workspaceSeed?.folders[0] === "/repo/bot",
    );

    // A round trip to another computer is no choice of folders.
    await pickComputer(draft, OTHER_HOST);
    await pickComputer(draft, HOST);
    await untilClockless(
      () => controls().workspaceSeed?.folders[0] === "/repo/bot",
    );
    await send();

    const request = await created;
    expect(request.hostId).toBe(HOST);
    expect(request.workspaceMode).toBeUndefined();
    expect(request.worktreeIntent).toBeUndefined();
  });

  it("sends a thread away from its bot when the bot has no settings to give", async () => {
    const { draft, created } = await mountThread(unchanged, {
      "epic.getChatRunSettings": () => ({ settings: null }),
    });

    await pickComputer(draft, OTHER_HOST);
    await modelIsRead();
    await send();

    expect(await created).toMatchObject({
      hostId: OTHER_HOST,
      settings: { model: CLAUDE_SETTINGS.model },
    });
  });

  it("marks a computer that cannot take the thread, never its bot's own", async () => {
    await mountThread(() => {
      for (const hostId of [HOST, OTHER_HOST])
        recordNegotiatedHostManifest(hostId, {
          "epic.createChat": { major: 1, minor: 8, supportedMajors: [1] },
        });
      return Promise.resolve();
    }, {});

    await untilClockless(() => computerScope().refusalByHostId.size > 0);
    expect([...computerScope().refusalByHostId]).toEqual([
      [OTHER_HOST, CHAT_FORK_NEEDS_UPDATE_WORD],
    ]);
  });

  it("keeps a moved thread away from its bot when the bot's row names no computer", async () => {
    const rig = await mountThreadOfBotOn(null, unchanged, {});
    await pickComputer(rig.draft, OTHER_HOST);
    rig.reload();
    await modelIsRead();
    await send();

    const request = await rig.created;
    expect(request).toMatchObject({
      hostId: OTHER_HOST,
      settings: CLAUDE_SETTINGS,
    });
    expect(request.overrideMask).toBeUndefined();
  });

  it("holds Send, with the draft still editable, when the bot's computer cannot take the folders picked", async () => {
    const { draft } = await mountThread(() => {
      recordNegotiatedHostManifest(HOST, {
        "epic.createChat": { major: 1, minor: 8, supportedMajors: [1] },
      });
      return Promise.resolve();
    }, {});
    await untilClockless(() => bodySeam.latestProps?.canSubmit === true);

    await pickFolder(draft, HOST);

    await untilClockless(() => bodySeam.latestProps?.canSubmit === false);
    expect(bodySeam.latestProps?.workspaceDisabledHint).toContain(
      "Update Traycer",
    );
    expect(controls().disabled).toBe(false);
  });

  it("offers a retry when the bot's folders cannot be read, and sends the folders picked after it", async () => {
    let readable = false;
    const { draft, created } = await mountThread(unchanged, {
      "worktree.getBinding": () => {
        if (!readable) throw new Error("the binding cannot be read");
        return BOT_BINDING;
      },
    });
    const retry = await screen.findByRole("button", { name: "Retry" });
    await pickFolder(draft, HOST);
    await untilClockless(() => bodySeam.latestProps?.canSubmit === false);

    readable = true;
    fireEvent.click(retry);
    await modelIsRead();
    await send();

    expect(await created).toMatchObject({ hostId: HOST, ...PICKED_FOLDERS });
    expect(screen.queryByText(/Couldn't read the bot's folders/)).toBeNull();
  });

  it("shows a pick again after a reload when the bot has no settings to give", async () => {
    const rig = await mountThread(unchanged, {
      "epic.getChatRunSettings": () => ({ settings: null }),
    });
    await pickComputer(rig.draft, OTHER_HOST);
    await recordDraftPick(
      rig.draft,
      { permissionMode: "full_access" },
      { ...CLAUDE_SETTINGS, permissionMode: "full_access" },
    );
    rig.reload();

    await modelIsRead();
    await send();
    expect(await rig.created).toMatchObject({
      settings: { permissionMode: "full_access" },
    });
  });

  it("takes no computer or folder change once Send is pressed", async () => {
    const { draft, created } = await mountThread(unchanged, {});
    await send();

    expect(useChatDrafts.getState().get(draft.id)?.submission).toBeNull();
    expect(controls().disabled).toBe(true);
    await created;
  });

  it("offers no computer or folder controls on a fork", async () => {
    await mountThread(async (draft) => {
      await changeChatDraft(draft, (current) => ({
        ...current,
        fork: {
          forkSource: {
            boundary: "assistantMessage" as const,
            sourceChatId: BOT,
            assistantMessageId: "a-1",
            interviewBlockId: null,
            carriedInterviews: "settled" as const,
            sourceOwnerUserId: null,
          },
          worktreeIntent: null,
          titlePrefix: null,
        },
      }));
    }, {});
    await untilClockless(() => bodySeam.latestProps !== null);

    expect(bodySeam.latestProps?.workspaceControls).toBeNull();
  });

  it("starts a fresh thread of the assistant task with no folders, never reading its bot's", async () => {
    assistant.task = true;
    const { draft, messenger, created } = await mountThread(unchanged, {});
    await modelIsRead();
    expect(controls().folderless).toBe(true);
    expect(bodySeam.latestProps?.placeholder).toMatchObject({
      wide: "Ask anything, or use / to show available commands",
    });
    await send();

    const request = await created;
    expect(request.hostId).toBe(draft.hostId);
    expect(request.workspaceMode).toBeUndefined();
    expect(request.worktreeIntent).toBeUndefined();
    expect(
      messenger.calls.filter((call) => call.method === "worktree.getBinding"),
    ).toEqual([]);
  });

  it("ignores folders a draft of the assistant task already holds", async () => {
    assistant.task = true;
    const { created } = await mountThread(async (draft) => {
      await setChatDraftWorkspace(draft, HOST, {
        folders: ["/repo/app"],
        folderInfoByPath: { "/repo/app": appFolder(HOST) },
        primaryPath: "/repo/app",
      });
    }, {});
    await modelIsRead();
    expect(controls().workspaceSeed?.folders).toEqual([]);
    await send();

    const request = await created;
    expect(request.workspaceMode).toBeUndefined();
    expect(request.worktreeIntent).toBeUndefined();
  });

  it("sends a thread of the assistant task moved to another computer as folderless", async () => {
    assistant.task = true;
    useWorkspaceFoldersStore
      .getState()
      .addResolvedFolders(OTHER_HOST, [appFolder(OTHER_HOST)]);
    const { draft, created } = await mountThread(unchanged, {});

    await pickComputer(draft, OTHER_HOST);
    await modelIsRead();
    await send();

    const request = await created;
    expect(request).toMatchObject({
      hostId: OTHER_HOST,
      workspaceMode: "folderless",
    });
    expect(request.worktreeIntent).toBeUndefined();
  });
});
