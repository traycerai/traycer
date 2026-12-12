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
  readonly awaitingReader: ChatTileLoadEpisode["loadedReader"];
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
    readonly elapsedStart: number;
  }
>();

export function readChatTileLoadEpisode(
  identity: ChatTileWaitIdentity,
): ChatTileLoadEpisode | null {
  const saved = episodes.get(identity.instanceId);
  if (
    saved?.identity.epicId !== identity.epicId ||
    saved.identity.chatId !== identity.chatId ||
    saved.identity.hostId !== identity.hostId
  )
    return null;
  // A remount cancels the old timer. Reconstruct the remaining interval
  // from elapsed time too, without changing the original reporting timestamp.
  const { episode, elapsedStart } = saved;
  const deadlineAnchor =
    Date.now() - Math.floor(performance.now() - elapsedStart);
  return { ...episode, wait: { ...episode.wait, deadlineAnchor } };
}

export function recordChatTileLoadEpisode(
  identity: ChatTileWaitIdentity,
  episode: ChatTileLoadEpisode,
): void {
  const previous = episodes.get(identity.instanceId);
  const start =
    performance.now() - Math.max(0, Date.now() - episode.wait.startedAt);
  const elapsedStart =
    previous?.episode.wait.startedAt === episode.wait.startedAt
      ? Math.min(previous.elapsedStart, start)
      : start;
  episodes.set(identity.instanceId, { identity, episode, elapsedStart });
}

export function evictChatTileLoadEpisodes(
  instanceIds: readonly string[],
): void {
  for (const instanceId of instanceIds) {
    episodes.delete(instanceId);
    refusedReaders.delete(instanceId);
    poolReaders.delete(instanceId);
    evictChatOwnerRetry(instanceId);
  }
}

// The upgraded computer clears its refusal before proving the next snapshot.
// Store just the generation so a hidden tab cannot keep a chat session alive.
const refusedReaders = new Map<string, number>();

export function holdsRefusedReader(
  instanceId: string,
  generation: number,
): boolean {
  return refusedReaders.get(instanceId) === generation;
}

export function recordRefusedReader(
  instanceId: string,
  generation: number | null,
): void {
  if (generation === null) refusedReaders.delete(instanceId);
  else refusedReaders.set(instanceId, generation);
}

export interface ChatOwnerRetryScope extends ChatTileWaitIdentity {
  readonly ownerUserId: string;
}

// The cooldown expires independently of the routing decision. A remounted
// reader still needs proof from the original computer before replacing a copy.
const poolReaders = new Map<
  string,
  ChatOwnerRetryScope & { readonly viewer: string }
>();

export function holdsPoolReader(
  scope: ChatOwnerRetryScope,
  viewer: string | null,
): boolean {
  const selected = poolReaders.get(scope.instanceId);
  return (
    selected?.viewer === viewer &&
    selected.epicId === scope.epicId &&
    selected.hostId === scope.hostId &&
    selected.chatId === scope.chatId &&
    selected.ownerUserId === scope.ownerUserId
  );
}

export function recordPoolReader(
  scope: ChatOwnerRetryScope,
  viewer: string,
  selected: boolean,
): void {
  if (selected) poolReaders.set(scope.instanceId, { ...scope, viewer });
  else if (holdsPoolReader(scope, viewer)) poolReaders.delete(scope.instanceId);
}

export interface ChatOwnerRetryAttempt {
  readonly viewer: string;
  readonly deadline: number;
}

const ownerRetries = new Map<
  string,
  {
    readonly scope: ChatOwnerRetryScope;
    readonly attempt: ChatOwnerRetryAttempt;
    readonly expiry: number;
  }
>();
const ownerRetryListeners = new Map<string, Set<() => void>>();

export function readChatOwnerRetry(
  scope: ChatOwnerRetryScope,
  viewer: string | null,
): ChatOwnerRetryAttempt | null {
  const entry = ownerRetries.get(scope.instanceId);
  return entry?.scope.epicId === scope.epicId &&
    entry.scope.chatId === scope.chatId &&
    entry.scope.hostId === scope.hostId &&
    entry.scope.ownerUserId === scope.ownerUserId &&
    entry.attempt.viewer === viewer
    ? entry.attempt
    : null;
}

export function recordChatOwnerRetry(
  scope: ChatOwnerRetryScope,
  attempt: ChatOwnerRetryAttempt,
): void {
  const { instanceId, epicId, chatId, hostId, ownerUserId } = scope;
  const previous = ownerRetries.get(instanceId);
  if (previous !== undefined) window.clearTimeout(previous.expiry);
  const identity = { instanceId, epicId, chatId, hostId, ownerUserId };
  // Only a click arms this timer. Keeping it with the attempt avoids
  // restarting a wall-clock interval when the reader changes after a clock correction.
  const expiry = window.setTimeout(
    () => clearChatOwnerRetry(identity, attempt),
    Math.max(0, attempt.deadline - Date.now()),
  );
  ownerRetries.set(instanceId, {
    scope: identity,
    attempt,
    expiry,
  });
  notifyOwnerRetry(instanceId);
}

export function clearChatOwnerRetry(
  scope: ChatOwnerRetryScope,
  attempt: ChatOwnerRetryAttempt,
): void {
  if (readChatOwnerRetry(scope, attempt.viewer) !== attempt) return;
  evictChatOwnerRetry(scope.instanceId);
}

export function evictChatOwnerRetry(instanceId: string): void {
  const current = ownerRetries.get(instanceId);
  if (current === undefined) return;
  window.clearTimeout(current.expiry);
  ownerRetries.delete(instanceId);
  notifyOwnerRetry(instanceId);
}

export function subscribeChatOwnerRetry(
  instanceId: string,
  listener: () => void,
): () => void {
  const listeners =
    ownerRetryListeners.get(instanceId) ?? new Set<() => void>();
  ownerRetryListeners.set(instanceId, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) ownerRetryListeners.delete(instanceId);
  };
}

function notifyOwnerRetry(instanceId: string): void {
  const listeners = ownerRetryListeners.get(instanceId);
  if (listeners === undefined) return;
  for (const listener of [...listeners]) listener();
}
