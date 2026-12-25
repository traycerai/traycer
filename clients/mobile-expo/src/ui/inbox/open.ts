import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type {
  ChatNotificationPayload,
  NotificationPayload,
} from "@/lib/notifications/payload";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { requestSandboxesPageConfiguration } from "@/stores/sandboxes/sandboxes-page-store";
import { selectWorktreeCleanupView } from "@/stores/settings/worktree-cleanup-view-store";
import { isConfirmedTransportRefusal } from "@traycer-clients/shared/host-client/remote-fetcher";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { botIdSchema } from "@traycer/protocol/host/bot/schemas";
import type { ComputerClient } from "../../client";
import type { HostsSnapshot } from "../../live/directory/hosts";
import { call } from "../../live/directory/rpc";
import { openArtifact } from "../resources/artifacts/open";
import { openMessageReview } from "../review/MessageReview";
import { fleetOf } from "../settings/machine/fleet";
import type { Navigator, TaskRef } from "../shell/navigator";
import { openMoveRequest } from "../task/move/MoveRequest";
import { openBrowser } from "../tools/browser/open";
import { openTerminal } from "../tools/terminal/TerminalScreen";

function chatJump(
  payload: ChatNotificationPayload,
): ChatTranscriptJumpTarget | null {
  if (payload.requestBlockId !== undefined)
    return { kind: "block", blockId: payload.requestBlockId };
  if (payload.requestId !== undefined)
    return { kind: "request", requestId: payload.requestId };
  if (payload.personReply?.blockId !== undefined)
    return { kind: "block", blockId: payload.personReply.blockId };
  if (payload.scrollToEnd) return { kind: "end" };
  if (payload.eventId !== undefined)
    return { kind: "event", eventId: payload.eventId };
  if (payload.messageId !== undefined)
    return { kind: "message", messageId: payload.messageId };
  return payload.personReply ? { kind: "end" } : null;
}

/** Whether the notice names something this app can show. */
export function canOpen(payload: NotificationPayload | null): boolean {
  switch (payload?.kind) {
    case undefined:
    case "session":
      return false;
    // A chat kept in a bot's own container belongs to no task.
    case "chat":
      return !botIdSchema.safeParse(payload.epicId).success;
    case "approval":
      return payload.epicId !== undefined && payload.chatId !== undefined;
    case "artifact":
      return payload.epicId !== undefined;
    default:
      return true;
  }
}

/** What opening a notice needs besides its payload. */
export interface NoticeOrigin {
  readonly computer: ComputerClient | null;
  /** The computer it happened on, the only one that can show its content. */
  readonly originHostId: string | null;
  readonly taskOf: (taskId: string) => TaskRef;
}

/** False when the notice names nothing this app can show. */
export function openNotice(
  go: Navigator,
  payload: NotificationPayload,
  { computer, originHostId, taskOf }: NoticeOrigin,
): boolean {
  const chat = (
    epicId: string,
    chatId: string,
    jump: ChatTranscriptJumpTarget | null,
  ) => {
    go.openChatId(taskOf(epicId), chatId, jump && { jump });
    return true;
  };
  const task = (id: string) => {
    go.openTask(taskOf(id));
    return true;
  };
  switch (payload.kind) {
    case "chat":
      return payload.chatId === undefined
        ? task(payload.epicId)
        : chat(payload.epicId, payload.chatId, chatJump(payload));
    case "approval":
      return payload.epicId !== undefined && payload.chatId !== undefined
        ? chat(
            payload.epicId,
            payload.chatId,
            payload.approvalId === undefined
              ? null
              : { kind: "approval", approvalId: payload.approvalId },
          )
        : false;
    case "interview":
      return chat(
        payload.epicId,
        payload.chatId,
        payload.interviewBlockId === undefined
          ? null
          : { kind: "block", blockId: payload.interviewBlockId },
      );
    case "feedbackDraft":
      return chat(payload.epicId, payload.chatId, {
        kind: "block",
        blockId: payload.blockId,
      });
    case "epic":
      return task(payload.epicId);
    case "taskMoveRequest":
      task(payload.epicId);
      if (computer?.remote)
        openMoveRequest(go, computer, payload.epicId, payload.moveId);
      return true;
    case "artifact": {
      if (payload.epicId === undefined) return false;
      task(payload.epicId);
      openArtifact(go, taskOf(payload.epicId), {
        artifactId: payload.artifactId,
        threadId: payload.threadId ?? null,
      });
      return true;
    }
    case "terminal": {
      task(payload.epicId);
      const ref = taskOf(payload.epicId);
      if (computer?.remote && originHostId !== null)
        openTerminal(go, computer, ref, {
          hostId: originHostId,
          terminalId: payload.terminalId,
          durable: true,
          title: "Terminal",
        });
      else go.openPanelScreen(ref, "terminals");
      return true;
    }
    case "browserSession": {
      task(payload.epicId);
      if (computer?.remote && originHostId !== null)
        openBrowser(go, "Browser", {
          computer,
          taskId: payload.epicId,
          hostId: originHostId,
          sessionId: payload.sessionId,
          tabId: payload.tabId,
        });
      else go.openPanelScreen(taskOf(payload.epicId), "browsers");
      return true;
    }
    case "hostSurface":
      if (payload.surface === "worktreeSettings") {
        if (computer?.remote && payload.hostId)
          fleetOf(computer).viewed.set(payload.hostId);
        selectWorktreeCleanupView(
          payload.view === "cleanupHistory" ? "cleanupHistory" : "settings",
          payload.focus?.resourceId ?? null,
        );
      }
      go.openSettings(
        payload.surface === "worktreeSettings" ? "worktrees" : "alerts",
      );
      return true;
    case "a2aReviewQueue":
      openMessageReview(go, payload.environmentId);
      return true;
    case "sandboxSetup":
      requestSandboxesPageConfiguration({
        kind: "setup",
        environmentId: payload.environmentId,
        anchor: payload.anchor,
      });
      go.openSettings("sandboxes");
      return true;
    case "session":
      return false;
  }
}

const GONE_WAIT_MS = 2000;

/**
 * A notice about a chat that was deleted since opens what the notice names in
 * its place. A slow or failed answer opens the chat.
 */
export async function presentPayload(
  computer: ComputerClient,
  payload: NotificationPayload,
): Promise<NotificationPayload> {
  const { remote } = computer;
  if (
    !remote ||
    payload.kind !== "chat" ||
    payload.ifGone === undefined ||
    payload.chatId === undefined
  )
    return payload;
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), GONE_WAIT_MS);
  try {
    const { chat } = await call(
      remote,
      "epic.getChatTitle",
      { taskId: payload.epicId, chatId: payload.chatId },
      deadline.signal,
    );
    return chat === null ? payload.ifGone : payload;
  } catch {
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether only the computer it came from can show it, and that one is offline. */
export function isStranded(
  row: MergedNotificationRow,
  { hosts, status, servingHostId }: HostsSnapshot,
): boolean {
  switch (row.payload?.kind) {
    case "approval":
    case "interview":
    case "feedbackDraft":
    case "browserSession":
      break;
    default:
      return false;
  }
  if (row.originHostId === null) return true;
  if (row.originHostId === servingHostId || status !== "ready") return false;
  const entry = hosts.find((host) => host.hostId === row.originHostId)?.entry;
  return (
    !entry ||
    isConfirmedTransportRefusal(entry, hasReadyRemoteSession(entry.hostId))
  );
}
