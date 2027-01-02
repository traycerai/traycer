import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import type { FatalErrorDetails } from "@traycer/protocol/framework/index";
import type { ChatMessageDeliveryV142 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { captureComposerDraftDeliveries } from "@/lib/drafts/draft-mirror-coordinator";
import { resetUndeliveredSendsForTests } from "@/lib/persist/undelivered-sends-port";
import type { DesktopDraftDelivery } from "@/lib/persist/landing-sends-port";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  closeSentDraft,
  stopOpening,
  initialChatHandoffKey,
  openSentDraft,
  registerInitialChatHandoff,
  selectInitialChatHandoff,
  selectSentDraftQueue,
  useInitialChatHandoffStore,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";
import { NO_FILES } from "@/lib/composer/message-files";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import {
  useWorktreeIntentStagingStore,
  readStagedWorktreeIntent,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  queueOpeningFollowUp,
  useChatTileOpening,
  useOpeningWorktreeIntent,
  waitsForOpeningSend,
  type ChatTileOpening,
  type OpeningChat,
} from "@/components/epic-canvas/renderers/chat-tile-opening";

const tracking = vi.hoisted(() => ({
  track:
    vi.fn<
      typeof import("@/lib/persist/landing-sends-port").trackDesktopChatDraftSend
    >(),
}));

vi.mock("@/lib/persist/landing-sends-port", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/persist/landing-sends-port")>()),
  desktopLandingSends: () => true,
  trackDesktopChatDraftSend: tracking.track,
}));

const CHAT: OpeningChat = {
  userId: "user-1",
  hostId: "host-1",
  epicId: "epic-1",
  chatId: "chat-1",
};
const SCOPE: InitialChatHandoffScope = {
  hostId: CHAT.hostId,
  userId: CHAT.userId,
  epicId: CHAT.epicId,
};
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: text === "" ? [] : [{ type: "text", text }],
      },
    ],
  };
}

/** What the box submits for `content`, as an ordinary send with the handoff's settings. */
function submit(
  content: JsonContent,
  changes: Partial<Omit<ChatComposerSubmitInput, "files">> | undefined,
): ChatComposerSubmitInput {
  return {
    content,
    files: NO_FILES,
    contentText: "",
    attachments: [],
    settings: SETTINGS,
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [] },
    restartConfirmed: false,
    ...changes,
  };
}

const CANVAS_CARD = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-ann",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "canvas note",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

const PERSONAL: AccountContext = { type: "PERSONAL" };
const TEAM: AccountContext = { type: "TEAM", teamId: "team-1" };

const OWNER_KEY: WorktreeStagingKey = {
  surface: "owner",
  hostId: CHAT.hostId,
  epicId: CHAT.epicId,
  ownerKind: "chat",
  ownerId: CHAT.chatId,
};

const DELIVERIES: DesktopDraftDelivery[] = [
  {
    draftId: "draft-1",
    target: { hostId: CHAT.hostId, accountId: CHAT.userId ?? "" },
    sourceChatId: CHAT.chatId,
    source: {
      address: { kind: "chat-composer", key: "composer-key" },
      draftId: "draft-1",
      row: "{}",
      clearRevision: 0,
      observedEditId: null,
    },
  },
];

function withDeliveries(text: string) {
  const content = doc(text);
  return submit(content, {
    deliveryPolicy: "after_turn",
    restore: {
      content,
      browserAnnotations: [],
      draftDeliveries: DELIVERIES,
    },
  });
}

function withCapturedDeliveries(
  text: string,
  draftDeliveries: ReadonlyArray<DesktopDraftDelivery>,
) {
  const content = doc(text);
  return submit(content, {
    restore: { content, browserAnnotations: [], draftDeliveries },
  });
}

function captureDisplayedDraft(
  address: { readonly epicId: string; readonly chatId: string },
  content: JsonContent,
  displayedDraftId: string,
): ReadonlyArray<DesktopDraftDelivery> {
  return (
    captureComposerDraftDeliveries(
      { address, submittedContent: content, displayedDraftId },
      CHAT.hostId,
    ).draftDeliveries ?? []
  );
}

function registerOpening(
  opensNewTask: boolean,
  worktreeIntent: WorktreeIntent | null,
): void {
  registerInitialChatHandoff({
    ...SCOPE,
    accountContext: PERSONAL,
    chatId: CHAT.chatId,
    content: doc("Fix the build"),
    settings: SETTINGS,
    worktreeIntent,
    placement: null,
    opensNewTask,
    messageId: "message-first",
    clientActionId: "action-first",
    createdAt: 1,
  });
}

function followUps() {
  return (
    selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
      ?.followUps ?? []
  );
}

describe("queueOpeningFollowUp", () => {
  beforeEach(() => {
    tracking.track.mockReset();
    tracking.track.mockReturnValue(true);
    resetUndeliveredSendsForTests();
    useInitialChatHandoffStore.getState().resetForTests();
    useWorktreeIntentStagingStore.getState().resetForTests();
    useAccountContextStore.setState({ accountContext: PERSONAL });
    useComposerDraftStore.setState({ drafts: {} });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: CHAT.userId ?? "", username: "user-1" },
      shareableTeams: [{ teamId: "team-1", slug: "acme", avatarUrl: null }],
    });
  });

  it("appends the text as typed, with ids the driver sends it under, behind the ones already queued", () => {
    registerOpening(true, null);

    expect(
      queueOpeningFollowUp(
        CHAT,
        submit(doc("Then list open PRs"), undefined),
        false,
      ),
    ).toBe(true);
    expect(
      queueOpeningFollowUp(
        CHAT,
        submit(doc("  And close stale ones "), undefined),
        false,
      ),
    ).toBe(true);

    const queued = followUps();
    expect(queued.map((item) => item.text)).toEqual([
      "Then list open PRs",
      "  And close stale ones ",
    ]);
    expect(queued.map((item) => item.deliveryPolicy)).toEqual([
      "after_turn",
      "after_turn",
    ]);
    const ids = queued.flatMap((item) => [item.messageId, item.clientActionId]);
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(4);
  });

  it("keeps two new-bot previews distinct and their follow-ups through reload and tab close", async () => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "One", email: "one@example.com" },
        { userId: "user-1", username: "One" },
        [],
      );
    const draftId = "draft-sent-1";
    const sentScope = { ...SCOPE, sentDraftId: draftId };
    openSentDraft({
      ...CHAT,
      userId: "user-1",
      draftId,
      chatId: CHAT.chatId,
      content: doc("Fix the build"),
      browserAnnotations: [],
      settings: SETTINGS,
      worktreeIntent: null,
      messageId: "message-first",
      clientActionId: "action-first",
      createdAt: 1,
    });
    const rowKey = initialChatHandoffKey(sentScope);
    const changedSettings = { ...SETTINGS, model: "gpt-5.2-codex" };
    expect(
      await queueOpeningFollowUp(
        CHAT,
        submit(doc("Follow up with the changed model"), {
          settings: changedSettings,
        }),
        false,
      ),
    ).toBe(true);

    const beforeReload = selectSentDraftQueue(
      useInitialChatHandoffStore.getState(),
      SCOPE,
      CHAT.chatId,
    );
    expect(beforeReload).toMatchObject({
      key: rowKey,
      sentDraftId: draftId,
      status: "sending",
      followUps: [
        {
          text: "Follow up with the changed model",
          settings: changedSettings,
        },
      ],
    });

    const secondDraftId = "draft-sent-2";
    const secondChat = { ...CHAT, chatId: "chat-2" };
    const secondScope = { ...SCOPE, sentDraftId: secondDraftId };
    openSentDraft({
      ...secondChat,
      userId: "user-1",
      draftId: secondDraftId,
      chatId: secondChat.chatId,
      content: doc("Also fix the build"),
      browserAnnotations: [],
      settings: SETTINGS,
      worktreeIntent: null,
      messageId: "message-first-2",
      clientActionId: "action-first-2",
      createdAt: 2,
    });
    const secondKey = initialChatHandoffKey(secondScope);
    const secondQueued = await queueOpeningFollowUp(
      secondChat,
      submit(doc("Follow up on the second bot"), undefined),
      false,
    );
    expect(secondQueued).toBe(true);
    expect(
      selectSentDraftQueue(
        useInitialChatHandoffStore.getState(),
        SCOPE,
        secondChat.chatId,
      ),
    ).toMatchObject({
      key: secondKey,
      sentDraftId: secondDraftId,
      followUps: [{ text: "Follow up on the second bot" }],
    });

    await useInitialChatHandoffStore.persist.rehydrate();
    closeSentDraft(draftId);
    closeSentDraft(secondDraftId);
    expect(
      selectSentDraftQueue(
        useInitialChatHandoffStore.getState(),
        SCOPE,
        CHAT.chatId,
      ),
    ).toMatchObject({
      key: rowKey,
      sentDraftId: draftId,
      status: "sending",
      followUps: beforeReload?.followUps,
    });
  });

  it("queues what was typed: an indented line, a blank one, and the next, each in the row the opening draws", () => {
    registerOpening(true, null);
    const typed: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "    first" }] },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "second" }] },
      ],
    };

    expect(queueOpeningFollowUp(CHAT, submit(typed, undefined), false)).toBe(
      true,
    );

    expect(followUps().map((item) => item.text)).toEqual([
      "    first\n\nsecond",
    ]);
    const { result } = renderHook(() => useChatTileOpening(CHAT, true));
    const row = result.current?.rows.followUps[0];
    expect(
      row?.content.content?.map((paragraph) =>
        (paragraph.content ?? []).map((node) => node.text ?? "").join(""),
      ),
    ).toEqual(["    first", "", "second"]);
  });

  it("leaves the box alone for a message with an image", () => {
    registerOpening(true, null);
    const withImage: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "look" },
            {
              type: "imageAttachment",
              attrs: {
                id: "img-1",
                fileName: "shot.png",
                mimeType: "image/png",
                size: 128,
                hash: "a".repeat(64),
              },
            },
          ],
        },
      ],
    };

    expect(
      queueOpeningFollowUp(CHAT, submit(withImage, undefined), false),
    ).toBe(false);
    expect(followUps()).toEqual([]);
  });

  it("queues paragraphs joined by hard breaks as text", () => {
    registerOpening(true, null);
    const lines: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "one" },
            { type: "hardBreak" },
            { type: "text", text: "two" },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "three" }] },
      ],
    };

    expect(queueOpeningFollowUp(CHAT, submit(lines, undefined), false)).toBe(
      true,
    );
    expect(followUps()).toHaveLength(1);
  });

  const MENTION: JsonContent = {
    type: "mention",
    attrs: { id: "file-1", label: "readme.md" },
  };
  const MARKED: JsonContent = {
    type: "text",
    text: "bold",
    marks: [{ type: "bold" }],
  };

  it.each<[string, JsonContent]>([
    ["a mention", MENTION],
    ["marked text", MARKED],
  ])("leaves the box alone for %s", (_name, node) => {
    registerOpening(true, null);
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "look at " }, node],
        },
      ],
    };

    expect(queueOpeningFollowUp(CHAT, submit(content, undefined), false)).toBe(
      false,
    );
    expect(followUps()).toEqual([]);
  });

  it.each<[string, Partial<ChatComposerSubmitInput>]>([
    ["an annotation card with no crop", { attachments: [CANVAS_CARD] }],
    [
      "an annotation card in the restore",
      {
        restore: {
          content: doc("look"),
          browserAnnotations: [CANVAS_CARD],
        },
      },
    ],
    [
      "a draft delivery",
      {
        restore: {
          content: doc("look"),
          browserAnnotations: [],
          draftDeliveries: [
            {
              draftId: "draft-1",
              target: { hostId: CHAT.hostId, accountId: "account-1" },
            },
          ],
        },
      },
    ],
    ["a confirmed restart", { restartConfirmed: true }],
    ["a steer", { deliveryPolicy: "after_safe_point" }],
    ["other settings", { settings: { ...SETTINGS, model: "another-model" } }],
  ])("leaves the box alone for %s", (_name, changes) => {
    registerOpening(true, null);

    expect(
      queueOpeningFollowUp(CHAT, submit(doc("look"), changes), false),
    ).toBe(false);
    expect(followUps()).toEqual([]);
  });

  it("records after_safe_point for Focused-view follow-ups and tracks desktop drafts under the same policy", () => {
    registerOpening(true, null);
    useInitialChatHandoffStore.getState().markChatCreated(SCOPE, CHAT.chatId);

    expect(
      queueOpeningFollowUp(CHAT, withDeliveries("Steer this turn"), true),
    ).toBe(true);
    expect(
      queueOpeningFollowUp(
        CHAT,
        submit(doc("Also check logs"), { deliveryPolicy: "after_safe_point" }),
        true,
      ),
    ).toBe(true);

    const queued = followUps();
    expect(queued.map((item) => [item.text, item.deliveryPolicy])).toEqual([
      ["Steer this turn", "after_safe_point"],
      ["Also check logs", "after_safe_point"],
    ]);
    expect(tracking.track).toHaveBeenCalledTimes(1);
    expect(tracking.track.mock.calls[0]?.[3]).toMatchObject({
      clientActionId: queued[0]?.clientActionId,
      deliveryPolicy: "after_safe_point",
      fallbackDeliveryPolicy: "after_turn",
    });
  });

  it("keeps earlier Focused steers but queues a press after Stop for the next turn", () => {
    registerOpening(true, null);
    expect(
      queueOpeningFollowUp(CHAT, submit(doc("before"), undefined), true),
    ).toBe(true);
    stopOpening({
      ...CHAT,
      userId: "user-1",
      messageId: "message-first",
      clientActionId: "action-first",
    });
    expect(
      queueOpeningFollowUp(CHAT, submit(doc("after"), undefined), true),
    ).toBe(true);
    expect(followUps().map((item) => [item.text, item.deliveryPolicy])).toEqual(
      [
        ["before", "after_safe_point"],
        ["after", "after_turn"],
      ],
    );
  });

  it("queues a message sent to run after the turn, with the handoff's own settings", () => {
    registerOpening(true, null);

    expect(
      queueOpeningFollowUp(
        CHAT,
        submit(doc("look"), {
          deliveryPolicy: "after_turn",
          settings: { ...SETTINGS },
        }),
        false,
      ),
    ).toBe(true);
    expect(followUps()).toHaveLength(1);
  });

  it("leaves the box alone for an empty message", () => {
    registerOpening(true, null);

    expect(
      queueOpeningFollowUp(CHAT, submit(doc("   "), undefined), false),
    ).toBe(false);
    expect(queueOpeningFollowUp(CHAT, submit(doc(""), undefined), false)).toBe(
      false,
    );
    expect(followUps()).toEqual([]);
  });

  it("queues nothing when the chat has no opening handoff", () => {
    registerOpening(false, null);

    expect(
      queueOpeningFollowUp(
        CHAT,
        submit(doc("Then list open PRs"), undefined),
        false,
      ),
    ).toBe(false);
    expect(
      queueOpeningFollowUp(
        { ...CHAT, chatId: "chat-2" },
        submit(doc("hello"), undefined),
        false,
      ),
    ).toBe(false);
    expect(followUps()).toEqual([]);
  });

  describe("a worktree pick staged for the chat", () => {
    const PICK = {
      entries: [
        {
          kind: "local" as const,
          workspacePath: "/work/repo",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };

    it("keeps the box, the desktop draft and the pick, until the pick is gone", () => {
      registerOpening(true, null);
      useInitialChatHandoffStore.getState().markChatCreated(SCOPE, CHAT.chatId);
      useWorktreeIntentStagingStore.getState().setIntent(OWNER_KEY, PICK);
      expect(
        queueOpeningFollowUp(CHAT, withDeliveries("Then list PRs"), false),
      ).toBe(false);
      expect(
        queueOpeningFollowUp(CHAT, submit(doc("Typed"), undefined), false),
      ).toBe(false);

      expect(followUps()).toEqual([]);
      expect(tracking.track).not.toHaveBeenCalled();
      expect(readStagedWorktreeIntent(OWNER_KEY)).toEqual(PICK);

      useWorktreeIntentStagingStore.getState().setIntent(OWNER_KEY, null);

      expect(
        queueOpeningFollowUp(CHAT, withDeliveries("Then list PRs"), false),
      ).toBe(true);
      expect(followUps().map((item) => item.text)).toEqual(["Then list PRs"]);
    });

    it("does not hold a pick staged for another chat, epic or host", () => {
      registerOpening(true, null);
      for (const key of [
        { ...OWNER_KEY, ownerId: "chat-2" },
        { ...OWNER_KEY, epicId: "epic-2" },
        { ...OWNER_KEY, hostId: "host-2" },
      ]) {
        useWorktreeIntentStagingStore.getState().setIntent(key, PICK);
      }

      expect(
        queueOpeningFollowUp(CHAT, submit(doc("Typed"), undefined), false),
      ).toBe(true);
    });
  });

  it("captures the account context live when queued, for the item and for Main's take", () => {
    registerOpening(true, null);
    useInitialChatHandoffStore.getState().markChatCreated(SCOPE, CHAT.chatId);
    useAccountContextStore.setState({ accountContext: TEAM });
    expect(
      queueOpeningFollowUp(CHAT, withDeliveries("Then list PRs"), false),
    ).toBe(true);

    expect(followUps()[0]?.accountContext).toEqual(TEAM);
    expect(tracking.track.mock.calls[0]?.[3]).toMatchObject({
      accountContext: TEAM,
    });
  });

  describe("a follow-up taken from the desktop's composer draft", () => {
    it("is queued once, after the main process takes its draft for that message", () => {
      registerOpening(true, null);
      useInitialChatHandoffStore.getState().markChatCreated(SCOPE, CHAT.chatId);

      expect(
        queueOpeningFollowUp(CHAT, withDeliveries("Then list PRs"), false),
      ).toBe(true);

      const queued = followUps();
      expect(queued.map((item) => item.text)).toEqual(["Then list PRs"]);
      expect(tracking.track).toHaveBeenCalledTimes(1);
      const [scope, messageId, drafts, submission] =
        tracking.track.mock.calls[0] ?? [];
      expect(scope).toEqual({
        hostId: CHAT.hostId,
        accountId: CHAT.userId,
        epicId: CHAT.epicId,
        chatId: CHAT.chatId,
      });
      expect(messageId).toBe(queued[0]?.messageId);
      expect(drafts).toBe(DELIVERIES);
      expect(submission).toMatchObject({
        clientActionId: queued[0]?.clientActionId,
        deliveryPolicy: "after_turn",
      });
      expect(submission.fallbackDeliveryPolicy).toBeUndefined();
    });

    it("is not queued when the main process refuses the take, and the queue stays as it was", () => {
      registerOpening(true, null);
      expect(
        queueOpeningFollowUp(
          CHAT,
          submit(doc("Then list PRs"), undefined),
          false,
        ),
      ).toBe(true);
      const before = followUps();
      tracking.track.mockReturnValue(false);

      expect(
        queueOpeningFollowUp(
          CHAT,
          withDeliveries("And close the stale ones"),
          false,
        ),
      ).toBe(false);

      expect(followUps()).toEqual(before);
    });

    it("re-reads a stale displayed draft id once, and reuses the queued action ids for the successful take", async () => {
      registerOpening(true, null);
      const address = { epicId: CHAT.epicId, chatId: CHAT.chatId };
      const content = doc("And close the stale ones");
      useComposerDraftStore
        .getState()
        .setSnapshot(address, content, { from: 1, to: 1 });
      const currentDraftId = readComposerDraftSnapshot(address).draftId;
      expect(currentDraftId).toEqual(expect.any(String));
      const staleDisplayedId = "draft-displayed-before-refresh";
      const staleDeliveries = captureDisplayedDraft(
        address,
        content,
        staleDisplayedId,
      );
      expect(staleDeliveries[0]?.draftId).toBe(staleDisplayedId);
      tracking.track.mockReturnValueOnce(false).mockReturnValueOnce(true);

      const accepted = await queueOpeningFollowUp(
        CHAT,
        withCapturedDeliveries("And close the stale ones", staleDeliveries),
        false,
      );

      expect(accepted).toBe(true);
      expect(followUps().map((item) => item.text)).toEqual([
        "And close the stale ones",
      ]);
      const [first, second] = tracking.track.mock.calls;
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      expect(first[0]).toEqual(second[0]);
      expect(first[0]).toEqual({
        hostId: CHAT.hostId,
        accountId: CHAT.userId,
        epicId: CHAT.epicId,
        chatId: CHAT.chatId,
      });
      expect(first[1]).toBe(second[1]);
      expect(first[3].clientActionId).toBe(second[3].clientActionId);
      expect(first[2]?.[0]?.draftId).toBe(staleDisplayedId);
      expect(second[2]?.[0]?.draftId).toBe(currentDraftId);
      expect(first[2]?.[0]?.sourceChatId).toBe(CHAT.chatId);
      expect(second[2]?.[0]?.sourceChatId).toBe(CHAT.chatId);
      expect(second[2]?.[0]?.target).toEqual({
        hostId: CHAT.hostId,
        accountId: CHAT.userId,
      });
    });

    it.each(["changed text", "wrong account"] as const)(
      "does not retry a refused stale-id take for %s and leaves the composer draft intact",
      async (mismatch) => {
        registerOpening(true, null);
        const address = { epicId: CHAT.epicId, chatId: CHAT.chatId };
        const submitted = doc("Then list PRs");
        useComposerDraftStore
          .getState()
          .setSnapshot(address, submitted, { from: 1, to: 1 });
        const staleDeliveries = captureDisplayedDraft(
          address,
          submitted,
          "draft-displayed-before-refresh",
        );
        const current =
          mismatch === "changed text"
            ? doc("Newer text stays in the box")
            : submitted;
        if (mismatch === "changed text")
          useComposerDraftStore
            .getState()
            .setSnapshot(address, current, { from: 1, to: 1 });
        else
          useAuthStore.setState({
            contextMetadata: { userId: "other-account", username: "other" },
          });
        const before = followUps();
        // Switching accounts clears the old account's drafts. The new account
        // can have the exact same text. It must not be offered to the old chat.
        if (mismatch === "wrong account")
          useComposerDraftStore
            .getState()
            .setSnapshot(address, current, { from: 1, to: 1 });
        tracking.track.mockReturnValue(false);

        const accepted = await queueOpeningFollowUp(
          CHAT,
          withCapturedDeliveries("Then list PRs", staleDeliveries),
          false,
        );

        expect(accepted).toBe(false);
        expect(tracking.track).toHaveBeenCalledTimes(1);
        expect(followUps()).toEqual(before);
        expect(readComposerDraftSnapshot(address).content).toEqual(current);
      },
    );
  });
});

describe("waitsForOpeningSend", () => {
  const SENDER = { type: "user", userId: "user-1" } as const;

  beforeEach(() => {
    useInitialChatHandoffStore.getState().resetForTests();
  });

  function openingState(
    awaitingDispatch: boolean,
    followUpCount: number,
  ): ChatTileOpening {
    return {
      awaitingDispatch,
      settings: SETTINGS,
      rows: {
        message: {
          messageId: "message-first",
          content: doc("Fix the build"),
          attachments: [],
          settings: SETTINGS,
          timestamp: 1,
          sender: SENDER,
        },
        followUps: Array.from({ length: followUpCount }, (_, index) => ({
          messageId: `follow-up-${index}`,
          content: doc(`Follow up ${index}`),
          attachments: [],
          settings: SETTINGS,
          timestamp: index + 2,
          sender: SENDER,
        })),
      },
    };
  }

  function liveSession(
    overrides: Partial<{
      readonly snapshotLoaded: boolean;
      readonly queueStatus: "idle" | "running" | "paused";
      readonly messageDelivery: ChatMessageDeliveryV142 | null;
      readonly accessAllowed: boolean;
      readonly fatalClose: FatalErrorDetails | null;
    }>,
  ) {
    return {
      snapshotLoaded: overrides.snapshotLoaded ?? true,
      queue: {
        status: overrides.queueStatus ?? "idle",
        items: [],
      },
      messageDelivery: overrides.messageDelivery ?? null,
      accessVerdict:
        overrides.accessAllowed === false
          ? ({ kind: "refused", code: "not-owner" } as const)
          : ({ kind: "allowed" } as const),
      accessVerdictEpoch: 1,
      connectionEpoch: 1,
      fatalClose: overrides.fatalClose ?? null,
    };
  }

  it("stops waiting once messageDelivery reports started and no opening follow-ups remain", () => {
    const started: ChatMessageDeliveryV142 = {
      messageId: "message-first",
      revision: 2,
      worktreeIntent: null,
      state: {
        phase: "started",
        turnId: "turn-1",
        assistantMessageId: "assistant-1",
      },
    };
    expect(
      waitsForOpeningSend(
        openingState(true, 0),
        liveSession({ messageDelivery: started }),
        [],
      ),
    ).toBe(false);
    // Queued follow-ups still hold new sends behind them until drained.
    expect(
      waitsForOpeningSend(
        openingState(true, 1),
        liveSession({ messageDelivery: started }),
        [],
      ),
    ).toBe(true);
  });

  it("stops waiting once already-settled follow-ups are filtered out of useChatTileOpening", () => {
    registerOpening(true, null);
    useInitialChatHandoffStore.getState().markChatCreated(SCOPE, CHAT.chatId);
    expect(
      queueOpeningFollowUp(CHAT, submit(doc("Follow up"), undefined), true),
    ).toBe(true);
    const handoff = selectInitialChatHandoff(
      useInitialChatHandoffStore.getState(),
      SCOPE,
    );
    const followUp = handoff?.followUps?.[0];
    if (handoff === null || followUp === undefined) {
      throw new Error("expected queued follow-up");
    }
    const started: ChatMessageDeliveryV142 = {
      messageId: "message-first",
      revision: 2,
      worktreeIntent: null,
      state: {
        phase: "started",
        turnId: "turn-1",
        assistantMessageId: "assistant-1",
      },
    };
    const { result, rerender } = renderHook(() =>
      useChatTileOpening(CHAT, true),
    );
    expect(result.current?.rows.followUps).toHaveLength(1);
    expect(
      waitsForOpeningSend(
        result.current,
        liveSession({ messageDelivery: started }),
        [],
      ),
    ).toBe(true);

    useInitialChatHandoffStore
      .getState()
      .markFollowUpsSettled(handoff, [followUp.clientActionId]);
    rerender();

    expect(result.current?.rows.followUps).toEqual([]);
    expect(
      waitsForOpeningSend(
        result.current,
        liveSession({ messageDelivery: started }),
        [],
      ),
    ).toBe(false);
  });

  it("waits for, and shows, only the messages behind an opening that is in the chat as not sent", () => {
    registerOpening(true, null);
    useInitialChatHandoffStore.getState().markChatCreated(SCOPE, CHAT.chatId);
    queueOpeningFollowUp(CHAT, submit(doc("second"), undefined), true);
    queueOpeningFollowUp(CHAT, submit(doc("third"), undefined), true);
    const store = useInitialChatHandoffStore.getState();
    const handoff = selectInitialChatHandoff(store, SCOPE);
    if (handoff === null) throw new Error("expected the opening");
    const before = renderHook(() => useChatTileOpening(CHAT, true));
    const queued = before.result.current?.rows.followUps;
    act(() => void store.markNotSent(handoff, "kept"));

    const opening = before.result.current;
    expect([opening?.rows.message, ...(opening?.rows.followUps ?? [])]).toEqual(
      queued,
    );
    expect(waitsForOpeningSend(opening, liveSession({}), [])).toBe(true);
  });

  it("stops waiting once the opening message is already in the transcript with no follow-ups", () => {
    expect(
      waitsForOpeningSend(
        openingState(true, 0),
        liveSession({ messageDelivery: null }),
        ["message-first"],
      ),
    ).toBe(false);
    expect(
      waitsForOpeningSend(
        openingState(true, 1),
        liveSession({ messageDelivery: null }),
        ["message-first"],
      ),
    ).toBe(true);
  });

  it("keeps waiting while awaiting dispatch before start (no snapshot, empty transcript, or pending/preparing delivery)", () => {
    expect(
      waitsForOpeningSend(
        openingState(true, 0),
        liveSession({ snapshotLoaded: false }),
        [],
      ),
    ).toBe(true);
    expect(
      waitsForOpeningSend(openingState(true, 0), liveSession({}), []),
    ).toBe(true);
    for (const phase of ["pending", "preparing"] as const) {
      expect(
        waitsForOpeningSend(
          openingState(true, 0),
          liveSession({
            messageDelivery: {
              messageId: "message-first",
              revision: 1,
              worktreeIntent: null,
              state: { phase },
            },
          }),
          [],
        ),
      ).toBe(true);
    }
  });

  it("does not wait when there is no opening, or when closed, paused, withdrawn, or refused", () => {
    expect(waitsForOpeningSend(null, liveSession({}), [])).toBe(false);
    expect(
      waitsForOpeningSend(
        openingState(true, 1),
        liveSession({
          fatalClose: {
            code: "CHAT_CLOSED",
            reason: "gone",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        }),
        [],
      ),
    ).toBe(false);
    expect(
      waitsForOpeningSend(
        openingState(true, 1),
        liveSession({ queueStatus: "paused" }),
        [],
      ),
    ).toBe(false);
    expect(
      waitsForOpeningSend(
        openingState(true, 1),
        liveSession({ accessAllowed: false }),
        [],
      ),
    ).toBe(false);
    expect(
      waitsForOpeningSend(
        openingState(true, 1),
        liveSession({
          messageDelivery: {
            messageId: "message-first",
            revision: 2,
            worktreeIntent: null,
            state: {
              phase: "withdrawn",
              code: "MESSAGE_START_INTERRUPTED",
              reason: "Interrupted",
              missingHashes: [],
              restore: null,
              restoreClaimed: false,
            },
          },
        }),
        [],
      ),
    ).toBe(false);
  });
});

describe("useOpeningWorktreeIntent", () => {
  const FEATURE_PICK = {
    entries: [
      {
        kind: "worktree" as const,
        workspacePath: "/work/repo",
        repoIdentifier: null,
        isPrimary: true,
        branch: {
          type: "existing" as const,
          name: "feature-x",
        },
        scripts: null,
      },
    ],
  };

  beforeEach(() => {
    useInitialChatHandoffStore.getState().resetForTests();
  });

  it("reads the opening message's saved intent, with its branch, only when enabled on the exact host", () => {
    registerOpening(true, FEATURE_PICK);

    const { result } = renderHook(() => useOpeningWorktreeIntent(CHAT, true));
    const other = renderHook(() =>
      useOpeningWorktreeIntent({ ...CHAT, hostId: "host-2" }, true),
    );
    const disabled = renderHook(() => useOpeningWorktreeIntent(CHAT, false));

    expect(result.current).toEqual(FEATURE_PICK);
    expect(other.result.current).toBeNull();
    expect(disabled.result.current).toBeNull();
  });
});
