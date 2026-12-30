/** Passive first boundaries for a single host. No payloads or identifiers leave this map. */
type Boundary = "grantMs" | "grantEndMs" | "socketOpenMs" | "negotiatedMs";
export type ConnectionTiming = Partial<Record<Boundary, number>> & {
  settingsWireMs?: number;
  settingsAnswerMs?: number;
};
// A timing record can outlive the RPC and its entire session.
const requestTokens = new WeakMap<object, symbol>();
const firstSettings = new WeakMap<ConnectionTiming, symbol>();
const detach = new WeakMap<ConnectionTiming, Set<() => void>>();
const watching = new Map<string, Map<ConnectionTiming, number>>();

export function observeConnectionTiming(
  hostId: string,
  start: number,
  timing: ConnectionTiming,
): () => void {
  const entries = watching.get(hostId) ?? new Map<ConnectionTiming, number>();
  entries.set(timing, start);
  const releases = new Set<() => void>();
  detach.set(timing, releases);
  watching.set(hostId, entries);
  return () => {
    for (const release of releases) release();
    releases.clear();
    firstSettings.delete(timing);
    entries.delete(timing);
    if (!entries.size) watching.delete(hostId);
  };
}

export function connectionBoundary(hostId: string, key: Boundary): void {
  const entries = watching.get(hostId);
  if (!entries) return;
  const now = Date.now();
  for (const [timing, start] of entries) timing[key] ??= now - start;
}

/** Concurrent status requests can finish in either order. Only the first
 * written request can supply the matching answer. */
export function settingsBoundary(
  hostId: string,
  request: object,
  key: "settingsWireMs" | "settingsAnswerMs",
): void {
  const entries = watching.get(hostId);
  if (!entries) return;
  const now = Date.now();
  for (const [timing, start] of entries) {
    if (key === "settingsWireMs" && timing.settingsWireMs === undefined) {
      const token = requestTokens.get(request) ?? Symbol();
      requestTokens.set(request, token);
      firstSettings.set(timing, token);
      timing.settingsWireMs = now - start;
    } else if (
      key === "settingsAnswerMs" &&
      firstSettings.has(timing) &&
      firstSettings.get(timing) === requestTokens.get(request)
    ) {
      timing.settingsAnswerMs = now - start;
      firstSettings.delete(timing);
    }
  }
}

type Caller = "host-stream" | "host-messenger" | "return-watch" | "unary" | "stream" | "start";
type Method = "status" | "providers" | "hint" | "harnesses" | "chat" | "other";
type DialMark = Boundary | "connectMs" | "socketQueuedMs" | "socketCreatedMs" |
  "attachAckMs" | "noiseSentMs" | "responderMs" | "openSentMs" | "openAckMs" |
  "firstRpcMs" | "firstProviderMs" | "statusMs" | "detachedMs" | "attachedMs";
type Result = "accepted" | "failed" | "withheld" | "superseded" | "closed";
type Dial = Partial<Record<DialMark, number>> & {
  dial: number;
  mint?: number;
  runtime?: number;
  leg: "fresh" | "claim";
  result?: Result;
  endMs?: number;
  firstRpc?: Method;
};
export interface ConnectionSamples {
  demandMs?: number;
  caller?: Caller;
  requested?: Method;
  initiator?: string;
  dials: Dial[];
  hints: { dial: number; hint: number; wireMs: number }[];
}

const samples = new WeakMap<ConnectionTiming, ConnectionSamples>();

export function connectionSamples(timing: ConnectionTiming): ConnectionSamples {
  const existing = samples.get(timing);
  if (existing) return existing;
  const created: ConnectionSamples = { dials: [], hints: [] };
  samples.set(timing, created);
  return created;
}

// Fixed vocabulary only. Never capture request objects, URLs, or the profile value.
function methodKind(method: string, payload: unknown): Method {
  switch (method) {
    case "environment.status": return "status";
    case "providers.list":
      return payload !== null && typeof payload === "object" &&
        "waitingProfileId" in payload && typeof payload.waitingProfileId === "string"
        ? "hint" : "providers";
    case "agent.gui.listHarnesses": return "harnesses";
    case "epic.createChat": return "chat";
    default: return "other";
  }
}

export function dialDemanded(hostId: string, caller: Caller, method: string | null): void {
  const entries = watching.get(hostId);
  if (!entries) return;
  const now = Date.now();
  for (const [timing, start] of entries) {
    const data = connectionSamples(timing);
    if (data.demandMs !== undefined) continue;
    data.demandMs = now - start;
    data.caller = caller;
    if (method !== null) data.requested = methodKind(method, null);
  }
}

export interface DialTimingObserver {
  linkMint(mint: number): void;
  mark(key: DialMark): void;
  created(at: number): void;
  end(result: Result): void;
  written(method: string, payload: unknown): void;
}

export function beginDialTiming(
  hostId: string,
  leg: Dial["leg"],
  initiator: (() => string) | undefined,
): DialTimingObserver | undefined {
  const entries = watching.get(hostId);
  if (!entries) return;
  const now = Date.now();
  const source = initiator?.();
  const targets = new Set<{ start: number; data: ConnectionSamples; dial: Dial }>();
  for (const [timing, start] of entries) {
    const data = connectionSamples(timing);
    if (source === "other-origin-copy-delta" || source === "explicit-open" ||
        source === "host-stream" || source === "host-messenger")
      data.initiator ??= source;
    const dial: Dial = { dial: data.dials.length + 1, leg, connectMs: now - start };
    data.dials.push(dial);
    const target = { start, data, dial };
    targets.add(target);
    detach.get(timing)?.add(() => targets.delete(target));
  }
  return {
    linkMint(mint: number) {
      for (const { dial } of targets) {
        dial.mint = mint;
        dial.runtime = performance.timeOrigin;
      }
    },
    mark(key: DialMark) {
      const at = Date.now();
      for (const { start, dial } of targets) dial[key] ??= at - start;
    },
    created(at: number) {
      for (const { start, dial } of targets) dial.socketCreatedMs ??= at - start;
    },
    end(result: Result) {
      const at = Date.now();
      for (const { start, dial } of targets) {
        dial.result ??= result;
        dial.endMs ??= at - start;
      }
    },
    written(method: string, payload: unknown) {
      if (!targets.size) return;
      const kind = methodKind(method, payload);
      const now = Date.now();
      for (const { start, dial, data } of targets) {
        const ms = now - start;
        dial.firstRpc ??= kind;
        dial.firstRpcMs ??= ms;
        if (kind === "status") dial.statusMs ??= ms;
        if (kind === "hint" || kind === "providers") dial.firstProviderMs ??= ms;
        if (kind === "hint")
          data.hints.push({ dial: dial.dial, hint: data.hints.length + 1, wireMs: ms });
      }
    },
  };
}

// The native socket can be constructed synchronously or after a dial-gate wait.
const sockets = new WeakMap<object, number | ((at: number) => void)>();
export function nativeSocketCreated(socket: object): void {
  const at = Date.now();
  const observer = sockets.get(socket);
  if (typeof observer === "function") observer(at);
  sockets.set(socket, at);
}
export function observeSocketCreation(socket: object, record: (at: number) => void): void {
  const at = sockets.get(socket);
  if (typeof at === "number") record(at);
  else sockets.set(socket, record);
}
