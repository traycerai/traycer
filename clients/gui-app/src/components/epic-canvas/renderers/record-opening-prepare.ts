import type { z } from "zod";
import { canvasSubscribeV11 } from "@traycer/protocol/host/epic/canvas-subscribe";
import { RecordsCanvasLayoutStore } from "@/components/canvas-artifact/records-canvas-layout-store";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { bindOpeningArtifact } from "@traycer-clients/shared/replica-runtime/worker/artifact-opening";
import {
  communicationGraphOpeningCut,
  type HostCommunicationGraphCloudFeedCursor,
  hostCommunicationGraphCloudFeedSubscribeV12,
} from "@traycer/protocol/host/epic/communication-graph";
import type {
  OpenViewConfirmation,
  OpenViewCut,
} from "@traycer/protocol/host/open-view";
import {
  CommGraphCloudSubscriptionManager,
  type CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { dropCommGraphRowOpenKeys } from "@/stores/epics/comm-graph-row-open-store";
import { reconcilePrunedCommGraphTimelineRows } from "@/stores/epics/comm-graph-timeline-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { PanePreparation } from "../opening/selected-pane";

function confirm(
  pane: PanePreparation,
  cut: OpenViewCut,
  frame: OpenViewConfirmation,
  install: () =>
    | OpenEpicStoreHandle
    | CommGraphCloudSubscriptionManager
    | RecordsCanvasLayoutStore,
) {
  if (pane.signal.aborted || !pane.opening.permits()) return;
  if (
    frame.subscriberId !== pane.subscriberId ||
    frame.binding.attemptId !== pane.binding.attemptId ||
    frame.binding.viewId !== pane.binding.viewId ||
    frame.readId !== null ||
    frame.cut.revision !== cut.revision ||
    frame.cut.anchor !== cut.anchor ||
    frame.cut.empty !== cut.empty ||
    frame.cut.window !== cut.window ||
    frame.cut.anchorOrdinal !== cut.anchorOrdinal
  )
    return pane.fail();
  pane.opening.confirmApplied(frame, () => {
    pane.apply(pane.subscriberId, cut, install());
  });
}

const acquiring = new WeakSet<AbortSignal>();

export function openRecordsCanvas(
  pane: PanePreparation,
  handle: OpenEpicStoreHandle,
) {
  const { client, signal, request, node, binding, opening, epicId, fail } =
    pane;
  if (signal.aborted || acquiring.has(signal)) return;
  const state = handle.store.getState();
  if (
    node.type !== "canvas" ||
    request.resource.kind !== "artifact" ||
    !request.resource.canvas ||
    request.resource.artifactId !== node.id ||
    state.artifacts.byId[node.id]?.kind !== "canvas" ||
    !client.subscribeAtVersion ||
    !opening.permits()
  )
    return fail();
  acquiring.add(signal);
  const session = client.subscribeAtVersion(
    "canvas.subscribe",
    canvasSubscribeV11.schemaVersion,
    {
      epicId,
      artifactId: node.id,
      opening: binding,
    },
  );
  const permits = () => !signal.aborted && opening.permits();
  const store = new RecordsCanvasLayoutStore(
    {
      session,
      permits,
      canAct: () => !signal.aborted && opening.canAct(),
      confirm: (current, cut, frame) =>
        confirm(pane, cut, frame, () => current),
      fail,
    },
    epicId,
    node.id,
  );
  if (!permits()) store.dispose();
  else signal.addEventListener("abort", () => store.dispose(), { once: true });
}

export function openRecordBody(
  pane: PanePreparation,
  handle: OpenEpicStoreHandle,
) {
  const { signal, request, client, opening, epicId, fail } = pane;
  const { resource } = request;
  if (
    resource.kind !== "artifact" ||
    resource.read ||
    signal.aborted ||
    acquiring.has(signal)
  )
    return;
  acquiring.add(signal);
  const id = resource.artifactId;
  const state = handle.store.getState();
  if (
    handle.epicId !== epicId ||
    handle.userId !== signedInUserId(useAuthStore.getState()) ||
    handle.hostId !== (request.hostId ?? POOL_HOST_ID) ||
    state.installedArm !== "lanes" ||
    state.artifacts.byId[id]?.kind !== pane.node.type
  )
    return fail();
  let resident = false;
  let seed: {
    guid: string;
    cut: OpenViewCut;
    previous: number | undefined;
  } | null = null;
  let confirmation: OpenViewConfirmation | null = null;
  let complete = false;
  function installed() {
    if (complete || signal.aborted || !confirmation || !seed || !resident)
      return;
    const current = handle.store.getState();
    const rooms = current.artifactRooms;
    const generation = rooms.bodyGenerationByArtifactId?.[id];
    if (current.artifacts.byId[id]?.kind !== pane.node.type) return fail();
    if (
      generation === undefined ||
      generation === seed.previous ||
      rooms.docGuidByArtifactId?.[id] !== seed.guid ||
      current.isArtifactBodyReconnecting(id) ||
      current.getArtifactBodyAvailability(id) !== "ready" ||
      !current.getArtifactFragment(id)
    )
      return;
    confirm(pane, seed.cut, confirmation, () => {
      complete = true;
      stop();
      return handle;
    });
  }
  const stop = handle.store.subscribe(installed);
  signal.addEventListener("abort", stop, { once: true });
  bindOpeningArtifact(client, {
    epicId,
    artifactId: id,
    signal,
    opening,
    fail,
    generation: () =>
      handle.store.getState().artifactRooms.bodyGenerationByArtifactId?.[id],
    seed(guid, cut, previous) {
      if (!complete) seed = { guid, cut, previous };
    },
    confirm(frame) {
      confirmation = frame;
      installed();
    },
  });
  if (!opening.permits()) return;
  const lease = state.acquireResidentArtifactBodyLease(id, "immediate");
  signal.addEventListener("abort", lease.release, { once: true });
  void lease.resident
    .then(() => {
      resident = true;
      installed();
    })
    .catch(() => {
      if (!signal.aborted) fail();
    });
}

interface Relay {
  pane: PanePreparation | null;
  checked: boolean;
  readonly manager: CommGraphCloudSubscriptionManager;
}
// Retain one detached, previously verified cursor per account for a relay
// retry. No UI gets the rows until the replacement returns its own checkpoint.
const retry = new WeakMap<
  object,
  { key: string; until: number; relay: Relay; expiry: number }
>();

function rememberRelay(account: object, key: string, relay: Relay) {
  const old = retry.get(account);
  if (old) {
    window.clearTimeout(old.expiry);
    old.relay.manager.dispose();
  }
  const until = performance.now() + 15_000;
  const expiry = window.setTimeout(() => {
    retry.delete(account);
    relay.manager.dispose();
  }, 15_000);
  retry.set(account, { key, relay, until, expiry });
}

function resumedOrEmpty(
  cursor: HostCommunicationGraphCloudFeedCursor | null,
  since: HostCommunicationGraphCloudFeedCursor | null,
  head: number,
) {
  if (!cursor) return head === 0 && since === null;
  return (
    since !== null &&
    head >= cursor.ingestVersion &&
    cursor.ingestVersion === since.ingestVersion &&
    cursor.eventId === since.eventId
  );
}

type GraphData = Extract<
  z.infer<typeof hostCommunicationGraphCloudFeedSubscribeV12.serverFrameSchema>,
  { kind: "availability" | "snapshot" | "event" | "caughtUp" }
>;

function applyGraphData(
  request: CommGraphCloudSubscriptionRequest,
  frame: GraphData,
  since: HostCommunicationGraphCloudFeedCursor | null,
): OpenViewCut | null {
  const { handlers, epicId } = request;
  handlers.onStatus("live");
  if (frame.kind === "availability") {
    handlers.onAvailability(frame.availability);
    return null;
  }
  if (frame.kind === "caughtUp") {
    handlers.onCaughtUp(frame.cursor, frame.headVersion);
    return resumedOrEmpty(frame.cursor, since, frame.headVersion)
      ? communicationGraphOpeningCut(epicId, frame.headVersion, frame.cursor)
      : null;
  }
  if (frame.kind === "snapshot")
    handlers.onSnapshot(
      frame.events,
      frame.headVersion,
      frame.frontier ?? null,
    );
  else handlers.onEvent(frame.event);
  const last = frame.kind === "snapshot" ? frame.events.at(-1) : frame.event;
  if (!last) return null;
  const head =
    frame.kind === "snapshot" ? frame.headVersion : last.ingestVersion;
  return resumedOrEmpty(last, request.readSinceCursor(), head)
    ? communicationGraphOpeningCut(epicId, head, last)
    : null;
}

function openRelay(relay: Relay, request: CommGraphCloudSubscriptionRequest) {
  const pane = relay.pane;
  if (!pane || pane.signal.aborted || !pane.client.subscribeAtVersion)
    throw new Error("Graph relay unavailable");
  const { epicId } = request;
  const sinceCursor = request.readSinceCursor();
  const session = pane.client.subscribeAtVersion(
    "host.communicationGraph.subscribe",
    hostCommunicationGraphCloudFeedSubscribeV12.schemaVersion,
    { epicId, sinceCursor, opening: pane.binding },
  );
  const attached = () => relay.pane === pane && !pane.signal.aborted;
  const active = () => attached() && pane.opening.permits();
  let applied: OpenViewCut | null = null;
  session.onServerFrame((envelope) => {
    if (!active()) return;
    const result =
      hostCommunicationGraphCloudFeedSubscribeV12.serverFrameSchema.safeParse(
        envelope,
      );
    if (!result.success) return pane.fail();
    const frame = result.data;
    if ("epicId" in frame && frame.epicId !== epicId) return pane.fail();
    if (frame.kind === "openViewConfirmed") {
      if (!applied) return pane.fail();
      confirm(pane, applied, frame, () => {
        relay.checked = true;
        return relay.manager;
      });
      return;
    }
    if (frame.kind === "connectionState") return pane.fail();
    if (frame.kind === "pong") return;
    const cut = applyGraphData(request, frame, sinceCursor);
    applied ??= cut;
  });
  session.onStatusChange((status) => {
    if (attached() && (status === "closed" || status === "reconnecting"))
      pane.fail();
  });
  return { close: () => session.close() };
}

function createRelay(epicId: string): Relay {
  const relay: Relay = {
    pane: null,
    checked: false,
    manager: new CommGraphCloudSubscriptionManager(
      epicId,
      (request) => openRelay(relay, request),
      (keys) => {
        if (relay.checked) {
          dropCommGraphRowOpenKeys(epicId, keys);
          reconcilePrunedCommGraphTimelineRows(epicId, keys);
        }
      },
      0,
    ),
  };
  return relay;
}

function matchesRecord({ node, epicId, request }: PanePreparation) {
  if (epicId !== request.epicId) return false;
  const { resource } = request;
  switch (node.type) {
    case "comm-graph":
      return node.epicId === epicId && resource.kind === "graph";
    case "deleted-artifacts":
      return node.epicId === epicId && resource.kind === "deleted";
    case "blank":
      return resource.kind === "blank";
    default:
      return (
        [
          "canvas",
          "file",
          "html",
          "spec",
          "story",
          "review",
          "ticket",
        ].includes(node.type) &&
        resource.kind === "artifact" &&
        "id" in node &&
        resource.artifactId === node.id &&
        !!resource.read === (node.type === "html" || node.type === "file")
      );
  }
}
export function prepareRecordOpening(pane: PanePreparation) {
  if (!matchesRecord(pane)) return pane.fail();
  if (pane.request.resource.kind !== "graph") return;
  const account = useAuthStore.getState().contextMetadata;
  if (!account || !pane.client.subscribeAtVersion) return pane.fail();
  const { windowId, paneId, home, hostId } = pane.request;
  const key = JSON.stringify([windowId, paneId, pane.epicId, home]);
  const cached = retry.get(account);
  retry.delete(account);
  if (cached) window.clearTimeout(cached.expiry);
  const validCache = cached?.key === key && cached.until > performance.now();
  if (!validCache) cached?.relay.manager.dispose();
  const relay = validCache ? cached.relay : createRelay(pane.epicId);
  relay.pane = pane;
  relay.manager.setRelayHostIds([hostId ?? POOL_HOST_ID]);
  pane.signal.addEventListener(
    "abort",
    () => {
      relay.pane = null;
      relay.manager.detach();
      if (pane.signal.reason === "unavailable" && relay.checked)
        rememberRelay(account, key, relay);
      else relay.manager.dispose();
      relay.checked = false;
    },
    { once: true },
  );
  relay.manager.attach();
}
