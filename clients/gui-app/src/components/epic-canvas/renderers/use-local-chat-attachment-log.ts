import { useEffect, useEffectEvent, useRef } from "react";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatPeerState } from "@/lib/chats/chat-peer-state";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { readChatLease } from "@/lib/host/renderer-selection-kernel";
import { appLogger } from "@/lib/logger";
import { readChatOwnerEntry } from "@/lib/registries/chat-session-registry";
import type {
  ChatSessionStoreHandle,
  PrimaryChatSend,
} from "@/stores/chats/chat-session-store";

interface Attachment {
  endpoint: boolean;
  baseline: boolean | "unknown";
  shown: string | undefined;
  routed: ChatPeerState;
  enabled: boolean;
  sessionAllowed: boolean;
  scope: boolean;
  ownerProbeReady: boolean;
  ownerState: ChatPeerState;
  deferRelay: boolean;
}

function reader(shown: string | undefined, owner: string) {
  if (shown === POOL_HOST_ID) return "pool";
  return shown === owner ? "owner" : "unknown";
}

export function localAttachmentMode(
  hostId: string,
  disabled: boolean,
  baseline: boolean | "unknown",
  endpoint: boolean,
) {
  if (
    disabled ||
    getHostBindingSnapshot()?.directory.getLocalHostId() !== hostId
  )
    return "inactive";
  if (baseline !== true) return "waiting";
  return endpoint ? "attached" : "inactive";
}

function lastWrite(send: PrimaryChatSend | undefined, now: number) {
  const writtenAt = send?.writtenAt ?? null;
  return {
    sendAgoMs: writtenAt === null ? "unknown" : Math.max(0, now - writtenAt),
    lane: send?.lane ?? "unknown",
  };
}

function ownerFields(
  key: ChatServingKey,
  prior: PrimaryChatSend | null,
  now: number,
) {
  const entry = readChatOwnerEntry(key);
  const send = entry?.session.primarySend;
  const previous = prior === send ? null : prior;

  return {
    present: !!entry,
    status: entry?.session.store.getState().connectionStatus ?? "unknown",
    demand: entry?.demand ?? "unknown",
    generation: entry?.session.sessionGeneration ?? "unknown",
    ...lastWrite(send, now),
    priorGeneration: previous?.generation ?? "unknown",
    disposal: previous?.disposal ?? "unknown",
  };
}

// Keep just the scalar record when the owner reader gives way to a copy.
// The warm session itself must remain evictable.
export function useLocalChatAttachmentLog(
  key: ChatServingKey,
  owner: string | undefined,
  handle: ChatSessionStoreHandle | null,
  input: Attachment | "attached" | "inactive",
) {
  const { hostId, chatId, epicId } = key;
  const bound = handle?.primarySend;
  const eligible = input !== "inactive";
  const armed = typeof input === "object";
  const endpoint = armed && input.endpoint;
  const seen = useRef(false);
  const token = useRef<string | null>(null);
  const prior = useRef<PrimaryChatSend | null>(null);
  const pending = useRef<number | null>(null);
  useEffect(() => {
    seen.current = false;
    prior.current = null;
    pending.current = null;
  }, [hostId, chatId, epicId, owner]);
  useEffect(() => {
    if (!eligible || !bound) return;
    return () => {
      prior.current = bound;
    };
  }, [bound, eligible]);

  const sample = useEffectEvent(
    (
      start: number,
      scheduled: ChatServingKey,
      scheduledOwner: string | undefined,
      hadEndpoint: boolean,
    ) => {
      // A timer can become due between a commit and passive effect cleanup.
      if (
        scheduled.hostId !== hostId ||
        scheduled.epicId !== epicId ||
        scheduled.chatId !== chatId ||
        scheduledOwner !== owner ||
        hadEndpoint !== endpoint
      )
        return;
      const directory = getHostBindingSnapshot()?.directory;
      if (!armed || !directory || directory.getLocalHostId() !== hostId) return;
      const now = Date.now();
      token.current ??= crypto.randomUUID().slice(0, 8);
      if (endpoint) pending.current = start;
      appLogger.info("[stream] local chat not attached", {
        tile: token.current,
        elapsedMs: now - start,
        baseline: input.baseline,
        baselineSeenThisMount: seen.current,
        reader: reader(input.shown, hostId),
        routed: input.routed,
        enabled: input.enabled,
        sessionAllowed: input.sessionAllowed,
        scope: input.scope,
        ownerProbeReady: input.ownerProbeReady,
        ownerState: input.ownerState,
        deferRelay: input.deferRelay,
        ...readChatLease(hostId),
        ...directory.localChatFacts(hostId),
        ...ownerFields(key, prior.current, now),
      });
    },
  );

  const attached = useEffectEvent((start: number) => {
    if (input !== "attached") return;
    appLogger.info("[stream] local chat attached", {
      tile: token.current,
      elapsedMs: Date.now() - start,
      baselineSeenThisMount: true,
      lane: bound?.lane ?? "unknown",
    });
  });
  useEffect(() => {
    if (!armed) {
      if (eligible) seen.current = true;
      if (pending.current !== null) attached(pending.current);
      pending.current = null;
      return;
    }
    // A missing endpoint can report waits but cannot establish a success
    // for either the retired endpoint or the one that replaces it.
    pending.current = null;
    // The tile can already be reading the pool when this effect mounts.
    // Preserve the warm owner's scalar record even if it leaves before the
    // first timer. No session or store is retained by this reference.
    const start = Date.now();
    const scheduled = { hostId, chatId, epicId };
    prior.current =
      readChatOwnerEntry(scheduled)?.session.primarySend ?? prior.current;
    const timers = [5000, 20000, 60000].map((ms) =>
      window.setTimeout(() => sample(start, scheduled, owner, endpoint), ms),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [armed, eligible, endpoint, hostId, chatId, epicId, owner]);
}
