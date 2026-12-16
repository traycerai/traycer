import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { resetUndeliveredSendsForTests } from "@/lib/persist/undelivered-sends-port";
import type { DesktopDraftDelivery } from "@/lib/persist/landing-sends-port";
import {
  registerInitialChatHandoff,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";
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
  type OpeningChat,
} from "../chat-tile-opening";

const tracking = vi.hoisted(() => ({
  track:
    vi.fn<
      typeof import("@/lib/persist/landing-sends-port").trackDesktopChatDraftSend
    >(),
}));

vi.mock("@/lib/persist/landing-sends-port", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/persist/landing-sends-port")>()),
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
  changes: Partial<ChatComposerSubmitInput> | undefined,
): ChatComposerSubmitInput {
  return {
    content,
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
  });

  it("appends the text as typed, with ids the driver sends it under, behind the ones already queued", () => {
    registerOpening(true, null);

    expect(
      queueOpeningFollowUp(CHAT, submit(doc("Then list open PRs"), undefined)),
    ).toBe(true);
    expect(
      queueOpeningFollowUp(
        CHAT,
        submit(doc("  And close stale ones "), undefined),
      ),
    ).toBe(true);

    const queued = followUps();
    expect(queued.map((item) => item.text)).toEqual([
      "Then list open PRs",
      "  And close stale ones ",
    ]);
    const ids = queued.flatMap((item) => [item.messageId, item.clientActionId]);
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(4);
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

    expect(queueOpeningFollowUp(CHAT, submit(typed, undefined))).toBe(true);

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

    expect(queueOpeningFollowUp(CHAT, submit(withImage, undefined))).toBe(
      false,
    );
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

    expect(queueOpeningFollowUp(CHAT, submit(lines, undefined))).toBe(true);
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

    expect(queueOpeningFollowUp(CHAT, submit(content, undefined))).toBe(false);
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

    expect(queueOpeningFollowUp(CHAT, submit(doc("look"), changes))).toBe(
      false,
    );
    expect(followUps()).toEqual([]);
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
      ),
    ).toBe(true);
    expect(followUps()).toHaveLength(1);
  });

  it("leaves the box alone for an empty message", () => {
    registerOpening(true, null);

    expect(queueOpeningFollowUp(CHAT, submit(doc("   "), undefined))).toBe(
      false,
    );
    expect(queueOpeningFollowUp(CHAT, submit(doc(""), undefined))).toBe(false);
    expect(followUps()).toEqual([]);
  });

  it("queues nothing when the chat has no opening handoff", () => {
    registerOpening(false, null);

    expect(
      queueOpeningFollowUp(CHAT, submit(doc("Then list open PRs"), undefined)),
    ).toBe(false);
    expect(
      queueOpeningFollowUp(
        { ...CHAT, chatId: "chat-2" },
        submit(doc("hello"), undefined),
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
      expect(queueOpeningFollowUp(CHAT, withDeliveries("Then list PRs"))).toBe(
        false,
      );
      expect(queueOpeningFollowUp(CHAT, submit(doc("Typed"), undefined))).toBe(
        false,
      );

      expect(followUps()).toEqual([]);
      expect(tracking.track).not.toHaveBeenCalled();
      expect(readStagedWorktreeIntent(OWNER_KEY)).toEqual(PICK);

      useWorktreeIntentStagingStore.getState().setIntent(OWNER_KEY, null);

      expect(queueOpeningFollowUp(CHAT, withDeliveries("Then list PRs"))).toBe(
        true,
      );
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

      expect(queueOpeningFollowUp(CHAT, submit(doc("Typed"), undefined))).toBe(
        true,
      );
    });
  });

  it("captures the account context live when queued, for the item and for Main's take", () => {
    registerOpening(true, null);
    useInitialChatHandoffStore.getState().markChatCreated(SCOPE, CHAT.chatId);
    useAccountContextStore.setState({ accountContext: TEAM });
    expect(queueOpeningFollowUp(CHAT, withDeliveries("Then list PRs"))).toBe(
      true,
    );

    expect(followUps()[0]?.accountContext).toEqual(TEAM);
    expect(tracking.track.mock.calls[0]?.[3]).toMatchObject({
      accountContext: TEAM,
    });
  });

  describe("a follow-up taken from the desktop's composer draft", () => {
    it("is queued once, after the main process takes its draft for that message", () => {
      registerOpening(true, null);
      useInitialChatHandoffStore.getState().markChatCreated(SCOPE, CHAT.chatId);

      expect(queueOpeningFollowUp(CHAT, withDeliveries("Then list PRs"))).toBe(
        true,
      );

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
    });

    it("is not queued when the main process refuses the take, and the queue stays as it was", () => {
      registerOpening(true, null);
      expect(
        queueOpeningFollowUp(CHAT, submit(doc("Then list PRs"), undefined)),
      ).toBe(true);
      const before = followUps();
      tracking.track.mockReturnValue(false);

      expect(
        queueOpeningFollowUp(CHAT, withDeliveries("And close the stale ones")),
      ).toBe(false);

      expect(followUps()).toEqual(before);
    });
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
