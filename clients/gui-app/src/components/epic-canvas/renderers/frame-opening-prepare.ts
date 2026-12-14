import type { OpenViewConfirmation } from "@traycer/protocol/host/open-view";
import type { FrameReuse } from "@traycer/protocol/host/frame-provenance";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { BrowserScreencastServerFrame } from "@traycer/protocol/host/browser/contracts";
import type { SimulatorStreamServerFrame } from "@traycer/protocol/host/simulator/stream-contracts";
import {
  BrowserScreencastStreamClient,
  type BrowserScreencastStreamCallbacks,
} from "@traycer-clients/shared/host-transport/browser-screencast-stream-client";
import {
  SimulatorStreamClient,
  type SimulatorStreamCallbacks,
} from "@traycer-clients/shared/host-transport/simulator-stream-client";
import type { StatusChangeHandler } from "@traycer-clients/shared/host-transport/i-stream-session";
import { handoffTokenFor } from "@/lib/browser-view/sessions/screencast-handoff-tokens";
import { screencastProfile } from "@/lib/browser-view/sessions/screencast-profile";
import {
  dropLastView,
  lastViewClock,
  subscribeFrameGeneration,
  type LastViewClock,
} from "@/lib/browser-view/sessions/peek-frame-cache";
import type {
  BrowserSessionTileRef,
  SimulatorTileRef,
} from "@/stores/epics/canvas/types";
import type { PanePreparation } from "@/components/epic-canvas/opening/selected-pane";

export type FrameTile = BrowserSessionTileRef | SimulatorTileRef;
export type Prepared = {
  readonly key: string;
  readonly start: LastViewClock;
  readonly account: string | null;
} & (
  | {
      kind: "browser";
      readonly viewerId: string;
      attach: (
        callbacks: BrowserScreencastStreamCallbacks,
      ) => BrowserScreencastStreamClient;
    }
  | {
      kind: "simulator";
      attach: (callbacks: SimulatorStreamCallbacks) => SimulatorStreamClient;
    }
);

const prepared = new WeakMap<AbortSignal, Prepared>();

export function preparedViewer(signal: AbortSignal): Prepared | undefined {
  return prepared.get(signal);
}

type Media = Extract<
  BrowserScreencastServerFrame | SimulatorStreamServerFrame,
  { kind: "frame" | "video" }
>;

function matchesViewer(
  pane: PanePreparation<FrameTile>,
  frame: Media,
  reuse: FrameReuse,
): boolean {
  const { resource } = pane.request;
  if (resource.kind === "browser")
    return (
      frame.kind === "frame" &&
      reuse.sessionId === resource.sessionId &&
      reuse.instanceKey === resource.incarnation
    );
  return (
    resource.kind === "simulator" &&
    frame.kind === "video" &&
    frame.unit === "jpeg" &&
    resource.incarnation === reuse.instanceKey
  );
}

type ViewerCallbacks<F> = {
  onServerFrame: (frame: F, bytes: Uint8Array | null) => void;
  onConnectionStatus: StatusChangeHandler;
};

/** The stream opens at reservation. Its existing controller takes the same
 * client at confirmation, including the codec header and first frame. */
function prepareViewer<
  F extends BrowserScreencastServerFrame | SimulatorStreamServerFrame,
  C extends { close(): void },
>(
  pane: PanePreparation<FrameTile>,
  key: string,
  start: (callbacks: ViewerCallbacks<F>) => C,
): (target: ViewerCallbacks<F>) => C {
  let target: ViewerCallbacks<F> | null = null;
  const pending: Array<(callbacks: ViewerCallbacks<F>) => void> = [];
  let bytesHeld = 0;
  let first: number | null = null;
  let confirmed = false;
  let connected = false;
  const { signal, opening, fail } = pane;
  const deliver = (
    send: (callbacks: ViewerCallbacks<F>) => void,
    bytes: number,
  ) => {
    if (target !== null && pending.length === 0) return send(target);
    bytesHeld += bytes;
    if (pending.length >= 64 || bytesHeld > 8 * 1024 * 1024) return fail();
    pending.push(send);
  };
  function confirm(frame: OpenViewConfirmation) {
    if (
      confirmed ||
      first === null ||
      frame.subscriberId !== pane.subscriberId ||
      frame.binding.attemptId !== pane.binding.attemptId ||
      frame.binding.viewId !== pane.binding.viewId ||
      frame.cut.revision !== String(first) ||
      frame.cut.empty ||
      frame.readId !== null
    )
      return fail();
    confirmed = true;
    pane.apply(pane.subscriberId, frame.cut, signal);
    opening.confirm(frame);
  }

  function acceptMedia(frame: Media, bytes: Uint8Array | null): boolean {
    if (!("provenance" in frame) || bytes === null || bytes.byteLength === 0) {
      fail();
      return false;
    }
    if (
      frame.provenance.replaySeed ||
      (frame.kind === "video" && frame.unit === "seed")
    ) {
      // Return replay credit without presenting the source's previous frame.
      if (frame.kind === "frame")
        queueMicrotask(() => {
          if (
            !signal.aborted &&
            opening.permits() &&
            client instanceof BrowserScreencastStreamClient
          )
            client.sendClientFrame({
              kind: "ack",
              hasBinaryPayload: false,
              sequence: frame.sequence,
            });
        });
      return false;
    }
    if (frame.kind === "video" && frame.unit === "description") return true;
    const reuse = frame.provenance.reuse;
    first ??= frame.kind === "frame" ? frame.sequence : (reuse?.sequence ?? 1);
    if (reuse === null) dropLastView(key);
    else if (!matchesViewer(pane, frame, reuse)) {
      fail();
      return false;
    }
    return true;
  }
  const client = start({
    onConnectionStatus(status, reason, retry, continuity) {
      if (signal.aborted) return;
      if (
        status === "reconnecting" ||
        status === "closed" ||
        continuity !== null ||
        (connected && status === "connecting")
      )
        return fail();
      if (status === "open") connected = true;
      deliver(
        (callbacks) =>
          callbacks.onConnectionStatus(status, reason, retry, continuity),
        0,
      );
    },
    onServerFrame(frame, bytes) {
      if (signal.aborted) return;
      if (frame.kind === "frameInvalidated") {
        dropLastView(key);
        if (!("cause" in frame) || !frame.cause || !opening.canAct())
          return fail();
      }
      if (
        !opening.permits() ||
        frame.kind === "failed" ||
        frame.kind === "complete" ||
        frame.kind === "error"
      )
        return fail();
      if (frame.kind === "openViewConfirmed") return confirm(frame);
      if (
        (frame.kind === "frame" || frame.kind === "video") &&
        !acceptMedia(frame, bytes)
      )
        return;
      deliver(
        (callbacks) => callbacks.onServerFrame(frame, bytes),
        bytes?.byteLength ?? 0,
      );
    },
  });
  const unsubscribe = subscribeFrameGeneration(fail);
  const release = () => {
    unsubscribe();
    target = null;
    pending.length = 0;
    prepared.delete(signal);
    client.close();
    if (signal.reason !== "left") dropLastView(key);
  };
  if (signal.aborted) release();
  else signal.addEventListener("abort", release, { once: true });
  return (callbacks) => {
    if (signal.aborted || !confirmed || !opening.permits()) return client;
    // The controller must hold the client before processing status and
    // sending frame acknowledgments. Only the final mount may drain it.
    target = callbacks;
    queueMicrotask(() => {
      if (target !== callbacks) return;
      for (const send of pending) {
        if (signal.aborted || !opening.permits()) break;
        send(callbacks);
      }
      pending.length = 0;
      bytesHeld = 0;
    });
    return client;
  };
}

export function prepareFrameOpening(pane: PanePreparation<FrameTile>): void {
  const { node, request, signal, client } = pane;
  if (
    signal.aborted ||
    request.hostId !== node.hostId ||
    request.epicId !== pane.epicId ||
    prepared.has(signal)
  )
    return pane.fail();
  const account = useAuthStore.getState().contextMetadata?.userId ?? null;
  const key = JSON.stringify([
    account,
    request.environmentId,
    request.home,
    request.windowId,
    request.paneId,
    pane.epicId,
    node.hostId,
    node.type,
    node.instanceId,
    node.id,
    request.resource,
  ]);
  const start = lastViewClock();
  const opening = {
    binding: pane.binding,
    canAct: () => !signal.aborted && pane.opening.canAct(),
  };
  const resource = request.resource;
  const remember = (value: Prepared) => {
    if (!signal.aborted) prepared.set(signal, value);
  };
  if (node.type === "browser-session") {
    if (
      node.pending !== undefined ||
      resource.kind !== "browser" ||
      resource.sessionId !== node.sessionId ||
      resource.incarnation !== node.tabId
    )
      return pane.fail();
    const { maxWidth, maxHeight, quality } = screencastProfile();
    const viewerId = JSON.stringify([request.windowId, node.instanceId]);
    const attach = prepareViewer<
      BrowserScreencastServerFrame,
      BrowserScreencastStreamClient
    >(
      pane,
      key,
      (callbacks) =>
        new BrowserScreencastStreamClient({
          wsStreamClient: client,
          opening,
          callbacks,
          scope: { kind: "epic", epicId: pane.epicId },
          sessionId: node.sessionId,
          tabId: node.tabId,
          viewerId,
          maxWidth,
          maxHeight,
          quality,
          format: "jpeg",
          role: "tile",
          handoffToken: handoffTokenFor(node),
        }),
    );
    remember({ kind: "browser", key, start, account, viewerId, attach });
  } else {
    if (
      resource.kind !== "simulator" ||
      resource.sessionId !== node.simulatorId ||
      resource.incarnation !== node.instanceKey
    )
      return pane.fail();
    const attach = prepareViewer<
      SimulatorStreamServerFrame,
      SimulatorStreamClient
    >(
      pane,
      key,
      (callbacks) =>
        new SimulatorStreamClient({
          wsStreamClient: client,
          opening,
          callbacks,
          epicId: pane.epicId,
          simulatorId: node.simulatorId,
        }),
    );
    remember({ kind: "simulator", key, start, account, attach });
  }
}
