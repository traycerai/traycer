import { artifactSubscribeV17 } from "@traycer/protocol/host/epic/artifact-subscribe";
import type {
  OpenViewConfirmation,
  OpenViewCut,
} from "@traycer/protocol/host/open-view";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { IStreamClient } from "../../host-transport/i-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "../../host-transport/i-stream-session";
import type { OpenViewClient } from "../../host-transport/open-view-client";

type Client = IStreamClient<HostStreamRpcRegistry>;
interface Presentation {
  epicId: string;
  artifactId: string;
  opening: OpenViewClient;
  signal: AbortSignal;
  generation: () => number | undefined;
  seed: (guid: string, cut: OpenViewCut, previous: number | undefined) => void;
  confirm: (frame: OpenViewConfirmation) => void;
  fail: () => void;
}

interface Slot {
  panes: Map<AbortSignal, Presentation>;
  lane: {
    bind: (pane: Presentation) => void;
    release: (pane: Presentation) => void;
    activate: (pane: Presentation) => void;
  } | null;
}

interface Subscriber {
  pane: Presentation;
  session: IStreamSession;
  connected: boolean;
  activated: boolean;
  guid: string | null;
}

interface PendingUpdate {
  frame: StreamFrameEnvelope;
  bytes: Uint8Array;
  successor: Subscriber | null;
}

// Every pane owns its admission and confirmation. The worker still owns just
// one replica, attachment and outgoing edit queue for the artifact.
const selections = new WeakMap<Client, Map<string, Slot>>();

export function bindOpeningArtifact(client: Client, pane: Presentation) {
  const slots = selections.get(client) ?? new Map<string, Slot>();
  const key = JSON.stringify([pane.epicId, pane.artifactId]);
  const slot: Slot = slots.get(key) ?? { panes: new Map(), lane: null };
  if (
    slot.panes.has(pane.signal) ||
    pane.signal.aborted ||
    !pane.opening.permits() ||
    !client.subscribeAtVersion
  )
    return pane.fail();
  selections.set(client, slots);
  slots.set(key, slot);
  slot.panes.set(pane.signal, pane);
  pane.signal.addEventListener(
    "abort",
    () => {
      slot.panes.delete(pane.signal);
      slot.lane?.release(pane);
      if (!slot.panes.size && slot.lane === null) slots.delete(key);
    },
    { once: true },
  );
  slot.lane?.bind(pane);
}

/** The confirmed pane releases transport readiness. Writes still require canAct. */
export function activateOpeningArtifact(
  client: Client,
  epicId: string,
  artifactId: string,
  signal: AbortSignal,
) {
  const slot = selections
    .get(client)
    ?.get(JSON.stringify([epicId, artifactId]));
  const pane = slot?.panes.get(signal);
  if (pane && !signal.aborted && pane.opening.isReady())
    slot?.lane?.activate(pane);
}

export function subscribeOpeningArtifact(
  client: Client,
  params: () => unknown,
): IStreamSession | null {
  if (!client.subscribeAtVersion) return null;
  const slots = selections.get(client) ?? new Map<string, Slot>();
  const { epicId, artifactId, authorityEpoch } =
    artifactSubscribeV17.openRequestSchema.parse(params());
  const key = JSON.stringify([epicId, artifactId]);
  const slot: Slot = slots.get(key) ?? { panes: new Map(), lane: null };
  if (slot.lane) throw new Error("Artifact already has a body lane");
  const subscribers = new Map<Presentation, Subscriber>();
  let owner: Subscriber | null = null;
  let workerOpen = false;
  let ordinary: IStreamSession | null = null;
  let receive: ServerFrameHandler | undefined;
  let status: StatusChangeHandler | undefined;
  let seed: {
    guid: string;
    revision: string;
    vector: string;
    readOnly: boolean;
    previous: number | undefined;
  } | null = null;
  let pending: PendingUpdate | null = null;
  const restoreOrdinary = !slot.panes.size;
  const active = () => owner?.session ?? ordinary;

  function openOrdinary() {
    const session = client.subscribeWithParamsProvider(
      "artifact.subscribe",
      () => artifactSubscribeV17.openRequestSchema.parse(params()),
    );
    ordinary = session;
    session.onServerFrame((envelope, bytes) => {
      if (ordinary === session) receive?.(envelope, bytes);
    });
    session.onStatusChange((...args) => {
      if (ordinary === session) status?.(...args);
    });
  }

  function send(
    sub: Subscriber,
    frame: StreamFrameEnvelope,
    bytes: Uint8Array | null,
    replay: PendingUpdate | null,
  ) {
    const { pane, session } = sub;
    const permitted = () =>
      owner === sub &&
      !pane.signal.aborted &&
      (frame.kind === "needPublishedSeq"
        ? pane.opening.permits()
        : ready(sub, replay) && pane.opening.canAct());
    if (
      !replay &&
      frame.kind === "applyUpdate" &&
      bytes &&
      workerOpen &&
      frame.docGuid === seed?.guid &&
      pane.opening.permits()
    )
      pending = { frame, bytes, successor: null };
    if (!permitted()) return;
    session.sendClientFrame(guardHostDispatch(frame, permitted), bytes);
  }

  function ready(sub: Subscriber, replay: PendingUpdate | null) {
    return (
      sub.connected &&
      sub.activated &&
      sub.pane.opening.isReady() &&
      (replay
        ? pending === replay &&
          sub.guid === replay.frame.docGuid &&
          (seed ? sub.guid === seed.guid : replay.successor === sub)
        : sub.guid === seed?.guid)
    );
  }

  function promote(sub: Subscriber) {
    owner = sub;
    if (!ready(sub, null) && !(pending && ready(sub, pending))) {
      // A shared seed can already be installed. Resetting its attachment
      // would leave the survivor waiting for a generation that won't arrive.
      if (!workerOpen) status?.("connecting", null, null, "held");
      return;
    }
    // The worker serializes edits behind a single docAck. A closing sender
    // can no longer receive it. Only the surviving binding may retry the batch.
    if (pending && pending.frame.docGuid === sub.guid)
      send(sub, { ...pending.frame }, pending.bytes, pending);
    if (!workerOpen) {
      workerOpen = true;
      status?.("open", null, null, null);
    }
  }

  function release(pane: Presentation) {
    const sub = subscribers.get(pane);
    if (!sub) return;
    subscribers.delete(pane);
    sub.session.close();
    if (sub !== owner) return;
    const remaining = [...subscribers.values()];
    const next =
      remaining.find((candidate) => ready(candidate, null)) ?? remaining[0];
    // Keep only the already-issued batch eligible across a racing room
    // refresh. The replacement pane still needs its own activation and gate.
    if (pending)
      pending.successor =
        next && next.guid === seed?.guid && pending.frame.docGuid === next.guid
          ? next
          : null;
    if (next) return promote(next);
    owner = null;
    workerOpen = false;
    seed = null;
    pending = null;
    status?.("reconnecting", null, null, null);
    // An export or successor that opened first still owns its ordinary
    // subscription. Let a simultaneous rebind or release win first.
    if (restoreOrdinary)
      queueMicrotask(() => {
        if (slot.lane === lane && !slot.panes.size && !ordinary) openOrdinary();
      });
  }

  function bind(pane: Presentation) {
    const { opening, signal, fail } = pane;
    const binding = opening.binding;
    if (
      !binding ||
      !opening.permits() ||
      signal.aborted ||
      !client.subscribeAtVersion
    )
      return fail();
    const request = artifactSubscribeV17.openRequestSchema.parse(params());
    if (
      request.epicId !== epicId ||
      request.artifactId !== artifactId ||
      request.authorityEpoch !== authorityEpoch
    )
      return fail();
    if (ordinary) {
      const previous = ordinary;
      ordinary = null;
      status?.("reconnecting", null, null, null);
      previous.close();
    }
    const session = client.subscribeAtVersion(
      "artifact.subscribe",
      artifactSubscribeV17.schemaVersion,
      { ...request, opening: binding },
    );
    const sub: Subscriber = {
      pane,
      session,
      connected: false,
      activated: false,
      guid: null,
    };
    subscribers.set(pane, sub);
    owner ??= sub;
    session.onServerFrame((envelope, bytes) => {
      if (subscribers.get(pane) !== sub || signal.aborted || !opening.permits())
        return;
      const result = artifactSubscribeV17.serverFrameSchema.safeParse(envelope);
      if (!result.success || result.data.hasBinaryPayload !== (bytes !== null))
        return fail();
      const frame = result.data;
      if (frame.kind === "openViewConfirmed") return pane.confirm(frame);
      if (frame.kind === "pong") return;
      if (
        frame.artifactId !== artifactId ||
        (frame.kind === "unavailable" && frame.terminal) ||
        ("authorityEpoch" in frame && frame.authorityEpoch !== authorityEpoch)
      )
        return fail();
      if (frame.kind === "doc") {
        const { docGuid, openingCut } = frame;
        if (
          !openingCut ||
          (frame.seededFromOffer &&
            request.seedOffer?.knownDocGuid !== docGuid) ||
          !bytes?.length
        )
          return fail();
        // A second pane may arrive while this exact seed is still crossing
        // the worker bridge. Both wait for the same generation change, but
        // each confirms its own anchor and subscriber.
        if (
          sub.guid === null &&
          seed &&
          seed.guid === docGuid &&
          seed.vector === frame.stateVectorBase64 &&
          seed.readOnly === !!frame.readOnly &&
          // A fallback cut hashes only the state vector, which can stay
          // unchanged across deletions. Merge those seeds in the worker.
          openingCut.anchor !== "document" &&
          seed.revision === openingCut.revision
        ) {
          sub.guid = docGuid;
          pane.seed(docGuid, openingCut, seed.previous);
          return;
        }
        if (seed && seed.guid !== docGuid && sub !== owner) return fail();
        if (pending && pending.frame.docGuid !== docGuid) pending = null;
        sub.guid = docGuid;
        seed = {
          guid: docGuid,
          revision: openingCut.revision,
          vector: frame.stateVectorBase64,
          readOnly: !!frame.readOnly,
          previous: pane.generation(),
        };
        pane.seed(docGuid, openingCut, seed.previous);
      } else if (owner !== sub) return;
      if (frame.kind === "unavailable") {
        seed = null;
        if (pending && frame.reason !== "artifact-room-retrying")
          pending.successor = null;
      }
      if (frame.kind === "docAck" && pending?.frame.docGuid === frame.docGuid)
        pending = null;
      receive?.(envelope, bytes);
    });
    session.onStatusChange((state, reason, retry, continuity) => {
      if (subscribers.get(pane) !== sub || signal.aborted) return;
      if (state === "closed" || state === "reconnecting") return fail();
      if (state === "open" && sub.connected) return;
      sub.connected = state === "open";
      if (state === "open") {
        if (owner === sub || (sub.activated && !owner?.activated)) promote(sub);
      } else if (owner === sub) status?.(state, reason, retry, continuity);
    });
  }

  const lane = {
    bind,
    release,
    activate(pane: Presentation) {
      const sub = subscribers.get(pane);
      if (!sub || sub.activated) return;
      sub.activated = true;
      if (sub.connected && (owner === sub || !owner?.activated)) promote(sub);
    },
  };
  selections.set(client, slots);
  slots.set(key, slot);
  slot.lane = lane;
  if (restoreOrdinary) openOrdinary();
  else for (const pane of slot.panes.values()) bind(pane);
  return {
    onStatusChange(handler) {
      status = handler;
    },
    onServerFrame(handler) {
      receive = handler;
    },
    sendClientFrame(frame, bytes) {
      if (owner) send(owner, frame, bytes, null);
      else ordinary?.sendClientFrame(frame, bytes);
    },
    getNegotiatedSchemaVersion: () =>
      active()?.getNegotiatedSchemaVersion() ?? null,
    getPoolStreamHandshake: () => active()?.getPoolStreamHandshake?.() ?? null,
    hasSentOpenRequest: () => active()?.hasSentOpenRequest() ?? false,
    requestReconnect() {
      if (owner) owner.pane.fail();
      else ordinary?.requestReconnect();
    },
    close() {
      if (slot.lane !== lane) return;
      slot.lane = null;
      const previous = ordinary;
      ordinary = null;
      previous?.close();
      owner = null;
      pending = null;
      const previousSubscribers = [...subscribers.values()];
      subscribers.clear();
      for (const sub of previousSubscribers) sub.session.close();
      if (!slot.panes.size) slots.delete(key);
    },
  };
}
