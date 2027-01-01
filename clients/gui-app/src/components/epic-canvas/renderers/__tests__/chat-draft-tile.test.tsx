import {
  bodySeam,
  draftComputer,
  traycerCatalog,
  TRAYCER_SETTINGS,
  BOT,
  CLAUDE_SETTINGS,
  doc,
  endDraftTileCase,
  EPIC,
  HOST,
  locks,
  mountDraftTile,
  startDraftTileCase,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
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
import type {
  GuiAgentModelOption,
  GuiHarnessOption,
} from "@traycer/protocol/host/index";
import { untilClockless } from "@/__tests__/until-clockless";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { invalidateChatRunSettings } from "@/hooks/chats/use-chat-run-settings-query";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { getImageBytes, sha256Hex } from "@/lib/composer/landing-image-store";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { commitSelection } from "@/stores/composer/commit-selection";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  changeChatDraft,
  editChatDraft,
  readChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";

function withAttachmentDoc(
  text: string,
  hash: string,
  size: number,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text },
          {
            type: "fileAttachment",
            attrs: {
              id: "file-1",
              hash,
              fileName: "notes.txt",
              mediaType: "text/plain",
              size,
              uploadState: null,
            },
          },
        ],
      },
    ],
  };
}

interface HeldRead {
  readonly started: Promise<void>;
  readonly release: () => void;
}

/** Holds the next `count` reads of a file, one per move of the draft's file. */
function holdFileReads(count: number): ReadonlyArray<HeldRead> {
  const spy = vi.spyOn(NodeBlob.prototype, "arrayBuffer");
  onTestFinished(() => spy.mockRestore());
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  return Array.from({ length: count }, () => {
    const started = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<ArrayBuffer>();
    spy.mockImplementationOnce(() => {
      started.resolve();
      return answer.promise;
    });
    return { started: started.promise, release: () => answer.resolve(bytes) };
  });
}

beforeEach(startDraftTileCase);
afterEach(endDraftTileCase);

describe("ChatDraftTile DraftEditor sending", () => {
  it.each(["created", "absent", "unreachable", "anchored"])(
    "checks an unconfirmed opening before releasing an account refusal (%s)",
    async (state) => {
      const reason = "Choose another account to continue.";
      let attempts = 0;
      const checked: string[] = [];
      const { draft, messenger } = await mountDraftTile(
        async (created) => {
          draftComputer(HOST, 26);
          if (state === "anchored")
            await changeChatDraft(created, (current) => ({
              ...current,
              thread: {
                botChatId: BOT,
                anchorMessageId: "message",
                anchorAt: 1,
              },
            }));
          await editChatDraft(created, { content: doc("start here") });
        },
        [],
        {
          ...traycerCatalog(),
          "epic.getChatRunSettings": ({ chatId }) => {
            if (chatId === BOT) return { settings: TRAYCER_SETTINGS };
            checked.push(chatId);
            if (state === "unreachable") throw new Error("offline");
            return { settings: state === "created" ? TRAYCER_SETTINGS : null };
          },
          "epic.createChat": () => {
            if (++attempts === 1) throw new Error("reply lost");
            throw new HostRpcError({
              code: "PROFILE_NOT_FOUND",
              message: reason,
              method: "epic.createChat",
              requestId: "reject",
              fatalDetails: null,
            });
          },
        },
      );
      await waitFor(() => expect(bodySeam.latestProps?.canSubmit).toBe(true));
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
      const current = () => useChatDrafts.getState().get(draft.id);
      await waitFor(() =>
        expect(current()?.destination ?? current()?.issue?.message).toBe(
          state === "created" ? draft.chatId : reason,
        ),
      );
      expect(checked).toEqual(state === "anchored" ? [] : [draft.chatId]);
      const creates = messenger.calls.filter(
        (c) => c.method === "epic.createChat",
      );
      expect(creates).toHaveLength(2);
      expect(creates[1].params).toEqual(creates[0].params);
      if (state === "created") expect(current()?.issue).toBeNull();
      else if (state === "absent") {
        expect(current()?.submission).toBeNull();
        expect(screen.getByTestId("draft-box").textContent).toContain(
          "start here",
        );
      } else {
        expect(current()?.submission?.request).toEqual(creates[0].params);
        expect(
          screen
            .getByRole("button", { name: "Retry" })
            .hasAttribute("disabled"),
        ).toBe(false);
      }
    },
  );

  it("surfaces FirstSendValidationError directly in the alert banner without dispatching epic.createChat", async () => {
    const { draft, messenger } = await mountDraftTile(
      (created) =>
        editChatDraft(created, {
          content: doc("hello"),
          overrides: { harnessId: "codex", model: "" },
          overrideMask: {
            ...created.overrideMask,
            harnessId: true,
            model: true,
          },
        }),
      [],
      {},
    );

    await untilClockless(
      () =>
        bodySeam.latestProps?.settingsPending === false &&
        messenger.phases.some(
          (phase) =>
            phase.kind === "response" &&
            phase.method === "agent.gui.listModels",
        ),
    );

    const sendButton = screen.getByRole("button", { name: "Send" });
    expect(sendButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(sendButton);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Choose a model before sending.");
    expect(alert.textContent).not.toContain(
      "Couldn't confirm the send. Try again.",
    );

    await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
    expect(
      messenger.calls.filter((call) => call.method === "epic.createChat"),
    ).toHaveLength(0);
    expect((await readChatDraft(USER, draft.id))?.submission).toBeNull();
  });

  it("preserves a post-mount explicit model pick when the bot's settings refresh updates unmasked fields", async () => {
    const claudeHarness: GuiHarnessOption = {
      id: "claude",
      label: "Claude",
      enabled: true,
      available: true,
      error: null,
      modes: ["gui"],
      requiresApiKey: false,
      supportedPermissionModes: ["supervised", "full_access"],
      nativeAutoJudge: false,
      availabilityPending: false,
    };
    const modelOption = (slug: string): GuiAgentModelOption => ({
      harnessId: "claude",
      slug,
      label: slug,
      description: null,
      contextWindow: null,
      maxOutputTokens: null,
      defaultReasoningEffort: null,
      supportedReasoningEfforts: [],
      defaultServiceTier: null,
      supportedServiceTiers: [],
      metadata: {},
    });
    let currentBotSettings: ChatRunSettings = CLAUDE_SETTINGS;

    const { draft, messenger, queryClient } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("hello") }),
      [],
      {
        "epic.getChatRunSettings": () => ({ settings: currentBotSettings }),
        "agent.gui.listHarnesses": () => ({ harnesses: [claudeHarness] }),
        "agent.gui.listModels": (params) => ({
          harnessId: params.harnessId,
          models:
            params.harnessId === "claude"
              ? [modelOption("claude-sonnet"), modelOption("claude-opus")]
              : [],
        }),
      },
    );

    await untilClockless(
      () =>
        bodySeam.latestProps?.settingsPending === false &&
        messenger.phases.some(
          (phase) =>
            phase.kind === "response" &&
            phase.method === "agent.gui.listHarnesses",
        ) &&
        messenger.phases.some(
          (phase) =>
            phase.kind === "response" &&
            phase.method === "agent.gui.listModels",
        ),
    );

    const toolbarStore = bodySeam.latestProps?.toolbarStore;
    if (toolbarStore === undefined) {
      throw new Error("toolbarStore missing on ComposerBodyProps");
    }
    act(() => {
      commitSelection(toolbarStore, "claude", "claude-opus", null);
    });
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.overrides.model ===
        "claude-opus",
    );
    expect(buildChatRunSettings(toolbarStore.getState())).toMatchObject({
      model: "claude-opus",
      permissionMode: "supervised",
    });

    currentBotSettings = {
      ...CLAUDE_SETTINGS,
      permissionMode: "full_access",
      model: "claude-sonnet",
    };
    act(() => {
      invalidateChatRunSettings(queryClient, HOST);
    });

    await untilClockless(
      () => toolbarStore.getState().permission === "full_access",
    );

    expect(buildChatRunSettings(toolbarStore.getState())).toMatchObject({
      permissionMode: "full_access",
      model: "claude-opus",
    });
  });

  it("disables Retry moving edit with inline AgentSpinningDots and unchanged label while recovery moves files", async () => {
    vi.stubGlobal("File", NodeFile);
    const WINNER = "winner-thread";
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await sha256Hex(bytes);
    const file = new File([bytes], "notes.txt", { type: "text/plain" });
    const [read] = holdFileReads(1);

    const { draft } = await mountDraftTile(
      async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          destination: WINNER,
          issue: {
            code: "unsent",
            message: "Message sent. Your later edit is unsent.",
            retryable: false,
          },
          files: [
            {
              hash,
              fileName: "notes.txt",
              mediaType: "text/plain",
              file,
            },
          ],
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "sent words, then more" },
                  {
                    type: "fileAttachment",
                    attrs: {
                      id: "file-1",
                      hash,
                      fileName: "notes.txt",
                      mediaType: "text/plain",
                      size: bytes.byteLength,
                      uploadState: null,
                    },
                  },
                ],
              },
            ],
          },
        }));
      },
      [
        chatProjection(WINNER, {
          hostId: HOST,
          userId: USER,
          ownedByViewer: true,
          chatKind: "thread",
          threadOf: BOT,
          parentId: BOT,
          title: "Recovery",
        }),
      ],
      {},
    );

    await read.started;

    const retryButton = screen.getByRole("button", {
      name: "Retry moving edit",
    });
    expect(retryButton.hasAttribute("disabled")).toBe(true);
    expect(retryButton.textContent).toContain("Retry moving edit");
    expect(retryButton.querySelector('[aria-hidden="true"]')).not.toBeNull();

    await act(async () => {
      read.release();
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id) === undefined,
      );
    });
  });

  it("holds the move across keystrokes while destination is occupied, exposes Retry moving edit, and resumes when cleared", async () => {
    vi.stubGlobal("File", NodeFile);
    const WINNER = "winner-thread";
    const bytes = new Uint8Array([4, 5, 6]);
    const hash = await sha256Hex(bytes);
    const file = new File([bytes], "notes.txt", { type: "text/plain" });

    const { draft } = await mountDraftTile(
      async (created) => {
        // Seed the occupied destination once signed in: composer drafts are kept per account.
        useComposerDraftStore
          .getState()
          .setSnapshot({ epicId: EPIC, chatId: WINNER }, doc("occupied"), null);
        await changeChatDraft(created, (current) => ({
          ...current,
          destination: null,
          transfer: { epicId: EPIC, chatId: WINNER },
          issue: {
            code: "mismatch",
            message:
              "This edit wasn't sent. The original message is unchanged.",
            retryable: false,
          },
          files: [
            {
              hash,
              fileName: "notes.txt",
              mediaType: "text/plain",
              file,
            },
          ],
          content: withAttachmentDoc("edited offline", hash, bytes.byteLength),
        }));
      },
      [
        chatProjection(WINNER, {
          hostId: HOST,
          userId: USER,
          ownedByViewer: true,
          chatKind: "thread",
          threadOf: BOT,
          parentId: BOT,
          title: "Winner",
        }),
      ],
      {},
    );

    await untilClockless(() => bodySeam.latestProps !== null);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Retry moving edit");
    expect(
      screen.getByRole("button", { name: "Retry moving edit" }),
    ).toBeDefined();
    expect(await getImageBytes(hash)).toBeUndefined();

    const currentWhileOccupied = await readChatDraft(USER, draft.id);
    if (currentWhileOccupied === undefined) {
      throw new Error("expected draft to exist");
    }
    await act(async () => {
      await editChatDraft(currentWhileOccupied, {
        content: withAttachmentDoc(
          "edited offline twice",
          hash,
          bytes.byteLength,
        ),
      });
    });
    expect(await getImageBytes(hash)).toBeUndefined();

    const occupiedDraftId = readComposerDraftSnapshot({
      epicId: EPIC,
      chatId: WINNER,
    }).draftId;
    await act(async () => {
      useComposerDraftStore
        .getState()
        .clearDraft({ epicId: EPIC, chatId: WINNER });
      if (occupiedDraftId !== null) {
        useComposerDraftStore
          .getState()
          .fenceAndDetachSubmittedDraft(
            { epicId: EPIC, chatId: WINNER },
            occupiedDraftId,
            null,
          );
      }
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id) === undefined,
      );
    });

    expect(Array.from((await getImageBytes(hash)) ?? [])).toEqual([4, 5, 6]);
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: WINNER }).content,
    ).toEqual(
      withAttachmentDoc("edited offline twice", hash, bytes.byteLength),
    );
    const tabCanvas = Object.values(
      useEpicCanvasStore.getState().canvasByTabId,
    )[0];
    expect(
      Object.values(tabCanvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.type === "chat" && tile.id === WINNER,
      ),
    ).toBe(true);
  });

  it("auto-resumes a pending cross-task transfer once the other task warms with an owned row", async () => {
    const OTHER_EPIC = "other-epic";
    const CROSS = "cross-thread";

    const { draft } = await mountDraftTile(
      async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          destination: null,
          transfer: { epicId: OTHER_EPIC, chatId: CROSS },
          issue: {
            code: "mismatch",
            message:
              "This edit wasn't sent. The original message is unchanged.",
            retryable: false,
          },
          content: doc("cross edit"),
        }));
      },
      [],
      {},
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Retry moving edit");
    expect(
      readComposerDraftSnapshot({ epicId: OTHER_EPIC, chatId: CROSS }).content,
    ).not.toEqual(doc("cross edit"));
    expect((await readChatDraft(USER, draft.id))?.transfer).toEqual({
      epicId: OTHER_EPIC,
      chatId: CROSS,
    });

    warmEpic(OTHER_EPIC, [
      chatProjection(CROSS, {
        hostId: HOST,
        userId: USER,
        ownedByViewer: true,
        chatKind: "thread",
        threadOf: BOT,
        parentId: BOT,
        title: "Cross",
      }),
    ]);
    const otherHandle = __getOpenEpicRegistryForTests().peek(OTHER_EPIC);
    if (otherHandle === null) throw new Error("other epic not warm");
    handleHostIds.set(otherHandle, HOST);

    await act(async () => {
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id)?.transfer === null,
      );
    });

    expect(
      readComposerDraftSnapshot({ epicId: OTHER_EPIC, chatId: CROSS }).content,
    ).toEqual(doc("cross edit"));
    const after = await readChatDraft(USER, draft.id);
    expect(after?.destination).toBeNull();
    expect(after?.transfer).toBeNull();
  });

  it("re-runs recovery once with latest edit B when edited while its file moves without committing stale A", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("File", NodeFile);
    const WINNER = "winner-thread";
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await sha256Hex(bytes);
    const file = new File([bytes], "notes.txt", { type: "text/plain" });
    const [readForA, readForB] = holdFileReads(2);

    const observedWinnerContents: JsonContent[] = [];
    const unsubscribeComposer = useComposerDraftStore.subscribe(() => {
      const snap = readComposerDraftSnapshot({ epicId: EPIC, chatId: WINNER });
      if (snap.content.content && snap.content.content.length > 0) {
        observedWinnerContents.push(snap.content);
      }
    });

    try {
      const { draft } = await mountDraftTile(
        async (created) => {
          await changeChatDraft(created, (current) => ({
            ...current,
            destination: null,
            transfer: { epicId: EPIC, chatId: WINNER },
            issue: {
              code: "mismatch",
              message:
                "This edit wasn't sent. The original message is unchanged.",
              retryable: false,
            },
            files: [
              {
                hash,
                fileName: "notes.txt",
                mediaType: "text/plain",
                file,
              },
            ],
            content: withAttachmentDoc("A", hash, bytes.byteLength),
          }));
        },
        [
          chatProjection(WINNER, {
            hostId: HOST,
            userId: USER,
            ownedByViewer: true,
            chatKind: "thread",
            threadOf: BOT,
            parentId: BOT,
            title: "Winner",
          }),
        ],
        {},
      );

      await readForA.started;

      act(() => {
        bodySeam.latestProps?.onDocumentChange(
          withAttachmentDoc("B", hash, bytes.byteLength),
          { from: 1, to: 1 },
        );
      });

      await act(async () => {
        readForA.release();
        await readForB.started;
      });

      expect(
        observedWinnerContents.some(
          (entry) =>
            JSON.stringify(entry) ===
            JSON.stringify(withAttachmentDoc("A", hash, bytes.byteLength)),
        ),
      ).toBe(false);

      await act(async () => {
        readForB.release();
        await untilClockless(
          () => useChatDrafts.getState().get(draft.id) === undefined,
        );
      });

      expect(
        readComposerDraftSnapshot({ epicId: EPIC, chatId: WINNER }).content,
      ).toEqual(withAttachmentDoc("B", hash, bytes.byteLength));
      const tabCanvas = Object.values(
        useEpicCanvasStore.getState().canvasByTabId,
      )[0];
      expect(
        Object.values(tabCanvas?.tilesByInstanceId ?? {}).some(
          (tile) => tile?.type === "chat" && tile.id === WINNER,
        ),
      ).toBe(true);
    } finally {
      unsubscribeComposer();
    }
  });
});

describe("ChatDraftTile without a draft to open", () => {
  it("says a draft that is no longer stored is gone, with no retry", async () => {
    const rig = await mountDraftTile(() => Promise.resolve(), [], {});
    await changeChatDraft(rig.draft, () => null);

    rig.reload();

    expect(
      await screen.findByText(
        "This draft is no longer saved on this device. Close this tab.",
      ),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("offers a retry when the read fails, and opens the draft once storage answers", async () => {
    const rig = await mountDraftTile(() => Promise.resolve(), [], {});
    // Reads finish in the order asked, so the mounted tile's own is done too
    // and cannot publish the draft again after the reload.
    await readChatDraft(USER, rig.draft.id);
    const broken = vi
      .spyOn(IDBObjectStore.prototype, "get")
      .mockImplementation(() => {
        throw new DOMException("storage is broken", "UnknownError");
      });

    rig.reload();
    expect(await screen.findByText("Couldn't open this draft.")).not.toBeNull();
    broken.mockRestore();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("button", { name: "Send" })).not.toBeNull();
  });
});
