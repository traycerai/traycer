import {
  createContext,
  use,
  useCallback,
  useEffect,
  useSyncExternalStore,
} from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  chatServingHostId,
  isMachineHostDirectoryEntry,
  isTeamSandboxHostDirectoryEntry,
  readProcessHostRpcTierPlan,
  type ChatServingKey,
  type ChatServingVerdict,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import { useEnvironmentArmChats } from "@/hooks/environment/use-environment-arms";
import {
  isChatContinuingOnItsHost,
  subscribeChatsContinuingOnItsHost,
  useChatContinuingOnItsHost,
} from "@/lib/chats/chat-continuing-on-host";
import {
  isChatLiveMoveActiveForHost,
  subscribeChatLiveMoves,
  useChatLiveMoveActiveForHost,
} from "@/lib/chats/chat-live-move-state";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import type { RetainingChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

/**
 * The per-chat readiness witness the live-versus-at-rest switch consumes.
 * `null` in a build with no pool: every chat is then served by its own host,
 * as before.
 */
export const ChatServingWitnessContext =
  createContext<RetainingChatServingWitness | null>(null);

/**
 * Why the witness is asked about a chat. Every other chat is served by its own
 * host and opens no witness stream.
 *
 * - `team-sandbox` - a team sandbox's chat: at rest while the sandbox is not
 *   awake. The open waits for the server's first state.
 * - `evicted` - a machine's chat (`isMachineHostDirectoryEntry`) that the
 *   machine serving the epic's list says it dropped the records of
 *   (`evicted`, `epic.listChatRecords@1.4`). The open waits for the first
 *   state too: the machine cannot serve the chat.
 * - `cross-host` - a machine's chat in an epic another host serves, whose list
 *   cannot say whether the chat's own machine dropped it. The open does NOT
 *   wait: the chat stays on its machine until the witness says it is at rest,
 *   because a chat the pool has no row for yet (one not published) never gets
 *   a first state.
 *
 * A personal sandbox's chat is never asked about, so it stays on its sandbox.
 *
 * A machine's chat its host has brought back stays on the machine while the
 * witness still reads it at rest (`holdChatOnItsHost`): the host's answer is
 * the release, and the server's fact is cleared on its own later.
 */
type ChatServingWitnessArm = "team-sandbox" | "evicted" | "cross-host";

/**
 * Whether the open epic's list says its serving host dropped `chat`'s
 * records. Reads that epic's store only when the chat is in it, since the
 * list speaks about no other chat.
 */
function useListedEvicted(
  listedStore: OpenEpicStoreHandle["store"] | null,
  chatId: string,
): boolean {
  const subscribe = useCallback(
    (onChange: () => void): (() => void) =>
      listedStore === null ? () => undefined : listedStore.subscribe(onChange),
    [listedStore],
  );
  const read = (): boolean =>
    listedStore?.getState().evictedChatIds.has(chatId) ?? false;
  return useSyncExternalStore(subscribe, read, read);
}

function useChatServingWitnessArm(
  chat: ChatServingKey,
): ChatServingWitnessArm | null {
  const chatHost = useHostDirectoryEntry(chat.hostId);
  // The epic's list is the open epic's, served by its session's host: it
  // speaks about this chat only when the chat is in that epic.
  const openEpic = useMaybeOpenEpicHandle();
  const listedStore =
    openEpic !== null && openEpic.epicId === chat.epicId
      ? openEpic.store
      : null;
  const listHostId = useEpicSessionHostId();
  const listedEvicted = useListedEvicted(listedStore, chat.chatId);
  return chatServingWitnessArmOf({
    chat,
    chatHost,
    listedInEpic: listedStore !== null,
    listHostId,
    listedEvicted,
  });
}

function chatServingWitnessArmOf(input: {
  readonly chat: ChatServingKey;
  readonly chatHost: HostDirectoryEntry | null;
  /** Whether the open epic is the chat's own, so its list speaks about it. */
  readonly listedInEpic: boolean;
  readonly listHostId: string | null;
  readonly listedEvicted: boolean;
}): ChatServingWitnessArm | null {
  const { chat, chatHost, listHostId } = input;
  if (chatHost === null) return null;
  if (isTeamSandboxHostDirectoryEntry(chatHost)) return "team-sandbox";
  if (
    !input.listedInEpic ||
    listHostId === null ||
    !isMachineHostDirectoryEntry(chatHost)
  )
    return null;
  if (chat.hostId !== listHostId) return "cross-host";
  return input.listedEvicted ? "evicted" : null;
}

/**
 * A retain a click took on a chat's serving state, parked for the one tile
 * instance the click placed until that tile has taken its own retain
 * ({@link useTakeServingHandoff}). Keyed by the instance, so no other reader
 * of the chat (a focus request, a tile in another group) takes it.
 */
const servingHandoffs = new Map<string, () => void>();

/**
 * Parks `release` for the tile `instanceId`. The returned function releases
 * it at once instead (the tile left before taking it); it does nothing once
 * the tile took it.
 */
export function parkServingRetainForTile(
  instanceId: string,
  release: () => void,
): () => void {
  servingHandoffs.set(instanceId, release);
  return () => {
    if (servingHandoffs.get(instanceId) !== release) return;
    servingHandoffs.delete(instanceId);
    release();
  };
}

/**
 * Takes the retain parked for this tile instance, if any. Called by the tile
 * after its own serving read, whose retain is then what keeps the state.
 */
export function useTakeServingHandoff(instanceId: string): void {
  useEffect(() => {
    const release = servingHandoffs.get(instanceId);
    if (release === undefined) return;
    servingHandoffs.delete(instanceId);
    release();
  }, [instanceId]);
}

interface ApplicableWitness {
  readonly witness: RetainingChatServingWitness;
  readonly arm: ChatServingWitnessArm;
}

/**
 * The witness, when it applies to `chat` (see {@link ChatServingWitnessArm}).
 * Keeps the chat's state subscribed while the caller is mounted.
 */
function useApplicableWitness(chat: ChatServingKey): ApplicableWitness | null {
  const witness = use(ChatServingWitnessContext);
  const arm = useChatServingWitnessArm(chat);
  const applicable =
    witness !== null && readProcessHostRpcTierPlan().pool !== null
      ? witness
      : null;
  const watched = applicable !== null && arm !== null ? applicable : null;
  const { hostId, epicId, chatId } = chat;
  useEffect(
    () => watched?.retain({ hostId, epicId, chatId }),
    [watched, hostId, epicId, chatId],
  );
  // A team host's chat is environment-owned, so its publication is the row
  // appearing in the environment arm. Until then the pool ends the witness's
  // stream `CHAT_NOT_VISIBLE`; the row's arrival reopens it, leaving a
  // healthy stream and every holder alone. A machine's chat needs neither:
  // an evicted one is published, and a cross-host one waits for no answer.
  const reopenOn = arm === "team-sandbox" ? watched : null;
  const published = useEnvironmentArmChats(
    reopenOn === null ? "" : epicId,
  ).some((row) => row.identity.chatId === chatId);
  useEffect(() => {
    if (published) reopenOn?.reopen({ hostId, epicId, chatId });
  }, [reopenOn, hostId, epicId, chatId, published]);
  return watched === null || arm === null ? null : { witness: watched, arm };
}

interface ChatServingReading {
  /** Why the witness is asked about the chat; `null` when it is not. */
  readonly arm: ChatServingWitnessArm | null;
  readonly serving: ChatServing | null;
}

export function useChatServingReading(
  chat: ChatServingKey,
): ChatServingReading {
  const applicable = useApplicableWitness(chat);
  const witness = applicable?.witness ?? null;
  const subscribe = useCallback(
    (listener: () => void): (() => void) =>
      witness === null ? () => undefined : witness.subscribe(listener),
    [witness],
  );
  const serving = useSyncExternalStore(subscribe, () =>
    witness === null ? null : witness.servingFor(chat),
  );
  return { arm: applicable?.arm ?? null, serving };
}

/** The server's published state for `chat`, re-read on every change. */
export function useChatServing(chat: ChatServingKey): ChatServing | null {
  return useChatServingReading(chat).serving;
}

function isMachineArm(arm: ChatServingWitnessArm | null): boolean {
  return arm === "evicted" || arm === "cross-host";
}

/**
 * Whether `serving` is the short hydration window of a live move onto an
 * awake, reachable host (`catchingUp === "transfer"`). The destination host
 * already pauses `chat.subscribe` via `awaitPendingTransfer`, so keeping the
 * route on the destination avoids detouring through a read-only pool copy.
 * Sleeping sandboxes (`at-rest` or non-awake) and non-transfer catchups
 * (`indexing`, `final-publication`) are unaffected.
 */
function isActiveLiveTransferCatchUp(
  arm: ChatServingWitnessArm | null,
  serving: ChatServing | null,
  chatHost: HostDirectoryEntry | null,
): boolean {
  if (
    serving?.state !== "catching-up" ||
    serving.catchingUp !== "transfer" ||
    chatHost === null ||
    chatHost.transportDialability !== "dialable"
  ) {
    return false;
  }
  if (isMachineArm(arm)) return true;
  return (
    arm === "team-sandbox" &&
    isRemoteHostDirectoryEntry(chatHost) &&
    chatHost.sandbox?.state === "awake" &&
    !chatHost.sandbox.frozen
  );
}

/**
 * Whether the serving witness currently reports an active live-host transfer
 * catchup for `chat` (used to keep the composer locked cleanly even in windows
 * that did not initiate `chat.continueHere`).
 */
export function useChatLiveTransferCatchingUp(chat: ChatServingKey): boolean {
  const reading = useChatServingReading(chat);
  const chatHost = useHostDirectoryEntry(chat.hostId);
  return isActiveLiveTransferCatchUp(reading.arm, reading.serving, chatHost);
}

/**
 * Whether the peer {@link useChatServingHostId} names is decided: always for
 * a chat the witness is not asked about or only asked about across hosts, for
 * a machine's chat its host brought back, for an in-flight live move targeting
 * this host, and for a team sandbox's or an evicted chat once the server's
 * first state arrived.
 */
export function useChatServingSettled(chat: ChatServingKey): boolean {
  const reading = useChatServingReading(chat);
  const continuing = useChatContinuingOnItsHost(chat);
  const liveMoveActive = useChatLiveMoveActiveForHost(chat);
  return (
    reading.arm === null ||
    reading.arm === "cross-host" ||
    (continuing && isMachineArm(reading.arm)) ||
    liveMoveActive ||
    reading.serving !== null
  );
}

interface ChatServingDecision {
  readonly arm: ChatServingWitnessArm | null;
  /** The verdict routing follows; `null` when the witness is not asked. */
  readonly verdict: ChatServingVerdict | null;
  /** The witness's own verdict, before a brought-back chat's hold. */
  readonly witnessVerdict: ChatServingVerdict | null;
}

/**
 * The witness's verdict for `chat` as a value, re-read whenever the witness
 * reports a change. Callers decide on this value and never on the witness,
 * whose identity does not move with its verdicts. A cross-host chat with no
 * answer yet reads as not asked, so it stays on its machine; a machine's
 * chat its host brought back (`holdChatOnItsHost`) or an active live transfer
 * onto an awake target reads live.
 */
function useChatServingDecision(chat: ChatServingKey): ChatServingDecision {
  const applicable = useApplicableWitness(chat);
  const witness = applicable?.witness ?? null;
  const subscribe = useCallback(
    (listener: () => void): (() => void) =>
      witness === null ? () => undefined : witness.subscribe(listener),
    [witness],
  );
  const raw = useSyncExternalStore(subscribe, () =>
    witness === null ? null : witness.verdictFor(chat),
  );
  const serving = useSyncExternalStore(subscribe, () =>
    witness === null ? null : witness.servingFor(chat),
  );
  const chatHost = useHostDirectoryEntry(chat.hostId);
  const arm = applicable?.arm ?? null;
  const continuing = useChatContinuingOnItsHost(chat);
  const liveMoveActive = useChatLiveMoveActiveForHost(chat);
  const stayOnHost =
    (continuing && isMachineArm(arm)) ||
    liveMoveActive ||
    isActiveLiveTransferCatchUp(arm, serving, chatHost);
  const witnessVerdict = arm === "cross-host" && raw === "unknown" ? null : raw;
  return {
    arm,
    verdict: stayOnHost ? "live" : witnessVerdict,
    witnessVerdict,
  };
}

/** What decides a chat's witness arm, read as it stands when asked. */
export interface ChatServingFacts {
  readonly chatHost: HostDirectoryEntry | null;
  /** The open epic's store when it is the chat's own epic. */
  readonly listedStore: OpenEpicStoreHandle["store"] | null;
  /** The host serving the open epic's list. */
  readonly listHostId: string | null;
}

export type ChatServingForOpen =
  | { readonly kind: "served"; readonly hostId: string }
  /**
   * The pool ended the chat's stream before it sent a state (a chat it cannot
   * show yet): no state comes until the chat is published.
   */
  | { readonly kind: "unserved" }
  | { readonly kind: "aborted" };

function servingArmOf(
  chat: ChatServingKey,
  facts: ChatServingFacts,
): ChatServingWitnessArm | null {
  return chatServingWitnessArmOf({
    chat,
    chatHost: facts.chatHost,
    listedInEpic: facts.listedStore !== null,
    listHostId: facts.listHostId,
    listedEvicted:
      facts.listedStore?.getState().evictedChatIds.has(chat.chatId) ?? false,
  });
}

/**
 * The peer a tile opened now would serve `chat` from, read synchronously from
 * the witness and the facts as they stand, or null where the tile would
 * still wait for the server's first state. A caller that has awaited
 * anything reads this again in the continuation that acts on the peer.
 */
export function readChatServingNow(input: {
  readonly chat: ChatServingKey;
  readonly witness: RetainingChatServingWitness | null;
  readonly readFacts: () => ChatServingFacts;
}): ChatServingForOpen | null {
  const { chat, witness } = input;
  const plan = readProcessHostRpcTierPlan();
  if (witness === null || plan.pool === null) {
    return { kind: "served", hostId: chat.hostId };
  }
  const facts = input.readFacts();
  const arm = servingArmOf(chat, facts);
  if (arm === null) return { kind: "served", hostId: chat.hostId };
  const serving = witness.servingFor(chat);
  const stayOnHost =
    (isChatContinuingOnItsHost(chat) && isMachineArm(arm)) ||
    isChatLiveMoveActiveForHost(chat) ||
    isActiveLiveTransferCatchUp(arm, serving, facts.chatHost);
  if (arm !== "cross-host" && !stayOnHost && serving === null) {
    return witness.endedUnservedFor(chat) ? { kind: "unserved" } : null;
  }
  const raw = witness.verdictFor(chat);
  const witnessVerdict = arm === "cross-host" && raw === "unknown" ? null : raw;
  return {
    kind: "served",
    hostId: chatServingHostId(chat, stayOnHost ? "live" : witnessVerdict, plan),
  };
}

/**
 * The peer a tile opened now would serve `chat` from, read for a click's open
 * decision by the same rules as {@link useChatServingHostId}. Where the tile
 * would wait for the server's first state, so does this: the chat is
 * retained on the witness until that state arrives, the facts that decide
 * whether to wait change so that it no longer applies, the pool ends the
 * stream with no state, or `signal` aborts. The facts are read again on every
 * change, so a chat whose host stops being the reason to wait (an evicted
 * chat brought back, a session moved to another host) is answered from the
 * facts then.
 */
export async function readChatServingForOpen(input: {
  readonly chat: ChatServingKey;
  readonly witness: RetainingChatServingWitness | null;
  readonly readFacts: () => ChatServingFacts;
  /** Calls `listener` whenever any of the facts may have changed. */
  readonly subscribeFacts: (listener: () => void) => () => void;
  readonly signal: AbortSignal;
  /**
   * The chat stays retained on the witness until this aborts, so a caller
   * that acts later (after a further wait) reads the serving state as it is
   * then, not a state the witness stopped keeping.
   */
  readonly retainUntil: AbortSignal;
}): Promise<ChatServingForOpen> {
  const { chat, witness, signal } = input;
  if (signal.aborted) return { kind: "aborted" };
  if (witness === null || readProcessHostRpcTierPlan().pool === null) {
    return { kind: "served", hostId: chat.hostId };
  }
  const settledNow = (): ChatServingForOpen | null =>
    readChatServingNow({ chat, witness, readFacts: input.readFacts });
  if (servingArmOf(chat, input.readFacts()) === null) {
    return { kind: "served", hostId: chat.hostId };
  }
  const release = witness.retain(chat);
  const releaseWhenDone = (): void => {
    if (input.retainUntil.aborted) release();
    else input.retainUntil.addEventListener("abort", release, { once: true });
  };
  try {
    return await new Promise<ChatServingForOpen>((resolve) => {
      const unsubscribes: Array<() => void> = [];
      const check = (): void => {
        const answer: ChatServingForOpen | null = signal.aborted
          ? { kind: "aborted" }
          : settledNow();
        if (answer === null) return;
        for (const unsubscribe of unsubscribes) unsubscribe();
        signal.removeEventListener("abort", check);
        resolve(answer);
      };
      unsubscribes.push(
        witness.subscribe(check),
        subscribeChatsContinuingOnItsHost(check),
        subscribeChatLiveMoves(check),
        input.subscribeFacts(check),
      );
      signal.addEventListener("abort", check);
      check();
    });
  } finally {
    releaseWhenDone();
  }
}

/**
 * The host id a chat's transcript stream is opened on (`chatServingHostId`),
 * re-read whenever the witness reports a change.
 */
export function useChatServingHostId(chat: ChatServingKey): string {
  const { verdict } = useChatServingDecision(chat);
  return chatServingHostId(chat, verdict, readProcessHostRpcTierPlan());
}

/** Where a machine's chat is served, and where the witness alone would serve it. */
export interface ChatEvictionServing {
  /**
   * The pool serves this machine's chat. A chat evicted by a ready owner can
   * ask that owner to bring its records back through `useEvictedChatSend`.
   * A chat whose machine is away stays read-only.
   */
  readonly served: boolean;
  /**
   * The witness alone still reads the chat at rest. A hold that brought the
   * chat back is released once this is false: the witness has caught up, or
   * no longer speaks about the chat.
   */
  readonly held: boolean;
}

export function useChatEvictionServing(
  chat: ChatServingKey & { readonly activeServingHostId?: string },
): ChatEvictionServing {
  const { arm, verdict, witnessVerdict } = useChatServingDecision(chat);
  const plan = readProcessHostRpcTierPlan();
  const machine = isMachineArm(arm);
  const servingHostId =
    chat.activeServingHostId ?? chatServingHostId(chat, verdict, plan);
  return {
    served:
      (machine || chat.offlineOwner === true) && servingHostId === POOL_HOST_ID,
    held:
      machine &&
      chatServingHostId(
        { ...chat, offlineOwner: false },
        witnessVerdict,
        plan,
      ) === POOL_HOST_ID,
  };
}
