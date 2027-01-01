import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";

/**
 * Whether a cloud row is the viewer's: their own, or a chat of their team,
 * which every member has alike whoever started it. A copy/composer
 * comparison, never a read or live-action grant.
 */
export function cloudChatBelongsToViewer(
  chat: CloudChatSummary,
  viewerUserId: string | null,
): boolean {
  return (
    viewerUserId !== null &&
    (chat.identity.ownerUserId === viewerUserId || chat.isOwnedByViewer)
  );
}

/**
 * Whether the viewer started the chat, for "My threads" and the like: a label,
 * which gives them nothing over a team's chat that the others lack.
 */
export function cloudChatStartedByViewer(
  chat: CloudChatSummary,
  viewerUserId: string | null,
): boolean {
  return (
    viewerUserId !== null &&
    (chat.creatorUserId ?? chat.identity.ownerUserId) === viewerUserId
  );
}
