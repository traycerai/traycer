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

type HistorySource = "wait-start" | "shown-release" | "sample";

interface PrimaryRecord {
  source: HistorySource;
  proof: "binding" | "verdict";
  send: PrimaryChatSend;
}

interface History extends ChatServingKey {
  viewer: string | null;
  owner: string | undefined;
  floor: number;
  record: PrimaryRecord | null;
}
type HistoryRef = { current: History | null };

function sameScope(
  held: History,
  { servingKey: key, viewer }: TileHost,
  owner: string | undefined,
) {
  return (
    held.viewer === viewer &&
    held.owner === owner &&
    held.epicId === key.epicId &&
    held.chatId === key.chatId &&
    held.hostId === key.hostId
  );
}

// Each generation read advances the floor before a log can be filtered.
// Keep only this mount's current scope. A delayed release can fill its own
// slot, but cannot replace one created for a newer generation or scope.
function observeGenerations(
  history: HistoryRef,
  host: TileHost,
  owner: string | undefined,
  { bound, session }: Pick<Observation, "bound" | "session">,
) {
  function generation(handle: ChatSessionStoreHandle | null | undefined) {
    return handle?.sessionGeneration ?? 0;
  }
  const committed = generation(bound);
  const registry = session === bound ? committed : generation(session);
  const newest = Math.max(committed, registry);
  const prior =
    history.current && sameScope(history.current, host, owner)
      ? history.current
      : null;
  if (newest > (prior?.floor ?? 0)) {
    history.current = {
      ...host.servingKey,
      viewer: host.viewer,
      owner,
      floor: newest,
      record: null,
    };
  } else {
    history.current = prior;
  }
  return { committed, registry, prior, slot: history.current };
}

function historyFields(prior: History | null) {
  if (!prior?.record || prior.record.send.generation < prior.floor)
    return unknownHistory;
  const record = prior.record;
  return {
    historySource: record.source,
    historyProof: record.proof,
    priorGeneration: record.send.generation,
    disposal: record.send.disposal,
  };
}

const unknownHistory = {
  historySource: "unknown",
  historyProof: "unknown",
  priorGeneration: "unknown",
  disposal: "unknown",
};

interface Observation {
  source: HistorySource;
  bound: ChatSessionStoreHandle | null;
  session: ChatSessionStoreHandle | undefined;
}

function qualifiedRecord(
  { servingKey: key, viewer }: TileHost,
  owner: string | undefined,
  { session, bound, source }: Observation,
): PrimaryRecord | null {
  if (
    !session?.primarySend ||
    session.userId !== viewer ||
    session.epicId !== key.epicId ||
    session.chatId !== key.chatId ||
    session.servingHostId !== key.hostId
  )
    return null;
  const proof = session === bound ? "binding" : "verdict";
  if (
    proof === "verdict" &&
    ownerStreamVerdict(session.store.getState(), owner) !== "snapshot"
  )
    return null;
  return { source, proof, send: session.primarySend };
}

// Read the preceding record before advancing. Only the scalar record and its
// scope survive the observation, even when the binding releases it later.
export function primaryHistory(
  history: HistoryRef,
  host: TileHost,
  owner: string | undefined,
  observation: Observation,
) {
  const { committed, registry, prior, slot } = observeGenerations(
    history,
    host,
    owner,
    observation,
  );
  const record =
    slot && slot.floor === registry && !slot.record
      ? qualifiedRecord(host, owner, observation)
      : null;
  function remember() {
    if (slot && record && !slot.record) slot.record = record;
  }
  // A qualified replacement can show the eviction captured just before
  // this observation. An unproven replacement invalidates it immediately.
  const report = slot !== prior ? !!record : !observation.session;
  return {
    remember,
    committedGeneration: committed || "unknown",
    registryGeneration: registry || "unknown",
    fields: report ? historyFields(prior) : unknownHistory,
  };
}

function ownerFields(
  context: { host: TileHost; owner: string | undefined; history: HistoryRef },
  handle: ChatSessionStoreHandle | null,
  now: number,
) {
  const { host, owner, history } = context;
  const entry = readChatOwnerEntry(host.servingKey);
  const session = entry?.session;
  const state = session?.store.getState();
  const matched = session === handle;
  const sample = primaryHistory(history, host, owner, {
    source: "sample",
    session,
    bound: handle,
  });
  sample.remember();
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
    committedGeneration: sample.committedGeneration,
    registryGeneration: sample.registryGeneration,
    status: state?.connectionStatus ?? "unknown",
    demand: entry?.demand ?? "unknown",
    registryBaseline:
      matched && state
        ? ownerStreamVerdict(state, undefined) === "snapshot"
        : "unknown",
    ...writeFields(matched ? session.primarySend : undefined),
    ...sample.fields,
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
  ...unknownHistory,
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
  const { servingKey: key } = host;

  // On remount a warm owner may already have zero demand.
  const rememberWarm = useEffectEvent(() => {
    if (getHostBindingSnapshot()?.directory.getLocalHostId() !== key.hostId)
      return;
    const session = handle ?? readChatOwnerEntry(key)?.session;
    primaryHistory(history, host, owner, {
      source: "wait-start",
      session,
      bound: handle,
    }).remember();
  });
  const capture = useEffectEvent((wait: Wait | null, finish: boolean) => {
    if (!input || finish !== hasBaseline) return;
    const directory =
      input === "baseline" ? undefined : getHostBindingSnapshot()?.directory;
    const local = directory && directory.getLocalHostId() === key.hostId;
    const capturedAtMs = Date.now();
    const fields = local
      ? ownerFields({ host, owner, history }, handle, capturedAtMs)
      : {
          committedGeneration:
            observeGenerations(history, host, owner, {
              bound: handle,
              session: undefined,
            }).committed || "unknown",
        };
    if (!wait || (finish && !wait.sampled)) return;
    const elapsedMs = Math.floor(performance.now() - wait.start);

    const common = {
      tile: (tile.current ??= crypto.randomUUID().slice(0, 8)),
      wait: wait.ordinal,
      elapsedMs,
      capturedAtMs,
      committedGeneration: fields.committedGeneration,
    };
    if (input === "baseline") return enqueue(wait, "baseline", common);
    const { shown, ...gates } = input;
    const machine = local
      ? {
          ...readChatLease(key.hostId),
          ...directory.localChatFacts(key.hostId, capturedAtMs),
          ...fields,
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
      observe(() => capture(previous, true));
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
