import type { ChatLoadWait } from "@/components/epic-canvas/renderers/chat-pre-content";

export interface ChatTileWaitIdentity {
  readonly instanceId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

export interface ChatTileLoadEpisode {
  readonly wait: ChatLoadWait;
  readonly loadedReader: {
    readonly sessionGeneration: number;
    readonly reloadStartedAt: number | null;
  } | null;
  readonly refusalBaseline: {
    readonly sessionGeneration: number;
    readonly streakStartedAt: number;
  } | null;
}

// A canvas occurrence can outlive its hosted body or change panes. Keep its
// presentation clock in memory until the canvas removes that occurrence.
const episodes = new Map<
  string,
  {
    readonly identity: ChatTileWaitIdentity;
    readonly episode: ChatTileLoadEpisode;
  }
>();

export function readChatTileLoadEpisode(
  identity: ChatTileWaitIdentity,
): ChatTileLoadEpisode | null {
  const saved = episodes.get(identity.instanceId);
  return saved?.identity.epicId === identity.epicId &&
    saved.identity.chatId === identity.chatId &&
    saved.identity.hostId === identity.hostId
    ? saved.episode
    : null;
}

export function recordChatTileLoadEpisode(
  identity: ChatTileWaitIdentity,
  episode: ChatTileLoadEpisode,
): void {
  episodes.set(identity.instanceId, { identity, episode });
}

export function evictChatTileLoadEpisodes(
  instanceIds: readonly string[],
): void {
  for (const instanceId of instanceIds) episodes.delete(instanceId);
}
