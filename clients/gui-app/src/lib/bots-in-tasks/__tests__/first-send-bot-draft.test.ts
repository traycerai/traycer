/**
 * What the first Send of a bot draft sends. Over the rig in
 * `first-send-test-support.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
import {
  BOT_TARGET,
  type Dispatch,
  type Rig,
  SETTINGS,
  created,
  rig,
  rpcError,
  sendOf,
  stored,
  typed,
  startFirstSendTest,
} from "./first-send-test-support";

beforeEach(startFirstSendTest);

const PICKED_WORKTREE: WorktreeIntent = {
  entries: [
    {
      kind: "worktree",
      workspacePath: "/repo/app",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new",
        name: "traycer/new-bot",
        source: "main",
        carryUncommittedChanges: false,
      },
      scripts: null,
    },
  ],
};

/** A Send that also carries what the draft's folder picker decided. */
function sendWithWorkspace(
  r: Rig,
  draft: ChatDraft,
  workspace: {
    readonly worktreeIntent: WorktreeIntent | null;
    readonly deferWorktreeProvisioning: boolean;
  },
  dispatch: Dispatch,
) {
  return r.send.sendChatDraft(draft, {
    settings: SETTINGS,
    showsAnotherPick: false,
    shownPayer: null,
    chatWasMade: () => Promise.reject(new Error("not asked")),
    threadIsAway: false,
    workspaceMode: deriveWorkspaceMode(1, workspace.worktreeIntent),
    ...workspace,
    flushLocalDraft: null,
    readPendingEdit: null,
    onFlushError: null,
    dispatch,
  });
}

describe("the first Send of a bot draft", () => {
  it("needs the bot's settings and the task's folders, and sends nothing without them", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await expect(
      r.send.sendChatDraft(draft, {
        settings: null,
        showsAnotherPick: false,
        shownPayer: null,
        chatWasMade: () => Promise.reject(new Error("not asked")),
        threadIsAway: false,
        workspaceMode: null,
        flushLocalDraft: null,
        readPendingEdit: null,
        onFlushError: null,
        dispatch,
      }),
    ).rejects.toThrow("Check the model and folders before sending.");

    expect(dispatch).not.toHaveBeenCalled();
    expect((await stored(r, draft)).submission).toBeNull();
  });

  it("is one epic.createChat with the run settings and workspace mode, parented to nothing", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendOf(r, draft, dispatch);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const [request] = dispatch.mock.calls[0];
    expect(request).toMatchObject({
      chatId: draft.chatId,
      parentId: null,
      workspaceMode: "inherit",
      settings: SETTINGS,
      initialMessage: { settings: SETTINGS, messageId: draft.messageId },
    });
    expect(request.thread).toBeUndefined();
  });

  it.each([
    [1, "inherit"],
    [0, "folderless"],
  ] as const)(
    "sends the workspace mode the task's %s folders give: %s",
    async (folders, mode) => {
      const r = await rig();
      const draft = await typed(r, BOT_TARGET, "hello");
      const dispatch = vi.fn<Dispatch>(created(draft));

      await r.send.sendChatDraft(draft, {
        settings: SETTINGS,
        showsAnotherPick: false,
        shownPayer: null,
        chatWasMade: () => Promise.reject(new Error("not asked")),
        threadIsAway: false,
        workspaceMode: deriveWorkspaceMode(folders, null),
        flushLocalDraft: null,
        readPendingEdit: null,
        onFlushError: null,
        dispatch,
      });

      expect(dispatch.mock.calls[0][0].workspaceMode).toBe(mode);
    },
  );

  it("freezes the picked folders and their deferral, which Retry sends whatever it is handed", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const first = vi.fn<Dispatch>(() =>
      Promise.reject(rpcError(r, "RPC_ERROR")),
    );
    await sendWithWorkspace(
      r,
      draft,
      { worktreeIntent: PICKED_WORKTREE, deferWorktreeProvisioning: true },
      first,
    );
    const retry = vi.fn<Dispatch>(created(draft));
    const laterPick: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo/other",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };

    await sendWithWorkspace(
      r,
      await stored(r, draft),
      { worktreeIntent: laterPick, deferWorktreeProvisioning: false },
      retry,
    );

    const [request] = first.mock.calls[0];
    expect(request).toMatchObject({
      worktreeIntent: PICKED_WORKTREE,
      deferWorktreeProvisioning: true,
    });
    expect(retry.mock.calls[0][0]).toEqual(request);
  });

  it("leaves both off the request where no folders were staged and nothing is deferred", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const dispatch = vi.fn<Dispatch>(created(draft));

    await sendWithWorkspace(
      r,
      draft,
      { worktreeIntent: null, deferWorktreeProvisioning: false },
      dispatch,
    );

    const [request] = dispatch.mock.calls[0];
    expect(request).not.toHaveProperty("worktreeIntent");
    expect(request).not.toHaveProperty("deferWorktreeProvisioning");
  });
});
