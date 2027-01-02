import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  HOST_B,
  remoteHost,
  CATALOG_DEFAULT_MODEL,
  settingsFor,
  composerBody,
  runSettings,
  switchComputer,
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
  useDictationSeam,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { File as NodeFile } from "node:buffer";
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { CreateChatRequestV18 } from "@traycer/protocol/host/epic/unary-schemas";
import type { ProviderManagedInstallState } from "@traycer/protocol/host/provider-schemas";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { untilClockless } from "@/__tests__/until-clockless";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  deviceFile,
  docOfDeviceFiles,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import { sendDraftOnceReady } from "@/hooks/composer/use-send-once-ready";
import { pressedHost } from "@/lib/host/host-owner";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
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

describe("ChatDraftTile New bot draft", () => {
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

  it.each([
    { at: "the press still waits for its draft to be saved", prepares: 0 },
    { at: "the computer prepares the task", prepares: 1 },
  ])(
    "attaches nothing for a computer that changes owner while $at, and says why",
    async ({ prepares }) => {
      const { cloudCalls } = installTeamDirectory();
      const preparing = Promise.withResolvers<void>();
      const prepared = Promise.withResolvers<{ prepared: true }>();
      const { draft, messenger, replaceRemoteHosts } = await mountDraftTileRig({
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
            preparing.resolve();
            return prepared.promise;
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
      if (prepares === 1) await preparing.promise;
      await replaceRemoteHosts([
        remoteEntry(HOST_B, sandboxFacts("team-next")),
      ]);
      prepared.resolve({ prepared: true });
      const alert = await screen.findByRole("alert");
      await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);

      expect(alert.textContent).toContain(HOST_OWNER_CHANGED_MESSAGE);
      expect(
        messenger.calls
          .map(({ method }) => method)
          .filter((method) =>
            ["epic.attachEnvironment", "epic.createChat"].includes(method),
          ),
      ).toEqual(prepares === 1 ? ["epic.attachEnvironment"] : []);
      expect(
        cloudCalls.filter((call) => call.startsWith("attachTaskEnvironment")),
      ).toEqual([]);
      const kept = await readChatDraft(USER, draft.id);
      expect(kept).toMatchObject({
        content: doc("build it"),
        submission: null,
      });
    },
  );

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
    act(() => sendDraftOnceReady(draft.id, "full_access", pressedHost(null)));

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
    act(() => sendDraftOnceReady(draft.id, "full_access", pressedHost(null)));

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
});
