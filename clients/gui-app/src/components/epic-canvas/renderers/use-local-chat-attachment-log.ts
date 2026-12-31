import { useEffect, useEffectEvent, useRef } from "react";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import type { ChatPeerState } from "@/lib/chats/chat-peer-state";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { readChatLease } from "@/lib/host/renderer-selection-kernel";
import { appLogger } from "@/lib/logger";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  ownerStreamVerdict,
  readChatOwnerEntry,
} from "@/lib/registries/chat-session-registry";
import type {
  ChatSessionStoreHandle,
  PrimaryChatSend,
} from "@/stores/chats/chat-session-store";

interface Attachment {
  tileVerdict: string;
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

type Stop =
  | "signed-out"
  | "parked"
  | "refused"
  | "dropped"
  | "owner-changed"
  | "baseline";

interface TileHost {
  servingKey: ChatServingKey;
  viewer: string | null;
  row: Pick<HostDirectoryEntry, "kind" | "websocketUrl"> | null;
}

export function localAttachmentMode(
  { servingKey: { hostId }, viewer }: TileHost,
  parked: boolean,
  refused: boolean,
  dropped: boolean,
): Stop | "eligible" {
  if (!viewer) return "signed-out";
  if (parked) return "parked";
  if (dropped) return "dropped";
  if (refused) return "refused";
  if (getHostBindingSnapshot()?.directory.getLocalHostId() !== hostId)
    return "owner-changed";
  return "eligible";
}

interface Wait extends ChatServingKey {
  owner: string | undefined;
  viewer: string | null;
  endpoint: string | null;
  instance: number | null;
  start: number;
  token: string | null;
}

function observe(action: () => void) {
  try {
    action();
  } catch {
    // A diagnostic read or write must not affect the tile's lifecycle.
  }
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
  handle: ChatSessionStoreHandle | null,
  prior: PrimaryChatSend | null,
  now: number,
) {
  const entry = readChatOwnerEntry(key);
  const session = entry?.session;
  const state = session?.store.getState();
  const send = session?.primarySend;
  const previous = prior === send ? null : prior;

  return {
    present: !!entry,
    registryBaseline:
      state && session === handle
        ? ownerStreamVerdict(state, undefined) === "snapshot"
        : "unknown",
    status: state?.connectionStatus ?? "unknown",
    demand: entry?.demand ?? "unknown",
    generation: session?.sessionGeneration ?? "unknown",
    ...lastWrite(send, now),
    priorGeneration: previous ? previous.generation : "unknown",
    disposal: previous ? previous.disposal : "unknown",
  };
}

// Keep just the scalar record when the owner reader gives way to a copy.
// The warm session itself must remain evictable.
export function useLocalChatAttachmentLog(
  { servingKey: key, viewer, row }: TileHost,
  owner: string | undefined,
  handle: ChatSessionStoreHandle | null,
  input: Attachment | Stop,
) {
  const { hostId, chatId, epicId } = key;
  const bound = handle?.primarySend;
  const armed = typeof input === "object";
  const baseline = input === "baseline";
  const endpoint = row?.kind === "local" ? row.websocketUrl : null;
  const instance =
    endpoint && (armed || baseline)
      ? (getHostBindingSnapshot()?.directory.localEndpointPid ?? null)
      : null;
  const seen = useRef(false);
  const prior = useRef<PrimaryChatSend | null>(null);
  useEffect(() => {
    seen.current = false;
    prior.current = null;
  }, [hostId, chatId, epicId, owner, viewer]);
  useEffect(() => {
    if (baseline) seen.current = true;
  }, [baseline, hostId, chatId, epicId, owner, viewer]);
  useEffect(() => {
    if (!bound) return;
    return () => {
      prior.current = bound;
    };
  }, [bound]);

  // Endpoint and account identity are private comparisons only. A baseline
  // on a replacement endpoint never describes the preceding wait.
  function reason(wait: Wait) {
    const currentViewer = signedInUserId(useAuthStore.getState());
    if (!currentViewer || !viewer) return "signed-out";
    if (
      wait.hostId !== hostId ||
      wait.epicId !== epicId ||
      wait.chatId !== chatId ||
      wait.owner !== owner ||
      wait.viewer !== currentViewer ||
      wait.viewer !== viewer
    )
      return "owner-changed";
    if (!armed && !baseline) return input;
    if (wait.endpoint !== endpoint || wait.instance !== instance)
      return endpoint ? "endpoint-changed" : "endpoint-lost";
    return baseline ? "baseline" : null;
  }

  const sample = useEffectEvent((wait: Wait) => {
    const directory = getHostBindingSnapshot()?.directory;
    if (!armed || reason(wait) || directory?.getLocalHostId() !== hostId)
      return;
    const now = Date.now();
    const tile = wait.token ?? crypto.randomUUID().slice(0, 8);
    appLogger.info("[stream] local chat not attached", {
      tile,
      elapsedMs: now - wait.start,
      baselineSeenThisMount: seen.current,
      reader: reader(input.shown, hostId),
      tileVerdict: input.tileVerdict,
      routed: input.routed,
      enabled: input.enabled,
      sessionAllowed: input.sessionAllowed,
      scope: input.scope,
      ownerProbeReady: input.ownerProbeReady,
      ownerState: input.ownerState,
      deferRelay: input.deferRelay,
      ...readChatLease(hostId),
      ...directory.localChatFacts(hostId),
      ...ownerFields(key, handle, prior.current, now),
    });
    wait.token = tile;
  });
  const finish = useEffectEvent((wait: Wait) => {
    if (!wait.token) return;
    const ended = reason(wait) ?? "unmounted";
    const now = Date.now();
    const session =
      ended === "signed-out" || ended === "owner-changed"
        ? undefined
        : readChatOwnerEntry(wait)?.session;
    appLogger.info("[stream] local chat wait ended", {
      tile: wait.token,
      reason: ended,
      elapsedMs: now - wait.start,
      generation: session?.sessionGeneration ?? "unknown",
      ...lastWrite(session?.primarySend, now),
    });
  });
  useEffect(() => {
    if (!armed) return;
    const wait: Wait = {
      hostId,
      chatId,
      epicId,
      owner,
      viewer,
      endpoint,
      instance,
      start: Date.now(),
      token: null,
    };
    observe(() => {
      prior.current =
        readChatOwnerEntry(wait)?.session.primarySend ?? prior.current;
    });
    const timers = [5000, 20000, 60000].map((ms) =>
      window.setTimeout(() => observe(() => sample(wait)), ms),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      observe(() => finish(wait));
    };
  }, [armed, endpoint, instance, hostId, chatId, epicId, owner, viewer]);
}
