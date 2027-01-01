import {
  createEpicRuntimeWorker,
  type RuntimeWorkerLike,
} from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import {
  createContext,
  useCallback,
  useMemo,
  useRef,
  useSyncExternalStore,
  type Context,
} from "react";
import { adoptPoolReplacementWrites } from "./pool-replacement-write-disposition";
import { getEpicRuntimeWorkerFactoryOverride } from "./epic-runtime-worker-factory-slot";
import {
  OpenEpicSessionRegistry,
  type RetainedHandleIdentity,
} from "@/stores/epics/open-epic/session-registry";
import { getRetentionProfile } from "@/stores/replica-memory/retention-profile";
import { heldBodyJournal } from "@/lib/persist/held-body-journal";
// Re-export the liveness cell from acquireMounted's module to avoid a
// reverse import from that module into this registry.
export {
  attributeEpicSessionTransportClose,
  isEpicSessionHandleDead,
  readEpicSessionTransportCloseTrigger,
  trackEpicSessionHandleLiveness,
  trackEpicSessionTransportCloseAttribution,
} from "@/stores/epics/open-epic/session-registry";
export type { EpicSessionTransportCloseTrigger } from "@/stores/epics/open-epic/session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import type { ClientCompatibilityRequirement } from "@traycer/protocol/framework/index";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ArtifactIndexAccount } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  discardAllChatMoves,
  discardChatMovesForTask,
} from "@/lib/chats/chat-live-move-state";
import { releaseDesktopEpicOwnershipForEpic } from "@/lib/windows/desktop-epic-ownership";

export const EpicSessionContext = createStableDevContext(
  "__TRAYCER_EPIC_SESSION_CONTEXT__",
  () => createContext<OpenEpicStoreHandle | null>(null),
);

export type EpicSessionPresentationState =
  | {
      readonly kind: "ready";
      readonly targetHostId: string | null;
      readonly originalHostId: string | null;
    }
  | {
      readonly kind: "establishing";
      readonly targetHostId: string | null;
      readonly originalHostId: string | null;
    }
  | {
      readonly kind: "failed";
      readonly targetHostId: string | null;
      readonly originalHostId: string | null;
      /** A live candidate is still being established behind this presentation. */
      readonly successorPending?: boolean;
      /** Both pool attempts are still live and either can finish. */
      readonly retryAtCapacity?: boolean;
      /** The server in use will not open the task: what will, or why not. */
      readonly unserved?: EpicSessionUnserved;
      /** The computers `unserved` names, by the names the person gave them. */
      readonly unservedComputers?: ReadonlyArray<string>;
      /** The replacement computer's refusal, while the previous task stays mounted. */
      readonly clientUpdate?: ClientCompatibilityRequirement | "no-floor";
    };

/**
 * `update-app` and `computer` are what opens a task Traycer cloud cannot: an
 * update to this app, or the task's computer coming back. They clear by
 * themselves. The others are of a task refused on its first open here: it is
 * being looked for, the person has no access to it, or nobody asked has it.
 */
export type EpicSessionUnserved =
  | "update-app"
  | "computer"
  | "looking"
  | "no-access"
  | "not-found";

/** What the page of a task refused on its first open says. */
export interface EpicSessionRefusal {
  readonly unserved: EpicSessionUnserved;
  readonly computers: ReadonlyArray<string>;
}

export type EpicSessionPresentation = EpicSessionPresentationState & {
  readonly desktopOwnershipClaimed?: boolean;
  readonly retry: () => void;
  readonly openOnOriginalHost: () => void;
};

/**
 * Separates an established Y.Doc session from a host re-point in flight. The
 * old handle remains in `EpicSessionContext` until the replacement has a
 * complete snapshot; consumers use this presentation state to show a bounded
 * recovery result instead of treating a missing effective host as silence.
 */
export const EpicSessionPresentationContext = createStableDevContext(
  "__TRAYCER_EPIC_SESSION_PRESENTATION_CONTEXT__",
  () => createContext<EpicSessionPresentation | null>(null),
);

/**
 * Fast Refresh can pair an older mounted provider with newer consumers.
 * Share all three context identities on globalThis in hot builds or
 * readers can see a missing handle, stale presentation or wrong client.
 * Production uses page-local contexts. A reload resets the globals.
 */
interface EpicSessionDevGlobals {
  __TRAYCER_EPIC_SESSION_CONTEXT__:
    | Context<OpenEpicStoreHandle | null>
    | undefined;
  __TRAYCER_EPIC_SESSION_PRESENTATION_CONTEXT__:
    | Context<EpicSessionPresentation | null>
    | undefined;
  __TRAYCER_EPIC_SESSION_HOST_CLIENT_CONTEXT__:
    | Context<HostClient<HostRpcRegistry> | null>
    | undefined;
}

function createStableDevContext<K extends keyof EpicSessionDevGlobals>(
  key: K,
  create: () => NonNullable<EpicSessionDevGlobals[K]>,
): NonNullable<EpicSessionDevGlobals[K]> {
  if (import.meta.hot === undefined) {
    return create();
  }
  // Typed as the dev-globals record alone (not the `typeof globalThis`
  // intersection) so the keyed write below type-checks against the one
  // property this function is generic over.
  const devGlobals: EpicSessionDevGlobals = globalThis as typeof globalThis &
    EpicSessionDevGlobals;
  const existing = devGlobals[key];
  if (existing !== undefined) {
    return existing;
  }
  const context = create();
  devGlobals[key] = context;
  return context;
}

/**
 * The RPC client resolved for the same host that owns `EpicSessionContext`.
 * Session-level provisioning prevents sidebar rows from independently mounting
 * host-directory subscriptions just to address the same Epic host.
 */
export const EpicSessionHostClientContext = createStableDevContext(
  "__TRAYCER_EPIC_SESSION_HOST_CLIENT_CONTEXT__",
  () => createContext<HostClient<HostRpcRegistry> | null>(null),
);

export const handleHostIds = new WeakMap<OpenEpicStoreHandle, string | null>();
// Read rotation keys from the controller's session tuple after a move.

export function getEpicSessionHandleHostId(
  handle: OpenEpicStoreHandle,
): string | null {
  return handleHostIds.get(handle) ?? null;
}

/**
 * The controller stamps the serving client for callers outside the
 * provider, including drag commits. Null means no serving client. An
 * absent entry means the handle has no stamp, as in some tests.
 */
export const handleHostClients = new WeakMap<
  OpenEpicStoreHandle,
  HostClient<HostRpcRegistry> | null
>();

export function getEpicSessionHandleHostClient(
  handle: OpenEpicStoreHandle,
): HostClient<HostRpcRegistry> | null {
  return handleHostClients.get(handle) ?? null;
}

/**
 * The factory stamps the stream on the handle so Retry checks the right
 * socket for silence even after warm adoption or remount. Keep the map
 * with the registry across HMR. Missing measurements (closed streams
 * or test handles) do not establish silence and cannot force a redial.
 */
export const handleStreamClients = new WeakMap<
  OpenEpicStoreHandle,
  IHostStreamClient<HostStreamRpcRegistry>
>();

/**
 * Where the artifact index store opened beside a handle is charged: the book
 * of the runtime the handle was built with. Beside {@link handleStreamClients}
 * for its reason. A handle with no entry (one a test built) opens an index
 * store that nothing charges.
 */
export const handleArtifactIndexAccounts = new WeakMap<
  OpenEpicStoreHandle,
  ArtifactIndexAccount
>();

/**
 * Registry is module-scoped so background Epic tabs survive route transitions
 * - a tab that is navigated away from but kept open in the tab strip stays
 * live (within the MRU cap) so re-entering the route is instant.
 */
export const registry = new OpenEpicSessionRegistry({
  // The shell's retention profile (desktop: `DEFAULT_MAX_LIVE_EPICS`), read
  // on every cap walk so the phone's smaller cap applies whenever its
  // bootstrap selected it.
  maxLive: () => getRetentionProfile().maxLiveEpics,
  onPoolReplacementWrites: adoptPoolReplacementWrites,
  heldBodyJournal,
});
const ownershipReleasedListeners = new Set<(epicId: string) => void>();

registry.setReleaseListener((epicId) => {
  discardChatMovesForTask(epicId);
  void releaseDesktopEpicOwnershipForEpic(epicId);
  // Told AFTER the release is issued, so whoever tracks which tabs hold a
  // claim (the session controller) can be reconciled to what just happened
  // rather than keep a flag the release made false.
  for (const listener of Array.from(ownershipReleasedListeners)) {
    listener(epicId);
  }
});

/**
 * Observe the registry handing an epic's desktop ownership back - every
 * discard except a re-point and a park. The registry stays the one place that
 * DECIDES the release; this is only how the holder of the per-tab claimed
 * flags learns of it.
 */
export function subscribeEpicOwnershipReleased(
  listener: (epicId: string) => void,
): () => void {
  ownershipReleasedListeners.add(listener);
  return () => {
    ownershipReleasedListeners.delete(listener);
  };
}

// The serving host selects the activity view on one subscription.
// Opening streams per tab host would duplicate the host's aggregation.

/**
 * jsdom lacks Worker. Inject a worker here and fake transport at the
 * opener because a main-thread stream factory cannot cross postMessage.
 * Use createInProcessEpicRuntimeWorker for a live replica in tests.
 * The production constructor must keep new Worker(new URL(...)) literal
 * for Vite.
 */
export function getEpicRuntimeWorkerFactory(): () => RuntimeWorkerLike {
  return getEpicRuntimeWorkerFactoryOverride() ?? createEpicRuntimeWorker;
}

export function __getOpenEpicRegistryForTests(): OpenEpicSessionRegistry {
  return registry;
}

/**
 * Accessor for the module-scoped live-Epic registry. The desktop
 * app-quit intercept subscribes to this so it can read the aggregated
 * unsynced-edits map without reaching into provider-local state.
 */
export function getOpenEpicRegistry(): OpenEpicSessionRegistry {
  return registry;
}

/**
 * Whether the session may speak for the epic right now: its snapshot has
 * loaded AND its host transport is open.
 *
 * The RAW renderer-host transport, not the blended `connectionStatus`: that
 * one also reads "reconnecting" while the host's cloud link is down, which is
 * the steady state of a local-homed epic on an offline machine, and its
 * document is still the freshest copy there is. Residual, accepted: a
 * reachable host whose cloud link is down is still treated as an authority,
 * which is the same lag a mounted, connected session already has.
 */
export function isEpicSessionLive(handle: OpenEpicStoreHandle): boolean {
  const state = handle.store.getState();
  return state.snapshotLoaded && state.hostTransportStatus === "open";
}

/**
 * Awaits any in-flight `heldBodyJournal` write up to `timeoutMs`, clearing its
 * timer on settle so review/reload/teardown paths never stall past main's IPC
 * deadline or leak timers.
 */
export function boundedFlushHeldBodyJournal(
  targetRegistry: OpenEpicSessionRegistry,
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = globalThis.setTimeout(resolve, timeoutMs);
    const done = (): void => {
      globalThis.clearTimeout(timer);
      resolve();
    };
    void targetRegistry.flushHeldBodyJournal().then(done, done);
  });
}

export function getEpicSessionHostId(epicId: string): string | null {
  const handle = registry.peek(epicId);
  return handle === null ? null : getEpicSessionHandleHostId(handle);
}

const EMPTY_LIVE_CHAT_EPIC_IDS: Readonly<Record<string, string>> = {};
const EMPTY_LOCAL_HOMED_EPIC_IDS: ReadonlySet<string> = new Set();

interface LiveSessionSnapshotCache<T> {
  readonly signature: string;
  readonly snapshot: T;
}

/**
 * Subscribe per live store and rebind on registry changes. Cache the
 * projected result by serialized value or a version tied to changes.
 */
function useEpicReadLiveSessionSnapshot<T>(
  epicIds: ReadonlyArray<string>,
  project: (
    canonicalEpicIds: ReadonlyArray<string>,
  ) => LiveSessionSnapshotCache<T>,
  getServerSnapshot: () => T,
): T {
  // Callers rebuild arrays during render. Key subscriptions by ID content
  // to avoid rebinding listeners even when the projection stays stable.
  const epicIdsSignature = [...new Set(epicIds)]
    .sort((left, right) => left.localeCompare(right))
    .join("\u0000");
  const canonicalEpicIds = useMemo(
    (): ReadonlyArray<string> =>
      epicIdsSignature.length === 0 ? [] : epicIdsSignature.split("\u0000"),
    [epicIdsSignature],
  );
  const snapshotCache = useRef<LiveSessionSnapshotCache<T> | null>(null);
  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      if (canonicalEpicIds.length === 0) return () => {};
      let storeUnsubscribers: Array<() => void> = [];
      const bindStores = (): void => {
        for (const unsubscribe of storeUnsubscribers) unsubscribe();
        storeUnsubscribers = canonicalEpicIds.flatMap((epicId) => {
          const handle = registry.peek(epicId);
          return handle === null ? [] : [handle.store.subscribe(listener)];
        });
      };
      bindStores();
      // Rebound through the registry as well as each store: a session that is
      // acquired, re-pointed, or pruned changes the answer without any store
      // this closure is currently holding ever emitting.
      const unsubscribeRegistry = registry.subscribe(() => {
        bindStores();
        listener();
      });
      return () => {
        unsubscribeRegistry();
        for (const unsubscribe of storeUnsubscribers) unsubscribe();
      };
    },
    [canonicalEpicIds],
  );
  const getSnapshot = useCallback((): T => {
    const next = project(canonicalEpicIds);
    const cached = snapshotCache.current;
    if (cached?.signature === next.signature) return cached.snapshot;
    snapshotCache.current = next;
    return next.snapshot;
  }, [canonicalEpicIds, project]);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

type LiveChatRecord = LiveSessionSnapshotCache<
  Readonly<Record<string, string>>
>;

/**
 * The record of `entries` (a later pair wins for a repeated chat id), keyed in
 * `localeCompare` order. A large task's live sessions hold thousands of chats
 * and every store write re-asks, so the previous record is returned whole while
 * it already says the same, and only a changed answer is sorted.
 */
function projectLiveChatRecord(
  previous: LiveChatRecord | null,
  entries: ReadonlyArray<readonly [string, string]>,
  nextSignature: () => string,
): LiveChatRecord {
  const byChat = new Map(entries);
  if (previous !== null && sameChatRecord(previous.snapshot, byChat)) {
    return previous;
  }
  const snapshot: Readonly<Record<string, string>> = Object.fromEntries(
    [...byChat].sort(([left], [right]) => left.localeCompare(right)),
  );
  return { signature: nextSignature(), snapshot };
}

function sameChatRecord(
  record: Readonly<Record<string, string>>,
  byChat: ReadonlyMap<string, string>,
): boolean {
  if (Object.keys(record).length !== byChat.size) return false;
  for (const [chatId, value] of byChat) {
    if (!Object.hasOwn(record, chatId) || record[chatId] !== value) {
      return false;
    }
  }
  return true;
}

/** The chats of a live session as they are drawn, for the marks they wear. */
function drawnChats(
  handle: OpenEpicStoreHandle | null,
): ChatsSlice | undefined {
  return handle === null
    ? undefined
    : taskAsDrawn(handle.store.getState()).chats;
}

function liveChatEpicEntries(
  canonicalEpicIds: ReadonlyArray<string>,
): Array<readonly [string, string]> {
  return canonicalEpicIds.flatMap((epicId) =>
    (drawnChats(registry.peek(epicId))?.allIds ?? []).map(
      (chatId): readonly [string, string] => [chatId, epicId],
    ),
  );
}

function createLiveChatProjector() {
  let previousHandles: ReadonlyArray<unknown> = [];
  let previousIds: ReadonlyArray<ReadonlyArray<string> | undefined> = [];
  let previousEpicIds: ReadonlyArray<string> = [];
  let previous: LiveChatRecord | null = null;
  let version = 0;
  return (ids: ReadonlyArray<string>) => {
    const handles = ids.map((id) => registry.peek(id));
    const allIds = handles.map((handle) => drawnChats(handle)?.allIds);
    if (
      previous !== null &&
      handles.length === previousHandles.length &&
      handles.every(
        (handle, index) =>
          ids[index] === previousEpicIds[index] &&
          handle === previousHandles[index] &&
          allIds[index] === previousIds[index],
      )
    )
      return previous;
    previousHandles = handles;
    previousIds = allIds;
    previousEpicIds = ids;
    previous = projectLiveChatRecord(previous, liveChatEpicEntries(ids), () => {
      version += 1;
      return `live-chat-epic:${String(version)}`;
    });
    return previous;
  };
}

/**
 * The chat ids that still exist in the currently-live sessions for a set of
 * task tabs, each mapped to its OWNING epic. Notification task rollups use
 * the key set as a whitelist: deleting a chat removes its id here
 * immediately, so its historical notification can stay in the bell without
 * continuing to bubble up to the task tab. The epic mapping rides along
 * because mixed mode's `home: local` indicator partition can only classify a
 * chat id by durable home through its parent epic - ids alone are host-minted
 * and encode nothing.
 */
export function useLiveChatEpicIdsForEpics(
  epicIds: ReadonlyArray<string>,
): Readonly<Record<string, string>> {
  const project = useMemo(() => createLiveChatProjector(), []);
  return useEpicReadLiveSessionSnapshot(
    epicIds,
    project,
    () => EMPTY_LIVE_CHAT_EPIC_IDS,
  );
}

function liveChatHostEntries(
  canonicalEpicIds: ReadonlyArray<string>,
): Array<readonly [string, string]> {
  return canonicalEpicIds.flatMap((epicId) => {
    const chats = drawnChats(registry.peek(epicId));
    if (chats === undefined) return [];
    return chats.allIds.flatMap((chatId): Array<readonly [string, string]> => {
      const hostId = Object.hasOwn(chats.byId, chatId)
        ? chats.byId[chatId].hostId
        : null;
      return hostId === null ? [] : [[chatId, hostId]];
    });
  });
}

/**
 * Whether `previous` already holds every chat's host, given chat lists that
 * have not changed since it was built. Conservative: a chat id repeated across
 * sessions answers false, and the caller rebuilds.
 */
function holdsLiveChatHosts(
  previous: LiveChatRecord,
  chatsList: ReadonlyArray<ChatsSlice | undefined>,
): boolean {
  const record = previous.snapshot;
  for (const chats of chatsList) {
    if (chats === undefined) continue;
    for (const chatId of chats.allIds) {
      const hostId = Object.hasOwn(chats.byId, chatId)
        ? chats.byId[chatId].hostId
        : null;
      if (
        hostId === null
          ? Object.hasOwn(record, chatId)
          : !Object.hasOwn(record, chatId) || record[chatId] !== hostId
      ) {
        return false;
      }
    }
  }
  return true;
}

function createLiveChatHostProjector() {
  let previousHandles: ReadonlyArray<unknown> = [];
  let previousChats: ReadonlyArray<ChatsSlice | undefined> = [];
  let previousEpicIds: ReadonlyArray<string> = [];
  let previous: LiveChatRecord | null = null;
  let version = 0;
  return (ids: ReadonlyArray<string>) => {
    const handles = ids.map((id) => registry.peek(id));
    const chats = handles.map(drawnChats);
    if (
      previous !== null &&
      handles.length === previousHandles.length &&
      handles.every(
        (handle, index) =>
          ids[index] === previousEpicIds[index] &&
          handle === previousHandles[index] &&
          chats[index] === previousChats[index],
      )
    )
      return previous;
    const sameIds =
      previous !== null &&
      handles.length === previousHandles.length &&
      handles.every(
        (handle, index) =>
          ids[index] === previousEpicIds[index] &&
          handle === previousHandles[index] &&
          chats[index]?.allIds === previousChats[index]?.allIds,
      );
    previousHandles = handles;
    previousChats = chats;
    previousEpicIds = ids;
    // A chat's projection moves far more often than the chat list does, and
    // the hosts rarely move with it.
    if (sameIds && previous !== null && holdsLiveChatHosts(previous, chats)) {
      return previous;
    }
    previous = projectLiveChatRecord(previous, liveChatHostEntries(ids), () => {
      version += 1;
      return `live-chat-host:${String(version)}`;
    });
    return previous;
  };
}

/**
 * The host each chat of the currently-live sessions for a set of task tabs
 * is served from, by chat id; a chat with no host is left out. What a strip
 * asks each chat's own host about, beside the tab's host.
 */
export function useLiveChatHostIdsForEpics(
  epicIds: ReadonlyArray<string>,
): Readonly<Record<string, string>> {
  const project = useMemo(() => createLiveChatHostProjector(), []);
  return useEpicReadLiveSessionSnapshot(
    epicIds,
    project,
    () => EMPTY_LIVE_CHAT_EPIC_IDS,
  );
}

/**
 * Prefer current host status, then the retained statement. Reconnect
 * clears the current cycle without moving the task. Both values come
 * from the host, so neither needs a freshness flag. Match the home
 * writer by counting promoting as local until there is a cloud row.
 */
function isLocalHomedLiveEpic(epicId: string): boolean {
  const state = registry.peek(epicId)?.store.getState();
  if (state === undefined) return false;
  const status =
    state.durabilityStatus ?? state.retainedDurabilityStatus ?? null;
  return status === "local" || status === "promoting";
}

function projectLocalHomedEpicIds(
  canonicalEpicIds: ReadonlyArray<string>,
): LiveSessionSnapshotCache<ReadonlySet<string>> {
  const matches = canonicalEpicIds.filter(isLocalHomedLiveEpic);
  const snapshot: ReadonlySet<string> = new Set(matches);
  return { signature: JSON.stringify(matches), snapshot };
}

/**
 * The app-wide host can omit another host's local tasks from task
 * contexts. Ask live sessions directly. Never-mounted or pruned tabs
 * with no live session remain absent and can still show a spinner.
 */
export function useLocalHomedOpenEpicIds(
  epicIds: ReadonlyArray<string>,
): ReadonlySet<string> {
  return useEpicReadLiveSessionSnapshot(
    epicIds,
    projectLocalHomedEpicIds,
    () => EMPTY_LOCAL_HOMED_EPIC_IDS,
  );
}

function projectLocalHomedEpicHostIds(
  canonicalEpicIds: ReadonlyArray<string>,
): LiveSessionSnapshotCache<ReadonlyMap<string, string>> {
  const pairs: Array<readonly [string, string]> = [];
  for (const epicId of canonicalEpicIds) {
    if (!isLocalHomedLiveEpic(epicId)) continue;
    const handle = registry.peek(epicId);
    const hostId = handle === null ? null : getEpicSessionHandleHostId(handle);
    // A local-homed epic whose session has no serving host is skipped rather
    // than paired with a placeholder: the map's whole purpose is to name a host
    // that can be ASKED, and an entry nobody can query would turn into a
    // request against `null`.
    if (hostId !== null) pairs.push([epicId, hostId]);
  }
  return {
    signature: JSON.stringify(pairs),
    snapshot: new Map(pairs),
  };
}

const EMPTY_LOCAL_HOMED_EPIC_HOST_IDS: ReadonlyMap<string, string> = new Map();

/**
 * Only the owning host can serve a local pin from local_epic.pinnedByUserId.
 * Return each ID and host in one snapshot so a re-point cannot mix them.
 */
export function useLocalHomedOpenEpicHostIds(
  epicIds: ReadonlyArray<string>,
): ReadonlyMap<string, string> {
  return useEpicReadLiveSessionSnapshot(
    epicIds,
    projectLocalHomedEpicHostIds,
    () => EMPTY_LOCAL_HOMED_EPIC_HOST_IDS,
  );
}

/**
 * One-time decisions must distinguish a missing statement from a reply.
 * Local includes promoting. A no-local-claim result covers other explicit
 * answers (including unknown) and terminal failures without a statement.
 * It does not establish cloud ownership. Missing sessions and silent
 * streams remain unstated while an answer may still arrive.
 *
 * A caller that waits on `unstated` MUST bound the wait: a peer that never
 * negotiated the durability legs sits here forever and is indistinguishable,
 * from this side, from one whose first frames are merely slow.
 */
export type EpicLocalHomeReading = "local" | "no-local-claim" | "unstated";

export function readSessionLocalHome(
  handle: OpenEpicStoreHandle | null,
): EpicLocalHomeReading {
  const state = handle?.store.getState();
  if (state === undefined) return "unstated";
  const status =
    state.durabilityStatus ?? state.retainedDurabilityStatus ?? null;
  if (status === "local" || status === "promoting") return "local";
  if (status !== null) return "no-local-claim";
  // Prefer even a retained statement over a subsequent stream failure.
  // Losing the connection does not move the epic.
  if (
    state.snapshotFetchError !== null ||
    state.accessLost ||
    state.epicDeleted !== null
  ) {
    return "no-local-claim";
  }
  return "unstated";
}

function projectEpicLocalHomeReading(
  canonicalEpicIds: ReadonlyArray<string>,
): LiveSessionSnapshotCache<EpicLocalHomeReading> {
  // An empty array or a lone empty ID produces an empty signature and [].
  // at(0) preserves undefined in the type where destructuring can hide it,
  // keeping the guard against passing undefined to the registry.
  const epicId = canonicalEpicIds.at(0);
  const reading =
    epicId === undefined
      ? "unstated"
      : readSessionLocalHome(registry.peek(epicId));
  return { signature: reading, snapshot: reading };
}

const UNSTATED_LOCAL_HOME_READING: EpicLocalHomeReading = "unstated";

function projectEpicSessionHostId(
  canonicalEpicIds: ReadonlyArray<string>,
): LiveSessionSnapshotCache<string | null> {
  // `.at(0)` for the reason given in `projectEpicLocalHomeReading` above: the
  // guard is real, and only the destructured binding's type said otherwise.
  const epicId = canonicalEpicIds.at(0);
  const handle = epicId === undefined ? null : registry.peek(epicId);
  const hostId = handle === null ? null : getEpicSessionHandleHostId(handle);
  // Distinguish no host from a host named "none". Escape the NUL so
  // search tools do not treat this file as binary.
  return { signature: hostId ?? "\u0000none", snapshot: hostId };
}

/**
 * Pair with useEpicLocalHomeReading. Local writes must reach the host
 * reporting that home because the window's host may lack the task.
 * Registry updates track acquisition, re-pointing and pruning.
 */
export function useEpicSessionHostIdForEpic(epicId: string): string | null {
  const epicIds = useMemo(() => [epicId], [epicId]);
  return useEpicReadLiveSessionSnapshot<string | null>(
    epicIds,
    projectEpicSessionHostId,
    () => null,
  );
}

/** Single-epic {@link EpicLocalHomeReading}, live. */
export function useEpicLocalHomeReading(epicId: string): EpicLocalHomeReading {
  const epicIds = useMemo(() => [epicId], [epicId]);
  return useEpicReadLiveSessionSnapshot<EpicLocalHomeReading>(
    epicIds,
    projectEpicLocalHomeReading,
    () => UNSTATED_LOCAL_HOME_READING,
  );
}

/** Whether edits kept on the device still wait to be put back in this document. */
export function useHasWaitingHeldEdits(
  epicId: string,
  artifactId: string,
): boolean {
  const subscribe = useCallback(
    (listener: () => void) => registry.subscribe(listener),
    [],
  );
  return useSyncExternalStore(
    subscribe,
    () => registry.hasWaitingHeldEdits(epicId, artifactId),
    () => false,
  );
}

/**
 * True when the Epic session for `epicId` currently has unsynced edits
 * that the host has not yet proven coverage for.
 */
export function epicHasUnsyncedEdits(epicId: string): boolean {
  return registry.hasUnsyncedEdits(epicId);
}

/**
 * Discard every unsynced edit for an epic, live and retained.
 *
 * The action counterpart to the per-epic row in the unsynced sheet. Callers
 * must not reach for `registry.get(epicId)` and drain that handle instead:
 * that reaches only the live session, and a retained buffer would survive a
 * Discard the user believes covered everything.
 */
export function drainEpicUnsyncedEdits(epicId: string): void {
  registry.drainUnsyncedEdits(epicId);
}

/**
 * The person discarded this task's unsaved words: Discard and move. The words kept on the device
 * go with them. Any other way a tab leaves keeps them for the next open.
 */
export function discardEpicDeviceCopy(epicId: string): void {
  registry.discardCanvasEdits(epicId);
  registry.discardHeldBodies(epicId);
}

/** Release after the last tab has moved to another window. */
export function releaseOpenEpicSession(epicId: string): void {
  registry.release(epicId, "discard", null);
}

/**
 * Release an epic's session only if no tab in THIS window still shows it.
 *
 * `registry.release` keys on `epicId` and disposes unconditionally, but a
 * window can legitimately hold the same epic in two tabs - so any path that
 * has finished with ONE tab has to ask this question first, or it disposes the
 * live session out from under the other one. That is the whole reason this
 * wrapper exists, and it is the only thing standing between an epic-keyed
 * registry and a tab-keyed UI.
 *
 * Callers choose how to handle preexisting retained buffers at this boundary.
 */
export function releaseOpenEpicSessionIfUnused(
  epicId: string,
  retainedBuffers: "discard" | "keep",
  dirtyLiveHandle: RetainedHandleIdentity | null,
): void {
  const state = useEpicCanvasStore.getState();
  const stillOpen = state.openTabOrder.some(
    (tabId) => state.tabsById[tabId]?.epicId === epicId,
  );
  if (stillOpen) return;
  registry.release(epicId, retainedBuffers, dirtyLiveHandle);
}

/**
 * Forcibly dispose every live Epic session. Wired into the auth lifecycle so
 * sign-out, user-switch, or token expiry cannot leave a prior identity's
 * Y.Doc / queue / focus state behind in the registry - the next sign-in
 * starts fresh from a host snapshot.
 */
export function disposeAllOpenEpicSessions(): void {
  discardAllChatMoves();
  registry.disposeAll();
}
