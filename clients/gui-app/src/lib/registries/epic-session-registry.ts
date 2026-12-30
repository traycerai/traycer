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
// RE-EXPORTED, not re-declared. The liveness cell moved to the module that owns
// `acquireMounted`, because that seam is what has to consult it - and this
// module imports THAT one, so a map declared here could not be read there
// without a cycle. The provider's import path is unchanged.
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
 * The three epic-session contexts are pinned on `globalThis` in Vite's hot
 * runtime, exactly as `HostCompatibilityContext` and the host runtime state are
 * (`lib/host/compatibility-state.ts`, `lib/host/runtime.ts`): Fast Refresh can
 * keep a provider from one module generation mounted while a refreshed
 * consumer reads hooks from the next, and a context object created per
 * generation makes those two sides address DIFFERENT contexts - the consumer
 * reads the default `null` and the throwing `useOpenEpicHandle()` blanks the
 * window with "must be called inside <EpicSessionProvider>" (observed during a
 * dev-slot live pass, 2026-08-30). Reusing one object per page removes the only
 * way two epic-session contexts can coexist. A production build has no
 * `import.meta.hot` and gets ordinary page-local contexts; a real reload resets
 * `globalThis`. Vitest's `import.meta.hot` stub exercises the same
 * module-reimport path.
 *
 * All three are pinned, not just the handle context: the provider writes them
 * as one tuple (`epic-session-provider.tsx`), and a split on any one of them
 * leaves a consumer reading a stale presentation or host client.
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
// The rotation rationale that used to live here now lives at the acquire
// effect's comparison in `epic-session-provider.tsx` (`readOwnerIdentityVerdict`)
// - the mechanism that actually enforces it. The `handleOwnerIdentityKeys` map
// that used to sit here was written twice, read never, and exported: a future
// consumer would have imported it and silently received a PRE-MOVE key, which
// is the defect the comparison was fixed to exclude. Deleted rather than
// corrected; read the tuple.

export function getEpicSessionHandleHostId(
  handle: OpenEpicStoreHandle,
): string | null {
  return handleHostIds.get(handle) ?? null;
}

/**
 * The session's host client, stamped by `epic-session-provider.tsx` from the
 * same value it provides through {@link EpicSessionHostClientContext} - for
 * the imperative callers (DnD commits) that run outside that subtree and
 * address the host the session's records live on. A `null` entry means the
 * session has no serving client right now; an absent entry, a handle the
 * provider never saw (tests).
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
 * The session's own stream transport, stamped by `epic-session-provider.tsx`
 * for the one question Retry has to ask it: is the socket behind the failure
 * card actually silent? (`retryRepoint`.)
 *
 * Keyed by HANDLE rather than held in a provider ref because the handle is
 * what outlives a mount: the registry keeps it warm across an unmount, and a
 * sibling provider can adopt it. A provider-local ref answers for the
 * transport THAT provider constructed, so a remount onto a warm handle - or
 * the loser of an adoption race - reads null and Retry silently stops forcing
 * a re-dial. Here, the answer travels with the session it describes.
 *
 * Beside {@link handleHostIds} and for its reason: this map and the registry
 * that hands back warm handles live in ONE module, so no module replacement
 * can leave a surviving warm handle whose entry was left behind. An absent
 * entry means no transport is measuring silence for that handle - a handle a
 * test built, or one whose transport has closed - and reads as "not silent",
 * which is the pre-gate behaviour.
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

// `openEpicHostIds()` used to sit here - the per-open-epic producer set for
// agent activity (`s5-parity-gaps` gap 1), consumed by an
// `EpicHostActivityStreams` provider. Host-selected activity planes (#906)
// deleted both: there is now ONE `agent.activity.subscribe` stream on the
// SERVING transport, the host picks the view behind it, and
// `notifications-session-provider.tsx` states outright that opening a
// transport per host would be the renderer rebuilding the cross-host union the
// subsystem reserves to the host. The function outlived its only caller.
//
// Deleted rather than left dead, because its doc comment asserted a design
// that no longer exists and had already been read as current twice - it is
// what a request to "derive the producer set from open tabs'
// lifetime host bindings" was written against, which at HEAD would rebuild
// exactly the fan-out #906 removed. A dead function is harmless; a dead
// function whose comment describes a removed design is a source of false
// premises. Read `:741-756` of the notifications provider for the live rule.

/**
 * Test / production seam for the runtime WORKER - now the ONLY one.
 *
 * jsdom has no `Worker`, so every suite that mounts a session needs a
 * constructor it can supply. This sat "beside the stream one above" until that
 * one was deleted: a stream factory built on MAIN cannot cross `postMessage`
 * to a runtime that lives in the worker, so overriding it could not do what its
 * name promised, and the provider's own branch for it could only ever throw.
 *
 * A suite drives this session's stream by supplying a fake TRANSPORT at the
 * opener instead, and its own composition - if it wants a live replica - with
 * `createInProcessEpicRuntimeWorker` at this seam. Both reach the real host,
 * the real core and the real composition on their own thread.
 *
 * `null` uses the production constructor, which is the only path that calls
 * `new Worker(new URL(...))` - a form Vite must see literally, and which jsdom
 * cannot execute.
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
 * Subscribe to the live sessions for `epicIds` and project a cached snapshot.
 *
 * Both public live-session readers share this: canonicalize, bind a store
 * listener per `registry.peek(epicId)`, rebind on every registry emission,
 * then cache the projection on its signature: a `JSON.stringify` of the
 * answer, or a version the projector bumps only when its answer changes. Only
 * the projection differs.
 */
function useEpicReadLiveSessionSnapshot<T>(
  epicIds: ReadonlyArray<string>,
  project: (
    canonicalEpicIds: ReadonlyArray<string>,
  ) => LiveSessionSnapshotCache<T>,
  getServerSnapshot: () => T,
): T {
  // Keyed on the ids' CONTENTS, not the array's identity. Callers rebuild the
  // array on every render, and a memo keyed on it produced a new
  // `canonicalEpicIds` each time - then a new `subscribe`, so
  // `useSyncExternalStore` tore down and rebound every per-epic store listener
  // plus the registry listener on every commit. The signature cache below
  // already kept the renders stable; this keeps the subscriptions stable too.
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
 * Whether a LIVE session says this epic is still local-homed.
 *
 * Reads the retained status beside the cycle's own, exactly as the pin gate's
 * sibling in `tab-strip-context-menu.tsx` reads both pause reasons. The store
 * documents why: `durabilityStatus` is cleared by a reconnect because last
 * cycle's answer is no evidence about this one, but where an epic is durable
 * is a property of the EPIC - a local-homed epic does not acquire a cloud room
 * by reconnecting - so a gate that fails dangerous on silence needs the
 * retained fact. This gate fails dangerous on silence: reading a local epic as
 * cloud offers a Pin the host can only refuse.
 *
 * Both fields are written only by a POSITIVE statement from the host, so no
 * separate `hasFreshCloudSyncStatus` gate is needed here - a non-null value is
 * already something the host said, never a pre-connect default.
 *
 * `promoting` counts as local for the same reason it does in
 * the session's home write-through: the epic has no cloud row to carry a preference yet.
 * Matching that classifier rather than reasoning independently is deliberate -
 * two answers to "is this epic local-homed" that can disagree is the defect
 * shape, not the fix.
 *
 * FUTURE HOME: `currentOrRetainedDurabilityStatement` in `lib/epic-selectors.ts`
 * expresses this same current-then-retained ordering for the comment-room and
 * chat-backup gates. This gate should adopt it rather than stay a fourth
 * implementation - four copies of one ordering is the next divergence waiting
 * to happen, and the ordering is exactly what a reconnect exposes. Not adopted
 * today for two mechanical reasons, both cheap to remove: the helper is
 * module-private, and it returns a `pauseReason` alongside the status that
 * this gate has no use for (the pause-reason half is `usePreservedOrphanSession`'s
 * question, on the adjacent menu item). Whoever exports it should bring this
 * call site with it.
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
 * Which of `epicIds` a live session reports as local-homed.
 *
 * The tab strip learns about its epics through `epic.getTaskContexts` alone,
 * sent to the app-wide host. For `pinned` that is correct at any host - pin is
 * a cloud-only preference and every host proxies it to the cloud. Local-homed
 * ness is the one fact the wrong host cannot supply: the resolver overlays
 * OWNED local-home rows (`getTaskContextsResponseSchema@1.3`), so a host that
 * does not own the epic does not resolve the row at all, the id never reaches
 * the pinned-state map, and the Pin item sits disabled behind a spinner
 * forever instead of explaining that the epic is stored on the connected
 * device.
 *
 * The epic's own session already holds that fact, so this asks it directly
 * rather than routing the RPC by a per-tab host binding. Same shape as
 * {@link useLiveChatEpicIdsForEpics} above and the same authority the pin
 * menu's orphan gate already uses - a live session's own state, not a second
 * answer derived somewhere else.
 *
 * LIVE SESSIONS ONLY, and that bound is real: an open epic tab with no session
 * (never mounted since reload, or pruned past the five-live MRU cap) is absent
 * from this set and keeps the spinner. Closing that residual needs a host
 * binding that outlives the session - a persisted `hostId` on the epic tab
 * record, the way `EpicNodeRecord.hostId` already binds chat/terminal tiles -
 * plus per-request clients in `useHostQueries`, which takes exactly one. That
 * is a deliberate design change against the rule in `stores/tabs/types.ts`
 * that persisting a host on the tab record creates a second authority, and it
 * is tracked separately rather than smuggled in here.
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
 * Which of `epicIds` a live session reports as local-homed, paired with the
 * host whose durable registry holds it.
 *
 * {@link useLocalHomedOpenEpicIds} answers the same population as a bare set,
 * which is all a render gate needs. This one exists because a PIN READING has
 * to be fetched, and only the owning host can serve it: the pin for a
 * local-homed epic lives in that host's `local_epic.pinnedByUserId`, not in the
 * cloud, so "which epics" is not enough - the caller needs "and from where".
 *
 * Returned as a Map rather than two parallel reads so the id and its host
 * cannot be assembled from different snapshots. A session that re-points to
 * another host moves both halves in one emission.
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
 * What a live session can say RIGHT NOW about where one epic is durable.
 *
 * {@link useLocalHomedOpenEpicIds} answers a boolean because its consumers -
 * a menu item, a row control - only ever render, and a control that renders
 * unavailable while the answer is in flight is correct. A consumer that must
 * DECIDE ONCE cannot use that shape: `false` there conflates "the host said
 * this epic is cloud-homed" with "nobody has said anything yet", and deciding
 * on the second is deciding on silence.
 *
 * - `local` - the host stated a local home (`local` or `promoting`, matching
 *   {@link useLocalHomedOpenEpicIds} exactly; two answers to "is this epic
 *   local-homed" that can disagree is the defect shape, not the fix).
 * - `no-local-claim` - no local-home claim is coming. Either the host stated
 *   something that is not one (`cloud`, `paused`, `offline`), or it stated
 *   `unknown`, which is the `@1.6` member for "I cannot say" and is an ANSWER
 *   rather than silence, or the stream has failed terminally and will state
 *   nothing at all. Deliberately not called `not-local`: three of those five
 *   arms are not claims about the home, and a member that asserted one would
 *   be the same silence-read-as-fact this whole minor exists to break.
 * - `unstated` - there is no session, or there is one and it has said nothing
 *   yet. An answer may still arrive, so a caller that can wait should.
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
  // Checked only AFTER the status, so a session that stated a local home and
  // then lost its stream keeps that statement. `retainedDurabilityStatus`
  // already survives a reconnect for exactly that reason, and where an epic is
  // durable is a property of the epic, not of the connection.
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
  // `.at(0)` and NOT `const [epicId] = canonicalEpicIds`. Without
  // `noUncheckedIndexedAccess` a destructured element is typed `string`, so the
  // guard below reads as dead to the type checker - which is what
  // `no-unnecessary-condition` reported - while being part of this projector's
  // actual contract: `useEpicReadLiveSessionSnapshot` passes `[]` whenever the
  // id signature is empty, which covers an empty input array and a single
  // empty-string id. `.at` returns `string | undefined`, so the type agrees with
  // what the caller can hand over; the alternative the rule invites - deleting
  // the guard - would index an empty array and call the registry with
  // `undefined`.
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
  // `\u0000none` as the ESCAPE, not a raw NUL byte. A literal NUL in source
  // makes ripgrep treat the whole file as binary and skip it on a directory
  // walk - so every later sweep of gui-app would silently miss this file,
  // which is how a one-character slip becomes an invisible hole in every
  // class sweep. The sentinel itself is deliberate: a host id can be any
  // opaque string including "none", and `\u0000` cannot occur in one, so this
  // distinguishes "no session host" from a host named `none`. Same convention
  // as the epic-id signature separator above.
  return { signature: hostId ?? "\u0000none", snapshot: hostId };
}

/**
 * The host the epic's live session is served from, live, or `null` when no
 * session is open for it.
 *
 * The companion to {@link useEpicLocalHomeReading}, and it exists because the
 * two must be read TOGETHER. A caller acting on "this epic is local-homed"
 * learned that from one machine's session, and the write it then makes has to
 * go to THAT machine: the host's local-home exemption is served out of its own
 * store, so the same write dispatched on the window's effective host reaches a
 * process that does not have the epic. The home reading and the host that
 * stated it are one fact, so they are read through one mechanism.
 *
 * Rebinds on registry emissions exactly as the reading does, so a session that
 * is acquired, re-pointed to another host, or pruned moves this answer.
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
