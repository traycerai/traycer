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
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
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
  sweepClosedChatDrafts,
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
  it("flushes a debounced edit made while epic.createChat is in flight before recording the receipt outcome", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const createStarted = Promise.withResolvers<CreateChatRequestV18>();
    const createAnswer = Promise.withResolvers<CreateChatResponseV18>();

    const { draft } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      {
        "epic.createChat": (request) => {
          createStarted.resolve(request);
          return createAnswer.promise;
        },
      },
    );

    const sendButton = screen.getByRole("button", { name: "Send" });
    expect(sendButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(sendButton);

    const dispatchedRequest = await createStarted.promise;
    expect(dispatchedRequest.initialMessage?.content).toEqual(
      doc("sent words"),
    );
    expect(locks?.heldNames()).toContain(draft.id);

    act(() => {
      bodySeam.latestProps?.onDocumentChange(doc("sent words, then more"), {
        from: 1,
        to: 1,
      });
    });
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(
      doc("sent words"),
    );

    const outcomeSettled = new Promise<void>((resolve) => {
      const check = () => {
        if (
          useChatDrafts.getState().get(draft.id)?.destination === draft.chatId
        ) {
          unsubscribe();
          resolve();
        }
      };
      const unsubscribe = useChatDrafts.subscribe(check);
      check();
    });

    await act(async () => {
      createAnswer.resolve({ chatId: draft.chatId, resolution: "created" });
      await outcomeSettled;
      await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
    });

    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(
      screen.getByText("Message sent. Your later edit is unsent."),
    ).toBeDefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    const stored = await readChatDraft(USER, draft.id);
    if (stored === undefined) throw new Error("expected draft to remain");
    expect(stored.destination).toBe(draft.chatId);
    expect(stored.content).toEqual(doc("sent words, then more"));
    expect(stored.issue).toMatchObject({ code: "unsent", retryable: false });

    await sweepClosedChatDrafts(USER, new Set());
    expect(await readChatDraft(USER, draft.id)).toEqual(stored);
  });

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

  it("drains an edit typed mid-flush before recording the receipt outcome", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const createStarted = Promise.withResolvers<CreateChatRequestV18>();
    const createAnswer = Promise.withResolvers<CreateChatResponseV18>();

    const { draft } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      {
        "epic.createChat": (request) => {
          createStarted.resolve(request);
          return createAnswer.promise;
        },
      },
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await createStarted.promise;

    act(() => {
      bodySeam.latestProps?.onDocumentChange(doc("sent words, then edit 1"), {
        from: 1,
        to: 1,
      });
    });

    let midFlushTyped = false;
    const unsubscribeMidFlush = useChatDrafts.subscribe((state) => {
      const current = state.get(draft.id);
      if (
        !midFlushTyped &&
        current !== undefined &&
        current.destination === null &&
        JSON.stringify(current.content) ===
          JSON.stringify(doc("sent words, then edit 1"))
      ) {
        midFlushTyped = true;
        bodySeam.latestProps?.onDocumentChange(
          doc("sent words, then mid-flush edit 2"),
          { from: 1, to: 1 },
        );
      }
    });

    const outcomeSettled = new Promise<void>((resolve) => {
      const check = () => {
        if (
          useChatDrafts.getState().get(draft.id)?.destination === draft.chatId
        ) {
          unsubscribeOutcome();
          resolve();
        }
      };
      const unsubscribeOutcome = useChatDrafts.subscribe(check);
      check();
    });

    try {
      await act(async () => {
        createAnswer.resolve({ chatId: draft.chatId, resolution: "created" });
        await outcomeSettled;
        await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
      });
    } finally {
      unsubscribeMidFlush();
    }

    expect(midFlushTyped).toBe(true);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(
      screen.getByText("Message sent. Your later edit is unsent."),
    ).toBeDefined();

    const stored = await readChatDraft(USER, draft.id);
    if (stored === undefined) throw new Error("expected draft to remain");
    expect(stored.destination).toBe(draft.chatId);
    expect(stored.content).toEqual(doc("sent words, then mid-flush edit 2"));
    expect(stored.issue).toMatchObject({ code: "unsent", retryable: false });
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

  it("clears saving.current on settlement so Retry succeeds after a failed flush whose edit was folded into an unconfirmed outcome", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const create1Started = Promise.withResolvers<CreateChatRequestV18>();
    const create1Answer = Promise.withResolvers<CreateChatResponseV18>();
    let createCalls = 0;

    const { draft } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      {
        "epic.createChat": (request) => {
          createCalls += 1;
          if (createCalls === 1) {
            create1Started.resolve(request);
            return create1Answer.promise;
          }
          return Promise.resolve({
            chatId: request.chatId,
            resolution: "created",
          });
        },
      },
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await create1Started.promise;

    act(() => {
      bodySeam.latestProps?.onDocumentChange(doc("sent words, then more"), {
        from: 1,
        to: 1,
      });
    });

    const putSpy = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(() => {
        throw new Error("idb put failed");
      });

    try {
      await act(async () => {
        create1Answer.resolve({
          chatId: draft.chatId,
          refusal: {
            kind: "local-store-unavailable",
            message: "The store is closed.",
            remedy: "Reopen it.",
          },
        });
        await untilClockless(
          () =>
            useChatDrafts.getState().get(draft.id)?.issue?.retryable === true &&
            (locks?.heldNames().length ?? 0) === 0,
        );
      });
    } finally {
      putSpy.mockRestore();
    }

    const foldedAfterRefusal = await readChatDraft(USER, draft.id);
    expect(foldedAfterRefusal?.content).toEqual(doc("sent words, then more"));
    expect(foldedAfterRefusal?.issue?.retryable).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await act(async () => {
      await untilClockless(
        () =>
          useChatDrafts.getState().get(draft.id)?.destination ===
            draft.chatId && (locks?.heldNames().length ?? 0) === 0,
      );
    });

    expect(createCalls).toBe(2);
    expect(
      screen.getByText("Message sent. Your later edit is unsent."),
    ).toBeDefined();
    const afterRetry = await readChatDraft(USER, draft.id);
    expect(afterRetry?.destination).toBe(draft.chatId);
    expect(afterRetry?.content).toEqual(doc("sent words, then more"));
    expect(afterRetry?.issue).toMatchObject({
      code: "unsent",
      retryable: false,
    });
  });
});
