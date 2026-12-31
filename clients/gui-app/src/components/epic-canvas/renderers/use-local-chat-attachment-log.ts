import { useEffect, useEffectEvent, useRef } from "react";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatPeerState } from "@/lib/chats/chat-peer-state";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { readChatLease } from "@/lib/host/renderer-selection-kernel";
import { tryLogInfo, type AppLogFields } from "@/lib/logger";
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

interface TileHost {
  servingKey: ChatServingKey;
  viewer: string | null;
}

export function localAttachmentEligible(
  { servingKey: { hostId }, viewer }: TileHost,
  parked: boolean,
  refused: boolean,
  dropped: boolean,
) {
  return (
    !!viewer &&
    !parked &&
    !refused &&
    !dropped &&
    getHostBindingSnapshot()?.directory.getLocalHostId() === hostId
  );
}

interface Wait {
  start: number;
  ordinal: number;
  sampled: boolean;
  wrote: boolean;
}

function observe(action: () => void) {
  try {
    action();
  } catch {
    // A diagnostic read or write must not affect the tile's lifecycle.
  }
}

// The microtask queue preserves capture order even when a baseline commits
// before the console has received the first sample.
function enqueue(
  wait: Wait,
  kind: "not attached" | "baseline",
  fields: AppLogFields,
) {
  queueMicrotask(function writeChatSample() {
    observe(() => {
      if (kind === "baseline" && !wait.wrote) return;
      if (tryLogInfo("[stream] local chat " + kind, fields)) wait.wrote = true;
    });
  });
}

interface History extends ChatServingKey {
  viewer: string | null;
  owner: string | undefined;
  send: PrimaryChatSend;
}

function priorFor(
  prior: History | null,
  { servingKey: key, viewer }: TileHost,
  owner: string | undefined,
) {
  if (
    !prior ||
    prior.viewer !== viewer ||
    prior.owner !== owner ||
    prior.hostId !== key.hostId ||
    prior.epicId !== key.epicId ||
    prior.chatId !== key.chatId
  )
    return;
  return prior.send;
}

function ownerFields(
  key: ChatServingKey,
  handle: ChatSessionStoreHandle | null,
  prior: PrimaryChatSend | undefined,
  now: number,
) {
  const entry = readChatOwnerEntry(key);
  const session = entry?.session;
  const state = session?.store.getState();
  const matched = session === handle;

  function historyFields(previous: PrimaryChatSend | undefined) {
    return {
      history: previous ? "last-observed" : "unknown",
      priorGeneration: previous?.generation ?? "unknown",
      disposal: previous?.disposal ?? "unknown",
    };
  }
  function writeFields(send: PrimaryChatSend | undefined) {
    function age() {
      if (!send) return "unknown";
      return send.writtenAt === null
        ? "never"
        : Math.max(0, now - send.writtenAt);
    }
    return { sendAgoMs: age(), lane: send?.lane ?? "unknown" };
  }
  return {
    present: !!entry,
    registryGeneration: session?.sessionGeneration ?? "unknown",
    status: state?.connectionStatus ?? "unknown",
    demand: entry?.demand ?? "unknown",
    registryBaseline:
      matched && state
        ? ownerStreamVerdict(state, undefined) === "snapshot"
        : "unknown",
    ...writeFields(matched ? session.primarySend : undefined),
    ...historyFields(prior === session?.primarySend ? undefined : prior),
  };
}

const unknownMachine = {
  kernelLease: "unknown",
  kernelRevision: "unknown",
  storeLease: "unknown",
  row: "unknown",
  urlPresent: "unknown",
  discovered: "unknown",
  discoveryFailed: "unknown",
  process: "unknown",
  booting: "unknown",
  twin: "unknown",
  verdict: "unknown",
  endpointSeq: "unknown",
  endpointAgeMs: "unknown",
  present: "unknown",
  registryGeneration: "unknown",
  status: "unknown",
  demand: "unknown",
  registryBaseline: "unknown",
  sendAgoMs: "unknown",
  lane: "unknown",
  history: "unknown",
  priorGeneration: "unknown",
  disposal: "unknown",
};

function reader(shown: string | undefined, owner: string) {
  if (shown === POOL_HOST_ID) return "pool";
  return shown === owner ? "owner" : "unknown";
}

const slots = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 120, 300];

function schedule(wait: Wait, sample: (active: Wait) => void) {
  let timer: number;
  let next = 0;
  function arm() {
    if (next >= slots.length) return;
    const seconds = slots[next];
    timer = window.setTimeout(
      tick,
      Math.ceil(wait.start + seconds * 1000 - performance.now()),
    );
  }
  function tick() {
    const elapsed = (performance.now() - wait.start) / 1000;
    const previous = next;
    while (next < slots.length && slots[next] <= elapsed) next++;
    if (next !== previous) observe(() => sample(wait));
    arm();
  }
  arm();
  return () => window.clearTimeout(timer);
}

// A wait spans continuous committed eligibility without a baseline. Neither
// the mount token nor the ordinal identifies an owner or a process.
export function useLocalChatAttachmentLog(
  host: TileHost,
  owner: string | undefined,
  handle: ChatSessionStoreHandle | null,
  input: Attachment | "baseline" | null,
) {
  const eligible = input !== null;
  const hasBaseline = input === "baseline";
  const tile = useRef<string | null>(null);
  const ordinal = useRef(0);
  const seen = useRef(false);
  const history = useRef<History | null>(null);
  const active = useRef<Wait | null>(null);
  const { servingKey: key, viewer } = host;

  // On remount a warm owner may already have zero demand.
  const rememberWarm = useEffectEvent(() => {
    if (getHostBindingSnapshot()?.directory.getLocalHostId() !== key.hostId)
      return;
    const session = handle ?? readChatOwnerEntry(key)?.session;
    const send = session?.primarySend;
    if (send && session.userId === viewer)
      history.current = { ...key, viewer, owner, send };
  });
  const capture = useEffectEvent((wait: Wait, finish: boolean) => {
    if (!input || finish !== hasBaseline) return;
    const capturedAtMs = Date.now();
    const elapsedMs = Math.floor(performance.now() - wait.start);

    const common = {
      tile: (tile.current ??= crypto.randomUUID().slice(0, 8)),
      wait: wait.ordinal,
      elapsedMs,
      capturedAtMs,
      committedGeneration: handle?.sessionGeneration ?? "unknown",
    };
    if (input === "baseline") return enqueue(wait, "baseline", common);
    const { shown, ...gates } = input;
    const directory = getHostBindingSnapshot()?.directory;
    const machine =
      directory?.getLocalHostId() === key.hostId
        ? {
            ...readChatLease(key.hostId),
            ...directory.localChatFacts(key.hostId, capturedAtMs),
            ...ownerFields(
              key,
              handle,
              priorFor(history.current, host, owner),
              capturedAtMs,
            ),
          }
        : unknownMachine;
    wait.sampled = true;
    enqueue(wait, "not attached", {
      ...common,
      baselineSeenThisMount: seen.current,
      reader: reader(shown, key.hostId),
      ...gates,
      ...machine,
    });
  });
  useEffect(() => {
    const previous = active.current;
    active.current = null;
    if (!eligible) return;
    if (hasBaseline) {
      seen.current = true;
      if (previous?.sampled) observe(() => capture(previous, true));
      return;
    }
    const wait = {
      start: performance.now(),
      ordinal: ++ordinal.current,
      sampled: false,
      wrote: false,
    };
    active.current = wait;
    observe(rememberWarm);
    return schedule(wait, (activeWait) => capture(activeWait, false));
  }, [eligible, hasBaseline]);
  return history;
}
