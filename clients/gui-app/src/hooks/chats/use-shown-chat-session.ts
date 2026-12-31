import { useChatComputerMove } from "@/hooks/epic/use-task-computer-move";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useKeptAutoGate } from "@/hooks/chats/use-settle-kept-picks";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import {
  getChatSessionRegistry,
  subscribeChatSessionRegistry,
  useOwnerStreamVerdict,
  type AcquiredChatSessionBinding,
} from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  effectiveChatAccessVerdict,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";

/** How long the last screen stays for a session that brings nothing. */
const NEXT_SESSION_WAIT_MS = 10_000;
/** How long one word being composed holds a tile's session. */
const COMPOSED_WORD_WAIT_MS = 30_000;

interface TileChat {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

/** The session a tile asks for now, and the peer it asks. */
interface NextChatSession {
  readonly binding: AcquiredChatSessionBinding | null;
  /** Also while there is no session with it. */
  readonly servingHostId: string;
}

interface ShownChatSessionInput {
  readonly chat: TileChat;
  readonly next: NextChatSession;
  readonly keepOwner: boolean;
  readonly deferRelay: boolean;
  /** A word is being composed in the message box. */
  readonly composing: boolean;
  /** Whether the chat's own host is a sandbox. */
  readonly onSandbox: boolean;
  /** Whether that host still is on its way to this chat. */
  readonly hostArrives: boolean;
}

interface OpenedChatSession {
  /** Its store, unless a kept Auto still keeps it closed. */
  readonly handle: ChatSessionStoreHandle | null;
  readonly snapshotLoaded: boolean;
  /** Auto is not in force in time: the chat is shown on its own mode. */
  readonly keptAutoLate: boolean;
}

interface ShownChatSession extends OpenedChatSession {
  readonly computerMoving: boolean;
  readonly returnTimedOut: boolean;
  readonly binding: AcquiredChatSessionBinding | null;
}

interface NextSessionState {
  readonly ready: boolean;
  /** Nothing more comes of it: what it says is shown at once. */
  readonly refused: boolean;
  readonly autoSettles: boolean;
  readonly opened: OpenedChatSession;
}

/**
 * The session a chat's tile shows. When the peer that serves the chat changes,
 * the tile keeps what it shows until the next session is ready, so that its
 * message box lives through the change.
 *
 * It keeps a lease of its own on the shown session for that. The wait is only
 * between two peers of one chat for one account and one identity of its host,
 * and ends at once when the shown session is taken away, so no peer's access
 * is shown as another's.
 */
export function useShownChatSession(
  input: ShownChatSessionInput,
): ShownChatSession {
  const { chat, next } = input;
  const { epicId, hostId } = chat;
  const state = useNextSessionState(chat, next, input.onSandbox);
  const [shown, setShown] = useState(next.binding);
  const returning = useChatComputerMove(hostId, next.binding?.handle ?? null);
  const computerMoving = returning !== null;
  const returnTimedOut = returning?.silent === true;
  const current = useHoldsShown(input, state, shown, computerMoving)
    ? shown
    : next.binding;
  if (current !== shown) setShown(current);
  useEffect(() => {
    if (current === null) return;
    return leaseShownSession({ epicId, hostId }, current);
  }, [epicId, hostId, current]);
  if (current === null || current === next.binding)
    return {
      computerMoving,
      returnTimedOut,
      binding: current,
      ...state.opened,
    };
  return {
    computerMoving,
    returnTimedOut,
    binding: current,
    handle: current.handle,
    snapshotLoaded: true,
    keptAutoLate: false,
  };
}

/** Whether the tile stays on `shown` instead of the session it asks for. */
function useHoldsShown(
  input: ShownChatSessionInput,
  state: NextSessionState,
  shown: AcquiredChatSessionBinding | null,
  moving: boolean,
): boolean {
  const { chat, next } = input;
  const stands = useSessionStands(
    chat,
    shown,
    input.keepOwner,
    input.deferRelay,
  );
  // A session lost with no other peer to ask: only a sandbox has a copy
  // elsewhere that comes for sure.
  const comesElsewhere =
    next.servingHostId !== shown?.servingHostId || input.onSandbox;
  const may =
    stands &&
    shown?.handle !== next.binding?.handle &&
    !state.refused &&
    comesElsewhere;
  const towardsHost = returnsFromPool(shown, next);
  const late = useElapsed(may && !towardsHost, NEXT_SESSION_WAIT_MS);
  const awaitingCopy = useAwaitingCopy(input, shown);

  // Keep the already readable lease through the restart, even when the
  // directory drops it. The ordinary identity and access checks still apply.
  if (holdsOwner(input, stands, moving, state.refused)) return true;
  const comes = towardsHost
    ? input.hostArrives || state.autoSettles
    : awaitingCopy || !late;
  return may && (input.composing || (!state.ready && comes));
}

function useAwaitingCopy(
  input: ShownChatSessionInput,
  shown: AcquiredChatSessionBinding | null,
) {
  // The loaded owner's editor may still be in use while the copy is
  // loading. This lease keeps the transcript mounted, not a send grant.
  const writer = useSessionFact(
    shown?.handle ?? null,
    (handle) => handle.store.getState().subscriberMayAct === true,
  );
  return (
    writer &&
    !input.onSandbox &&
    input.next.servingHostId === POOL_HOST_ID &&
    shown?.servingHostId === input.chat.hostId
  );
}

function holdsOwner(
  input: ShownChatSessionInput,
  stands: boolean,
  moving: boolean,
  refused: boolean,
) {
  return (
    stands &&
    ((moving && !refused) || (input.keepOwner && input.next.binding === null))
  );
}

function returnsFromPool(
  shown: AcquiredChatSessionBinding | null,
  next: NextChatSession,
) {
  return (
    shown?.servingHostId === POOL_HOST_ID && next.servingHostId !== POOL_HOST_ID
  );
}

/** A word being composed holds a tile's session, but not for good. */
export function useComposedWordHolds(composing: boolean): boolean {
  const tooLong = useElapsed(composing, COMPOSED_WORD_WAIT_MS);
  return composing && !tooLong;
}

/** Whether the session asked for may be shown, or never will be. */
function useNextSessionState(
  chat: TileChat,
  next: NextChatSession,
  onSandbox: boolean,
): NextSessionState {
  const viewer = useAuthStore((state) => state.profile?.userId ?? null);
  const handle = next.binding?.handle ?? null;
  const loaded = useSessionFact(handle, (session) => {
    return session.store.getState().snapshotLoaded;
  });
  const {
    handle: open,
    snapshotLoaded,
    late,
  } = useKeptAutoGate({
    chat,
    handle,
    snapshotLoaded: loaded,
    refused: useSessionFact(
      handle,
      (session) => session.store.getState().fatalClose !== null,
    ),
  });
  const verdict = useOwnerStreamVerdict(handle, viewer, undefined);
  const answered = useSessionFact(handle, accessAnswered);
  const otherChat = useSessionFact(
    handle,
    (session) => session.store.getState().poolChatIdentityMismatch,
  );
  const writersRead = useWritersRead(
    onSandbox && next.servingHostId === POOL_HOST_ID,
  );
  return {
    ready: verdict === "snapshot" && snapshotLoaded && answered && writersRead,
    refused: otherChat || (verdict !== "snapshot" && verdict !== "unproven"),
    autoSettles: loaded && !snapshotLoaded,
    opened: { handle: open, snapshotLoaded, keptAutoLate: late },
  };
}

/** Whether the session has said who may write in the chat. */
function accessAnswered(handle: ChatSessionStoreHandle): boolean {
  const verdict = effectiveChatAccessVerdict(handle.store.getState());
  if (verdict.kind === "unavailable")
    return (
      verdict.reason !== "task-role-unconfirmed" &&
      verdict.reason !== "host-plane-unknown"
    );
  return verdict.kind !== "pending";
}

/**
 * Whether no read is under way of the person's teams, which say who may write
 * over the cloud's copy (`useChatOwnerAdmits`).
 */
function useWritersRead(enabled: boolean): boolean {
  const { fetchStatus } = useEnvironmentListQuery(enabled);
  // Switched off, a query still reports a fetch that another reader started.
  return !enabled || fetchStatus !== "fetching";
}

function leaseShownSession(
  chat: { readonly epicId: string; readonly hostId: string },
  shown: AcquiredChatSessionBinding,
): (() => void) | undefined {
  const { epicId, hostId } = chat;
  const { address, handle, scopeKey } = shown;
  const registry = getChatSessionRegistry();
  if (
    registry.peek(epicId, address, hostId) !== handle ||
    registry.peekScopeKey(epicId, address, hostId) !== scopeKey
  )
    return undefined;
  registry.acquire(
    {
      epicId,
      hostId,
      scopeKey,
      ...(typeof address === "string" ? { chatId: address } : address),
    },
    () => handle,
  );
  return () => registry.releaseHandle(epicId, address, hostId, handle);
}

/** Whether a session still is what its tile may show: its own, with content. */
function useSessionStands(
  chat: TileChat,
  shown: AcquiredChatSessionBinding | null,
  keepOwner: boolean,
  deferRelay: boolean,
): boolean {
  const { epicId, hostId } = chat;
  const viewer = useAuthStore((state) => state.profile?.userId ?? null);
  const newIdentity = useHostChangedIdentity(deferRelay ? null : hostId);
  const registered = useSyncExternalStore(
    subscribeChatSessionRegistry,
    () =>
      shown !== null &&
      getChatSessionRegistry().peek(epicId, shown.address, hostId) ===
        shown.handle,
  );
  const handle = shown?.handle ?? null;
  const readable = useSessionFact(handle, hasReadableContent);
  // The caller checks whether this owner's transient close can be retried.
  return (
    registered &&
    (readable || keepOwner) &&
    handle?.userId === viewer &&
    !newIdentity
  );
}

function hasReadableContent(handle: ChatSessionStoreHandle): boolean {
  const state = handle.store.getState();
  if (!state.snapshotLoaded || state.fatalClose !== null) return false;
  const verdict = effectiveChatAccessVerdict(state);
  return verdict.kind !== "refused" || verdict.code !== "task-denied";
}

/** A fact read live from a session, `false` without one. */
function useSessionFact(
  handle: ChatSessionStoreHandle | null,
  read: (handle: ChatSessionStoreHandle) => boolean,
): boolean {
  return useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        handle?.store.subscribe(listener) ?? (() => undefined),
      [handle],
    ),
    () => handle !== null && read(handle),
  );
}

/** Whether the chat's host came back under another identity in this render. */
function useHostChangedIdentity(hostId: string | null): boolean {
  const entry = useHostDirectoryEntry(hostId);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const identity = remoteAwareOwnerIdentityKey(entry, userId);
  const [known, setKnown] = useState(identity);
  if (identity === null || identity === known) return false;
  setKnown(identity);
  return known !== null;
}

/** Whether `active` has been true for `ms` without a break. */
function useElapsed(active: boolean, ms: number): boolean {
  const [over, setOver] = useState(false);
  if (!active && over) setOver(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setOver(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return active && over;
}
