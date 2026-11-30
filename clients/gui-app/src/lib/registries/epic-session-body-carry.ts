import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  ArtifactBodyCarryManifest,
  ArtifactBodyTakeoverSeed,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { appLogger } from "@/lib/logger";
import {
  seedCoversOutgoingBody,
  type ArtifactSeedRequirement,
} from "@/stores/epics/open-epic/runtime/artifact-seed-coverage";
import {
  isUncoveredBodyCarry as isUncovered,
  markBodyCarryCovered as markCovered,
} from "@/stores/epics/open-epic/runtime/worker/body-carry-coverage";
import {
  authoredBodyCarry,
  type CapturedBodyCarryManifest,
} from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import {
  liveHandleHasUnsyncedEdits,
  type HeldArtifactBody,
  type OpenEpicSessionRegistry,
} from "@/stores/epics/open-epic/session-registry";
import type {
  OpenEpicBodyCarryPin,
  OpenEpicBodyCarryPlacement,
  OpenEpicBodyCarryScope,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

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
  const select = (captured: SeedRequirements): ArtifactSeedRequirement | null =>
    captured?.find(
      (cut) =>
        cut.artifactId === artifactId &&
        cut.sourceDocGuid === source.docGuid &&
        cut.sourceAttachment === source.attachment &&
        (cut.receipt !== null || cut.coveredUpdate !== null),
    ) ?? null;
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

function holdMountedBodies(
  outgoing: OpenEpicStoreHandle,
  alreadyHeld: ReadonlySet<string>,
): HeldArtifactBody[] {
  const readRequirements = outgoing.readBodySeedRequirements;
  const binding = outgoing.getBodyWriteBinding?.();
  const ownsBinding = () => outgoing.getBodyWriteBinding?.() === binding;
  const mounted = (outgoing.mountedBodyIds?.() ?? []).filter(
    (id) => !alreadyHeld.has(id),
  );
  if (readRequirements === undefined || mounted.length === 0) return [];

  // The worker read is posted after replacement detaches the old transport.
  const requirements = Promise.resolve().then(() =>
    captureSeedRequirements(readRequirements, outgoing.epicId),
  );
  const held: HeldArtifactBody[] = [];
  const state = outgoing.store.getState();
  for (const artifactId of mounted) {
    if (state.getArtifactFragment(artifactId) === null) continue;
    const source = outgoing.mountedBodyTarget?.(artifactId) ?? null;
    if (source === null) continue;
    const lease = state.acquireResidentArtifactBodyLease(
      artifactId,
      "immediate",
    );
    void lease.resident.catch(() => undefined);
    held.push({
      artifactId,
      source: outgoing,
      ownsBinding,
      readRequirement: heldRequirementReader({
        artifactId,
        binding,
        outgoing,
        source,
        ownsBinding,
        requirements,
      }),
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
  if (userId === null || successor.reserveBodyCarry === undefined) return null;
  const reserve = successor.reserveBodyCarry;
  const inherited = registry
    .bodyCarrySources(epicId)
    .filter((source) => source.userId === userId);
  const previousHolds = registry.heldArtifactBodies(epicId);
  const ownsOutgoing = outgoing !== null && outgoing.userId === userId;
  const crossesPool =
    ownsOutgoing &&
    (outgoing.hostId === POOL_HOST_ID || successor.hostId === POOL_HOST_ID);

  const heldBodies = crossesPool
    ? holdMountedBodies(
        outgoing,
        new Set(previousHolds.map((body) => body.artifactId)),
      )
    : [];
  // An intermediate successor can hold edits made against a placed carry
  // while its predecessor still awaits coverage. Keep that tail on the next
  // replacement, including one between computers.
  const continuesCarry = crossesPool || inherited.length > 0;
  const keepsOutgoing =
    ownsOutgoing &&
    (heldBodies.length > 0 ||
      (continuesCarry &&
        liveHandleHasUnsyncedEdits(outgoing.store.getState())));
  const sources = keepsOutgoing ? [...inherited, outgoing] : inherited;
  const allHolds = [...previousHolds, ...heldBodies];
  if (sources.length === 0 && allHolds.length === 0) return null;
  const heldArtifactIds = new Set(allHolds.map((body) => body.artifactId));

  const abort = new AbortController();
  const releases = new Map<string, () => void>();
  const heldProbes = new Map<string, () => void>();
  const claimed = new Set<string>();
  const legacyEpochs = new Map<string, object>();
  const pendingByArtifact = new Map<string, number>();
  const ownsSuccessor = () =>
    !abort.signal.aborted && registry.peek(epicId) === successor;
  const ownsSource = (source: OpenEpicStoreHandle) =>
    ownsSuccessor() && registry.bodyCarrySources(epicId).includes(source);
  const scope =
    heldArtifactIds.size === 0 ? undefined : { exclude: heldArtifactIds };
  const placements = readPlacements(sources, scope, undefined);
  reserve(placements);

  const registryDrives = (artifactId: string): boolean => {
    if (!registry.hasBodyProgress(epicId, artifactId)) return false;
    claimed.add(artifactId);
    legacyEpochs.delete(artifactId);
    pendingByArtifact.delete(artifactId);
    return true;
  };

  function legacyEpoch(artifactId: string): object {
    const epoch = legacyEpochs.get(artifactId) ?? {};
    legacyEpochs.set(artifactId, epoch);
    return epoch;
  }

  function ownsLegacyEpoch(artifactId: string, epoch: object): boolean {
    return (
      ownsSuccessor() &&
      !registryDrives(artifactId) &&
      legacyEpochs.get(artifactId) === epoch
    );
  }

  async function readPlacements(
    origins: readonly OpenEpicStoreHandle[],
    roomScope: OpenEpicBodyCarryScope | undefined,
    exactEpoch: object | undefined,
  ): Promise<readonly OpenEpicBodyCarryPlacement[]> {
    const captured = await Promise.all(
      origins.map((source) => readSource(source, roomScope, exactEpoch)),
    );
    const pending = captured
      .flat()
      .filter((carry) => carry.isCurrent?.() !== false);
    for (const { artifactId } of pending) {
      pendingByArtifact.set(
        artifactId,
        (pendingByArtifact.get(artifactId) ?? 0) + 1,
      );
    }
    return pending;
  }

  function leasePendingPlacement(
    artifactId: string,
    retention: "immediate" | "linger",
  ): void {
    if (releases.has(artifactId) || registryDrives(artifactId)) return;
    const lease = successor.store
      .getState()
      .acquireResidentArtifactBodyLease(artifactId, retention);
    const release = () => {
      releases.delete(artifactId);
      lease.release();
    };
    releases.set(artifactId, release);
    void lease.resident.catch(release);
  }

  function markArtifactPlacementCovered(artifactId: string): void {
    const count = pendingByArtifact.get(artifactId);
    if (count === undefined) return;
    if (count > 1) {
      pendingByArtifact.set(artifactId, count - 1);
      return;
    }
    pendingByArtifact.delete(artifactId);
    releases.get(artifactId)?.();
  }

  async function captureSource(
    source: OpenEpicStoreHandle,
    scope: OpenEpicBodyCarryScope | undefined,
    signal: AbortSignal,
  ): Promise<{
    readonly manifest: CapturedBodyCarryManifest;
    readonly cut: OpenEpicBodyCarryPin;
  } | null> {
    let binding: WriteBinding | undefined;
    for (;;) {
      const cut = source.pinBodyCarry?.(signal, scope);
      if (
        cut === undefined ||
        (binding !== undefined && cut.binding !== binding)
      )
        return null;
      binding = cut.binding;
      const manifest = await cut.manifest;
      if (signal.aborted || !ownsSource(source) || !cut.isBindingCurrent())
        return null;
      if (cut.isCurrent()) return { manifest, cut };
    }
  }

  async function readSource(
    source: OpenEpicStoreHandle,
    scope: OpenEpicBodyCarryScope | undefined,
    exactEpoch: object | undefined,
  ): Promise<readonly OpenEpicBodyCarryPlacement[]> {
    try {
      const captured = await captureSource(source, scope, abort.signal);
      if (captured === null) return [];
      const { manifest, cut } = captured;
      const outstanding = manifest.bodies
        .map((capture, position) => ({ capture, position }))
        .filter(({ capture }) => isUncovered(source, cut.binding, capture));
      const pending = outstanding.filter(
        ({ capture: { artifactId } }) =>
          scope?.exclude?.has(artifactId) !== true &&
          !registryDrives(artifactId),
      );
      let remaining = outstanding.length;
      const retireWhenCovered = () => {
        if (remaining !== 0 || !cut.isCurrent() || !ownsSource(source)) return;
        if (scope?.artifactId !== undefined) {
          void retireCoveredSource(source).catch(reportRetirementFailure);
        } else if (manifest.complete) {
          registry.retireCoveredBodyCarrySource(source, successor);
        }
      };
      retireWhenCovered();
      return pending.map(({ capture, position }) => {
        const { artifactId } = capture;
        const epoch = exactEpoch ?? legacyEpoch(artifactId);
        const isCurrent = () =>
          ownsSource(source) &&
          cut.isBindingCurrent() &&
          ownsLegacyEpoch(artifactId, epoch);
        return {
          artifactId,
          source: capture.source,
          authored: authoredBodyCarry(capture, source, cut, position),
          isCurrent,
          covered: () => {
            if (!isCurrent()) return;
            markCovered(source, cut.binding, capture);
            markArtifactPlacementCovered(artifactId);
            remaining -= 1;
            retireWhenCovered();
          },
        };
      });
    } catch (cause: unknown) {
      appLogger.error(
        "[open-epic] could not capture carried edits",
        { epicId },
        cause,
      );
      return [];
    }
  }

  async function retireCoveredSource(
    source: OpenEpicStoreHandle,
  ): Promise<void> {
    const captured = await captureSource(source, undefined, abort.signal);
    if (
      captured !== null &&
      captured.manifest.complete &&
      !captured.manifest.bodies.some((body) =>
        isUncovered(source, captured.cut.binding, body),
      ) &&
      captured.cut.isCurrent() &&
      ownsSource(source)
    ) {
      registry.retireCoveredBodyCarrySource(source, successor);
    }
  }

  function reportRetirementFailure(cause: unknown): void {
    appLogger.error(
      "[open-epic] could not retire the covered body",
      { epicId },
      cause,
    );
  }

  async function joinHeldBody(
    body: HeldArtifactBody,
    seed: ArtifactBodyTakeoverSeed,
    operations: {
      readonly place: NonNullable<OpenEpicStoreHandle["placeHeldBodyCarry"]>;
      readonly seal: NonNullable<OpenEpicStoreHandle["sealBodyWriter"]>;
      readonly isCurrent: () => boolean;
      readonly ownsEpoch: () => boolean;
      readonly signal: AbortSignal;
    },
  ): Promise<"joined" | "retry" | "stop"> {
    const { place, seal, isCurrent, ownsEpoch, signal } = operations;
    const { artifactId } = body;
    let releaseWriter: (() => void) | undefined = seal(artifactId);
    const installation = { done: false };
    const unseal = () => {
      if (installation.done) return;
      const release = releaseWriter;
      releaseWriter = undefined;
      release?.();
    };
    try {
      if (signal.aborted) return "stop";
      signal.addEventListener("abort", unseal, { once: true });
      const relevant = registry
        .bodyCarrySources(epicId)
        .filter((source) => source.userId === userId);
      const cuts = await Promise.all(
        relevant.map(async (source) => ({
          source,
          captured: await captureSource(source, { artifactId }, signal),
        })),
      );
      if (
        !ownsSuccessor() ||
        cuts.some(({ captured }) => captured?.manifest.bodyComplete !== true)
      ) {
        return "stop";
      }
      const ownsCut = () =>
        isCurrent() &&
        body.ownsBinding() &&
        registry.heldArtifactBody(epicId, artifactId) === body &&
        cuts.every(({ captured }) => captured?.cut.isCurrent() === true);
      const retireSources = () => {
        for (const { source } of cuts) {
          void retireCoveredSource(source).catch((cause: unknown) => {
            appLogger.error(
              "[open-epic] could not retire the covered body",
              { epicId, artifactId },
              cause,
            );
          });
        }
      };
      let remaining = 0;
      const captures = cuts.flatMap(({ source, captured }) => {
        if (captured === null) return [];
        const { cut, manifest } = captured;
        return manifest.bodies
          .map((capture, position) => ({ capture, position }))
          .filter(({ capture }) => isUncovered(source, cut.binding, capture))
          .map(({ capture, position }) => ({
            artifactId,
            source: capture.source,
            authored: authoredBodyCarry(capture, source, cut, position),
            covered: () => {
              // The seed probe ends at adoption. Coverage still belongs to
              // this reservation and the exact captured source binding.
              if (
                !installation.done ||
                !ownsSource(source) ||
                !ownsEpoch() ||
                source.getBodyWriteBinding?.() !== cut.binding
              )
                return;
              markCovered(source, cut.binding, capture);
              remaining -= 1;
              markArtifactPlacementCovered(artifactId);
              if (remaining === 0) retireSources();
            },
          }));
      });
      remaining = captures.length;
      const adopted = await place(artifactId, seed, captures, {
        ownsCut,
        signal,
        adopt(publish) {
          if (!ownsCut()) return false;
          return registry.releaseHeldArtifactBody(body, successor, () => {
            installation.done = true;
            publish();
            if (!ownsSuccessor()) return;
            if (remaining === 0) {
              retireSources();
            } else {
              const pending = pendingByArtifact.get(artifactId) ?? 0;
              pendingByArtifact.set(artifactId, pending + remaining);
              // Keep the successor resident while its editor rebinds.
              leasePendingPlacement(artifactId, "linger");
            }
          });
        },
      });
      return adopted ? "joined" : "retry";
    } finally {
      signal.removeEventListener("abort", unseal);
      unseal();
    }
  }

  async function followHeldBody(body: HeldArtifactBody): Promise<void> {
    const { artifactId } = body;
    const readSeed = successor.readTakeoverSeed;
    const place = successor.placeHeldBodyCarry;
    const seal = body.source.sealBodyWriter;
    if (
      registryDrives(artifactId) ||
      readSeed === undefined ||
      place === undefined ||
      seal === undefined
    )
      return;

    const epoch = legacyEpoch(artifactId);
    const ownsEpoch = () => ownsLegacyEpoch(artifactId, epoch);
    const isCurrent = () =>
      !stopped &&
      ownsEpoch() &&
      registry.heldArtifactBody(epicId, artifactId) === body;
    const readNext = (generation: number | null) =>
      readSeed(artifactId, generation).catch((cause: unknown) => {
        if (ownsSuccessor()) {
          appLogger.error(
            "[open-epic] could not read a held body's seed",
            { epicId, artifactId },
            cause,
          );
        }
        return null;
      });
    let nextSeed = readNext(null);
    const lease = successor.store
      .getState()
      .acquireResidentArtifactBodyLease(artifactId, "linger");
    // A reset may leave the original hold editable while the target waits
    // for another seed. Only this body and this successor own this probe.
    let stopped = false;
    const probe = new AbortController();
    const stopProbe = () => {
      if (stopped) return;
      stopped = true;
      probe.abort();
      lease.release();
      if (heldProbes.get(artifactId) !== stopProbe) return;
      heldProbes.delete(artifactId);
      // Ownership of the existing watch transfers with the registry claim.
      if (!registryDrives(artifactId))
        void readSeed(artifactId, "release").catch(() => undefined);
    };
    heldProbes.set(artifactId, stopProbe);
    abort.signal.addEventListener("abort", stopProbe, { once: true });
    try {
      await lease.resident;
      const ownsHeldCut = () => isCurrent() && body.ownsBinding();
      while (isCurrent()) {
        const seed = await nextSeed;
        if (seed === null || !ownsHeldCut()) return;
        const requirement = await body.readRequirement(ownsHeldCut);
        if (!ownsHeldCut()) return;
        if (
          requirement !== null &&
          seedCoversOutgoingBody(requirement, seed.receipt, seed.update)
        ) {
          if (
            (await joinHeldBody(body, seed, {
              place,
              seal,
              isCurrent,
              ownsEpoch,
              signal: probe.signal,
            })) !== "retry"
          )
            return;
        }
        if (!isCurrent()) return;
        nextSeed = readNext(seed.generation);
      }
    } catch (cause: unknown) {
      if (ownsSuccessor()) {
        appLogger.error(
          "[open-epic] held body could not join its successor",
          { epicId, artifactId },
          cause,
        );
      }
    } finally {
      abort.signal.removeEventListener("abort", stopProbe);
      stopProbe();
    }
  }

  function observeOwnership(artifactId: string, owned: boolean): void {
    if (!ownsSuccessor()) return;
    if (owned) {
      const tracked = legacyEpochs.has(artifactId) || claimed.has(artifactId);
      if (!tracked || !registryDrives(artifactId)) return;
      releases.get(artifactId)?.();
      heldProbes.get(artifactId)?.();
      return;
    }
    if (
      registry.hasBodyProgress(epicId, artifactId) ||
      !claimed.delete(artifactId)
    )
      return;
    const retainedSources = registry
      .bodyCarrySources(epicId)
      .filter((source) => source.userId === userId);
    if (retainedSources.length === 0) return;
    const held = registry.heldArtifactBody(epicId, artifactId);
    if (held !== null) {
      void followHeldBody(held);
      return;
    }
    const epoch = legacyEpoch(artifactId);
    leasePendingPlacement(artifactId, "immediate");
    const pending = readPlacements(retainedSources, { artifactId }, epoch);
    const resume = successor.resumeBodyCarry;
    if (resume === undefined) reserve(pending);
    else resume(pending, artifactId);
    void pending.then((work) => {
      if (work.length === 0 && ownsLegacyEpoch(artifactId, epoch))
        releases.get(artifactId)?.();
    });
  }

  const start = (): void => {
    const stopOwnership = registry.observeBodyProgressOwnership(
      epicId,
      observeOwnership,
    );
    const stopRegistry = registry.subscribe(() => {
      if (ownsSuccessor() && registry.bodyCarrySources(epicId).length > 0)
        return;
      abort.abort();
      for (const release of releases.values()) release();
      releases.clear();
      stop();
    });
    const stop = () => {
      stopOwnership();
      stopRegistry();
    };
    void placements.then((pending) => {
      if (!ownsSuccessor()) return;
      for (const { artifactId } of pending) {
        leasePendingPlacement(artifactId, "immediate");
      }
      if (pending.length === 0 && allHolds.length === 0 && claimed.size === 0)
        stop();
    });
    for (const body of allHolds) void followHeldBody(body);
  };

  return {
    keepsOutgoing,
    heldBodies,
    start,
    cancel: () => {
      abort.abort();
      for (const body of heldBodies) body.release();
    },
  };
}
