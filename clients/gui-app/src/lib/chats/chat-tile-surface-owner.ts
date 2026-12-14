import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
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
      readonly binding: MountedChatTileBinding;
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

/** Captured when the standalone subscriber was prepared, before its first
 * snapshot. A later filing at the same address needs its own proof. */
export interface ChatTileOpening {
  readonly hostId: string;
  readonly instanceId: string;
  readonly ownerUserId: string;
  readonly expectationToken: string | null;
  readonly permits: () => boolean;
  readonly canAct: () => boolean;
}

export interface MountedChatTileBinding {
  readonly occurrence: ChatTileOccurrence;
  readonly handle: ChatSessionStoreHandle;
  readonly address: ChatSessionAddress;
  readonly opening: ChatTileOpening | undefined;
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
  const { occurrence, binding } = surface;
  const { handle } = binding;
  const heldToken = readChatOpenExpectation(occurrence)?.token ?? null;
  const servingHostId = handle.servingHostId;
  // The pool holds no lease: its proof is this session's own accepted
  // snapshot for the owner it was read for (below).
  const fromPool = servingHostId === POOL_HOST_ID;
  const lease = useSelectionAuthorityStore
    .getState()
    .leases.find((item) => item.hostId === servingHostId);
  if (
    (!fromPool && lease?.status !== "ready") ||
    !mountedChatTileStillServes(binding, heldToken)
  ) {
    return null;
  }
  const committed = committedLiveOwner(handle);
  return committed !== null &&
    committed.connectionEpoch === surface.connectionEpoch &&
    committed.ownerUserId === surface.ownerUserId &&
    (!fromPool || poolReadProves(handle, committed.ownerUserId))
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
}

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
      surface.binding.handle.store.subscribe(() => {
        refresh([instanceId]);
      }),
    );
  } else if (surface.kind === "copy") {
    held.copy = surface;
  } else {
    held.hidden = surface;
  }
  refresh([instanceId]);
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
    if (held.live === null && held.copy === null && held.hidden === null) {
      if (surfaces.get(instanceId) === held) surfaces.delete(instanceId);
      if (surfaces.size === 0) {
        sourcesUnsubscribe?.();
        sourcesUnsubscribe = null;
      }
    }
    refresh([instanceId]);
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
export function readChatTileSurfaceOwner(query: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly instanceId: string;
  readonly ownerUserId: string | undefined;
}): string | null {
  const surface = shownSurface(query.instanceId);
  if (surface === null) return null;
  const { occurrence } = surface;
  if (
    occurrence.epicId !== query.epicId ||
    occurrence.chatId !== query.chatId ||
    occurrence.hostId !== query.hostId ||
    occurrence.ownerTag !== query.ownerUserId
  ) {
    return null;
  }
  return readSurface(surface);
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

/** A registry lease and an opening have different lifetimes. Only the
 * binding published by this mount can establish either one. */
export function mountedChatTileStillServes(
  binding: MountedChatTileBinding,
  expectationToken: string | null,
): boolean {
  const { occurrence, handle, address, opening } = binding;
  const { epicId, hostId, chatId, instanceId } = occurrence;
  if (
    readMountedChatTileBinding(instanceId) !== binding ||
    handle.epicId !== epicId ||
    handle.chatId !== chatId ||
    handle.userId !== occurrence.viewerUserId
  )
    return false;
  if (opening === undefined)
    return chatTileSessionStillServes({
      epicId,
      hostId,
      address,
      handle,
      expectationToken,
    });
  return (
    opening.expectationToken === expectationToken &&
    openingMatchesTile(binding, opening) &&
    opening.permits()
  );
}

function openingMatchesTile(
  { occurrence, address, handle }: MountedChatTileBinding,
  opening: ChatTileOpening,
): boolean {
  const { hostId, chatId, instanceId, ownerTag } = occurrence;
  return (
    typeof address !== "string" &&
    address.tileInstanceId === instanceId &&
    address.chatId === chatId &&
    opening.instanceId === instanceId &&
    opening.hostId === hostId &&
    (handle.servingHostId === hostId ||
      handle.servingHostId === POOL_HOST_ID) &&
    (ownerTag === undefined || ownerTag === opening.ownerUserId) &&
    handle.store.getState().access?.ownerUserId === opening.ownerUserId
  );
}

/** Task-wide operations can inspect every independently admitted pane for
 * one named owner. A single pane's commands always use its own context. */
export function readBoundChatSessions(query: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerUserId: string | null;
}) {
  const sessions: {
    handle: ChatSessionStoreHandle;
    opening: ChatTileOpening;
  }[] = [];
  if (query.ownerUserId === null) return sessions;
  for (const { live } of surfaces.values()) {
    if (live === null) continue;
    const { occurrence, binding } = live;
    const { opening, handle } = binding;
    if (
      opening !== undefined &&
      occurrence.epicId === query.epicId &&
      occurrence.chatId === query.chatId &&
      occurrence.hostId === query.hostId &&
      readSurface(live) === query.ownerUserId
    )
      sessions.push({ handle, opening });
  }
  return sessions;
}

/** Called whenever any tile's {@link readChatTileSurfaceOwner} answer may have changed. */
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
  readonly opening?: ChatTileOpening;
}): void {
  const {
    epicId,
    chatId,
    hostId,
    instanceId,
    ownerTag,
    handle,
    address,
    opening,
  } = input;
  const viewerUserId = useAuthStore((s) => s.profile?.userId ?? null);
  const binding = useMemo<MountedChatTileBinding | null>(() => {
    if (handle === null || address === null || viewerUserId === null) {
      return null;
    }
    return {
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
      opening,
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
    opening,
  ]);
  useLayoutEffect(() => {
    if (binding === null) return undefined;
    mountedBindings.set(instanceId, binding);
    notifyMountedBindings();
    refresh([instanceId]);
    return () => {
      if (mountedBindings.get(instanceId) !== binding) return;
      mountedBindings.delete(instanceId);
      notifyMountedBindings();
      refresh([instanceId]);
    };
  }, [binding, instanceId]);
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
    if (binding === null || committedKey === "") {
      return undefined;
    }
    const separator = committedKey.indexOf("\u0000");
    return publishChatTileSurface({
      kind: "live",
      occurrence: binding.occurrence,
      binding,
      connectionEpoch: Number(committedKey.slice(0, separator)),
      ownerUserId: committedKey.slice(separator + 1),
    });
  }, [binding, committedKey]);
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
