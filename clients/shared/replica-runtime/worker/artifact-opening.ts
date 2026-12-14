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
} from "../../host-transport/i-stream-session";
import type { OpenViewClient } from "../../host-transport/open-view-client";

type Client = IStreamClient<HostStreamRpcRegistry>;
interface Presentation {
  epicId: string;
  artifactId: string;
  opening: OpenViewClient;
  signal: AbortSignal;
  seed: (guid: string, cut: OpenViewCut) => void;
  confirm: (frame: OpenViewConfirmation) => void;
  fail: () => void;
}

interface Slot {
  pane: Presentation | null;
  lane: { rebind: () => void; activate: () => void } | null;
}

// A retained worker holds its original body, edit queue and lease across
// selections. Only its transport sink is replaced when the pane returns.
const selections = new WeakMap<Client, Map<string, Slot>>();

export function bindOpeningArtifact(client: Client, pane: Presentation) {
  const slots = selections.get(client) ?? new Map<string, Slot>();
  const key = JSON.stringify([pane.epicId, pane.artifactId]);
  const slot = slots.get(key) ?? { pane: null, lane: null };
  if (
    slot.pane ||
    pane.signal.aborted ||
    !pane.opening.permits() ||
    !client.subscribeAtVersion
  )
    return pane.fail();
  selections.set(client, slots);
  slots.set(key, slot);
  slot.pane = pane;
  pane.signal.addEventListener(
    "abort",
    () => {
      if (slot.pane !== pane) return;
      slot.pane = null;
      slot.lane?.rebind();
      if (slot.lane === null) slots.delete(key);
    },
    { once: true },
  );
  slot.lane?.rebind();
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
  if (
    slot?.pane?.signal === signal &&
    !signal.aborted &&
    slot.pane.opening.isReady()
  )
    slot.lane?.activate();
}

/** The ordinary worker subscription. No shadow document, stream or writer. */
export function subscribeOpeningArtifact(
  client: Client,
  params: () => unknown,
): IStreamSession | null {
  if (!client.subscribeAtVersion) return null;
  const slots = selections.get(client) ?? new Map<string, Slot>();
  const { epicId, artifactId, authorityEpoch } =
    artifactSubscribeV17.openRequestSchema.parse(params());
  const key = JSON.stringify([epicId, artifactId]);
  const slot = slots.get(key) ?? { pane: null, lane: null };
  if (slot.lane) throw new Error("Artifact already has a body lane");
  let session: IStreamSession | null = null;
  let receive: ServerFrameHandler | undefined;
  let status: StatusChangeHandler | undefined;
  let awaitingReady = false;
  let activated = false;
  const restoreOrdinary = slot.pane === null;
  function openOrdinary() {
    const ordinary = client.subscribeWithParamsProvider(
      "artifact.subscribe",
      () => artifactSubscribeV17.openRequestSchema.parse(params()),
    );
    session = ordinary;
    ordinary.onServerFrame((envelope, bytes) => {
      if (session === ordinary) receive?.(envelope, bytes);
    });
    ordinary.onStatusChange((...args) => {
      if (session === ordinary) status?.(...args);
    });
  }
  const lane = {
    activate() {
      activated = true;
      if (!awaitingReady) return;
      awaitingReady = false;
      status?.("open", null, null, null);
    },
    rebind() {
      const previous = session;
      session = null;
      awaitingReady = false;
      activated = false;
      if (previous) {
        // Invalidate any receipt still in flight. The next seed, even on the
        // same GUID, reconciles uncovered edits against its own authority.
        status?.("reconnecting", null, null, null);
        previous.close();
      }
      const pane = slot.pane;
      if (!pane) {
        // An export or successor that opened first still owns its ordinary
        // subscription. Let a simultaneous rebind or release win first.
        if (restoreOrdinary)
          queueMicrotask(() => {
            if (slot.lane === lane && !slot.pane && !session) openOrdinary();
          });
        return;
      }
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
      const current = client.subscribeAtVersion(
        "artifact.subscribe",
        artifactSubscribeV17.schemaVersion,
        { ...request, opening: binding },
      );
      session = current;
      current.onServerFrame((envelope, bytes) => {
        if (
          session !== current ||
          slot.pane !== pane ||
          signal.aborted ||
          !opening.permits()
        )
          return;
        const result =
          artifactSubscribeV17.serverFrameSchema.safeParse(envelope);
        if (
          !result.success ||
          result.data.hasBinaryPayload !== (bytes !== null)
        )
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
          if (
            !frame.openingCut ||
            (frame.seededFromOffer &&
              request.seedOffer?.knownDocGuid !== frame.docGuid) ||
            !bytes?.length
          )
            return fail();
          pane.seed(frame.docGuid, frame.openingCut);
        }
        receive?.(envelope, bytes);
      });
      current.onStatusChange((state, reason, retry, continuity) => {
        if (session !== current || signal.aborted) return;
        if (state === "closed" || state === "reconnecting") return fail();
        if (state === "open" && !activated) {
          awaitingReady = true;
          status?.("connecting", null, null, "held");
          return;
        }
        status?.(state, reason, retry, continuity);
      });
    },
  };
  if (slot.pane) lane.rebind();
  else openOrdinary();
  selections.set(client, slots);
  slots.set(key, slot);
  slot.lane = lane;
  return {
    onStatusChange(handler) {
      status = handler;
    },
    onServerFrame(handler) {
      receive = handler;
    },
    sendClientFrame(frame, bytes) {
      const active = session;
      const pane = slot.pane;
      if (!active) return;
      if (!pane) return active.sendClientFrame(frame, bytes);
      const permitted = () =>
        slot.pane === pane &&
        active === session &&
        !pane.signal.aborted &&
        (frame.kind === "needPublishedSeq"
          ? pane.opening.permits()
          : pane.opening.canAct());
      if (permitted())
        active.sendClientFrame(guardHostDispatch(frame, permitted), bytes);
    },
    getNegotiatedSchemaVersion: () =>
      session?.getNegotiatedSchemaVersion() ?? null,
    getPoolStreamHandshake: () => session?.getPoolStreamHandshake?.() ?? null,
    hasSentOpenRequest: () => session?.hasSentOpenRequest() ?? false,
    requestReconnect() {
      if (slot.pane) slot.pane.fail();
      else session?.requestReconnect();
    },
    close() {
      if (slot.lane !== lane) return;
      slot.lane = null;
      const previous = session;
      session = null;
      previous?.close();
      if (slot.pane === null) slots.delete(key);
    },
  };
}
