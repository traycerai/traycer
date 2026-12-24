import {
  bodySeam,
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
import { File as NodeFile } from "node:buffer";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { DraftsPutBlobResponseV12 } from "@traycer/protocol/host/drafts/schemas";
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
import { harnessRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { sha256Hex } from "@/lib/composer/landing-image-store";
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

beforeEach(startDraftTileCase);
afterEach(endDraftTileCase);

describe("ChatDraftTile DraftEditor sending", () => {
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

  it("disables Retry moving edit with inline AgentSpinningDots and unchanged label while recovery uploads files", async () => {
    vi.stubGlobal("File", NodeFile);
    const WINNER = "winner-thread";
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await sha256Hex(bytes);
    const file = new File([bytes], "notes.txt", { type: "text/plain" });
    const putStarted = Promise.withResolvers<void>();
    const putAnswer = Promise.withResolvers<DraftsPutBlobResponseV12>();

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
      {
        "drafts.putBlob": () => {
          putStarted.resolve();
          return putAnswer.promise;
        },
      },
    );

    await putStarted.promise;

    const retryButton = screen.getByRole("button", {
      name: "Retry moving edit",
    });
    expect(retryButton.hasAttribute("disabled")).toBe(true);
    expect(retryButton.textContent).toContain("Retry moving edit");
    expect(retryButton.querySelector('[aria-hidden="true"]')).not.toBeNull();

    await act(async () => {
      putAnswer.resolve({ ok: true });
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id) === undefined,
      );
    });
  });

  it("holds auto-upload across keystrokes while destination is occupied, exposes Retry moving edit, and resumes when cleared", async () => {
    vi.stubGlobal("File", NodeFile);
    const WINNER = "winner-thread";
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await sha256Hex(bytes);
    const file = new File([bytes], "notes.txt", { type: "text/plain" });
    let putCalls = 0;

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
      {
        "drafts.putBlob": () => {
          putCalls += 1;
          return { ok: true };
        },
      },
    );

    await untilClockless(() => bodySeam.latestProps !== null);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Retry moving edit");
    expect(
      screen.getByRole("button", { name: "Retry moving edit" }),
    ).toBeDefined();
    expect(putCalls).toBe(0);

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
    expect(putCalls).toBe(0);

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

    expect(putCalls).toBe(1);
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

  it("re-runs recovery once with latest edit B when edited mid-transfer-upload without committing stale A", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("File", NodeFile);
    const WINNER = "winner-thread";
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await sha256Hex(bytes);
    const file = new File([bytes], "notes.txt", { type: "text/plain" });
    const put1Started = Promise.withResolvers<void>();
    const put1Answer = Promise.withResolvers<DraftsPutBlobResponseV12>();
    const put2Started = Promise.withResolvers<void>();
    const put2Answer = Promise.withResolvers<DraftsPutBlobResponseV12>();
    let putCount = 0;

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
        {
          "drafts.putBlob": () => {
            putCount += 1;
            if (putCount === 1) {
              put1Started.resolve();
              return put1Answer.promise;
            }
            put2Started.resolve();
            return put2Answer.promise;
          },
        },
      );

      await put1Started.promise;

      act(() => {
        bodySeam.latestProps?.onDocumentChange(
          withAttachmentDoc("B", hash, bytes.byteLength),
          { from: 1, to: 1 },
        );
      });

      await act(async () => {
        put1Answer.resolve({ ok: true });
        await put2Started.promise;
      });

      expect(
        observedWinnerContents.some(
          (entry) =>
            JSON.stringify(entry) ===
            JSON.stringify(withAttachmentDoc("A", hash, bytes.byteLength)),
        ),
      ).toBe(false);

      await act(async () => {
        put2Answer.resolve({ ok: true });
        await untilClockless(
          () => useChatDrafts.getState().get(draft.id) === undefined,
        );
      });

      expect(putCount).toBe(2);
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

describe("ChatDraftTile with another agent shown in place of the bot's", () => {
  it("stores an effort picked there on the bot's own agent and model", async () => {
    const botSettings: ChatRunSettings = {
      ...CLAUDE_SETTINGS,
      harnessId: "codex",
      model: "codex-model",
    };
    const harnessRows = [
      harnessRow("claude", {}),
      harnessRow("codex", { available: false }),
    ];
    const { draft } = await mountDraftTile(() => Promise.resolve(), [], {
      "epic.getChatRunSettings": () => ({ settings: botSettings }),
      "agent.gui.listHarnesses": () => ({ harnesses: harnessRows }),
      "agent.gui.listModels": (params) => ({
        harnessId: params.harnessId,
        models: [
          {
            harnessId: params.harnessId,
            slug: `${params.harnessId}-model`,
            label: `${params.harnessId}-model`,
            description: null,
            contextWindow: null,
            maxOutputTokens: null,
            defaultReasoningEffort: null,
            supportedReasoningEfforts: ["low", "high"].map((id) => ({
              id,
              label: id,
              description: null,
            })),
            defaultServiceTier: null,
            supportedServiceTiers: [],
            metadata: {},
          },
        ],
      }),
    });
    await untilClockless(() => {
      const toolbar = bodySeam.latestProps?.toolbarStore.getState();
      return (
        toolbar?.selection.harnessId === "claude" &&
        toolbar.selectedModel !== null
      );
    });

    act(() => {
      bodySeam.latestProps?.toolbarStore.getState().setReasoning("high");
    });
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.overrides.reasoningEffort ===
        "high",
    );

    const stored = await readChatDraft(USER, draft.id);
    expect(stored?.settings).toMatchObject({
      harnessId: "codex",
      model: "codex-model",
      reasoningEffort: "high",
    });
    expect(stored?.overrides).toEqual({ reasoningEffort: "high" });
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
