import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { PermissionMode } from "@/components/home/data/landing-options";
import { sendDraftOnceReady } from "@/hooks/composer/use-send-once-ready";
import {
  installHostLandingDraft,
  openHostLandingDraft,
} from "@/hooks/host/use-start-host-landing-draft";
import { openInBotsPane } from "@/lib/bots-in-tasks/open-task-pane";
import { draftTaskBot } from "@/lib/bots-in-tasks/start-thread";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { closeChatDraft } from "@/stores/task-bots/chat-draft-store";

interface NewBotMessage {
  readonly text: string;
  readonly permission: PermissionMode;
}

function messageContent(text: string): JsonContent {
  return {
    type: "doc",
    content: text
      .trim()
      .split("\n")
      .map((line) =>
        line === ""
          ? { type: "paragraph" }
          : { type: "paragraph", content: [{ type: "text", text: line }] },
      ),
  };
}

/**
 * Starts a bot in a task this window holds open, and leaves Settings for its
 * chat, which sends the message. False once `wanted` says no.
 */
export async function sendNewBotInTask(
  navigate: UseNavigateResult<string>,
  taskId: string,
  message: NewBotMessage,
  wanted: () => boolean,
): Promise<boolean> {
  const tab = await draftTaskBot(taskId, messageContent(message.text));
  if (!wanted()) {
    const userId = useAuthStore.getState().profile?.userId;
    if (userId !== undefined) await closeChatDraft(userId, tab.id);
    return false;
  }
  sendDraftOnceReady(tab.id, message.permission, tab.hostId);
  closeSystemOverlay();
  activateTabIntent(
    navigate,
    openEpicTabIntent({ epicId: taskId, focus: undefined }),
    undefined,
  );
  openInBotsPane(taskId, tab);
  return true;
}

/**
 * Starts a task on the computer with its first bot, and leaves Settings for
 * it. False when the computer can't take one now.
 */
export function sendNewBotInNewTask(
  navigate: UseNavigateResult<string>,
  hostId: string,
  message: NewBotMessage,
): boolean {
  const draftId = installHostLandingDraft({
    hostId,
    content: messageContent(message.text),
    requirePublishedLease: true,
    restoreWorkspace: true,
  });
  if (draftId === null) return false;
  sendDraftOnceReady(draftId, message.permission, hostId);
  closeSystemOverlay();
  openHostLandingDraft(navigate, draftId);
  return true;
}
