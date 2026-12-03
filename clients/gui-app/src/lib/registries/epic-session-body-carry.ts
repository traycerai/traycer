import { hasOpenBodyWrite } from "@/stores/epics/open-epic/runtime/worker/proved-body-sources";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  ArtifactBodyCarryManifest,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { appLogger } from "@/lib/logger";
import {
  withUnansweredEdits,
  type ArtifactSeedRequirement,
} from "@/stores/epics/open-epic/runtime/artifact-seed-coverage";
import {
  liveHandleHasUnsyncedEdits,
  type HeldArtifactBody,
  type OpenEpicSessionRegistry,
} from "@/stores/epics/open-epic/session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/** A new tile mount asks a terminally refused successor to serve the body again. */
export function observeArtifactBodyEditorMount(
  artifactId: string,
  active: OpenEpicStoreHandle,
  heldSource: OpenEpicStoreHandle | undefined,
): (() => void) | undefined {
  if (heldSource === undefined) return active.observeMountedBody?.(artifactId);
  const stop = heldSource.observeMountedBody?.(artifactId);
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

type SeedRequirements = ArtifactBodyCarryManifest["seedRequirements"];

async function captureSeedRequirements(
  read: () => Promise<SeedRequirements> | undefined,
  epicId: string,
): Promise<SeedRequirements> {
  try {
    return await read();
  } catch (cause: unknown) {
    appLogger.error(
      "[open-epic] could not capture outgoing body coverage",
      { epicId },
      cause,
    );
    return undefined;
  }
}

function heldRequirementReader({
  artifactId,
  binding,
  outgoing,
  source,
  ownsBinding,
  requirements,
}: {
  readonly artifactId: string;
  readonly binding: WriteBinding | undefined;
  readonly outgoing: OpenEpicStoreHandle;
  readonly source: { readonly docGuid: string; readonly attachment: string };
  readonly ownsBinding: () => boolean;
  readonly requirements: Promise<SeedRequirements>;
}): HeldArtifactBody["readRequirement"] {
  const select = (
    captured: SeedRequirements,
  ): ArtifactSeedRequirement | null => {
    const requirement = captured?.find(
      (cut) =>
        cut.artifactId === artifactId &&
        cut.sourceDocGuid === source.docGuid &&
        cut.sourceAttachment === source.attachment &&
        (cut.receipt !== null || cut.coveredUpdate !== null),
    );
    return captured === undefined || requirement === undefined
      ? null
      : withUnansweredEdits(requirement, captured);
  };
  const initial = requirements.then(select);
  let recovered: Promise<ArtifactSeedRequirement | null> | null = null;

  return async (isCurrent) => {
    const ownsAttempt = () => isCurrent() && ownsBinding();
    if (!ownsAttempt()) return null;
    const requirement = await initial;
    if (!ownsAttempt()) return null;
    if (requirement !== null) return requirement;
    if (binding === undefined) return null;

    // Only a live successor proof asks for recovery. A failed read leaves
    // the exact held row in custody until another such proof arrives.
    const pending = (recovered ??= captureSeedRequirements(
      () => outgoing.readScopedBodySeedRequirements?.(artifactId),
      outgoing.epicId,
    ).then(select));
    const fresh = await pending;
    if (fresh === null && recovered === pending) recovered = null;
    return ownsAttempt() ? fresh : null;
  };
}

/** Whether a computer was given edits of an older session, and never answered. */
function awaitsAnswer(
  registry: OpenEpicSessionRegistry,
  epicId: string,
  artifactId: string,
): boolean {
  return registry
    .bodyCarrySources(epicId)
    .some((source) =>
      hasOpenBodyWrite({ source, artifactId, successorDocGuid: null }),
    );
}

function holdMountedBodies(
  registry: OpenEpicSessionRegistry,
  outgoing: OpenEpicStoreHandle,
  mounted: readonly string[],
): HeldArtifactBody[] {
  const readRequirements = outgoing.readBodySeedRequirements;
  const retainMountedBody = outgoing.retainMountedBody;
  const binding = outgoing.getBodyWriteBinding?.();
  const ownsBinding = () => outgoing.getBodyWriteBinding?.() === binding;
  if (readRequirements === undefined || retainMountedBody === undefined)
    return [];

  let requirements: Promise<SeedRequirements> | undefined;
  const held: HeldArtifactBody[] = [];
  const state = outgoing.store.getState();
  for (const artifactId of mounted) {
    if (state.getArtifactFragment(artifactId) === null) continue;
    const lease = retainMountedBody(
      artifactId,
      awaitsAnswer(registry, outgoing.epicId, artifactId),
    );
    if (lease === null) continue;
    // Capture after replacement detaches the old transport.
    requirements ??= Promise.resolve().then(() =>
      captureSeedRequirements(readRequirements, outgoing.epicId),
    );
    held.push({
      artifactId,
      source: outgoing,
      ownsBinding,
      readRequirement: heldRequirementReader({
        artifactId,
        binding,
        outgoing,
        source: lease.target,
        ownsBinding,
        requirements,
      }),
      release: lease.release,
    });
  }
  return held;
}

/**
 * The bodies of `outgoing` that stay shown until the next server's copy can
 * take them. From one computer straight to another only one with unconfirmed
 * work: the first computer may have it on its disk, and no other server has it.
 */
function bodiesToHold(
  registry: OpenEpicSessionRegistry,
  outgoing: OpenEpicStoreHandle,
  crossesPool: boolean,
): readonly string[] {
  const alreadyHeld = new Set(
    registry.heldArtifactBodies(outgoing.epicId).map((body) => body.artifactId),
  );
  return (outgoing.mountedBodyIds?.() ?? []).filter(
    (artifactId) =>
      !alreadyHeld.has(artifactId) &&
      (crossesPool ||
        outgoing.mountedBodyOwesUnacknowledgedWork?.(artifactId) === true ||
        awaitsAnswer(registry, outgoing.epicId, artifactId)),
  );
}

/** Whether `outgoing` has work of a kind that this move carries. */
function leavesWork(
  outgoing: OpenEpicStoreHandle,
  carries: { readonly unsynced: boolean; readonly confirmed: boolean },
): boolean {
  return (
    (carries.unsynced &&
      liveHandleHasUnsyncedEdits(outgoing.store.getState())) ||
    (carries.confirmed && outgoing.hasAcknowledgedBodyCarry?.() === true)
  );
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
  const ownsOutgoing = outgoing !== null && outgoing.userId === userId;
  const crossesPool =
    ownsOutgoing &&
    (outgoing.hostId === POOL_HOST_ID || successor.hostId === POOL_HOST_ID);
  const changesServer =
    crossesPool || (ownsOutgoing && outgoing.hostId !== successor.hostId);
  const heldBodies = changesServer
    ? holdMountedBodies(
        registry,
        outgoing,
        bodiesToHold(registry, outgoing, crossesPool),
      )
    : [];
  const keepsOutgoing =
    heldBodies.length > 0 ||
    (ownsOutgoing &&
      leavesWork(outgoing, {
        unsynced: changesServer || hasInheritedSources,
        confirmed: crossesPool || hasInheritedSources,
      }));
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
