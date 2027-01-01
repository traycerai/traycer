import { useAuthStore } from "@/stores/auth/auth-store";
import {
  installPayers,
  seats,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import {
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
} from "./chat-draft-tile-new-bot-support";
import {
  clearPrestartHosts,
  installPrestartHost,
} from "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import { FakePrestartClient } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import {
  BOT,
  draftComputer,
  traycerCatalog,
  TRAYCER_SETTINGS,
  claudeCatalog,
  CLAUDE_SETTINGS,
  doc,
  EPIC,
  HOST,
  locks,
  mountDraftTileRig,
  pickerSeam,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { queryKeys } from "@/lib/query-keys";
import { ACCOUNT_PROBE_WAIT_MS } from "@/hooks/providers/use-signed-out-terminal-default-account";
import { File as NodeFile } from "node:buffer";
import { defaultScheduler, notifyManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { CreateChatRequestV18 } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ProviderManagedInstallState } from "@traycer/protocol/host/provider-schemas";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { untilClockless } from "@/__tests__/until-clockless";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { hostNotConnectedLine } from "@/lib/composer/landing-placement";
import {
  listedComputerEntry,
  stoppedSandboxEntry,
} from "@/lib/host/test-support/listed-computer-entries";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  deviceFile,
  docOfDeviceFiles,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import { commitSelection } from "@/stores/composer/commit-selection";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  useChatDrafts,
  changeChatDraft,
  editChatDraft,
  recordDraftPick,
  setChatDraftHost,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

const HOST_B_LABEL = mockRemoteHostEntry.label;

/** A computer whose last reported Traycer this app no longer talks to. */
function outdatedHost(hostId: string): HostDirectoryEntry {
  return { ...remoteHost(hostId), label: "Old Mac", version: "1.5.4" };
}

const OLD_MAC_NOTICE =
  "Old Mac runs an older Traycer. Update Traycer there to use it from here.";

/** Which computer each run-settings read went to, and for which conversation. */
function runSettingsReads(messenger: MockHostMessenger<HostRpcRegistry>) {
  return messenger.calls
    .filter((call) => call.method === "epic.getChatRunSettings")
    .map((call) => [call.authority.endpoint.hostId, call.params]);
}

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
    // Invalidating an in-flight first read joins it, leaving the poll to fetch the answer.
    const accounts = queryKeys.hostMethod<HostRpcRegistry, "providers.list">(
      HOST,
      "providers.list",
      { native: null },
    );
    await untilClockless(
      () =>
        queryClient.getQueryData(accounts) !== undefined &&
        composerBody().workspaceDisabledHint === "Loading accounts",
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
        recordDraftPick(created, {}, settingsFor("chosen-model"), false),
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

describe("who pays after reopening a draft", () => {
  it.each(["new bot", "thread", "default", "legacy"])(
    "reopens a %s after the team leaves the roster",
    async (kind) => {
      const picked = kind === "new bot" || kind === "thread";
      const team = "traycer:team:team-a";
      const rig = await mountDraftTileRig({
        thread:
          kind === "thread"
            ? { botChatId: BOT, anchorMessageId: null, anchorAt: null }
            : null,
        remoteHosts: [],
        rows:
          kind === "thread"
            ? [
                chatProjection(BOT, {
                  hostId: HOST,
                  userId: USER,
                  ownedByViewer: true,
                  chatKind: "bot",
                  title: "Builder",
                }),
              ]
            : [],
        prepareDraft: async (created) => {
          installPayers(HOST, { type: "PERSONAL" });
          draftComputer(HOST, 26);
          await editChatDraft(created, { content: doc("build it") });
          if (!picked) {
            await recordDraftPick(
              created,
              {},
              { ...TRAYCER_SETTINGS, profileId: team },
              false,
            );
            if (kind === "legacy")
              await changeChatDraft(created, (current) => {
                const saved = { ...current };
                delete saved.accountPicked;
                return saved;
              });
          }
        },
        handlers: {
          ...traycerCatalog(),
          "epic.getChatRunSettings": () => ({ settings: TRAYCER_SETTINGS }),
        },
      });
      await screen.findByTestId("draft-box");
      act(() => useAuthStore.setState({ shareableTeams: seats }));
      await waitFor(() => expect(composerBody().canSubmit).toBe(true));
      const selection = () =>
        composerBody().toolbarStore.getState().selection.profileId;
      if (picked) {
        act(() =>
          commitSelection(
            composerBody().toolbarStore,
            "traycer",
            TRAYCER_SETTINGS.model,
            team,
          ),
        );
        await waitFor(() =>
          expect(
            useChatDrafts.getState().get(rig.draft.id)?.accountPicked,
          ).toBe(true),
        );
      }
      expect(selection()).toBe(team);
      act(() => useAuthStore.setState({ shareableTeams: seats.slice(1) }));
      rig.reload();
      await screen.findByTestId("draft-box");
      if (picked) {
        await waitFor(() =>
          expect(composerBody().workspaceDisabledHint).toBe(
            "Choose another account to continue.",
          ),
        );
        expect(selection()).toBe(team);
        expect(composerBody().toolbarStore.getState().accountChosen).toBe(true);
        expect(composerBody().canSubmit).toBe(false);
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        expect(
          rig.messenger.calls.filter((c) => c.method === "epic.createChat"),
        ).toEqual([]);
      } else {
        await waitFor(() => expect(composerBody().canSubmit).toBe(true));
        await waitFor(() => expect(selection()).toBe("traycer:personal"));
      }
    },
  );
});
