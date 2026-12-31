import { useEffect, useEffectEvent, useRef } from "react";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatPeerState } from "@/lib/chats/chat-peer-state";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  readAdmittedChatOpenMember,
  subscribeChatOpenExpectations,
} from "@/lib/chats/chat-open-expectations";
import {
  getHostBindingSnapshot,
  subscribeHostBindingSnapshot,
} from "@/lib/host/runtime";
import { readChatLease } from "@/lib/host/renderer-selection-kernel";
import { appLogger, tryLogInfo } from "@/lib/logger";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  ownerStreamVerdict,
  readChatOwnerEntry,
} from "@/lib/registries/chat-session-registry";
import type {
  ChatSessionStoreHandle,
  PrimaryChatSend,
} from "@/stores/chats/chat-session-store";

interface Placement {
  viewTabId: string;
  instanceId: string;
}
interface Attachment {
  placement?: Placement;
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

// A live owner or viewer change can precede the next committed tile.
const unknownView = {
  tileVerdict: "unknown",
  routed: "unknown",
  enabled: "unknown",
  sessionAllowed: "unknown",
  scope: "unknown",
  ownerProbeReady: "unknown",
  ownerState: "unknown",
  deferRelay: "unknown",
};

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

interface Identity extends ChatServingKey {
  owner: string | undefined;
  viewer: string | null;
  endpoint: string | null;
  instance: number | null;
  local: boolean;
  placed: boolean;
}
interface Wait extends Identity {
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

function sameTile(
  wait: Wait,
  key: ChatServingKey,
  owner: string | undefined,
  viewer: string | null,
) {
  return (
    wait.owner === owner &&
    wait.viewer === viewer &&
    wait.epicId === key.epicId &&
    wait.chatId === key.chatId &&
    wait.hostId === key.hostId
  );
}

// Keep just the scalar record when the owner reader gives way to a copy.
// The warm session itself must remain evictable.
export function useLocalChatAttachmentLog(
  { servingKey: key, viewer }: TileHost,
  owner: string | undefined,
  handle: ChatSessionStoreHandle | null,
  input: Attachment | Stop,
) {
  const { hostId, chatId, epicId } = key;
  const bound = handle?.primarySend;
  const armed = typeof input === "object";
  const baseline = input === "baseline";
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

  const inspect = useEffectEvent((placement: Placement | undefined) => ({
    identity: liveIdentity(key, owner, placement),
    mode: armed ? null : input,
  }));
  const sample = useEffectEvent((wait: Wait) => {
    const directory = getHostBindingSnapshot()?.directory;
    if (!armed || !directory) return;
    const now = Date.now();
    const sameReader = sameTile(wait, key, owner, viewer);
    const view = sameReader ? input : unknownView;
    const tile = wait.token ?? crypto.randomUUID().slice(0, 8);
    const emitted = tryLogInfo("[stream] local chat not attached", {
      tile,
      elapsedMs: now - wait.start,
      baselineSeenThisMount: sameReader && seen.current,
      reader: sameReader ? reader(input.shown, hostId) : "unknown",
      tileVerdict: view.tileVerdict,
      routed: view.routed,
      enabled: view.enabled,
      sessionAllowed: view.sessionAllowed,
      scope: view.scope,
      ownerProbeReady: view.ownerProbeReady,
      ownerState: view.ownerState,
      deferRelay: view.deferRelay,
      ...readChatLease(wait.hostId),
      ...directory.localChatFacts(wait.hostId),
      ...ownerFields(
        wait,
        sameReader ? handle : null,
        sameReader ? prior.current : null,
        now,
      ),
    });
    if (emitted) wait.token = tile;
  });
  const finish = useEffectEvent((wait: Wait, ended: string) => {
    if (!wait.token) return;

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
  const viewTabId = armed ? input.placement?.viewTabId : undefined;
  const instanceId = armed ? input.placement?.instanceId : undefined;
  useEffect(() => {
    if (!armed) return;
    const placement =
      viewTabId && instanceId ? { viewTabId, instanceId } : undefined;
    const read = () => inspect(placement);
    let stop: (() => void) | undefined;
    observe(() => {
      const initial = read().identity;
      if (!initial.local || !initial.viewer) return;
      prior.current =
        readChatOwnerEntry(initial)?.session.primarySend ?? prior.current;
      stop = watchWait(
        initial,
        read,
        (wait) => sample(wait),
        (wait, reason) => finish(wait, reason),
      );
    });
    return () => stop?.();
  }, [armed, hostId, chatId, epicId, owner, viewer, viewTabId, instanceId]);
}

function readPlacement(
  key: ChatServingKey,
  owner: string | undefined,
  placement: Placement | undefined,
) {
  const canvas = useEpicCanvasStore.getState();
  const tile =
    placement &&
    canvas.canvasByTabId[placement.viewTabId]?.tilesByInstanceId[
      placement.instanceId
    ];
  const address =
    tile?.type === "chat" && placement
      ? {
          hostId: tile.hostId,
          chatId: tile.id,
          epicId: canvas.tabsById[placement.viewTabId]?.epicId ?? key.epicId,
        }
      : key;
  // The canvas owns a placed tile's tag. Only a detached tile needs the
  // supplied owner as a fallback when there is no placement to consult.
  const tag = tile?.type === "chat" ? tile.ownerUserId : owner;
  return {
    ...address,
    placed: tile?.type === "chat",
    owner:
      tag ??
      readAdmittedChatOpenMember(address, placement?.instanceId)?.expected
        .ownerUserId,
  };
}

function liveIdentity(
  key: ChatServingKey,
  owner: string | undefined,
  placement: Placement | undefined,
): Identity {
  const directory = getHostBindingSnapshot()?.directory;
  const address = readPlacement(key, owner, placement);
  const row = directory?.findById(address.hostId);
  const endpoint = row?.kind === "local" ? row.websocketUrl : null;
  return {
    ...address,
    viewer: signedInUserId(useAuthStore.getState()),
    local: directory?.getLocalHostId() === address.hostId,
    endpoint,
    instance: endpoint ? (directory?.localEndpointPid ?? null) : null,
  };
}

function changed(wait: Identity, next: Identity) {
  if (!next.viewer) return "signed-out";
  if (wait.placed && !next.placed) return "unmounted";
  if (
    !next.local ||
    wait.hostId !== next.hostId ||
    wait.chatId !== next.chatId ||
    wait.epicId !== next.epicId ||
    wait.owner !== next.owner ||
    wait.viewer !== next.viewer
  )
    return "owner-changed";
  if (wait.endpoint !== next.endpoint || wait.instance !== next.instance)
    return next.endpoint ? "endpoint-changed" : "endpoint-lost";
  return null;
}

function watchWait(
  initial: Identity,
  read: () => { identity: Identity; mode: Stop | null },
  sample: (wait: Wait) => void,
  finish: (wait: Wait, reason: string) => void,
) {
  let release: () => void;
  function arm(identity: Identity) {
    const wait: Wait = { ...identity, start: Date.now(), token: null };
    let open = true;
    const stops: Array<() => void> = [];
    function close() {
      open = false;
      for (const stop of stops.splice(0)) observe(stop);
    }
    function check(event: "sample" | "signal" | "cleanup") {
      if (!open) return;
      const next = read();
      const edge = changed(wait, next.identity);
      const reason =
        edge ?? next.mode ?? (event === "cleanup" ? "unmounted" : null);
      if (!reason) {
        if (event === "sample") sample(wait);
        return;
      }
      close();
      if (wait.token) observe(() => finish(wait, reason));
      if (
        event !== "cleanup" &&
        reason !== "unmounted" &&
        next.mode === null &&
        next.identity.local &&
        next.identity.viewer
      )
        arm(next.identity);
    }
    const signal = () => observe(() => check("signal"));
    release = () => {
      observe(() => check("cleanup"));
      if (open) close();
    };
    try {
      const directory = getHostBindingSnapshot()?.directory.onChange(signal);
      if (directory) stops.push(() => directory.dispose());
      stops.push(
        processReleasedHosts.subscribeInstanceChange(wait.hostId, signal),
      );
      stops.push(useAuthStore.subscribe(signal));
      stops.push(useEpicCanvasStore.subscribe(signal));
      stops.push(subscribeChatOpenExpectations(signal));
      stops.push(subscribeHostBindingSnapshot(signal));
      for (const ms of [5000, 20000, 60000]) {
        const timer = window.setTimeout(
          () => observe(() => check("sample")),
          ms,
        );
        stops.push(() => window.clearTimeout(timer));
      }
    } catch {
      close();
    }
  }
  arm(initial);
  return () => release();
}
