import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  liveHandleHasUnsyncedEdits,
  type HeldArtifactBody,
  type OpenEpicSessionRegistry,
} from "@/stores/epics/open-epic/session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * A tile shows the artifact's body, rendered as `kind`. A new mount asks for a
 * body that was refused for good to be served again. That covers a successor
 * that refused it, and a document that ended while it still owed typed words:
 * its body is kept, so the tile that opens it again takes no new lease and
 * nothing else would ask.
 */
export function observeArtifactBodyEditorMount(
  artifactId: string,
  kind: string,
  active: OpenEpicStoreHandle,
  heldSource: OpenEpicStoreHandle | undefined,
): (() => void) | undefined {
  const stop = (heldSource ?? active).observeMountedBody?.(artifactId, kind);
  const state = active.store.getState();
  if (state.artifactRooms.stateByArtifactId[artifactId] === "unavailable") {
    state.retryArtifactBody(artifactId);
  }
  return stop;
}

interface BodyCarryReservation {
  readonly keepsOutgoing: boolean;
  readonly heldBodies: readonly HeldArtifactBody[];
  readonly start: () => void;
  readonly cancel: () => void;
}

function holdMountedBodies(
  outgoing: OpenEpicStoreHandle,
  alreadyHeld: ReadonlySet<string>,
): HeldArtifactBody[] {
  const retainMountedBody = outgoing.retainMountedBody;
  const binding = outgoing.getBodyWriteBinding?.();
  const ownsBinding = () => outgoing.getBodyWriteBinding?.() === binding;
  const mounted = (outgoing.mountedBodyIds?.() ?? []).filter(
    (id) => !alreadyHeld.has(id),
  );
  if (retainMountedBody === undefined) return [];

  const held: HeldArtifactBody[] = [];
  const state = outgoing.store.getState();
  for (const artifactId of mounted) {
    if (state.getArtifactFragment(artifactId) === null) continue;
    const lease = retainMountedBody(artifactId);
    if (lease === null) continue;
    held.push({
      artifactId,
      source: outgoing,
      sourceRecord: outgoing.confirmedArtifactRecord?.(artifactId) ?? null,
      binding,
      ownsBinding,
      release: lease.release,
    });
  }
  return held;
}

export function reserveEpicSessionBodyCarry(
  registry: OpenEpicSessionRegistry,
  outgoing: OpenEpicStoreHandle | null,
  successor: OpenEpicStoreHandle,
): BodyCarryReservation | null {
  const { epicId, userId } = successor;
  if (userId === null) return null;
  const hasInheritedSources = registry
    .bodyCarrySources(epicId)
    .some((source) => source.userId === userId);
  const carriesBodies =
    outgoing?.userId === userId &&
    (hasInheritedSources ||
      outgoing.hostId === successor.hostId ||
      outgoing.hostId === POOL_HOST_ID ||
      successor.hostId === POOL_HOST_ID);
  const heldBodies = carriesBodies
    ? holdMountedBodies(
        outgoing,
        new Set(
          registry.heldArtifactBodies(epicId).map((body) => body.artifactId),
        ),
      )
    : [];
  const keepsOutgoing =
    carriesBodies &&
    (heldBodies.length > 0 ||
      outgoing.hasPendingBodyApplication?.() === true ||
      liveHandleHasUnsyncedEdits(outgoing.store.getState()) ||
      outgoing.hasAcknowledgedBodyCarry?.() === true);
  if (!keepsOutgoing && !hasInheritedSources) return null;
  return {
    keepsOutgoing,
    heldBodies,
    start: () => registry.startBodyCarryDiscovery(successor),
    cancel: () => {
      for (const body of heldBodies) body.release();
    },
  };
}
