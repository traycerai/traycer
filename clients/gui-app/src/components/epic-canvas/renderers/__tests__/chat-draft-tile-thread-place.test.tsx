import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  atlas,
  birch,
  installPayers,
  seats,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { commitSelection } from "@/stores/composer/commit-selection";
import { waitFor } from "@testing-library/react";
import {
  bodySeam,
  draftComputer,
  TRAYCER_SETTINGS,
  traycerCatalog,
  BOT,
  claudeCatalog,
  CLAUDE_SETTINGS,
  doc,
  endDraftTileCase,
  EPIC,
  HOST,
  mountDraftTileRig,
  pickerSeam,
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
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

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
      folderInfoByPath: {
        "/repo/app": {
          path: "/repo/app",
          name: "app",
          repoIdentifier: null,
          hostId,
        },
      },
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

afterEach(endDraftTileCase);

describe("ChatDraftTile thread computer and folders", () => {
  it("lists its bot's skills before the thread exists", async () => {
    await mountThread(unchanged, {});

    expect(pickerSeam.agentSkills).toEqual({
      epicId: EPIC,
      chat: { kind: "new", botChatId: BOT },
    });
  });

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
      false,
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
        },
      }));
    }, {});
    await untilClockless(() => bodySeam.latestProps !== null);

    expect(bodySeam.latestProps?.workspaceControls).toBeNull();
  });
});

describe("who pays for a new thread", () => {
  const a = "traycer:team:team-a";
  const b = "traycer:team:team-b";
  const named = { ...TRAYCER_SETTINGS, profileId: a };
  function toolbar() {
    const store = bodySeam.latestProps?.toolbarStore;
    if (!store) throw new Error("missing toolbar");
    return store;
  }
  function open(minor: 25 | 26, handlers: MockHandlerMap<HostRpcRegistry>) {
    return mountThread(
      () => {
        installPayers(HOST, birch);
        draftComputer(HOST, minor);
        draftComputer(OTHER_HOST, 26);
        return Promise.resolve();
      },
      {
        ...traycerCatalog(),
        "epic.getChatRunSettings": () => ({ settings: named }),
        ...handlers,
      },
    ).then(async (rig) => {
      await screen.findByTestId("draft-box");
      act(() => {
        useAuthStore.setState({ shareableTeams: seats });
        useComposerHarnessMemoryStore
          .getState()
          .recordExplicitProfilePick("traycer", a);
      });
      return rig;
    });
  }
  function held(rig: MountedTileRig) {
    const button = screen.getByRole("button", { name: "Send" });
    fireEvent.click(button);
    expect(bodySeam.latestProps?.canSubmit).toBe(false);
    expect(screen.getByTestId("draft-box").textContent).toContain("build it");
    expect(
      rig.messenger.calls.filter((c) => c.method === "epic.createChat"),
    ).toEqual([]);
  }
  async function ready() {
    await waitFor(() => expect(bodySeam.latestProps?.canSubmit).toBe(true));
  }
  it("holds a thread for the bot settings then inherits its payer", async () => {
    const read = Promise.withResolvers<{ settings: typeof named }>();
    const rig = await open(26, {
      "epic.getChatRunSettings": () => read.promise,
    });
    await waitFor(() =>
      expect(bodySeam.latestProps?.settingsPending).toBe(true),
    );
    act(() =>
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("traycer", b),
    );
    held(rig);
    read.resolve({ settings: named });
    await waitFor(() =>
      expect(bodySeam.latestProps?.settingsPending).toBe(false),
    );
    act(() => useAuthStore.setState({ shareableTeams: seats }));
    await ready();
    expect(toolbar().getState().selection.profileId).toBe(a);
    await send();
    const request = await rig.created;
    // The computer refuses this stamp once the bot is on another account.
    expect(request).toMatchObject({
      thread: { botChatId: BOT },
      overrideMask: { profileId: false },
      initialMessage: { accountContext: atlas },
    });
    expect(request.settings?.profileId).toBeUndefined();
  });
  it("holds a thread after a bot settings failure until Retry answers", async () => {
    let offline = true;
    const rig = await open(26, {
      "epic.getChatRunSettings": () => {
        if (offline)
          throw new HostRpcError({
            code: "E_HOST_UNSUPPORTED",
            message: "offline",
            requestId: "r",
            method: "epic.getChatRunSettings",
            fatalDetails: null,
          });
        return { settings: named };
      },
    });
    await screen.findByText(/Bot settings are unavailable/);
    held(rig);
    offline = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(bodySeam.latestProps?.settingsPending).toBe(false),
    );
    act(() => useAuthStore.setState({ shareableTeams: seats }));
    await ready();
    await send();
    expect(await rig.created).toMatchObject({
      initialMessage: { accountContext: atlas },
    });
  });
  it("names the displayed default in the thread mask and message when the bot names none", async () => {
    const rig = await open(26, {
      "epic.getChatRunSettings": () => ({ settings: TRAYCER_SETTINGS }),
    });
    await ready();
    expect(toolbar().getState().selection.profileId).toBe(a);
    await send();
    const request = await rig.created;
    expect(request).toMatchObject({
      overrideMask: { profileId: true },
      initialMessage: { settings: { profileId: a }, accountContext: atlas },
    });
    // The computer refuses a setting the mask leaves to the bot.
    expect(request.settings).toEqual({ profileId: a });
  });
  it("starts a thread with the Settings stamp while a 10.25 bot is still answering", async () => {
    const rig = await open(25, {
      "epic.getChatRunSettings": () => new Promise<never>(() => {}),
    });
    await ready();
    await send();
    const request = await rig.created;
    expect(request.settings?.profileId).toBeFalsy();
    expect(request.initialMessage?.settings?.profileId).toBeFalsy();
    expect(request.initialMessage?.accountContext).toEqual(birch);
  });
  it("retries the frozen thread request after the default changes", async () => {
    const rig = await open(26, {
      "epic.getChatRunSettings": () => ({ settings: TRAYCER_SETTINGS }),
      "epic.createChat": () => {
        throw new Error("lost answer");
      },
    });
    await ready();
    await send();
    const retry = await screen.findByRole("button", { name: "Retry" });
    act(() =>
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("traycer", b),
    );
    expect(toolbar().getState().selection.profileId).toBe(a);
    fireEvent.click(retry);
    const sent = () =>
      rig.messenger.calls
        .filter((c) => c.method === "epic.createChat")
        .map((c) => c.params);
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[0]).toMatchObject({
      settings: { profileId: a },
      initialMessage: { accountContext: atlas },
    });
    expect(sent()[1]).toEqual(sent()[0]);
    expect(toolbar().getState().selection.profileId).toBe(a);
  });

  it.each(["pending", "listed"])(
    "names the frozen payer beside Retry until the reloaded box shows it with %s accounts",
    async (accounts) => {
      const read = Promise.withResolvers<{
        settings: typeof TRAYCER_SETTINGS;
      }>();
      let reloading = false;
      const rig = await open(26, {
        "providers.list": () =>
          reloading && accounts === "pending"
            ? new Promise<never>(() => {})
            : {
                providers: [],
                native: null,
                traycerProfileScope: "personal-and-seats",
              },
        "epic.getChatRunSettings": () =>
          reloading ? read.promise : { settings: TRAYCER_SETTINGS },
        "epic.createChat": () => {
          throw new Error("lost answer");
        },
      });
      await ready();
      await send();
      await screen.findByRole("button", { name: "Retry" });
      act(() =>
        useComposerHarnessMemoryStore
          .getState()
          .recordExplicitProfilePick("traycer", b),
      );
      reloading = true;
      rig.reload();
      const retry = await screen.findByRole("button", { name: "Retry" });
      act(() => useAuthStore.setState({ shareableTeams: seats }));
      expect(bodySeam.latestProps?.settingsPending).toBe(true);
      expect(retry.parentElement?.textContent).toContain("Paid by Atlas.");
      // The frozen draft does not request settings. Another view can refresh the shared bot query.
      const query = rig.queryClient.getQueryCache().find({
        queryKey: ["host", HOST, "epic.getChatRunSettings"],
        exact: false,
      });
      if (!query) throw new Error("missing bot settings query");
      await act(async () => {
        const refreshed = query.fetch();
        read.resolve({ settings: TRAYCER_SETTINGS });
        await refreshed;
      });
      await waitFor(() => {
        expect(bodySeam.latestProps?.settingsPending).toBe(false);
        expect(toolbar().getState().catalog.traycerAccounts?.kind).toBe(
          accounts,
        );
      });
      expect(toolbar().getState().selection.profileId).toBe(a);
      expect(screen.queryByText(/Paid by/)).toBeNull();
    },
  );

  it("follows the new default until the thread actually goes out", async () => {
    const rig = await open(26, {
      "epic.getChatRunSettings": () => ({ settings: TRAYCER_SETTINGS }),
    });
    await ready();
    expect(toolbar().getState().selection.profileId).toBe(a);
    act(() =>
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("traycer", b),
    );
    expect(toolbar().getState().selection.profileId).toBe(b);
    await send();
    expect(await rig.created).toMatchObject({
      settings: { profileId: b },
      initialMessage: { settings: { profileId: b }, accountContext: birch },
    });
  });

  it("drops an explicit Claude sign-in when moving the thread", async () => {
    const rig = await mountThread(
      (draft) =>
        recordDraftPick(
          draft,
          { profileId: "work" },
          { ...CLAUDE_SETTINGS, profileId: "work" },
          true,
        ),
      {},
    );
    expect(rig.draft.overrides.profileId).toBe("work");
    await pickComputer(rig.draft, OTHER_HOST);
    const moved = useChatDrafts.getState().get(rig.draft.id);
    expect(moved?.overrideMask.profileId).toBe(false);
    expect(moved?.overrides).not.toHaveProperty("profileId");
    expect(moved?.settings?.profileId).toBeNull();
  });
  it.each(["capable", "lost", "older"])(
    "keeps a payer picked before moving to a %s computer",
    async (target) => {
      const rig = await open(26, {});
      await ready();
      act(() => commitSelection(toolbar(), "traycer", named.model, b));
      await waitFor(() =>
        expect(
          useChatDrafts.getState().get(rig.draft.id)?.overrides.profileId,
        ).toBe(b),
      );
      if (target === "older") draftComputer(OTHER_HOST, 25);
      await pickComputer(rig.draft, OTHER_HOST);
      await waitFor(() =>
        expect(toolbar().getState().catalog.hostId).toBe(OTHER_HOST),
      );
      expect(useChatDrafts.getState().get(rig.draft.id)).toMatchObject({
        overrides: { profileId: b },
        overrideMask: { profileId: true },
      });
      if (target === "lost")
        act(() => useAuthStore.setState({ shareableTeams: seats.slice(0, 1) }));
      if (target !== "capable") {
        await waitFor(() =>
          expect(bodySeam.latestProps?.workspaceDisabledHint).toBe(
            target === "lost"
              ? "Choose another account to continue."
              : "That computer cannot use the account this chat pays with. Update Traycer on it, or choose another computer.",
          ),
        );
        held(rig);
        return;
      }
      await ready();
      expect(toolbar().getState().selection.profileId).toBe(b);
      await send();
      expect(await rig.created).toMatchObject({
        hostId: OTHER_HOST,
        settings: { profileId: b },
        initialMessage: { settings: { profileId: b }, accountContext: birch },
      });
    },
  );
});
