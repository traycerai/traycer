import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { ChatSessionAddress } from "@/stores/chats/session-registry";
import type { PublishedChatTileRef } from "@/stores/epics/canvas/types";
import {
  chatTileSessionStillServes,
  subscribeChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import {
  readChatOpenExpectation,
  subscribeChatOpenExpectations,
} from "@/lib/chats/chat-open-expectations";
import {
  noteKnownChatTileOwnersChanged,
  readShownChatTileOwnerWith,
  type ChatTabIdentity,
} from "@/lib/chats/known-chat-tile-owner";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";

/**
 * One chat tile occurrence: the instance at its address, under the owner tag it
 * was persisted with, as the viewer who mounted it saw it. A surface published
 * for one occurrence says nothing about another, so a retagged, re-addressed or
 * re-signed-in tile reads as unknown until its body publishes again.
 */
interface ChatTileOccurrence {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly instanceId: string;
  readonly ownerTag: string | undefined;
  readonly viewerUserId: string | null;
}

/**
 * What a mounted chat tile is showing, published by the branch that renders it:
 * the live body (`chat-tile.tsx`) or the published copy (`tab-group-view.tsx`).
 * The live entry holds the owner, connection and baseline the body committed;
 * it proves nothing once the session moves past them.
 */
type ChatTileSurface =
  | {
      readonly kind: "live";
      readonly occurrence: ChatTileOccurrence;
      readonly handle: ChatSessionStoreHandle;
      readonly address: ChatSessionAddress;
      readonly connectionEpoch: number;
      readonly ownerUserId: string;
    }
  | {
      readonly kind: "copy";
      readonly occurrence: ChatTileOccurrence;
      readonly ref: PublishedChatTileRef;
    }
  | {
      readonly kind: "hidden";
      readonly occurrence: ChatTileOccurrence;
    };

/**
 * Each tile instance's published surfaces, one per branch. The copy wins while
 * it is mounted: the tab renders it in place of the live body.
 */
interface ChatTileSurfaces {
  live: Extract<ChatTileSurface, { kind: "live" }> | null;
  copy: Extract<ChatTileSurface, { kind: "copy" }> | null;
  hidden: Extract<ChatTileSurface, { kind: "hidden" }> | null;
}

export interface MountedChatTileBinding {
  readonly occurrence: ChatTileOccurrence;
  readonly handle: ChatSessionStoreHandle;
  readonly address: ChatSessionAddress;
}

const mountedBindings = new Map<string, MountedChatTileBinding>();
const mountedBindingListeners = new Set<() => void>();

const surfaces = new Map<string, ChatTileSurfaces>();
const lastProofs = new Map<string, ChatTileSurface>();
const handleWatches = new Map<string, () => void>();
const listeners = new Set<() => void>();
let revision = 0;
let sourcesUnsubscribe: (() => void) | null = null;

function currentViewerUserId(): string | null {
  return useAuthStore.getState().profile?.userId ?? null;
}

/** The owner a live session's committed baseline names, or null when none stands. */
function committedLiveOwner(
  handle: ChatSessionStoreHandle,
): { readonly connectionEpoch: number; readonly ownerUserId: string } | null {
  const state = handle.store.getState();
  const ownerUserId = state.access?.ownerUserId;
  if (
    ownerUserId === undefined ||
    state.connectionStatus !== "open" ||
    !state.snapshotLoaded ||
    state.transcriptBaselineEpoch !== state.connectionEpoch ||
    state.poolChatIdentityMismatch ||
    state.fatalClose !== null
  ) {
    return null;
  }
  return { connectionEpoch: state.connectionEpoch, ownerUserId };
}

/**
 * Whose chat the session says it is, once its snapshot is loaded. It says so
 * for as long as it holds that transcript, its connection open or not.
 */
export function sessionSnapshotOwner(
  state: Pick<ChatSessionState, "snapshotLoaded" | "access">,
): string | null {
  return state.snapshotLoaded ? (state.access?.ownerUserId ?? null) : null;
}

/** A pool session proves its chat by its own accepted snapshot for that owner. */
function poolReadProves(
  handle: ChatSessionStoreHandle,
  ownerUserId: string,
): boolean {
  return (
    handle.poolOwnerUserId === ownerUserId &&
    handle.store.getState().poolSnapshotSubscriptionId !== null
  );
}

function readSurface(surface: ChatTileSurface): string | null {
  const { occurrence } = surface;
  if (
    surface.kind === "hidden" ||
    occurrence.viewerUserId === null ||
    occurrence.viewerUserId !== currentViewerUserId()
  )
    return null;
  if (surface.kind === "copy") {
    return surface.ref.chatId === occurrence.chatId &&
      surface.ref.taskId === occurrence.epicId &&
      surface.ref.ownerHostId === occurrence.hostId
      ? surface.ref.ownerUserId
      : null;
  }
  return readLiveSurface(surface);
}

function readLiveSurface(
  surface: Extract<ChatTileSurface, { kind: "live" }>,
): string | null {
  const { occurrence } = surface;
  const { epicId, chatId, hostId } = occurrence;
  const heldToken =
    readChatOpenExpectation({ epicId, chatId, hostId })?.token ?? null;
  const servingHostId = surface.handle.servingHostId;
  // The pool holds no lease: its proof is this session's own accepted
  // snapshot for the owner it was read for (below).
  const fromPool = servingHostId === POOL_HOST_ID;
  const lease = useSelectionAuthorityStore
    .getState()
    .leases.find((item) => item.hostId === servingHostId);
  if (
    (!fromPool && lease?.status !== "ready") ||
    surface.handle.epicId !== epicId ||
    surface.handle.chatId !== chatId ||
    surface.handle.userId !== occurrence.viewerUserId ||
    !chatTileSessionStillServes({
      epicId,
      address: surface.address,
      hostId,
      handle: surface.handle,
      expectationToken: heldToken,
    })
  ) {
    return null;
  }
  const committed = committedLiveOwner(surface.handle);
  return committed !== null &&
    committed.connectionEpoch === surface.connectionEpoch &&
    committed.ownerUserId === surface.ownerUserId &&
    (!fromPool || poolReadProves(surface.handle, committed.ownerUserId))
    ? surface.ownerUserId
    : null;
}

function shownSurface(instanceId: string): ChatTileSurface | null {
  const held = surfaces.get(instanceId);
  return held === undefined ? null : (held.hidden ?? held.copy ?? held.live);
}

function notify(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
  noteKnownChatTileOwnersChanged();
}

readShownChatTileOwnerWith(readTranscriptOwner);

/** Re-reads `instanceIds` and notifies once if any read changed. */
function refresh(instanceIds: Iterable<string>): void {
  let changed = false;
  for (const instanceId of instanceIds) {
    const surface = shownSurface(instanceId);
    const proof =
      surface !== null && readSurface(surface) !== null ? surface : undefined;
    if (lastProofs.get(instanceId) === proof) continue;
    if (proof === undefined) lastProofs.delete(instanceId);
    else lastProofs.set(instanceId, proof);
    changed = true;
  }
  if (changed) notify();
}

/**
 * Watches what every surface read depends on outside its own session: the
 * registry (a rebuilt or evicted session, a scope that changed with a held
 * expectation) and the signed-in viewer. Installed with the first surface and
 * removed with the last.
 */
function watchSources(): void {
  if (sourcesUnsubscribe !== null) return;
  const unsubscribeRegistry = subscribeChatSessionRegistry(() => {
    refresh(surfaces.keys());
  });
  const unsubscribeViewer = useAuthStore.subscribe((state, previous) => {
    if (state.profile?.userId !== previous.profile?.userId) {
      refresh(surfaces.keys());
    }
  });
  const unsubscribeExpectations = subscribeChatOpenExpectations(() => {
    refresh(surfaces.keys());
  });
  const unsubscribeLeases = useSelectionAuthorityStore.subscribe(
    (state, previous) => {
      if (state.leases !== previous.leases) refresh(surfaces.keys());
    },
  );
  sourcesUnsubscribe = () => {
    unsubscribeRegistry();
    unsubscribeViewer();
    unsubscribeExpectations();
    unsubscribeLeases();
  };
}

function unwatchHandle(instanceId: string): void {
  handleWatches.get(instanceId)?.();
  handleWatches.delete(instanceId);
}

/**
 * Publishes what the tile at `surface.occurrence.instanceId` shows, replacing
 * any surface published for that instance. The returned release removes it
 * only while it is still the published one, so a late cleanup of a replaced
 * surface clears nothing.
 */
function publishChatTileSurface(surface: ChatTileSurface): () => void {
  const { instanceId } = surface.occurrence;
  const mountedBefore = surfaces.has(instanceId);
  const held = surfaces.get(instanceId) ?? {
    live: null,
    copy: null,
    hidden: null,
  };
  surfaces.set(instanceId, held);
  watchSources();
  if (surface.kind === "live") {
    unwatchHandle(instanceId);
    held.live = surface;
    handleWatches.set(
      instanceId,
      surface.handle.store.subscribe(() => {
        refresh([instanceId]);
      }),
    );
  } else if (surface.kind === "copy") {
    held.copy = surface;
  } else {
    held.hidden = surface;
  }
  refresh([instanceId]);
  if (!mountedBefore) notify();
  return () => {
    if (surface.kind === "live") {
      if (held.live !== surface) return;
      held.live = null;
      unwatchHandle(instanceId);
    } else if (surface.kind === "copy") {
      if (held.copy !== surface) return;
      held.copy = null;
    } else {
      if (held.hidden !== surface) return;
      held.hidden = null;
    }
    let unmounted = false;
    if (held.live === null && held.copy === null && held.hidden === null) {
      if (surfaces.get(instanceId) === held) {
        surfaces.delete(instanceId);
        unmounted = true;
      }
      if (surfaces.size === 0) {
        sourcesUnsubscribe?.();
        sourcesUnsubscribe = null;
      }
    }
    refresh([instanceId]);
    if (unmounted) notify();
  };
}

/**
 * The owner whose chat the mounted tile `instanceId` is showing right now, or
 * null when that is not established: no mounted surface for this occurrence, a
 * live session that has not seated a baseline on its current connection (or
 * whose owner, connection or handle moved past what the body committed), or a
 * session scoped to an expectation other than the one held at the address.
 * `ownerUserId` is the tile's persisted owner tag; it selects the occurrence
 * and never stands in for the owner shown. Read from live state only.
 */
export function readChatTileSurfaceOwner(
  query: ChatTabIdentity,
): string | null {
  const surface = shownSurface(query.instanceId);
  return surface !== null && isOccurrenceOf(surface, query)
    ? readSurface(surface)
    : null;
}

/**
 * The owner of the transcript the mounted tile has on screen. A transcript
 * stays there while its computer reconnects or is away, when nothing proves it
 * any more, so this asks for no proof: what the tab names has no say either.
 */
function readTranscriptOwner(query: ChatTabIdentity): string | null {
  const surface = shownSurface(query.instanceId);
  if (surface !== null && surface.kind !== "live")
    return readChatTileSurfaceOwner(query);
  const drawn = mountedBindings.get(query.instanceId);
  return drawn !== undefined &&
    isAtAddressOf(drawn.occurrence, query) &&
    drawn.occurrence.viewerUserId === currentViewerUserId()
    ? sessionSnapshotOwner(drawn.handle.store.getState())
    : null;
}

function isOccurrenceOf(
  { occurrence }: ChatTileSurface,
  query: ChatTabIdentity,
): boolean {
  return (
    isAtAddressOf(occurrence, query) &&
    occurrence.ownerTag === query.ownerUserId
  );
}

function isAtAddressOf(
  occurrence: ChatTileOccurrence,
  query: ChatTabIdentity,
): boolean {
  return (
    occurrence.epicId === query.epicId &&
    occurrence.chatId === query.chatId &&
    occurrence.hostId === query.hostId
  );
}

export function subscribeMountedChatTileBindings(
  listener: () => void,
): () => void {
  mountedBindingListeners.add(listener);
  return () => {
    mountedBindingListeners.delete(listener);
  };
}

function notifyMountedBindings(): void {
  for (const listener of [...mountedBindingListeners]) listener();
}

export function readMountedChatTileBinding(
  instanceId: string,
): MountedChatTileBinding | null {
  const binding = mountedBindings.get(instanceId);
  const surface = shownSurface(instanceId);
  if (
    binding === undefined ||
    binding.occurrence.viewerUserId !== currentViewerUserId() ||
    surface?.kind === "copy" ||
    surface?.kind === "hidden"
  ) {
    return null;
  }
  return binding;
}

/**
 * Whether a chat body is mounted for tile `instanceId` and has published what
 * it shows, its owner established or not.
 */
export function readChatTileSurfaceMounted(instanceId: string): boolean {
  return surfaces.has(instanceId);
}

/**
 * Called whenever any tile's {@link readChatTileSurfaceOwner} or
 * {@link readChatTileSurfaceMounted} answer may have changed.
 */
export function subscribeChatTileSurface(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readRevision(): number {
  return revision;
}

/** A number that changes whenever any tile's surface owner changes. */
export function useChatTileSurfaceRevision(): number {
  return useSyncExternalStore(
    subscribeChatTileSurface,
    readRevision,
    readRevision,
  );
}

function committedLiveOwnerKey(handle: ChatSessionStoreHandle | null): string {
  if (handle === null) return "";
  const committed = committedLiveOwner(handle);
  return committed === null
    ? ""
    : `${committed.connectionEpoch}\u0000${committed.ownerUserId}`;
}

/**
 * Published by the live chat body for its own session: the owner its current
 * connection's baseline names, while that baseline stands. `address` is the
 * session the tile's binding selected, `ownerTag` the tile's persisted tag.
 */
export function useChatTileLiveSurface(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly instanceId: string;
  readonly ownerTag: string | undefined;
  readonly handle: ChatSessionStoreHandle | null;
  readonly address: ChatSessionAddress | null;
}): void {
  const { epicId, chatId, hostId, instanceId, ownerTag, handle, address } =
    input;
  const viewerUserId = useAuthStore((s) => s.profile?.userId ?? null);
  useLayoutEffect(() => {
    if (handle === null || address === null || viewerUserId === null) {
      return undefined;
    }
    const binding: MountedChatTileBinding = {
      occurrence: {
        epicId,
        chatId,
        hostId,
        instanceId,
        ownerTag,
        viewerUserId,
      },
      handle,
      address,
    };
    mountedBindings.set(instanceId, binding);
    notifyMountedBindings();
    return () => {
      if (mountedBindings.get(instanceId) !== binding) return;
      mountedBindings.delete(instanceId);
      notifyMountedBindings();
    };
  }, [
    epicId,
    chatId,
    hostId,
    instanceId,
    ownerTag,
    viewerUserId,
    handle,
    address,
  ]);
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const committedKey = useSyncExternalStore(
    subscribe,
    () => committedLiveOwnerKey(handle),
    () => "",
  );
  useLayoutEffect(() => {
    if (handle === null || address === null || committedKey === "") {
      return undefined;
    }
    const separator = committedKey.indexOf("\u0000");
    return publishChatTileSurface({
      kind: "live",
      occurrence: {
        epicId,
        chatId,
        hostId,
        instanceId,
        ownerTag,
        viewerUserId,
      },
      handle,
      address,
      connectionEpoch: Number(committedKey.slice(0, separator)),
      ownerUserId: committedKey.slice(separator + 1),
    });
  }, [
    epicId,
    chatId,
    hostId,
    instanceId,
    ownerTag,
    viewerUserId,
    handle,
    address,
    committedKey,
  ]);
  const shownOwnerUserId = useSyncExternalStore(
    subscribe,
    () =>
      handle === null ? null : sessionSnapshotOwner(handle.store.getState()),
    () => null,
  );
  useLayoutEffect(() => {
    if (shownOwnerUserId === null) return undefined;
    noteKnownChatTileOwnersChanged();
    return noteKnownChatTileOwnersChanged;
  }, [shownOwnerUserId, instanceId]);
}

/**
 * Published by the tab body for the published copy it renders in place of a
 * chat tile, `ref` exactly as mounted; null while it renders anything else.
 */
export function useChatTileCopySurface(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly instanceId: string;
  readonly ownerTag: string | undefined;
  readonly ref: PublishedChatTileRef | null;
  readonly hidden: boolean;
  readonly enabled: boolean;
}): void {
  const { epicId, chatId, hostId, instanceId, ownerTag, ref, hidden, enabled } =
    input;
  const viewerUserId = useAuthStore((s) => s.profile?.userId ?? null);
  useLayoutEffect(() => {
    if (!enabled) return undefined;
    const occurrence = {
      epicId,
      chatId,
      hostId,
      instanceId,
      ownerTag,
      viewerUserId,
    };
    if (hidden) return publishChatTileSurface({ kind: "hidden", occurrence });
    return ref === null
      ? undefined
      : publishChatTileSurface({ kind: "copy", occurrence, ref });
  }, [
    epicId,
    chatId,
    hostId,
    instanceId,
    ownerTag,
    viewerUserId,
    ref,
    hidden,
    enabled,
  ]);
}
